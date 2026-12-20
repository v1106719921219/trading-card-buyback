import 'server-only'
import {randomUUID} from 'node:crypto'
import {createAdminClient,createChibaAdminClient} from '@/lib/supabase/admin'
import {publicPriceCatalog} from '@/lib/public-price-catalog'
import {decryptSecret,encryptSecret} from '@/lib/signed-payload'
import {getChannelAccessToken} from '@/lib/line'
import {markDiscord,placeLabel} from './discord'
import {sessions} from './inbox'
import {amount,branches,chiba,quadra,reference,selection,yen,type Branch,type Item} from './estimate'
import {lineMessages,type Menu} from './menu'
import {itemCount,withDetails} from './receipt'
import {quantities,revise,signature} from './revisions'

export const waiting=['ks_holding','ks_change','ks_change_yes','ks_change_no']
export const changed={error:'内容または受付状況が変わりました。最新の画面を開き直してください。'}
export type Change={key:string;place:Branch;number:string;line:string;push:string;before:Item[];after:Item[];requested:string;editUrl?:string}
export const seal=(id:string,change:Change)=>encryptSecret(JSON.stringify(change),'change:'+id)
export const unpackChange=(id:string,raw:string):Change=>JSON.parse(decryptSecret(raw,'change:'+id))
export const ticket=(id:string)=>sessions().select('id,raw_text,state,parsed_items,updated_at').eq('tenant_id',quadra)
  .like('line_user_id','ks:%').eq('id',id).maybeSingle()
export const transition=(id:string,state:string,version:string,patch:Record<string,unknown>)=>sessions()
  .update({...patch,updated_at:new Date(Math.max(Date.now(),Date.parse(version)+1)).toISOString()})
  .eq('tenant_id',quadra).like('line_user_id','ks:%').eq('id',id).eq('state',state).eq('updated_at',version)
  .select('id,updated_at').maybeSingle()
export async function logChange(id:string,key:string,before:Item[],after:Item[],result:string,requested:string,staff?:string){
  const {error}=await sessions().insert({id:key,tenant_id:quadra,line_user_id:'ksh:'+id+':'+key,
    state:'ks_history',parsed_items:{before,after,result,requested,staff,at:new Date().toISOString()}})
  if(error&&error.code!=='23505')throw Error('変更履歴を保存できません')
}
export function target(place:Branch) {
  const db=place==='chiba'?createChibaAdminClient():createAdminClient()
  if(!db)throw Error('接続に失敗しました')
  return {db,tenant:place==='chiba'?chiba:quadra}
}
export async function catalogFor(){
  const cat=await publicPriceCatalog(createAdminClient(),quadra)
  if(!cat)throw Error('価格表を取得できません')
  return cat.products.map(p=>selection([[p.id,1,p.price]],[p])![0])
}
export async function owned(id:string,place:Branch,line:string) {
  const {db,tenant}=target(place)
  const {data}=await db.from('orders').select('order_number,status,office_id,line_user_id,line_push_user_id,tracking_number,total_amount,updated_at,order_items(product_id,product_name,unit_price,quantity,product:products!product_id(set_number,model_number,subcategory:subcategories(name),category:categories(name)))')
    .eq('tenant_id',tenant).eq('id',id).eq('line_user_id',line).eq('office_id',branches[place].office).maybeSingle()
  if(!data||!data.line_push_user_id||data.tracking_number||!data.order_items.length)return null
  const before:Item[]=data.order_items.map(i=>{
    const p=i.product as unknown as {set_number:string;model_number:string;category:{name:string};subcategory:{name:string}|null}
    return {id:i.product_id,name:i.product_name,price:i.unit_price,qty:i.quantity,
      category:p?.category?.name||'',sub:p?.subcategory?.name||'',model:p?.model_number||'',set:p?.set_number||''}
  })
  if(amount(before)!==data.total_amount||before.some(i=>!i.id||!i.category))return null
  return {before,status:data.status,number:data.order_number,push:data.line_push_user_id,version:data.updated_at}
}
export async function sendNotice(id:string,to:string,text:string,items:Item[],menu:Menu,key=randomUUID() as string){
  const token=await getChannelAccessToken()
  if(!token)return false
  const header=text+'\n'+itemCount(items)+'　買取予定額 '+yen(amount(items))
  let pages=withDetails(id,items,header)
  if(pages.length===1&&pages[0].includes('/line-estimate/receipt?t=')){
    const copy=randomUUID()
    const saved=await sessions().insert({id:copy,tenant_id:quadra,line_user_id:'ks:receipt:'+copy,state:'ks_receipt',parsed_items:items})
    if(saved.error)return false
    pages=withDetails(copy,items,header)
  }
  const messages=lineMessages(id,pages,menu)
  const res=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',signal:AbortSignal.timeout(7500),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Line-Retry-Key':key},
    body:JSON.stringify({to,messages})}).catch(()=>null)
  return !!(res?.ok||(res?.status===409&&res.headers.get('x-line-accepted-request-id')))
}
export async function resolveChange(id:string,version:string,approve:boolean,staff:string){
  const {data:row}=await ticket(id)
  if(!row||version!==row.updated_at||!waiting.includes(row.state))return changed
  const state=approve?'ks_change_yes':'ks_change_no'
  const retry=row.state===state
  const interrupted=row.state==='ks_holding'&&Date.now()-Date.parse(version)>=60000
  if(row.state!=='ks_change'&&!interrupted&&(!retry||Date.now()-Date.parse(version)<30000))return changed
  const c=unpackChange(id,row.raw_text)
  const {db,tenant}=target(c.place)
  const get=()=>owned(id,c.place,c.line)
  const order=await get()
  if(interrupted&&order?.status==='申込'&&signature(order.before)===signature(c.before)){
    await transition(id,row.state,version,{state:'ks_done_'+c.place,raw_text:null})
    return {error:'申請が中断されていたため、元の注文を維持しました。変更が必要な場合は再申請をご案内ください。'}
  }
  const final=approve?c.after:c.before
  const matches=(lines:Item[],expected:Item[])=>signature(lines)===signature(expected)
  if(!order||order.number!==c.number||order.push!==c.push||(!retry&&order.status!=='承認待ち')||
     !['申込','承認待ち'].includes(order.status)||(!matches(order.before,c.before)&&!(retry&&matches(order.before,final))))return changed
  const applying=approve&&!matches(order.before,final)
  let additions:Item[]=[]
  if(applying){
    const catalog=await catalogFor()
    const check=revise(c.before,catalog,Array.from(quantities(final)),true)
    const old=quantities(c.before), next=quantities(final)
    additions=catalog.filter(i=>(next.get(i.id)??0)>(old.get(i.id)??0))
    if(!check||!matches(final,check))return {error:'追加分の単価・受付状況が変わりました。変更を見送り、再度申請をお願いしてください。'}
  }
  const {data:lock}=await transition(id,row.state,version,{state})
  if(!lock)return changed
  if(applying){
    const lines=final.map(i=>({product_id:i.id,unit_price:i.price,quantity:i.qty}))
    const {error}=c.place==='chiba'
      ? await db.rpc('square_line_products',{p_order:id,p_catalog:additions,p_lines:lines})
      : await db.rpc('replace_owned_order_items',{p_tenant:tenant,p_order:id,p_items:lines})
    if(error){
      const now=await get()
      if(now&&now.status==='承認待ち'&&matches(now.before,c.before)&&error.code==='P0001')
        await transition(id,state,lock.updated_at,{state:'ks_change'})
      return {error:'変更の反映を確認できません。一覧を更新してください。'}
    }
  }
  const checked=await get()
  if(!checked||!matches(checked.before,final)||checked.push!==c.push)return changed
  if(approve){
    const old=quantities(c.before)
    const psa=final.filter(i=>i.sub==='PSA10'&&!old.has(i.id)).map(i=>i.id)
    if(psa.length){
      const {error}=await createAdminClient().from('products').update({show_in_price_list:false,auto_closed_at:new Date().toISOString()})
        .eq('tenant_id',quadra).in('id',psa)
      if(error)return {error:'PSA10の受付終了を確認できません。再試行してください。'}
    }
  }
  await logChange(id,c.key,c.before,c.after,approve?'再承認':'変更見送り',c.requested,staff)
  if(checked.status==='承認待ち'){
    const {data}=await db.from('orders').update({status:'申込'}).eq('id',id).eq('tenant_id',tenant)
      .eq('line_user_id',c.line).eq('status','承認待ち').eq('updated_at',checked.version).is('tracking_number',null).select('id').maybeSingle()
    if(!data)return changed
  }else if(checked.status!=='申込'||!retry)return changed
  const msg=['【買取スクエア】'+(approve?'変更を承認しました。':'変更はお受けできませんでした。元の申込内容が有効です。'),
    '注文番号 '+c.number+'　受付番号 '+reference(id),'発送先は先にご案内した'+branches[c.place].name+'です。',
    ...(c.place==='chiba'?['必ずヤマト運輸で発送してください。']:[]),
    '内容に相違がある場合は発送前にこのトークでご相談ください。'].join('\n')
  const menu:Menu={stage:'approved',order:c.number,place:c.place,editUrl:c.editUrl}
  if(!await sendNotice(id,c.push,msg,final,menu,c.key))return {error:'注文処理済みです。LINE通知を再試行してください。'}
  const {data}=await transition(id,state,lock.updated_at,{state:'ks_done_'+c.place,parsed_items:final,raw_text:null})
  if(!data)return changed
  const updated=await markDiscord(id,placeLabel[c.place]+(approve?'（変更承認）':'（変更見送り・元の内容で受付）'))
  return {success:true,discord:updated}
}
