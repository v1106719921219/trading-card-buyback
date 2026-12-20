import 'server-only'
import { after } from 'next/server'
import { createAdminClient, createChibaAdminClient } from '@/lib/supabase/admin'
import { findApprovedKyc, recordSharedApproval, recordChibaApproval } from '@/lib/kyc/shared-approval'
import { findApprovedCorporateRegistration, sameCorporate } from '@/lib/corporate'
import { runCorporateAiReviewAndApply } from '@/lib/corporate-ai-review'
import { appendOrderToSheet } from '@/lib/google-sheets'
import { amount, branches, quadra, chiba, reference, type Branch, type Item } from './estimate'
import { destination, since } from './inbox'
import { copyRegistry } from './chiba-registry'
import { shippingTexts, type Application } from './intake'

const docs: Record<string,string> = {
  driving_license:'運転免許証', my_number_card:'マイナンバーカード',
  passport:'パスポート', residence_card:'在留カード', health_insurance:'保険証',
}
const conflict = {error:'既存の注文と照合できません。発送案内は保留です。注文管理で受付番号をご確認ください。'}
const uncertain = {error:'注文の登録状況を確認できません。発送案内は保留です。同じ拠点で再試行してください。'}
type Line = {product_id:string; product_name:string; quantity:number; unit_price:number}
function sameItems(items:Item[], lines:Line[], cross:boolean) {
  const key=(id:string,name:string,qty:number,price:number)=>JSON.stringify([cross?'':id,name,qty,price])
  const a=items.map(i=>key(i.id,i.name,i.qty,i.price)).sort()
  const b=lines.map(i=>key(i.product_id,i.product_name,i.quantity,i.unit_price)).sort()
  return a.length===b.length && a.every((k,n)=>k===b[n])
}

// Only the staff action may call this. Lock the branch on the main DB before any write.
// The ticket UUID is also the order PK so an ambiguous insert can be resumed without a second order.
export async function registerEstimate(id:string, app:Application, place:Branch, items:Item[], retry:boolean,
  claim:()=>Promise<boolean>):Promise<{texts:string[];order:string}|{error:string}> {
  const cross=place==='chiba'
  const corp=app.corporate
  if (cross && (!app.chibaAllowed || (corp && !app.registry))) return {error:'このお申し込みは東京・山口のみ選択できます。'}
  const main=createAdminClient()
  const db=cross?createChibaAdminClient():main
  if (!db) return {error:'拠点に接続できません。'}
  const tenant=cross?chiba:quadra
  const target=branches[place]
  const c=app.customer
  const total=amount(items)
  const read=()=>db.from('orders')
    .select('applicant_type,corporate_registration_id,order_number,status,office_id,total_amount,line_user_id,line_push_user_id,kyc_request_id,identity_verified_at,order_items(product_id,product_name,quantity,unit_price)')
    .eq('tenant_id',tenant).eq('id',id).maybeSingle()
  const [office,prior,approval]=await Promise.all([
    db.from('offices').select('name,address,postal_code,phone').eq('tenant_id',tenant).eq('id',target.office).eq('is_active',true).single(),
    read(),findApprovedKyc(main,quadra,app.line,c.customer_name),
  ])
  if (!approval) return {error:'本人確認の承認が必要です。審査完了後に再度お試しください。'}
  const o=office.data
  if (!o?.address?.trimStart().startsWith(target.region) || !o.phone || !o.postal_code)
    return {error:'発送先の住所・郵便番号・電話番号をご確認ください。'}
  if (prior.error) return uncertain
  const order=prior.data
  const matches=(row:NonNullable<typeof order>)=>row.line_user_id===app.line && row.line_push_user_id===app.push &&
    (!corp || (row.applicant_type==='corporate' && row.corporate_registration_id && (!cross || row.corporate_registration_id===id))) &&
    row.office_id===target.office && row.total_amount===total && row.kyc_request_id && row.identity_verified_at && row.order_number
  if (order && (!retry || !matches(order) || !['申込','承認待ち'].includes(order.status))) return conflict
  const complete=order && order.order_items.length>0
  if (complete && !sameItems(items,order.order_items,cross)) return conflict
  if (!complete && order?.status==='申込') return conflict
  // A registered order may have already closed a PSA listing. Never reprice it on a delivery retry.
  const mapped=complete?items:await destination(place,items,true)
  if (!mapped) return {error:target.name+'の受付商品・単価・数量と一致しません。発送案内は送信していません。'}
  const now=new Date().toISOString()
  let corporateFields={}
  if (!order) {
    const duplicates=await db.from('orders').select('id').eq('tenant_id',tenant).eq('line_user_id',app.line)
      .eq('total_amount',total).in('status',['申込','承認待ち']).gt('created_at',since(2/60)).limit(1)
    if (duplicates.error || duplicates.data?.length) return {error:'直近の同額のお申し込みとの重複をご確認ください。'}
    if (corp) {
      const identity={corporate_name:corp.corporate_name,prefecture:corp.corporate_prefecture,address:corp.corporate_address}
      const reg=corp.registration_id ? (await main.from('corporate_registrations')
        .select('id,corporate_name,prefecture,address,line_user_id').eq('id',corp.registration_id)
        .eq('tenant_id',quadra).eq('status','draft').maybeSingle()).data :
        await findApprovedCorporateRegistration(main,quadra,app.line,identity)
      if (!reg || (corp.registration_id && (!('corporate_name' in reg) || !sameCorporate(reg,identity) || reg.line_user_id && reg.line_user_id!==app.line)))
        return {error:'登記簿の登録状況をご確認ください。'}
      corporateFields={applicant_type:'corporate',corporate_registration_id:cross?id:reg.id,corporate_name:corp.corporate_name,
        corporate_number:corp.corporate_number||null,corporate_prefecture:corp.corporate_prefecture,
        corporate_address:corp.corporate_address,corporate_applicant_role:corp.applicant_role,
        ...(!cross && !corp.registration_id?{corporate_verified_at:now}:{})}
    }
  }
  if (cross && !complete) {
    // Mirror only centrally validated products. This RPC never publishes a local listing.
    const synced = await db.rpc('square_line_products',{p_catalog:mapped})
    if (synced.error || synced.data !== mapped.length)
      return {error:'千葉の商品連携に失敗しました。注文登録・発送案内は行っていません。'}
  }
  if (!await claim()) return {error:'別の担当者が処理中です。一覧を更新してください。'}
  const identity=docs[approval.id_document_type]??'本人確認済み'
  if (!order) {
    // Chiba reviews its own copy, even if Tokyo already approved the registry.
    if (cross && corp && (!app.registry || !await copyRegistry(main,db,id,app.line,corp,app.registry))) {
      return {error:'千葉への登記簿の連携が完了していません。発送案内は保留です。千葉で再試行してください。'}
    }
    const proof=cross?await recordChibaApproval(main,app.line,approval):await recordSharedApproval(main,quadra,app.line,approval)
    const {error}=await db.from('orders').insert({
      ...(cross?{notes:'LINE申込・千葉への情報提供に同意（'+(corp?'法人情報・登記簿画像を含む':'個人')+'） '+app.submitted}:{}),
      ...c,id,tenant_id:tenant,office_id:target.office,status:'承認待ち',customer_phone:c.customer_phone||null,
      customer_email:c.customer_email||null,bank_name:c.bank_name==='PayPay銀行'?'PayPay銀行（ペイペイ銀行）':c.bank_name,
      customer_identity_method:identity,kyc_request_id:proof,identity_verified_at:now,kyc_deferred:false,
      line_user_id:app.line,line_push_user_id:app.push,total_amount:total,buyback_type:'minimum_guarantee',...corporateFields,
    })
    if (error) {console.error('LINE注文登録',reference(id),error.code);return uncertain}
  }
  if (!complete) {
    const {error}=await db.from('order_items').insert(mapped.map(i=>({order_id:id,tenant_id:tenant,
      product_id:i.id,product_name:i.name,unit_price:i.price,quantity:i.qty})))
    if (error) {console.error('LINE明細登録',reference(id),error.code);return uncertain}
  }
  const saved=(await read()).data
  if (!saved || !matches(saved) || !sameItems(items,saved.order_items,cross)) return conflict
  if (saved.status==='承認待ち') {
    if (cross && corp) {
      const changed=await db.from('corporate_registrations').update({status:'pending',updated_at:now})
        .eq('tenant_id',chiba).eq('id',id).eq('line_user_id',app.line).eq('status','draft').select('id').maybeSingle()
      if (changed.error) return uncertain
      if (!changed.data && !(await db.from('corporate_registrations').select('id').eq('id',id).eq('tenant_id',chiba)
        .eq('line_user_id',app.line).in('status',['pending','approved']).maybeSingle()).data) return conflict
    }
    const registration=cross?undefined:corp?.registration_id
    if (registration) {
      const changed=await main.from('corporate_registrations').update({status:'pending',updated_at:now,line_user_id:app.line})
        .eq('tenant_id',quadra).eq('id',registration).eq('status','draft').select('id').maybeSingle()
      if (changed.error) return uncertain
      if (changed.data) after(async()=>{await runCorporateAiReviewAndApply(quadra,registration).catch(()=>console.error('登記簿審査',reference(id)))})
      else if (!(await main.from('corporate_registrations').select('id').eq('tenant_id',quadra).eq('id',registration)
        .eq('line_user_id',app.line).in('status',['pending','approved']).maybeSingle()).data) return conflict
    }
    const done=await db.from('orders').update({status:'申込'}).eq('tenant_id',tenant).eq('id',id)
      .eq('status','承認待ち').eq('office_id',target.office).eq('total_amount',total).select('order_number').maybeSingle()
    if (!done.data || done.data.order_number!==saved.order_number) return uncertain
    const psa=saved.order_items.filter((line:Line)=>items.some(i=>i.sub==='PSA10' &&
      (cross ? i.name===line.product_name && i.price===line.unit_price : i.id===line.product_id)))
    if (psa.length) {
      const closed=await main.from('products').update({show_in_price_list:false,auto_closed_at:now})
        .eq('tenant_id',quadra).in('id',items.filter(i=>i.sub==='PSA10').map(i=>i.id))
      if (closed.error) console.error('PSA10締切',reference(id))
    }
    if (!cross) after(async()=>{
      await appendOrderToSheet({...c,customer_phone:c.customer_phone||null,customer_email:c.customer_email||'',
        customer_identity_method:identity,order_number:saved.order_number,office_name:o.name,shipped_date:null,
        total_amount:total,items:saved.order_items,
        corporate:corp?{name:corp.corporate_name,number:corp.corporate_number||null,role:corp.applicant_role}:null,
      }).catch(()=>console.error('LINE注文控え',reference(id)))
    })
  } else if (saved.status!=='申込') return conflict
  return {order:saved.order_number,texts:shippingTexts(id,saved.order_number,place,o,items)}
}
