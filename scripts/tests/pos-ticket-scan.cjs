// 既存のレシート・追加バーコードとスキャン先を一緒に検証。DBはメモリ上のスタブのみ。
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
function load(path, deps = {}) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, require: k => deps[k], process: { env: { NODE_ENV: 'production' } } })
  return m.exports
}
const slugLib = load('src/lib/tenant-slug.ts')
const slugDeps = { '@/lib/tenant-slug': slugLib }
const { scannedTicket } = load('src/lib/pos-ticket-scan.ts', slugDeps)
const { buildWaitingPrintJob, commandsToEposBody } = load('src/lib/pos-print.ts', slugDeps)
// 店舗専用のドメイン: 開かれたら店舗として扱う。発行する URL は、開けるのを確認するまで従来のまま
assert.equal(slugLib.resolveTenantSlug('pos.torecalobby.com'), 'yamaguchi-cardshop')
assert.equal(slugLib.resolveTenantSlug('POS.torecalobby.com:443'), 'yamaguchi-cardshop')
assert.equal(slugLib.resolveTenantSlug('yamaguchi-cardshop.kaitorisquare.com'), 'yamaguchi-cardshop')
for (const h of ['torecalobby.com', 'x.pos.torecalobby.com', 'pos.torecalobby.com.example.com', 'constructor', 'kaitorisquare.com', ''])
  assert.equal(slugLib.resolveTenantSlug(h), 'quadra', h)
assert.equal(slugLib.tenantOrigin('yamaguchi-cardshop'), 'https://yamaguchi-cardshop.kaitorisquare.com')
assert.equal(slugLib.tenantOrigin('chiba'), 'https://chiba.kaitorisquare.com')
const id = '144320dc-bde5-4436-a0c4-83973fa77101'
const ticket = {orderId:id, orderNumber:'ST-20261224-003', storeName:'山口', intakeNumber:'003', customerName:'テスト', createdAt:'2026-12-24T01:00:00Z'}
const store=buildWaitingPrintJob(ticket,'store')
const qr=store.find(c=>c.type==='qr').value
const barcode=store.find(c=>c.type==='barcode').value
assert.equal(barcode,'Y20261224003')
assert.ok(commandsToEposBody(store).includes('>{BY20261224003</barcode>'))
assert.equal(buildWaitingPrintJob(ticket,'customer').some(c=>['qr','barcode'].includes(c.type)),false)
assert.equal(scannedTicket(barcode+'\r'),ticket.orderNumber)
assert.equal(scannedTicket('ｙ２０２６１２２４００３'),ticket.orderNumber)
assert.equal(scannedTicket(qr+'\t'),id)
assert.equal(scannedTicket('https://pos.torecalobby.com/pos/buy/'+id),id)
assert.equal(scannedTicket('https://pos.torecalobby.com/pos/buy'),'test')
assert.equal(scannedTicket('https://pos.torecalobby.com.example.com/pos/buy/'+id),null)
assert.equal(scannedTicket(qr.toUpperCase().replace(':','+')),id)
for(const x of ['003','1234567890123',id,qr+'?more',qr+'a',qr.replace('yamaguchi','other'),qr.replace('https','http'),qr.replace('/buy/','/sell/')]) assert.equal(scannedTicket(x),null)
const test=buildWaitingPrintJob({...ticket,orderId:undefined,intakeNumber:'000'},'store')
for(const type of ['qr','barcode']) assert.equal(scannedTicket(test.find(c=>c.type===type).value),'test')
const tenant={slug:'yamaguchi-cardshop',id:'shop'}
const row={tenant_id:'shop',id,channel:'store',order_number:ticket.orderNumber,status:'申込'}
const db={from(name){
  assert.equal(name,'orders')
  let ok=true
  return {select(){return this},eq(k,v){ok=ok&&row[k]===v;return this},maybeSingle(){return {data:ok?row:null}}}
}}
let user={tenant_id:'shop'}
const {checkAppraisalTicket:check}=load('src/actions/pos-ticket-scan.ts',{
  zod:require('zod'),'@/lib/pos-auth':{requirePosUser:async()=>({user,tenant})},'@/lib/supabase/server':{createClient:async()=>db}
})
;(async()=>{
  for(const code of [qr,barcode]) assert.equal((await check(scannedTicket(code))).path,'/pos/buy/'+id+'/appraise')
  for(const x of ['ST-20261223-003','003','test',qr]) assert.ok((await check(x)).error)
  row.status='検品完了'
  for(const code of [qr,barcode]) assert.equal((await check(scannedTicket(code))).path,'/pos/buy/'+id)
  row.status='申込'
  for(const [key,value] of [['tenant_id','other'],['channel','online'],['status','振込済'],['status','キャンセル']]){
    const orig=row[key];row[key]=value
    for(const code of [qr,barcode]) assert.ok((await check(scannedTicket(code))).error)
    row[key]=orig
  }
  user=null
  assert.ok((await check(id)).error)
  console.log('PASS printed QR, Code128, test slip, field validation, same-number different date, tenant, staff, channel, status')
})().catch(e=>{console.error(e);process.exitCode=1})
