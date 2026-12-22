// Synthetic identities only. No network or live database.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const {randomBytes} = require('node:crypto')
const env = {ORDER_ACCESS_SECRET:randomBytes(32).toString('hex'),LINE_LOGIN_CHANNEL_ID:'2011335597'}
const fixture = { 'server-only':{} }
function load(file, extra={}) {
  const {outputText}=ts.transpileModule(fs.readFileSync('src/'+file+'.ts','utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  })
  const out={}
  new Function('exports','require','process','fetch',outputText)(out,
    n=>extra[n]||fixture[n]||require(n),{env},(...args)=>fakeFetch(...args))
  return out
}
const config=load('lib/square-line/transfer-config')
const estimate=load('lib/square-line/estimate')
const {quadra,chiba,branches}=estimate
const line='U'+'a'.repeat(32),other='U'+'b'.repeat(32)
const name='見本 太郎'
const person={customer_name:name,customer_line_name:'見本',customer_birth_date:'1999-01-01',customer_occupation:'会社員',
  customer_address:'見本町',customer_prefecture:'東京都',customer_not_invoice_issuer:true,invoice_issuer_number:null,
  bank_name:'見本銀行',bank_branch:'見本支店',bank_account_type:'普通',bank_account_number:'1234567',bank_account_holder:'ミホン'}
const proof={id:'proof1',created_at:'2026-04-01',tenant_id:quadra,line_user_id:line,status:'approved',customer_name:'見本太郎'}
const order={...person,id:'one',created_at:'2026-04-02',tenant_id:quadra,channel:'online',line_user_id:line,
  identity_verified_at:'2026-04-03',kyc_request_id:proof.id,kyc_deferred:false,status:'振込済',applicant_type:'individual'}
const orders=[order], proofs=[proof], stored=[]
let writes=0,cutoff=null,peerUp=true
const db={from(table){
  let rows={orders,kyc_requests:proofs,app_settings:stored}[table]
  assert(rows)
  let columns,write
  const exec=()=>{
    if(write){
      assert.equal(table,'app_settings')
      if(write.insert){
        if(stored.some(r=>r.key===write.insert.key))return {error:true}
        rows=[write.insert];stored.push(write.insert)
      }else for(const r of rows)Object.assign(r,write.update)
      writes++
    }
    const data=rows.map(r=>Object.fromEntries(columns.split(',').map(c=>[c,r[c]])))
    return {data,count:data.length}
  }
  const q={
    select(c){columns=c;return q},eq(k,v){rows=rows.filter(r=>r[k]===v);return q},
    in(k,v){rows=rows.filter(r=>v.includes(r[k]));return q},is(){rows=rows.filter(r=>!r.copy);return q},
    order(){return q},limit(){return q},insert(v){write={insert:v};return q},update(v){write={update:v};return q},
    then(ok){return ok(exec())},maybeSingle(){const r=exec();return {...r,data:r.data?.[0]}}
  };return q
}}
fixture['@/lib/constants']=load('lib/constants')
fixture['@/lib/validators/order']=load('lib/validators/order')
fixture['@/lib/signed-payload']=load('lib/signed-payload')
fixture['@/lib/kyc/reverification']=load('lib/kyc/reverification')
fixture['@/lib/supabase/admin']={createAdminClient:()=>db}
fixture['@/lib/kyc/shared-approval']={peerFor:()=>peerUp?{client:db,tenant:chiba,source:'chiba'}:null,getKycReverificationCutoff:async()=>cutoff}
const t=load('lib/square-line/transfer',{'./estimate':estimate,'./transfer-config':config})
let authorized=true,friend=true,profile=line,tenant=quadra
async function fakeFetch(url,o){
  assert(url.startsWith('https://api.line.me/')&&!url.includes('?'))
  if(url.endsWith('/verify')){
    if (o.body.get('client_id')!=='2011335597') assert.equal(o.body.get('client_id'),config.transferChannel)
    return Response.json({aud:authorized?config.transferChannel:'2011335597',sub:line,iss:'https://access.line.me',exp:Math.floor(Date.now()/1000)+120})
  }
  assert.equal(o.headers.Authorization,'Bearer fixture')
  return Response.json(url.endsWith('/profile')?{userId:profile}:{friendFlag:friend})
}
const {requestTransfer}=load('actions/line-transfer',{
 '@/lib/tenant':{getTenant:async()=>({id:tenant,slug:'quadra'})},
 '@/lib/shared-rate-limit':{limitPublicRequest:async()=>true},
 '@/lib/square-line/estimate':estimate,'@/lib/square-line/transfer':t,
 '@/lib/square-line/transfer-config':{...config,transferLiff:config.transferChannel+'-test'}
})
const request=confirmation=>requestTransfer('token','fixture',config.transferConsent,confirmation)
async function test(){
  const {verifyLineIdToken}=load('lib/line-verify')
  assert.equal((await verifyLineIdToken('token',config.transferChannel)).userId,line)
  assert.equal(await verifyLineIdToken('token','2011335597'),null)
  const choose=(a,b=[proof])=>t.chooseSource(a,b,null)
  assert.equal(choose([{...order,status:'キャンセル'}]).state,'register')
  assert.equal(choose([{...order,applicant_type:'corporate'}]).state,'manual')
  assert.equal(choose([{...order,kyc_deferred:true}]).state,'source')
  assert.equal(choose([{...order,kyc_deferred:true,kyc_request_id:'another'}]).state,'manual')
  assert.equal(choose([{...order,identity_verified_at:null}]).state,'manual')
  assert.equal(choose([order,{...order,created_at:'2026-04-04',customer_name:'別人'}]).state,'manual')
  assert.equal(choose([order],[proof,{...proof,customer_name:'別人'}]).state,'manual')
  assert.equal(choose([order,{...order,id:'duplicate'}]).state,'manual')
  assert.equal(choose([order],[]).state,'verify')
  assert.equal((await requestTransfer('token','fixture','')).state,'error')
  tenant=chiba;assert.equal((await request()).state,'error');tenant=quadra
  authorized=false;assert.equal((await request()).state,'login');authorized=true
  profile=other;assert.equal((await request()).state,'login');profile=line
  friend=false;assert.equal((await request()).state,'friend');friend=true
  peerUp=false;assert.equal((await request()).state,'error');peerUp=true
  assert.equal(await t.transferredCustomer(line),undefined)
  const start=await request()
  assert.equal(start.state,'confirm');assert.equal(start.partial,false)
  assert.deepEqual(Object.keys(start).sort(),['confirmation','kycOnly','partial','reviewRequired','state'])
  assert.equal((await request(start.confirmation+'bad')).state,'stale')
  orders[0].bank_account_number='1111111'
  assert.equal((await request(start.confirmation)).state,'stale')
  orders[0].bank_account_number=person.bank_account_number
  assert.equal(writes,0)
  assert.equal((await request(start.confirmation)).state,'done')
  assert.equal((await request(start.confirmation)).state,'done')
  assert.equal(writes,1)
  for(const field of [name,person.bank_account_number,line,order.customer_address])assert(!JSON.stringify(stored).includes(field))
  assert.equal((await t.transferredCustomer(line)).bank_account_number,person.bank_account_number)
  assert.equal(await t.transferredCustomer(other),undefined)
  cutoff='2026-04-10';assert.equal(await t.transferredCustomer(line),null);cutoff=null
  proof.status='rejected';assert.equal(await t.transferredCustomer(line),null);proof.status='approved'
  proof.copy=true;assert.equal((await request()).state,'verify');delete proof.copy
  orders.push({...order,id:'cancel',created_at:'2026-06-01',status:'キャンセル',bank_name:'使用不可'})
  assert.equal((await t.transferredCustomer(line)).bank_name,person.bank_name)
  orders.push({...order,id:'chiba',tenant_id:chiba,office_id:branches.chiba.office,created_at:'2026-05-01',customer_address:'千葉見本',bank_account_number:'bad'})
  assert.equal(await t.transferredCustomer(line),null)
  const next=await request();assert.equal(next.partial,true)
  assert.equal((await request(next.confirmation)).state,'done')
  const updated=await t.transferredCustomer(line)
  assert.equal(updated.customer_address,'千葉見本');assert.equal(updated.bank_name,null);assert.equal(updated.bank_account_number,null)
  assert.equal(writes,2)
  assert.equal(start.kycOnly,false)
  for (const r of orders) r.status='キャンセル'
  orders[1].kyc_request_id='unrelated'
  assert.equal(await t.transferredCustomer(line),null)
  const ky=await request()
  assert.equal(ky.state,'confirm');assert.equal(ky.kycOnly,true)
  assert(!JSON.stringify(ky).includes(proof.customer_name))
  assert.equal(writes,2)
  proofs.push({...proof,id:'another',tenant_id:chiba,customer_name:'別人'})
  assert.equal((await request(ky.confirmation)).state,'manual')
  proofs.pop()
  cutoff='2026-04-10';assert.equal((await request(ky.confirmation)).state,'verify');cutoff=null
  proof.copy=true;assert.equal((await request()).state,'register');delete proof.copy
  proof.status='rejected';assert.equal((await request()).state,'register');proof.status='approved'
  proof.line_user_id=other;assert.equal((await request()).state,'register');proof.line_user_id=line
  assert.equal(writes,2)
  assert.deepEqual(await request(ky.confirmation),{state:'done',partial:true,kycOnly:true,reviewRequired:false})
  assert.equal(writes,3)
  assert.deepEqual(await t.transferredCustomer(line),{customer_name:proof.customer_name})
  cutoff='2026-04-10';assert.equal(await t.transferredCustomer(line),null);cutoff=null
  proof.status='rejected';assert.equal(await t.transferredCustomer(line),null)
  assert.equal(writes,3)
  proof.status='approved'
  orders.splice(1)
  // Earlier name-only consent cannot release address/bank information.
  assert.deepEqual(await t.transferredCustomer(line),{customer_name:proof.customer_name})
  const cancelled=await request()
  assert.equal(cancelled.state,'confirm');assert.equal(cancelled.reviewRequired,true)
  assert.equal(cancelled.kycOnly,false);assert.equal(cancelled.partial,false)
  for(const field of [name,person.bank_account_number,line,order.customer_address])assert(!JSON.stringify(cancelled).includes(field))
  order.bank_account_number='1111111'
  assert.equal((await request(cancelled.confirmation)).state,'stale')
  order.bank_account_number=person.bank_account_number
  assert.equal(writes,3)
  assert.equal((await request(cancelled.confirmation)).state,'done')
  const prefilled=await t.transferredCustomer(line)
  assert.equal(prefilled.reviewRequired,true)
  assert.equal(prefilled.bank_account_number,person.bank_account_number)
  assert.equal(prefilled.customer_address,person.customer_address)
  assert.equal(order.status,'キャンセル')
  for(const [key,value] of [['applicant_type','corporate'],['customer_name','異なる氏名'],['kyc_request_id','other'],['identity_verified_at',null]]){
    const old=order[key];order[key]=value
    assert.equal(await t.transferredCustomer(line),null)
    assert.equal((await request()).kycOnly,true)
    order[key]=old
  }
  orders.push({...order,id:'tie'})
  assert.equal((await request()).kycOnly,true);orders.pop()
  proof.status='rejected';assert.equal(await t.transferredCustomer(line),null);proof.status='approved'
  cutoff='2026-04-10';assert.equal((await request()).state,'verify');cutoff=null
  order.bank_account_number='invalid'
  const partial=await request();assert.equal(partial.partial,true)
  assert.equal((await request(partial.confirmation)).state,'done')
  const invalid=await t.transferredCustomer(line)
  assert.equal(invalid.bank_name,null);assert.equal(invalid.bank_account_number,null)
  assert.equal(invalid.customer_address,person.customer_address)
  assert.equal(writes,5)
  console.log('PASS transfer: identity, friend, consent, cancellation, immutable deferral, ambiguous records, Chiba, stale checks, missing data, receipts, revocation.')
}
test().catch(e=>{console.error(e);process.exitCode=1})
