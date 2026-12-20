'use server'

import {randomUUID} from 'node:crypto'
import {verifyLineIdToken} from '@/lib/line-verify'
import {limitPublicRequest} from '@/lib/shared-rate-limit'
import {requireRole} from '@/lib/security'
import {contact,editId,editLink} from '@/lib/square-line/intake'
import {branches,quadra,reference,type Branch,type Item} from '@/lib/square-line/estimate'
import {revise,signature} from '@/lib/square-line/revisions'
import {available,sessions,since} from '@/lib/square-line/inbox'
import {markDiscord,notifyPendingEstimate} from '@/lib/square-line/discord'
import {catalogFor,changed,logChange,owned,resolveChange,seal,sendNotice,target,ticket,transition,waiting} from '@/lib/square-line/change'

const unavailable={error:'ご本人の公式LINEから最新の案内を開いてください。発送後の変更はスタッフにご相談ください。'}
async function context(token:string,auth:string){
  const id=editId(token)
  if(!id||typeof auth!=='string'||auth.length>4000||!await available())return unavailable
  const line=(await verifyLineIdToken(auth))?.userId
  if(!line)return unavailable
  const {data:row}=await ticket(id)
  if(!row)return unavailable
  const version=row.updated_at as string
  if(row.state==='ks_pending'&&Date.parse(version)>Date.parse(since(23))){
    const {application}=contact(id,row.raw_text)
    if(!application||application.line!==line)return unavailable
    return {id,version,line,state:row.state,place:'tokyo' as Branch,order:'',push:application.push,
      before:row.parsed_items as Item[],catalog:await catalogFor('tokyo'),approved:false,orderVersion:''}
  }
  const place=(Object.keys(branches) as Branch[]).find(p=>row.state==='ks_done_'+p)
  if(!place)return waiting.includes(row.state)?{error:'変更申請を確認中です。再承認のご案内が届くまで発送をお待ちください。'}:unavailable
  const order=await owned(id,place,line)
  if(!order||order.status!=='申込')return unavailable
  return {id,version,line,state:row.state,place,order:order.number,push:order.push,before:order.before,
    catalog:await catalogFor(place),approved:true,orderVersion:order.version}
}

export async function loadRevision(token:string,auth:string){
  if(!await limitPublicRequest('line-revision-read',50,600))return unavailable
  const c=await context(token,auth)
  if('error' in c)return {error:c.error}
  return {ref:reference(c.id),version:c.version+'|'+c.orderVersion,order:c.order,before:c.before,catalog:c.catalog,approved:c.approved}
}

export async function submitRevision(token:string,auth:string,version:string,cart:unknown,expected:string):Promise<{error:string}|{notice:string}>{
  if(!await limitPublicRequest('line-revision',8,600))return {error:'しばらくしてからお試しください。'}
  const c=await context(token,auth)
  if('error' in c)return unavailable
  if(version!==c.version+'|'+c.orderVersion)return changed
  const {id,line,place,push,before}=c
  const after=revise(before,c.catalog,cart,c.approved)
  if(!after||expected!==signature(after)||signature(before)===expected)return changed
  const requested=new Date().toISOString(),key=randomUUID()
  let notice=''
  if(!c.approved){
    const {data}=await transition(id,c.state,c.version,{parsed_items:after})
    if(!data)return changed
    await logChange(id,key,before,after,'承認前の変更',requested)
    notice='申込内容を変更しました。スタッフから発送先の案内が届くまでお待ちください。'
  }else{
    const change={key,line,push,place,number:c.order,before,after,requested,editUrl:editLink(id)}
    const {data:lock}=await transition(id,c.state,c.version,{state:'ks_holding',raw_text:seal(id,change)})
    if(!lock)return changed
    const {db,tenant}=target(place)
    const {data:held}=await db.from('orders').update({status:'承認待ち'}).eq('tenant_id',tenant).eq('id',id)
      .eq('line_user_id',line).eq('office_id',branches[place].office).eq('status','申込')
      .eq('updated_at',c.orderVersion).is('tracking_number',null).select('id').maybeSingle()
    if(!held){
      const check=await owned(id,place,line)
      if(check?.status!=='承認待ち'){
        await transition(id,'ks_holding',lock.updated_at,{state:c.state,raw_text:null})
        return changed
      }
    }
    const {data}=await transition(id,'ks_holding',lock.updated_at,{state:'ks_change'})
    if(!data)return changed
    notice='変更を申請しました。まだ確定していません。再承認のご案内が届くまで発送をお待ちください。'
  }
  const header=['【買取スクエア】'+notice,'受付番号 '+reference(id),c.order?'注文番号 '+c.order:''].filter(Boolean).join('\n')
  const sent=await sendNotice(id,push,header,after,c.approved?{stage:'review',order:c.order}:{stage:'pending'}).catch(()=>false)
  await markDiscord(id,c.approved?'🟠 '+branches[place].name+'・変更の再承認待ち':'📝 内容変更・最新の通知を確認')
  await notifyPendingEstimate(id,push,after,{before,order:c.order})
  return {notice:notice+(sent?'':' LINEの通知を確認できませんでした。再送せずスタッフにご相談ください。')}
}

async function staff(){
  const {user}=await requireRole(['admin','manager','staff'])
  return user?.tenant_id===quadra&&await available()?user:null
}
export async function decideRevision(id:string,version:string,approve:boolean):Promise<{success?:boolean;discord?:boolean;error?:string}>{
  const user=await staff()
  if(!user||typeof approve!=='boolean'||!/^[a-f0-9-]{36}$/.test(id))return unavailable
  return resolveChange(id,version,approve,user.id)
}
export async function revisionHistory(id:string){
  if(!await staff()||typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))return []
  const {data}=await sessions().select('parsed_items').eq('tenant_id',quadra).eq('state','ks_history')
    .like('line_user_id','ksh:'+id+':%').order('created_at',{ascending:false}).limit(50)
  return (data??[]).map(r=>{
    const {before,after,result,at}=r.parsed_items
    return {before:before as Item[],after:after as Item[],result:String(result),at:String(at)}
  })
}
