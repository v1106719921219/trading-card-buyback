import {encryptSecret} from '@/lib/signed-payload'
import 'server-only'
import {createAdminClient,createChibaAdminClient} from '@/lib/supabase/admin'
import {publicPriceCatalog} from '@/lib/public-price-catalog'
import {sendTextMessage} from '@/lib/line'
import {notifyPendingEstimate} from './discord'
import {getTenant} from '@/lib/tenant'
import {quadra,chiba,branches,remap,summary,reference,codePattern,type Item,type Branch} from './estimate'

export const since=(hours:number)=>new Date(Date.now()-hours*3600000).toISOString()
export async function available(){
  const t=await getTenant()
  return t?.id===quadra && t.slug==='quadra' && t.mode!=='store' && process.env.LINE_CHANNEL_ID==='2000740043' &&
    !!process.env.LINE_CHANNEL_SECRET && process.env.NEXT_PUBLIC_LIFF_ID==='2011335597-TeRNC7Jm' && process.env.DISABLE_LINE_ESTIMATES!=='true'
}
export const sessions=()=>createAdminClient().from('line_sessions')
// Prefix keeps drafts and approvals isolated from legacy conversations keyed by a real LINE user ID.
export async function acceptEstimate(event:{source:{type:string;userId:string};mode:string;replyToken:string;message:{text:string}},tenant:string){
  // Accept unexpired QR codes and LINE drafts issued with the previous label.
  const text=event.message.text.trim().replace('種類　概算合計 ','種類　買取予定額 ')
  const m=codePattern.exec(text)
  if(!m||tenant!==quadra||event.mode!=='active'||event.source?.type!=='user'||!event.replyToken||
    !/^U[a-f0-9]{32}$/i.test(event.source.userId)||process.env.LINE_CHANNEL_ID!=='2000740043'||process.env.DISABLE_LINE_ESTIMATES==='true')return false
  const key='ks:'+m[1]
  const {data,error}=await sessions().select('id,parsed_items,state').eq('tenant_id',tenant).eq('line_user_id',key).gt('created_at',since(1)).maybeSingle()
  if(error||!data||data.state!=='ks_draft'||summary(data.parsed_items)!==m[2]){
    await sendTextMessage(event.replyToken,'この見積番号は受付済み、期限切れ、または内容が異なります。受付済みの方は再送せず、スタッフの案内をお待ちください。')
    return true
  }
  const {data:locked}=await sessions().update({state:'ks_pending',raw_text:encryptSecret(event.source.userId,'estimate:'+data.id),updated_at:new Date().toISOString()})
    .eq('id',data.id).eq('tenant_id',tenant).eq('state','ks_draft').eq('line_user_id',key).select('id').maybeSingle()
  // Only the request that won the draft → pending transition may notify staff.
  try {
    await sendTextMessage(event.replyToken,locked?
      '【買取スクエア】査定のご依頼を受け付けました。\n受付番号 '+reference(data.id)+'\n'+m[2]+'\n\n買取価格と受付はまだ確定していません。スタッフが内容を確認し、このLINEでご案内します。承認後の申込手続きが完了するまで発送はお待ちください。':
      '受付を確認できませんでした。このトークでスタッフにお問い合わせください。')
  } finally {
    if(locked)await notifyPendingEstimate(data.id,event.source.userId,data.parsed_items)
  }
  return true
}
export async function destination(place:Branch,items:Item[]){
  const other=place==='chiba'
  const db=other?createChibaAdminClient():createAdminClient()
  if(!db)return null
  const tenant=other?chiba:quadra
  const target=branches[place]
  const [office,cat]=await Promise.all([
    db.from('offices').select('address,phone,postal_code').eq('id',target.office).eq('tenant_id',tenant).eq('is_active',true).single(),
    publicPriceCatalog(db,tenant)
  ])
  const o=office.data
  if(!o?.address?.trimStart().startsWith(target.region)||!o.phone||!o.postal_code||!cat)return null
  return remap(items,cat.products,other)
}
