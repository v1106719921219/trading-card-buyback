'use server'
import {requireRole} from '@/lib/security'
import {available,sessions,since,destination} from '@/lib/square-line/inbox'
import {branches,quadra,reference,rejectionText,type EstimateDecision,type Branch,type Item} from '@/lib/square-line/estimate'
import {approvalText} from '@/lib/square-line/handoff'
import {getChannelAccessToken,getLineProfile} from '@/lib/line'
import {contact} from '@/lib/square-line/intake'
import {registerEstimate} from '@/lib/square-line/register'
import {markDiscord,placeLabel} from '@/lib/square-line/discord'
import {unpackChange,waiting} from '@/lib/square-line/change'
import {lineMessages, type Menu} from '@/lib/square-line/menu'
import {withDetails} from '@/lib/square-line/receipt'

function flags(id:string,raw:string) {
  try{
    const {application}=contact(id,raw)
    return {submitted:!!application,canChiba:!application||application.chibaAllowed}
  }catch{return {submitted:false,canChiba:false}}
}

async function operator(){
  const {user}=await requireRole(['admin','manager','staff'])
  return user?.tenant_id===quadra && await available()?user:null
}
const destinations=Object.keys(branches) as Branch[]
// Resolve names only for the authorized, pending list. Never return or persist the profile or user ID.
async function pendingNames(rows: {id:string;raw_text:string|null}[]){
  const names=new Map<string,string>()
  const refs=new Map<string,string[]>()
  for(const row of rows){
    if(!row.raw_text)continue
    try{
      const uid='state' in row && waiting.includes(String(row.state))?unpackChange(row.id,row.raw_text).push:contact(row.id,row.raw_text).push
      if(/^U[a-f0-9]{32}$/i.test(uid))refs.set(uid,[...(refs.get(uid)??[]),row.id])
    }catch{ /* One unreadable contact must not block the rest of the list. */ }
  }
  if(!refs.size)return names
  const signal=AbortSignal.timeout(3500)
  const token=await getChannelAccessToken(signal).catch(()=>null)
  if(!token)return names
  const queue=refs.entries()
  async function worker(){
    for(const [uid,ids] of queue){
      if(!token||signal.aborted)return
      const profile=await getLineProfile(uid,{token,signal}).catch(()=>null)
      if(typeof profile?.displayName!=='string')continue
      const name=profile.displayName.replace(/[\u202a-\u202e\u2066-\u2069]/g,'').trim()
      if(name)for(const id of ids)names.set(id,name)
    }
  }
  await Promise.all(Array.from({length:Math.min(refs.size,6)},worker))
  return names
}

export async function getEstimates(){
  if(!await operator())return null
  const {data,error}=await sessions().select('id,parsed_items,state,updated_at,raw_text').eq('tenant_id',quadra)
    .like('line_user_id','ks:%').in('state',['ks_pending','ks_sending_reject',...destinations.map(p=>'ks_sending_'+p)])
    .gt('updated_at',since(23)).order('updated_at').limit(100)
  if(error)throw Error('受付一覧を取得できません。')
  const revisions=await sessions().select('id,parsed_items,state,updated_at,raw_text').eq('tenant_id',quadra)
    .like('line_user_id','ks:%').in('state',waiting).order('updated_at').limit(100)
  if(revisions.error)throw Error('変更一覧を取得できません。')
  data.unshift(...revisions.data.filter(r=>r.state!=='ks_holding'||Date.now()-Date.parse(r.updated_at)>=60000))
  const names=await pendingNames(data)
  return data.map(row=>({id:row.id as string,lineName:names.get(row.id)??null,items:row.parsed_items as Item[],time:row.updated_at as string,
    change:waiting.includes(row.state)?(()=>{
      const c=unpackChange(row.id,row.raw_text)
      return {place:c.place,number:c.number,before:c.before,after:c.after,decision:row.state==='ks_holding'?'ks_change':row.state as string}
    })():null,
    ...flags(row.id,row.raw_text),retryReject:row.state==='ks_sending_reject',
    retry:destinations.find(p=>row.state==='ks_sending_'+p)}))
}
export async function decideEstimate(id:string,place:EstimateDecision,version?:string):Promise<{success?:boolean;error?:string;discord?:boolean}>{
  const staff=await operator()
  if(!staff||typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||typeof place!=='string'||(!['close','reject','reject_silent'].includes(place)&&!Object.hasOwn(branches,place)))
    return {error:'権限と申込番号をご確認ください。'}
  const base=()=>sessions().select('state,parsed_items,raw_text,updated_at').eq('tenant_id',quadra).like('line_user_id','ks:%').eq('id',id)
  const {data:row}=await base().gt('updated_at',since(23)).maybeSingle()
  if(version && row?.updated_at!==version)return {error:'申込が変更されました。最新の明細をご確認ください。'}
  const sending='ks_sending_'+place
  if(!row||(row.state!=='ks_pending'&&row.state!==sending))return {error:'処理済みか期限切れです。一覧を更新してください。'}
  const change=(state:string,old:string,clear=false)=>{
    const q=sessions().update({state,updated_at:new Date().toISOString(),
    ...(clear?{raw_text:null}:{})}).eq('tenant_id',quadra).eq('id',id).like('line_user_id','ks:%').eq('state',old)
    if(old==='ks_pending')q.eq('updated_at',row.updated_at)
    return q.select('id').maybeSingle()
  }
  if(place==='close'||place==='reject_silent'){
    const {data}=await change(place==='close'?'ks_closed':'ks_rejected','ks_pending',true)
    if(data&&place==='reject_silent')console.info('LINE査定非承認（通知なし）',reference(id),staff.id)
    if(data)return {success:true,discord:await markDiscord(id,place==='close'?'個別対応':'非承認')}
    return {error:'受付が更新されました。一覧を更新してください。'}
  }
  const {push:user,application}=contact(id,row.raw_text)
  const token=await getChannelAccessToken()
  if(!token)return {error:'公式LINEに接続できません。'}
  if(!/^U[a-f0-9]{32}$/i.test(user))return {error:'LINEでの連絡先を確認してください。'}
  let messages:string[]
  let menu:Menu|undefined
  if(place==='reject'){
    // A rejection never creates a handoff, even if the catalog is now closed.
    messages=[rejectionText(id)]
  }else if(application){
    const retry=row.state===sending
    if(retry && Date.now()-Date.parse(row.updated_at)<30000) return {error:'処理中です。30秒ほど待って一覧を更新してください。'}
    const claim=async()=>{
      const {data}=await sessions().update({state:sending,updated_at:new Date().toISOString()})
        .eq('tenant_id',quadra).like('line_user_id','ks:%').eq('id',id).eq('state',row.state)
        .eq('updated_at',row.updated_at).select('id').maybeSingle()
      return !!data
    }
    try{
      const result=await registerEstimate(id,application,place,row.parsed_items,retry,claim)
      if('error' in result)return result
      messages=result.texts
      menu={stage:'approved',order:result.order,place,editUrl:application.editUrl}
    }catch{return {error:'本人確認または注文登録の確認が必要です。発送案内は保留です。一覧を更新してください。'}}
  }else{
    const items=await destination(place,row.parsed_items)
    if(!items)return {error:branches[place].name+'の受付商品・価格・配送先と一致しません。公式LINEで個別にご確認ください。'}
    const text=approvalText(id,place,items)
    if(!text)return {error:'申込リンクが長すぎます。公式LINEで個別にご案内ください。'}
    messages=withDetails(id,row.parsed_items,text)
  }
  if(row.state==='ks_pending'&&(!application||place==='reject')){
    const {data}=await change(sending,'ks_pending')
    if(!data)return {error:'別の担当者が処理しています。一覧を更新してください。'}
  }
  // The same immutable ticket keeps the same LINE retry key, even after a timeout.
  const response=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',signal:AbortSignal.timeout(7500),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Line-Retry-Key':id},
    body:JSON.stringify({to:user,messages:lineMessages(id,messages,menu)})}).catch(()=>null)
  if(!response?.ok&&!(response?.status===409&&response.headers.get('x-line-accepted-request-id')))
    return {error:place==='reject'?'非承認の通知結果が不明です。LINEのトークをご確認のうえ、非承認通知を再試行してください。':'送信を確認できません。トークを確認し、同じ拠点で再試行してください。'}
  const {data}=await change(place==='reject'?'ks_rejected_notified':(application?'ks_done_':'ks_sent_')+place,sending,true)
  console.info(place==='reject'?'LINE査定非承認（通知あり）':'LINE査定承認',reference(id),place,staff.id)
  if(data)return {success:true,discord:await markDiscord(id,place==='reject'?'非承認':placeLabel[place])}
  return {error:'LINE送信済みです。受付の記録を確認してください。'}
}
