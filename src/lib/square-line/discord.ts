import 'server-only'
import { suppressTracing } from '@sentry/nextjs'
import { getChannelAccessToken, getLineProfile } from '@/lib/line'
import { detailRows, itemCount, receiptText } from './receipt'
import { createAdminClient } from '@/lib/supabase/admin'
import { differences } from './revisions'
import { quadra, amount, reference, yen, type Branch, type Item } from './estimate'

const approvals = 'https://kaitorisquare.com/admin/orders#line-estimates'

async function displayName(uid: string) {
  const signal = AbortSignal.timeout(3000)
  const token = await getChannelAccessToken(signal).catch(() => null)
  if (!token) return '未取得'
  const profile = await getLineProfile(uid, { token, signal }).catch(() => null)
  // Keep customer text inside one inline-code span, even for names containing Markdown.
  return profile?.displayName?.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ')
    .replaceAll('`', '｀').replaceAll('@', '＠').trim().slice(0, 100) || '未取得'
}

export const placeLabel:Record<Branch,string>={tokyo:'🗼 東京で承認済み',yamaguchi:'⛰️ 山口で承認済み',chiba:'🥜 千葉で承認済み'}
const table=()=>createAdminClient().from('line_sessions')
const discordKey=(id:string)=>'ksd:'+id+':'
function webhook(){
  const hook = process.env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL?.trim()
  if (process.env.VERCEL_ENV !== 'production' || !hook) return
  if (!/^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{16,22}\/[\w-]{40,}$/.test(hook)) {
    console.error('LINE査定のDiscord通知先が無効です')
    return
  }
  return hook
}

// Each webhook can update only its own messages. Retain message IDs, never webhook URLs or customer names.
export async function markDiscord(id:string,label:string) {
  const hook=webhook()
  if(!hook)return true
  try{
    const {data,error}=await table().select('line_user_id').eq('tenant_id',quadra).eq('state','ks_discord')
      .like('line_user_id',discordKey(id)+'%').order('created_at',{ascending:false}).limit(20)
    if(error || !data?.length)return false
    const signal=AbortSignal.timeout(6000)
    const newest=data[0].line_user_id
    const queue=data.values()
    let ok=true
    async function worker(){
      for(const row of queue){
        const message=row.line_user_id.slice(discordKey(id).length)
        if(!/^\d{16,22}$/.test(message)){ok=false;continue}
        const url=hook+'/messages/'+message
        const current=await suppressTracing(()=>fetch(url,{cache:'no-store',redirect:'error',signal}))
        if(!current.ok){ok=false;continue}
        const body=await current.json()
        if(body.id!==message || typeof body.content!=='string'||!body.content.includes(reference(id))){ok=false;continue}
        const heading=row.line_user_id===newest?label:label+'｜変更前の通知'
        const content=['**'+heading+'**',...body.content.split('\n').slice(1)].join('\n')
        if(body.content===content)continue
        const result=await suppressTracing(()=>fetch(url,{method:'PATCH',redirect:'error',signal,
          headers:{'Content-Type':'application/json'},body:JSON.stringify({content,allowed_mentions:{parse:[]}})}))
        if(!result.ok)ok=false
      }
    }
    await Promise.all([worker(),worker()])
    return ok
  }catch{console.error('Discord通知の更新失敗',reference(id));return false}
}

export async function notifyPendingEstimate(id:string,uid:string,items:Item[],change?:{before:Item[];order?:string}) {
  const hook=webhook()
  if(!hook)return
  const ref = reference(id)
  try {
    const name = await displayName(uid)
    const header = [
      change ? (change.order?'🟠 **変更申請｜再承認待ち**':'🟠 **申込内容変更｜承認待ち**') : '🟠 **LINE査定｜承認待ち**',
      ...(change?.order?['注文番号　'+change.order]:[]),
      'LINE名　`' + name + '`',
      '申込番号　**' + ref + '**',
      '商品　' + itemCount(items),
      '買取予定額　**' + yen(amount(items)) + '**',
      '[承認画面を開く](<' + approvals + '>)',
    ].join('\n')
    const delta=change?['【変更点】',...differences(change.before,items),'【変更後の明細】']:[]
    const rows = [...delta,...detailRows(items)].map(row => row.replaceAll('`', '｀').replaceAll('@', '＠'))
    const details = (lines: string[]) => header + '\n```\n' + lines.join('\n') + '\n```'
    let content = details(rows)
    const attach = content.length > 1950
    if (attach) {
      const preview = rows.slice(0, 5)
      while (preview.length && details(preview).length > 1750) preview.pop()
      content = (preview.length ? details(preview) : header) + '\n全' + items.length + '種類の明細は添付ファイルをご確認ください。'
    }
    const payload = JSON.stringify({ content, allowed_mentions: { parse: [] } })
    // One post per receipt, including a complete plain text file for large carts.
    const requestBody = () => {
      if (!attach) return { body: payload, headers: { 'Content-Type': 'application/json' } }
      const body = new FormData()
      body.set('payload_json', payload)
      body.set('files[0]', new Blob([[...delta,receiptText(id, items)].join('\n')], { type: 'text/plain;charset=utf-8' }), 'estimate-' + ref + '.txt')
      return { body }
    }
    // The URL contains a credential. Never log it or the Discord response body.
    const post = () => suppressTracing(() => fetch(hook + '?wait=true', {
      method: 'POST', ...requestBody(), redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }))
    let result = await post()
    // Retry only a confirmed rate limit, never an ambiguous delivery.
    if (result.status === 429) {
      const delay = Number(result.headers.get('Retry-After'))
      if (delay > 0 && delay <= 3) {
        await new Promise(resolve => setTimeout(resolve, Math.ceil(delay * 1000)))
        result = await post()
      }
    }
    if (!result.ok) {console.error('LINE査定のDiscord通知失敗', ref, result.status);return}
    const sent=await result.json().catch(()=>null)
    if(typeof sent?.id!=='string'||!/^\d{16,22}$/.test(sent.id))return
    const saved=await table().insert({tenant_id:quadra,line_user_id:discordKey(id)+sent.id,state:'ks_discord'})
    if(saved.error){console.error('Discord投稿番号の記録失敗',ref);return}
    const {data:latest}=await table().select('state').eq('tenant_id',quadra).eq('id',id).maybeSingle()
    const branch=(Object.keys(placeLabel) as Branch[]).find(p=>['ks_done_'+p,'ks_sent_'+p].includes(latest?.state))
    if(branch)await markDiscord(id,placeLabel[branch])
  } catch {
    console.error('LINE査定のDiscord通知エラー', ref)
  }
}
