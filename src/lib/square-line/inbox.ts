import {lineMessages} from './menu'
import {contact,prepared} from './intake'
import {encryptSecret} from '@/lib/signed-payload'
import 'server-only'
import {createAdminClient,createChibaAdminClient} from '@/lib/supabase/admin'
import {publicPriceCatalog} from '@/lib/public-price-catalog'
import {requestText,replyTexts,repeatReceipt,type RepeatMode} from './receipt'
import {compatiblePair,repeatApplication} from './repeat'
import {replyMessage,sendTextMessage} from '@/lib/line'
import {notifyPendingEstimate} from './discord'
import {getTenant} from '@/lib/tenant'
import {quadra,chiba,branches,remap,summary,codePattern,type Item,type Branch} from './estimate'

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
  const text=event.message.text.trim().replace(/\r\n/g,'\n')
  const m=codePattern.exec(text)
  if(!m||tenant!==quadra||event.mode!=='active'||event.source?.type!=='user'||!event.replyToken||
    !/^U[a-f0-9]{32}$/i.test(event.source.userId)||process.env.LINE_CHANNEL_ID!=='2000740043'||process.env.DISABLE_LINE_ESTIMATES==='true')return false
  const key='ks:'+m[1]
  const {data,error}=await sessions().select('id,parsed_items,state,raw_text').eq('tenant_id',tenant).eq('line_user_id',key).gt('created_at',since(1)).maybeSingle()
  const legacy=m[1].length===32
  const mode:RepeatMode|undefined = data?.state==='ks_repeat' || data?.state==='ks_repeat_chiba' ? data.state : undefined
  const collecting=data?.state==='ks_new'||!!mode
  // Require the exact text the customer was shown, including any current Chiba consent.
  // Match pre-deployment QR messages without changing any item, consent or sender proof.
  // Prepared messages below are compared verbatim against their encrypted snapshot.
  const draftText=text.replace(/^査定申込\n見積番号 /,'査定申込\n申込番号 ')
  const matchesDraft=(kind?:RepeatMode)=>draftText===requestText(m[1],data!.parsed_items,false,kind) ||
    (!kind && text.includes('（全明細は受付後に返信）') && draftText===requestText(m[1],data!.parsed_items,true))
  if(!error&&data?.state==='ks_collect'&&contact(data.id,data.raw_text).push===event.source.userId&&
     (matchesDraft()||matchesDraft('ks_repeat')||matchesDraft('ks_repeat_chiba'))){
    await replyMessage(event.replyToken,lineMessages(data.id,replyTexts(data.id,data.parsed_items,true),{stage:'estimate'}))
    return true
  }
  const push=event.source.userId
  const ready=!error&&data?.state==='ks_ready'?prepared(data.id,data.raw_text):null
  if(ready) {
    const {app}=ready
    if(text!==ready.text || (app.push && app.push!==push) || !await available() ||
       (!ready.repeat && !await compatiblePair(app.line,push))) {
      await sendTextMessage(event.replyToken,'申込内容またはLINEアカウントが一致しません。お申し込み時のLINEから、内容を変更せずに送信してください。')
      return true
    }
  }
  const valid=ready || data && (collecting||data.state==='ks_draft') && (legacy
    ? text.replace('種類　概算合計 ','種類　買取予定額 ')==='査定申込\n見積番号 '+m[1]+'\n'+summary(data.parsed_items)
    : matchesDraft(mode))
  if(error||!data||!valid){
    await sendTextMessage(event.replyToken,'この申込番号は受付済み、期限切れ、または内容が異なります。受付済みの方は再送せず、スタッフの案内をお待ちください。')
    return true
  }
  // Recheck approval and current prices at the actual send, not just when opening LIFF.
  let application=mode && !legacy && await available()
    ? await repeatApplication(data.id,push,data.parsed_items,mode==='ks_repeat_chiba') : null
  if(ready) {
    const cat=ready.repeat?null:await publicPriceCatalog(createAdminClient(),quadra)
    const confirmed=ready.repeat ? await repeatApplication(data.id,push,data.parsed_items,true) : ready.app
    if((!ready.repeat && (!cat || !remap(data.parsed_items,cat.products,false))) || !confirmed || confirmed.line!==ready.app.line ||
        (ready.repeat && JSON.stringify(confirmed.customer)!==JSON.stringify(ready.app.customer))) {
      await sendTextMessage(event.replyToken,'価格・受付状況または登録情報が変わりました。お申し込みは受け付けていません。商品一覧からもう一度お申し込みください。')
      return true
    }
    application={...confirmed,push,submitted:new Date().toISOString()}
  }
  const needsForm=collecting&&!application
  // Commit the complete encrypted application in the same update that claims the draft.
  const {data:locked}=await sessions().update({
    state:needsForm?'ks_collect':'ks_pending',
    raw_text:encryptSecret(application?JSON.stringify(application):push,'estimate:'+data.id),
    updated_at:new Date().toISOString(),
  }).eq('id',data.id).eq('tenant_id',tenant).eq('state',data.state).eq('line_user_id',key)
    .gt('created_at',since(1)).select('id').maybeSingle()
  try {
    if(locked){
      const texts=application?[repeatReceipt(data.parsed_items)]:replyTexts(data.id,data.parsed_items,needsForm)
      const menu=application ? {stage:'pending' as const,editUrl:application.editUrl} :
        needsForm ? {stage:'estimate' as const} : undefined
      await replyMessage(event.replyToken,lineMessages(data.id,texts,menu))
    }else{
      await sendTextMessage(event.replyToken,'受付を確認できませんでした。このトークでスタッフにお問い合わせください。')
    }
  } finally {
    if(locked&&!needsForm)await notifyPendingEstimate(data.id,event.source.userId,data.parsed_items)
  }
  return true
}
export async function destination(place:Branch,items:Item[],central=false){
  const other=place==='chiba'
  const db=other?createChibaAdminClient():createAdminClient()
  if(!db)return null
  const tenant=other?chiba:quadra
  const target=branches[place]
  const [office,cat]=await Promise.all([
    db.from('offices').select('address,phone,postal_code').eq('id',target.office).eq('tenant_id',tenant).eq('is_active',true).single(),
    other && central ? publicPriceCatalog(createAdminClient(),quadra) : publicPriceCatalog(db,tenant)
  ])
  const o=office.data
  if(!o?.address?.trimStart().startsWith(target.region)||!o.phone||!o.postal_code||!cat)return null
  return remap(items,cat.products,other && !central)
}
