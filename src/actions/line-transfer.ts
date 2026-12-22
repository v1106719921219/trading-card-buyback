'use server'

import { getTenant } from '@/lib/tenant'
import { limitPublicRequest } from '@/lib/shared-rate-limit'
import { quadra } from '@/lib/square-line/estimate'
import { transfer } from '@/lib/square-line/transfer'
import { transferChannel, transferConsent, transferLiff } from '@/lib/square-line/transfer-config'

const failed={state:'error'} as const
const unauthorized={state:'login'} as const
// Verify the new channel independently. The old channel's token cache, push ID,
// a display name and any client-supplied subject are never identity sources.
async function identity(idToken:string, access:string) {
  const common={signal:AbortSignal.timeout(5500),cache:'no-store' as const,redirect:'error' as const}
  const verification=await fetch('https://api.line.me/oauth2/v2.1/verify',{
    ...common, method:'POST',body:new URLSearchParams({id_token:idToken,client_id:transferChannel})
  })
  if (!verification.ok) return unauthorized
  const v=await verification.json()
  if (v.iss!=='https://access.line.me'||v.aud!==transferChannel||typeof v.sub!=='string'||
      !/^U[a-f0-9]{32}$/i.test(v.sub)||!Number.isFinite(v.exp)||v.exp*1000<=Date.now()) return unauthorized
  const init={...common,headers:{Authorization:'Bearer '+access}}
  const [profile,friend]=await Promise.all([
    fetch('https://api.line.me/v2/profile',init),
    fetch('https://api.line.me/friendship/v1/status',init)
  ])
  if (!profile.ok||!friend.ok||(await profile.json()).userId!==v.sub) return unauthorized
  if ((await friend.json()).friendFlag!==true) return {state:'friend'} as const
  return {state:'ok',line:v.sub as string} as const
}

export async function requestTransfer(idToken:string,access:string,consent:string,confirmation?:string) {
  try {
    if (!transferLiff.startsWith(transferChannel+'-') || process.env.DISABLE_LINE_TRANSFER==='true' ||
      consent!==transferConsent || typeof idToken!=='string'||!idToken||idToken.length>4096||
      typeof access!=='string'||!access||access.length>4096||
      (confirmation!==undefined&&(typeof confirmation!=='string'||!confirmation||confirmation.length>1024))) return failed
    const tenant=await getTenant()
    if (tenant?.id!==quadra || tenant.slug!=='quadra' || tenant.mode==='store' ||
        process.env.LINE_LOGIN_CHANNEL_ID!=='2011335597' ||
        !await limitPublicRequest('line-transfer',15,300)) return failed
    const verified=await identity(idToken,access)
    if (verified.state!=='ok') return verified
    return await transfer(verified.line,confirmation)
  } catch { return failed }
}
