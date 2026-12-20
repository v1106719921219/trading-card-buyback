'use server'

import { randomUUID } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyLineIdToken } from '@/lib/line-verify'
import { getChannelAccessToken } from '@/lib/line'
import { encryptSecret } from '@/lib/signed-payload'
import { limitPublicRequest } from '@/lib/shared-rate-limit'
import { customerInfoSchema, corporateInfoSchema, type CreateOrderInput } from '@/lib/validators/order'
import { hasCorporateAccess, sameCorporate, findApprovedCorporateRegistration } from '@/lib/corporate'
import { publicPriceCatalog } from '@/lib/public-price-catalog'
import { contact, intakeId, editLink, type Application } from '@/lib/square-line/intake'
import { available, sessions, since } from '@/lib/square-line/inbox'
import { registrySnapshot } from '@/lib/square-line/chiba-registry'
import { intakeConsent, type IntakeConsent, amount, quadra, reference, remap, selection, yen, type Item } from '@/lib/square-line/estimate'
import { notifyPendingEstimate } from '@/lib/square-line/discord'
import { checkKycForApply } from '@/actions/kyc'
import { logChange } from '@/lib/square-line/change'
import { signature } from '@/lib/square-line/revisions'
import {lineMessages} from '@/lib/square-line/menu'
import { withDetails, itemCount } from '@/lib/square-line/receipt'

export async function submitLineIntake(token:string, input:CreateOrderInput, consent: IntakeConsent | boolean, edited=false):Promise<{
  error?:string; success?:boolean; order_number?:string; office_id?:string
}> {
  const id = intakeId(token)
  if (!id || !await available()) return {error:'リンクの有効期限が切れました。新しく見積もりを作成してください。'}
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
  const {data:row} = await sessions().select('state,parsed_items,raw_text').eq('tenant_id',quadra)
    .eq('id',id).like('line_user_id','ks:%').eq('state','ks_collect').gt('updated_at',since(1)).maybeSingle()
  if (!row) return {error:'申込済み、または有効期限切れです。公式LINEをご確認ください。'}
  const original = row.parsed_items as Item[]
  const db=createAdminClient()
  const catalog=await publicPriceCatalog(db,quadra)
  if(!catalog||!Array.isArray(input.items))return {error:'受付状況をご確認ください。'}
  const items=edited===true?selection(input.items.map(i=>[i?.product_id,i?.quantity,i?.unit_price]),catalog.products):original
  if(!items)return {error:'受付状況か単価が変わりました。見積を開き直してください。'}
  // All monetary fields and quantities come from the stored estimate. Reject a stale UI.
  if (!Array.isArray(input.items) || input.items.length !== items.length || items.some((i,n)=>{
    const p=input.items[n]
    return !p || p.product_id!==i.id || p.quantity!==i.qty || p.unit_price!==i.price
  })) return {error:'見積内容が一致しません。LINEのリンクを開き直してください。'}
  if (!remap(items,catalog.products,false)) return {error:'価格または受付状況が変わりました。新しい見積もりをご確認ください。'}
  const kyc=await checkKycForApply(lineToken,customer.data.customer_name)
  if (kyc!=='verified' && kyc!=='submitted') return {error:'本人確認が必要です。書類の撮影または審査状況をご確認ください。'}
  const push=contact(id,row.raw_text).push
  const {data:prior,error}=await db.from('orders').select('line_push_user_id').eq('tenant_id',quadra)
    .eq('line_user_id',verified.userId).not('line_push_user_id','is',null).order('created_at',{ascending:false}).limit(1).maybeSingle()
  if(error || prior && prior.line_push_user_id!==push) return {error:'ご本人の公式LINEから開き直してください。改善しない場合はスタッフにお問い合わせください。'}
  const reverse=await db.from('orders').select('line_user_id').eq('tenant_id',quadra)
    .eq('line_push_user_id',push).not('line_user_id','is',null).order('created_at',{ascending:false}).limit(1).maybeSingle()
  if(reverse.error || reverse.data && reverse.data.line_user_id!==verified.userId)
    return {error:'公式LINEの登録情報が一致しません。スタッフにお問い合わせください。'}
  const accepted=consent===intakeConsent[corp.data?'corporate':'individual']
  if(typeof consent!=='boolean'&&!accepted)return {error:'申込内容を再度ご確認ください。'}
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
  // No access token, identity document, or unhashed profile in the staff list or URL.
  const {data:saved}=await sessions().update({state:'ks_pending',parsed_items:items,updated_at:submitted,
    raw_text:encryptSecret(JSON.stringify(app),'estimate:'+id)}).eq('id',id).eq('tenant_id',quadra)
    .eq('state','ks_collect').eq('raw_text',row.raw_text).gt('updated_at',since(1)).select('id').maybeSingle()
  if(!saved)return {error:'受付の状態が変わりました。LINEのトークをご確認ください。'}
  if(signature(original)!==signature(items))await logChange(id,randomUUID(),original,items,'見積から変更',submitted)
  const text=['【買取スクエア】お申し込みを受け付けました。','受付番号 '+reference(id),itemCount(items)+'　買取予定額 '+yen(amount(items)),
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
