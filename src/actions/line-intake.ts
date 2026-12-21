'use server'

import { randomUUID, randomBytes } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyLineIdToken } from '@/lib/line-verify'
import { getChannelAccessToken } from '@/lib/line'
import { encryptSecret } from '@/lib/signed-payload'
import { limitPublicRequest } from '@/lib/shared-rate-limit'
import { customerInfoSchema, corporateInfoSchema, type CreateOrderInput } from '@/lib/validators/order'
import { hasCorporateAccess, sameCorporate, findApprovedCorporateRegistration } from '@/lib/corporate'
import { publicPriceCatalog } from '@/lib/public-price-catalog'
import { priorPush, repeatApplication, compatiblePair } from "@/lib/square-line/repeat"
import { contact, prepared, intakeId, editLink, type Application } from '@/lib/square-line/intake'
import { available, sessions, since } from '@/lib/square-line/inbox'
import { registrySnapshot } from '@/lib/square-line/chiba-registry'
import { intakeConsent, type IntakeConsent, amount, quadra, reference, remap, selection, yen, type Item } from '@/lib/square-line/estimate'
import { notifyPendingEstimate } from '@/lib/square-line/discord'
import { checkKycForApply } from '@/actions/kyc'
import { logChange } from '@/lib/square-line/change'
import { signature } from '@/lib/square-line/revisions'
import {lineMessages} from '@/lib/square-line/menu'
import { requestText, withDetails, itemCount } from '@/lib/square-line/receipt'

const expired={error:'すでにお申し込み済みか、リンクの有効期限が切れています。LINEのトークをご確認ください。'}
const draft=(id:string)=>sessions().select('state,parsed_items,raw_text').eq('tenant_id',quadra)
  .eq('id',id).like('line_user_id','ks:%').in('state',['ks_begin','ks_review','ks_ready'])
  .gt('created_at',since(1)).maybeSingle()

// Only the authenticated LIFF user can resume. The public QR never contains
// the sender challenge, the application, a LINE identity or an edit link.
function resume(id:string,raw:string,line:string){
  const saved=prepared(id,raw)
  return saved.app.line===line ? {lineText:saved.text} : expired
}
async function prepare(id:string,state:string,items:Item[],app:Application,repeat=false) {
  // Separate providers can assign different IDs. For first-time senders bind
  // the incoming chat with a one-time random challenge, not the short reference.
  const proof=app.push?'':randomBytes(16).toString('base64url')
  const text=requestText(reference(id),items,false,repeat?'ks_repeat_chiba':undefined,proof)
  const raw=encryptSecret(JSON.stringify({app,text,repeat}),'prepare:'+id)
  const {data}=await sessions().update({state:'ks_ready',parsed_items:items,updated_at:new Date().toISOString(),raw_text:raw})
    .eq('id',id).eq('tenant_id',quadra).eq('state',state).gt('created_at',since(1)).select('id').maybeSingle()
  if(data)return {lineText:text}
  const existing=(await draft(id)).data
  return existing?.state==='ks_ready'?resume(id,existing.raw_text,app.line):expired
}

export async function beginLineIntake(token:string,lineToken:string):Promise<{error?:string;lineText?:string}>{
  const id=intakeId(token)
  if(!id||!await available()||typeof lineToken!=='string'||lineToken.length>4000)return expired
  if(!await limitPublicRequest('line-estimate',20,60))return {error:'少し待ってからもう一度お試しください。'}
  const verified=await verifyLineIdToken(lineToken)
  if(!verified||!/^U[0-9a-f]{32}$/i.test(verified.userId))return {error:'LINEアプリで開き直してください。'}
  const {data:row}=await draft(id)
  if(!row)return expired
  if(row.state==='ks_ready')return resume(id,row.raw_text,verified.userId)
  if(row.state==='ks_review')return {}
  const push=await priorPush(verified.userId)
  if(!push)return {}
  const app=await repeatApplication(id,push,row.parsed_items,true)
  if(!app||app.line!==verified.userId)return {}
  return prepare(id,row.state,row.parsed_items,app,true)
}

export async function submitLineIntake(token:string, input:CreateOrderInput, consent: IntakeConsent | boolean, edited=false):Promise<{
  error?:string; lineText?:string; success?:boolean; order_number?:string; office_id?:string
}> {
  const id = intakeId(token)
  if (!id || !await available()) return {error:'リンクの有効期限が切れました。商品一覧からもう一度お申し込みください。'}
  if (!await limitPublicRequest('order-submit',5,600) || !await limitPublicRequest('order-create',30,3600))
    return {error:'申込回数が多いため、しばらくしてからお試しください。'}
  const lineToken = input?.line_id_token
  const verified = typeof lineToken === 'string' && lineToken.length <= 4000 && await verifyLineIdToken(lineToken)
  if (!verified || !lineToken || !/^U[0-9a-f]{32}$/i.test(verified.userId))
    return {error:'公式LINEに届いたリンクをLINEアプリで開き直してください。'}
  const customer = customerInfoSchema.safeParse(input.customer)
  const corp = corporateInfoSchema.optional().safeParse(input.corporate)
  if (!customer.success || !corp.success || input.defer_kyc || input.buyback_type==='ar_quality')
    return {error:'お客様情報・振込先・本人確認をご確認ください。'}
  const start=(await draft(id)).data
  if(start?.state==='ks_ready')return resume(id,start.raw_text,verified.userId)
  const row=start ?? (await sessions().select('state,parsed_items,raw_text').eq('tenant_id',quadra)
    .eq('id',id).like('line_user_id','ks:%').eq('state','ks_collect').gt('updated_at',since(1)).maybeSingle()).data
  if (!row) return {error:'申込済み、または有効期限切れです。公式LINEをご確認ください。'}
  const original = row.parsed_items as Item[]
  const db=createAdminClient()
  const catalog=await publicPriceCatalog(db,quadra)
  if(!catalog||!Array.isArray(input.items))return {error:'受付状況をご確認ください。'}
  const items=edited===true?selection(input.items.map(i=>[i?.product_id,i?.quantity,i?.unit_price]),catalog.products):original
  if(!items)return {error:'受付状況か単価が変わりました。申込画面を開き直してください。'}
  // All monetary fields and quantities come from the stored estimate. Reject a stale UI.
  if (!Array.isArray(input.items) || input.items.length !== items.length || items.some((i,n)=>{
    const p=input.items[n]
    return !p || p.product_id!==i.id || p.quantity!==i.qty || p.unit_price!==i.price
  })) return {error:'申込内容が一致しません。LINEのリンクを開き直してください。'}
  if (!remap(items,catalog.products,false)) return {error:'価格または受付状況が変わりました。商品一覧で最新の買取価格をご確認ください。'}
  const kyc=await checkKycForApply(lineToken,customer.data.customer_name)
  if (kyc!=='verified' && kyc!=='submitted') return {error:'本人確認が必要です。書類の撮影または審査状況をご確認ください。'}
  const push=start ? await priorPush(verified.userId) : contact(id,row.raw_text).push
  if(push && !await compatiblePair(verified.userId,push))
    return {error:'公式LINEの登録情報が一致しません。スタッフにお問い合わせください。'}
  const accepted=consent===intakeConsent[corp.data?'corporate':'individual']
  if((start||typeof consent!=='boolean')&&!accepted)return {error:'申込内容を再度ご確認ください。'}
  let registry:Application['registry']
  if(corp.data) {
    const c=corp.data
    const identity={corporate_name:c.corporate_name,prefecture:c.corporate_prefecture,address:c.corporate_address}
    if(c.registration_id){
      if(!await hasCorporateAccess(quadra,c.registration_id))return {error:'登記簿を再登録してください。'}
      const {data:registration}=await db.from('corporate_registrations').select('corporate_name,prefecture,address,line_user_id')
        .eq('tenant_id',quadra).eq('id',c.registration_id).eq('status','draft').maybeSingle()
      const {count}=await db.from('corporate_registration_files').select('id',{count:'exact',head:true})
        .eq('tenant_id',quadra).eq('registration_id',c.registration_id)
      if(!registration || !count || !sameCorporate(registration,identity) || registration.line_user_id && registration.line_user_id!==verified.userId)
        return {error:'登記簿と法人情報をご確認ください。'}
    }
    const regId=c.registration_id ?? (await findApprovedCorporateRegistration(db,quadra,verified.userId,identity))?.id
    if(!regId)return {error:'登記簿をご登録ください。'}
    if(accepted){
      const snapshot=await registrySnapshot(db,regId,verified.userId,c)
      if(!snapshot)return {error:'登記簿と申込情報を照合できません。登録内容をご確認ください。'}
      registry=snapshot
    }
  }
  const submitted=new Date().toISOString()
  const app:Application={v:1,editUrl:editLink(id),push,line:verified.userId,customer:customer.data,corporate:corp.data,
    chibaAllowed:accepted || (consent===true && !corp.data),registry,submitted}
  if(start) {
    const result=await prepare(id,row.state,items,app)
    if('lineText' in result && signature(original)!==signature(items))
      await logChange(id,randomUUID(),original,items,'申込前に明細を変更',submitted)
    return result
  }
  // No access token, identity document, or unhashed profile in the staff list or URL.
  const {data:saved}=await sessions().update({state:'ks_pending',parsed_items:items,updated_at:submitted,
    raw_text:encryptSecret(JSON.stringify(app),'estimate:'+id)}).eq('id',id).eq('tenant_id',quadra)
    .eq('state','ks_collect').eq('raw_text',row.raw_text).gt('updated_at',since(1)).select('id').maybeSingle()
  if(!saved)return {error:'受付の状態が変わりました。LINEのトークをご確認ください。'}
  if(signature(original)!==signature(items))await logChange(id,randomUUID(),original,items,'申込前に明細を変更',submitted)
  const text=['【買取スクエア】お申し込みを受け付けました。','申込番号 '+reference(id),itemCount(items)+'　買取予定額 '+yen(amount(items)),
    'スタッフの承認待ちです。買取はまだ確定していません。発送先の案内が届くまで発送はお待ちください。'].join('\n')
  const send=async()=>{
    const access=await getChannelAccessToken(AbortSignal.timeout(3500))
    if(!access)throw Error()
    const result=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+access,'X-Line-Retry-Key':randomUUID()},
      body:JSON.stringify({to:push,messages:lineMessages(id,withDetails(id,items,text),{stage:'pending',editUrl:app.editUrl})})})
    if(!result.ok)throw Error()
  }
  await Promise.all([send().catch(()=>console.error('申込受付LINE送信失敗',reference(id))),notifyPendingEstimate(id,push,items)])
  return {success:true}
}
