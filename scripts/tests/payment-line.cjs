const assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const id=randomUUID(),payment=randomUUID(),uid='U'+'b'.repeat(32)
const env={LINE_CHANNEL_ID:'2000740043'}
let status='振込済',to=uid,fail=false,mode=200,calls=[],replies=[200],now=new Date().toISOString(),method='bank_transfer'
const db={
 from(table){
  const q={select(){return q},eq(){return q},is(){return q},limit(){return q},order(){return q},single:async()=>({data:table==='orders'?
    {order_number:'BB-TEST',status,line_push_user_id:to,bank_paid_amount:1206}:
    {id:payment,created_at:now,method}})}
  return q
 },
 async rpc(name,params){
  assert.equal(name,'record_order_payment')
  if(fail)return {error:{code:'P0001',message:'rejected'}}
  if(params.p_require_full)status='振込済'
  return {data:payment}
 }
}
const fixtures={
 'server-only':{},'next/cache':{revalidatePath(){}},'@/lib/supabase/server':{createClient:async()=>db},
 '@/lib/supabase/admin':{},'@/lib/line':{getChannelAccessToken:async()=>'fixture'},
 '@/lib/security':{requireRole:async()=>({user:{tenant_id:tenant}})},'@/lib/pdf':{},
}
function load(n){
 if(fixtures[n])return fixtures[n]
 if(n==='./estimate')return load('@/lib/square-line/estimate')
 const out={}
 const code=ts.transpileModule(fs.readFileSync('src/'+n.slice(2)+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require','process','fetch',code)(out,load,{env},async(url,opts)=>{
   assert.equal(url,'https://api.line.me/v2/bot/message/push')
   calls.push(opts);mode=replies.shift()
   return new Response('',{status:mode,headers:mode===409?{'x-line-accepted-request-id':'mock'}:{}})
 })
 return fixtures[n]=out
}
const {quadra,chiba}=load('@/lib/square-line/estimate')
let tenant=quadra
const actions=load('@/actions/payments')
const submit=()=>actions.bulkMarkAsPaid([{id,requestId:payment,amount:1206,updatedAt:now}])
;(async()=>{
 status='検品完了';fail=true;assert((await submit()).error);assert.equal(calls.length,0)
 fail=false;assert((await submit()).success);assert.equal(calls.length,1)
 assert.equal(calls[0].headers['X-Line-Retry-Key'],payment)
 const msg=JSON.parse(calls[0].body)
 assert.equal(msg.to,uid);assert.match(msg.messages[0].text,/BB-TEST/);assert.match(msg.messages[0].text,/1,206円/)
 assert((await submit()).error);assert.equal(calls.length,1)
 tenant=chiba;status='検品完了';replies=[503,409];assert(!(await submit()).warning)
 assert.equal(calls.length,3);assert.equal(calls[1].headers['X-Line-Retry-Key'],calls[2].headers['X-Line-Retry-Key'])
 status='検品完了';replies=[400];const refused=await submit();assert(refused.success&&refused.warning)
 status='検品完了';to=null;assert((await submit()).warning)
 const notify=load('@/lib/square-line/payment').notifyBankPayment
 to=uid;for(status of ['検品完了','振込確認済'])await notify(db,tenant,id,payment)
 status='振込済';method='cash';await notify(db,tenant,id,payment)
 method='bank_transfer';await notify(db,tenant,id,randomUUID())
 now='2020-01-01';await notify(db,tenant,id,payment)
 assert.equal(calls.length,4)
 console.log('PASS Tokyo/Chiba payment, failure warnings, retry key, double check, pending, old, voided and cash guards')
})().catch(e=>{console.error(e);process.exitCode=1})
