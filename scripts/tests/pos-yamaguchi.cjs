// Run the actual server actions with in-memory rows. No LINE, printer, or live store access.
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
const cache = new Map()
const sessionStorage = { setItem: cache.set.bind(cache), getItem: cache.get.bind(cache), removeItem: cache.delete.bind(cache) }
function load(path, deps = {}) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, require: k => deps[k], sessionStorage, console, Buffer, process: { env: {} } })
  return m.exports
}
const p = load('src/lib/pos-print.ts', { '@/lib/tenant-slug': load('src/lib/tenant-slug.ts') })
const id = '144320dc-bde5-4436-a0c4-83973fa77101', itemId = '265ccd11-ff8a-45de-a738-f4365047749c'
const ticket = { orderId: id, intakeNumber: '003', customerName: '名前', storeName: '山口', createdAt: '2026-12-24T03:10:00Z' }
const [customer, store] = p.buildEposRequestXml(p.buildWaitingPrintJob(ticket, 'both')).split('<cut type="feed"/>')
assert.ok(!customer.includes(id) && !customer.includes('symbol') && !customer.includes('名前'))
assert.ok(store.includes('qrcode_model_2') && store.includes('https://yamaguchi-cardshop.kaitorisquare.com/pos/buy/' + id))
p.queueReceipt(id, 9000)
assert.equal(p.takeReceipt('other', 9000), false)
assert.equal(p.takeReceipt(id, 9000), true)
assert.equal(p.takeReceipt(id, 9000), false)
p.queueReceipt(id, 9000)
assert.equal(p.takeReceipt(id, 1), false)
assert.equal(p.takeReceipt(id, 9000), false)
const item = { product_name: '商品A & <B>', condition_rank: 'S', unit_price: 4500, quantity: 3 }
const paper = p.buildEposRequestXml(p.buildPaidReceipt({
  items: [item], store: { store_name: '山口', address: '', phone: '', license_number: '', notes: 'ありがとうございました' }, amount: 13000,
  orderNumber: 'ST-20261224-003', intakeNumber: '003', paidAtJst: '2026/12/24 12:10', reprint: true,
}))
for (const s of ['買取明細書', '再発行', '商品A &amp; &lt;B&gt;（S）','3点 × 4,500円 = 13,500円', '調整額 -500円', '13,000円']) assert.ok(paper.includes(s), s)
assert.equal(paper.match(/<cut /g).length, 1)

const tenant = { id: 'shop', name: '山口テスト店', slug: 'yamaguchi-cardshop', line_login_channel_id: 'login', line_liff_id: 'liff', line_channel_id: 'msg' }
const user = { tenant_id: tenant.id, id: 'staff', display_name: '担当者' }
const tables = {}
const db = { from(table) {
  let rows = tables[table].slice(), patch, remove, counted
  function execute() {
    if (patch) for (const r of rows) Object.assign(r, patch)
    if (remove) tables[table] = tables[table].filter(r => !rows.includes(r))
    return { data: rows, count: counted ? rows.length : null }
  }
  return {
    select(fields, opts){ counted = opts?.count; return this },
    eq(k,v){
      if(k==='pos_pricing') rows=rows.filter(r=>JSON.stringify(r[k]??null)===(v??'null'))
      else if (k.includes('.')) {
        const [key,field] = k.split('.')
        rows = rows.map(r => ({...r, [key]:r[key].filter(a=>a[field] === v)}))
        if (key === 'order_payments') rows = rows.filter(r => r[key].length)
      } else rows = rows.filter(r=>r[k]===v)
      return this
    },
    is(k,v){return this.eq(k,v)},
    not(k,op,v){assert.equal(op,'is');rows=rows.filter(r=>r[k]!==v);return this},
    gte(k,v){rows=rows.filter(r=>Date.parse(r[k])>=Date.parse(v));return this},
    in(k,v){rows=rows.filter(r=>v.includes(r[k]));return this},
    update(v){patch=v;return this},delete(){remove=true;return this},
    upsert(parts,opts){
      assert.equal(table,'order_items')
      assert.equal(opts.onConflict,'id')
      for(const part of parts) {
        const original=tables[table].find(row=>row.id===part.id)
        if(original) Object.assign(original,part)
        else tables[table].push(part)
      }
      rows=parts
      return this
    },
    insert(v){
      if(table==='store_agreements'){
        const row={...v,id:itemId,voided_at:null}
        tables[table].push(row)
        rows=[row]
        return this
      }
      if(table==='order_items'){
        const row={...v,id:tables.order_items.length ? itemId : id}
        tables[table].push(row)
        rows=[row]
        return this
      }
      tables[table].push(v)
      return {}
    },
    single(){return {data:execute().data[0]}},maybeSingle(){return this.single()},
    order(){return this},range(a,b){rows=rows.slice(a,b+1);return this},
    limit(n){rows=rows.slice(0,n);return this},
    then(resolve){resolve(execute())},
  }
}}
const deps = {
  'node:crypto':require('node:crypto'),
  zod: require('zod'), 'next/cache':{revalidatePath(){}},
  '@/lib/pos-buyback':load('src/lib/pos-buyback.ts'),
  '@/lib/pos-catalog':{loadCatalogProduct:async()=>({name:'同一カード', price:1000}),catalogTenantId:()=>tenant.id},
  '@/lib/pos-auth':{ requirePosUser:async()=>({tenant,user}) },
  '@/lib/tenant':{ getTenant:async()=>tenant },
  '@/lib/pos-operator':{resolveOperatorName:async()=>user.display_name},
  '@/lib/supabase/server':{createClient:async()=>db},'@/lib/supabase/admin':{createAdminClient:()=>db},
  '@/lib/store-mode':{isStoreMode:()=>true},
  '@/lib/line-store':{verifyLiffIdToken:async(token,channel)=>token==='good' && channel==='login'?{userId:'owner'}:null,
    pushStoreMessage(){throw Error('unexpected LINE notification')}},
}
deps['@/lib/pos-handoff']=load('src/lib/pos-handoff.ts',deps)
const buy = load('src/actions/pos-buyback.ts',deps)
{
  const {planRankChange} = deps['@/lib/pos-buyback']
  const ranks = [{code:'A',rate:1},{code:'B',rate:.8},{code:'C',rate:.65},{code:'D',rate:.4}]
  const item = {condition_rank:'B',list_price:1000,unit_price:800}
  const plan = (code,patch={}) => planRankChange({...item,...patch},ranks.find(r=>r.code===code),ranks)
  assert.equal(plan('B').action,'unchanged')
  assert.equal(plan('B',{unit_price:750,deduction_reason:'角'}).action,'unchanged')
  assert.equal(plan('B',{list_price:null,unit_price:0}).action,'unchanged')
  for (const rank of ranks) {
    const initial=plan(rank.code,{condition_rank:null,unit_price:1000})
    assert.equal(initial.action,'save')
    assert.equal(initial.price,1000*rank.rate)
  }
  assert.equal(plan('C').price,650)
  assert.equal(plan('A',{list_price:null,unit_price:350}).price,350)
  assert.equal(plan('A',{condition_rank:null,list_price:null,unit_price:0}).action,'error')
  assert.equal(plan('D',{unit_price:850}).price,450)
  const adjusted={base:1200,mode:'percent',adjustment:-10}
  const calc=deps['@/lib/pos-buyback'].calculatePricing
  assert.equal(calc(adjusted,.8).price,864)
  assert.equal(calc({...adjusted,adjustment:10},.8).price,1056)
  assert.equal(calc({...adjusted,mode:'yen',adjustment:-100},.8).price,860)
  assert.equal(calc({...adjusted,mode:'yen',adjustment:100},.8).price,1060)
  assert.equal(calc({...adjusted,base:999},.8).price,719)
  assert.equal(calc({...adjusted,adjustment:-110},.8).valid,false)
  assert.equal(calc({...adjusted,mode:'yen',adjustment:-961},.8).valid,false)
  assert.equal(plan('C',{pos_pricing:adjusted,unit_price:864}).price,702)
  console.log('PASS no-op repeated grade, automatic rates, individual price and required reason')
}
const line = load('src/actions/pos-line-checkin.ts',deps)
async function pricingTest(){
  tables.orders=[{id,tenant_id:tenant.id,status:'申込',channel:'store'}]
  tables.order_items=[]
  tables.condition_ranks=['A','B'].map((code,i)=>({tenant_id:tenant.id,code,rate:i?0.8:1}))
  const input={product_id:id,product_name:'カード',quantity:3,list_price:900,intake_price:1200,unit_price:900,
    condition_rank:null,price_band_id:null,deduction_reason:null}
  assert.ok((await buy.addAppraisalItem(id,{...input,intake_price:650})).error)
  assert.ok((await buy.addAppraisalItem(id,input)).itemId)
  const row=tables.order_items[0]
  assert.equal(row.list_price,1000)
  assert.equal(row.unit_price,1200)
  const edit=(unit_price,condition_rank,pricing,deduction_reason=null,from=row.pos_pricing)=>buy.updateAppraisalItem(id,id,{
    quantity:3,unit_price,condition_rank,pricing,deduction_reason,
    expected:{quantity:3,condition_rank:row.condition_rank,unit_price:row.unit_price,pricing:from,reason:row.deduction_reason}
  })
  const base={base:1100,mode:'yen',adjustment:0}
  assert.ok(!(await edit(1100,null,base)).error)
  assert.ok((await edit(890,'B',base)).error)
  assert.ok(!(await edit(880,'B',base)).error)
  const discount={...base,mode:'percent',adjustment:-10}
  assert.ok((await edit(792,'B',discount)).error)
  assert.ok(!(await edit(792,'B',discount,'対象外特典')).error)
  assert.ok((await edit(990,'A',discount,'対象外特典',base)).error)
  assert.ok(!(await edit(990,'A',discount,'対象外特典')).error)
  assert.ok(!(await edit(1200,'A',{...base,adjustment:100})).error)
  assert.equal(row.list_price,1000)
  assert.equal(row.pos_pricing.base,1100)
  assert.equal(row.unit_price,1200)
  assert.equal((await buy.confirmAppraisal(id)).total,3600)
  console.log('PASS intake override, rank, percent, fixed yen, stale edit, invalid price, final total')
}
async function grading(){
  tables.orders=[{id,tenant_id:tenant.id,status:'申込',channel:'store'}]
  tables.order_items=[]
  tables.condition_ranks=['A','B'].map((code,i)=>({tenant_id:tenant.id,code,rate:i?0.8:1}))
  for(const quantity of [2,1]){
    const added=await buy.addAppraisalItem(id, {
      product_id:id,product_name:'同一カード',list_price:900,unit_price:900,
      quantity,condition_rank:null,price_band_id:null,deduction_reason:null,
    })
    assert.ok(added.itemId)
  }
  const [first,second]=tables.order_items
  assert.equal(first.quantity,2)
  assert.equal(second.quantity,1)
  assert.equal(first.unit_price,1000)
  assert.equal(first.condition_rank,null)
  assert.ok((await buy.confirmAppraisal(id)).error)
  const grade={condition_rank:'B',quantity:1,unit_price:800,deduction_reason:null,
    expected:{quantity:1,unit_price:1000,condition_rank:null}}
  assert.ok((await buy.updateAppraisalItem(id,itemId,{...grade,unit_price:799})).error)
  assert.ok(!(await buy.updateAppraisalItem(id,itemId,grade)).error)
  assert.equal(second.unit_price,800)
  const {appraisalReference, sumAppraisal} = deps['@/lib/pos-buyback']
  const ref = row => appraisalReference(row, tables.condition_ranks)
  assert.equal(ref(first),null)
  assert.equal(ref(second),800)
  assert.equal(ref({...second, list_price:null}),null)
  assert.equal(ref({...second, price_band_id:'band', list_price:50}),50)
  const adjust = (unit_price,deduction_reason=null) => buy.updateAppraisalItem(id,itemId,{
    ...grade,unit_price,deduction_reason,expected:{quantity:1,unit_price:second.unit_price,condition_rank:'B'},
  })
  assert.ok(!(await adjust(850)).error)
  assert.equal(second.unit_price-ref(second),50)
  assert.equal(sumAppraisal([first,second]).total,2850)
  assert.ok((await adjust(700)).error)
  assert.equal(second.unit_price,850)
  assert.ok(!(await adjust(700,'角に凹み')).error)
  assert.equal(second.unit_price-ref(second),-100)
  assert.equal(second.deduction_reason,'角に凹み')
  assert.ok(!(await adjust(ref(second))).error)
  assert.equal(second.unit_price,800)
  assert.equal(second.list_price,1000)
  assert.equal(second.deduction_reason,null)
  console.log('PASS rank reference, higher/lower price, reason, total and undo')
  assert.equal(second.condition_rank,'B')
  assert.equal(first.condition_rank,null)
  assert.ok((await buy.updateAppraisalItem(id,itemId,{...grade,condition_rank:'A',unit_price:1000})).error)
  assert.equal(second.condition_rank,'B')
  assert.ok((await buy.confirmAppraisal(id)).error)
  assert.equal(tables.orders[0].status,'申込')
  assert.ok(!(await buy.updateAppraisalItem(id,id,{condition_rank:'A',quantity:2,unit_price:1000,deduction_reason:null})).error)
  tables.order_items.push({id:'bulk',tenant_id:tenant.id,order_id:id,quantity:10,unit_price:50,price_band_id:'band',condition_rank:null})
  assert.equal((await buy.confirmAppraisal(id)).total,3300)
  assert.equal(tables.orders[0].status,'検品完了')
  assert.equal(first.inspected_quantity,2)
  assert.equal(second.inspected_quantity,1)
  assert.ok((await buy.updateAppraisalItem(id,itemId,grade)).error)
  console.log('PASS product quantities, independent grades, stale edit, missing grade, price band, final total')

  const order={id,tenant_id:tenant.id,status:'申込',channel:'store'}
  tables.orders=[{...order}]
  tables.order_items=tables.order_items.filter(i=>i.price_band_id)
  assert.equal((await buy.confirmAppraisal(id)).total,500)

  tables.orders=[{...order}]
  tables.order_items=[]
  assert.ok((await buy.addAppraisalItem(id,{
    product_id:null, product_name:'自由入力カード', list_price:null, unit_price:0,
    quantity:4, condition_rank:null, price_band_id:null, deduction_reason:null,
  })).itemId)
  assert.ok((await buy.confirmAppraisal(id)).error)
  assert.ok(!(await buy.updateAppraisalItem(id,id,{condition_rank:'B',quantity:4,unit_price:120,deduction_reason:null})).error)
  assert.equal((await buy.confirmAppraisal(id)).total,480)
  console.log('PASS price bands only and free-text product with deferred unit price')
}

async function ticketChecks(){
  assert.equal(p.defaultTicketDevice('Mozilla Macintosh','MacIntel',0),false)
  assert.equal(p.defaultTicketDevice('Mozilla Macintosh','MacIntel',5),true)
  assert.equal(p.defaultTicketDevice('Mozilla iPad','iPad',5),true)
  assert.equal(p.defaultTicketDevice('Mozilla Android','Linux',5),false)
  assert.doesNotMatch(p.buildEposRequestXml([]),/<(feed|cut|symbol)\b/)
  const used = new Set()
  const api=load('src/actions/pos-waiting-ticket.ts',{...deps,
    '@/lib/shared-rate-limit':{consumeLimit:async key=>{if(used.has(key))return false;used.add(key);return true}}})
  tenant.printer_address='192.168.11.25'
  tables.orders=[{id,tenant_id:tenant.id,status:'申込',channel:'store',line_push_user_id:'owner',
    ticket_printed_at:null,order_number:'ST-20261224-003',customer_name:'テスト',created_at:new Date().toISOString()}]
  assert.equal((await api.pendingWaitingTickets()).ids.length,1)
  assert.ok((await api.reserveWaitingTicket(id,false)).error)
  assert.ok((await api.reserveWaitingTicket(id,false,'other')).error)
  assert.equal(used.size,0)
  const both=await Promise.all([1,2].map(()=>api.reserveWaitingTicket(id,false,tenant.printer_address)))
  assert.equal(both.filter(r=>r.ticket).length,1)
  assert.equal(both.find(r=>r.ticket).ticket.intakeNumber,'003')
  assert.equal(used.size,2)
  assert.ok((await api.reserveWaitingTicket(id,true)).error)
  tables.orders[0].ticket_printed_at=new Date().toISOString()
  assert.equal((await api.pendingWaitingTickets()).ids.length,0)
  assert.ok((await api.reserveWaitingTicket(id,false,tenant.printer_address)).skip)
  console.log('PASS iPad, no paper probe, old tab, changed address, concurrent reservation, printed ticket')
}
async function testZeroWait(){
  const actions = load('src/actions/pos-zero-appraisal.ts',deps)
  const calls=[]
  const flow=load('src/actions/pos-buyback.ts',{...deps,'@/lib/line-store':{async pushStoreMessage(t,u,text){
    calls.push(text)
    return {success:calls.length===1}
  }}})
  const scan=load('src/actions/pos-ticket-scan.ts',deps)
  const line={...item,condition_rank:'買取不可',unit_price:0,tenant_id:tenant.id,order_id:id,id:itemId,inspected_quantity:3}
  const order={id,tenant_id:tenant.id,channel:'store',line_push_user_id:'test',customer_name:'テスト',order_number:'ST-20261224-003',
    status:'申込',updated_at:'v1',order_items:[line],paid_amount:0}
  tables.orders=[order]
  tables.order_items=[line]
  tenant.printer_address='mock.local'
  tenant.invoice_registration_number='T1234567890123'
  const print=()=>actions.zeroAppraisalReceipt(id,'v1')
  assert.ok((await print()).error)
  const saved=await flow.confirmAppraisal(id)
  assert.equal(saved.printRevision,'v1')
  assert.equal(saved.total,0)
  assert.equal(saved.notified,true)
  assert.equal(order.status,'検品完了')
  assert.equal((await scan.checkAppraisalTicket(order.order_number)).path,'/pos/buy/'+id)
  const resumed = await flow.confirmAppraisal(id)
  assert.equal(resumed.total,0)
  assert.equal(resumed.printRevision,undefined)
  assert.equal(calls.length,1)
  assert.match(calls[0],/査定が完了しました\n買取お待ち番号【003】/)
  assert.match(calls[0],/番号札.*買取カウンター/)
  assert.ok(!calls[0].includes('テスト'))
  assert.ok(!calls[0].includes('円'))
  const before=JSON.stringify(tables)
  const job=await print()
  assert.equal(job.address,tenant.printer_address)
  const xml=p.buildEposRequestXml(p.buildPaidReceipt(job.receipt))
  for (const label of ['買取査定明細書','0円','3点','買取不可','お支払いはありません','テスト 様','T1234567890123']) assert.ok(xml.includes(label),label)
  assert.ok(!/受領|現金|振込|署名済|買取成立/.test(xml))
  assert.equal(xml.match(/<cut /g).length,1)
  assert.equal(JSON.stringify(tables),before)
  assert.ok((await actions.zeroAppraisalReceipt(id,'stale')).error)
  for(const [key,value] of [['status','振込済'],['tenant_id','other'],['channel','web'],['paid_amount',1],['inspected_total_amount',1],['order_items',[]],['order_items',[item]]]){
    const old=order[key];order[key]=value
    assert.ok((await print()).error)
    order[key]=old
  }
  order.status='キャンセル'
  assert.ok((await print()).error)
  order.notes='持ち帰り（査定のみで終了）'
  assert.ok((await print()).receipt.reprint)
  order.status='申込'
  assert.equal((await flow.confirmAppraisal(id)).notified,false)
  assert.equal(order.status,'検品完了')
  delete tenant.printer_address
  delete tenant.invoice_registration_number
  console.log('PASS zero appraisal, no payment or writes, reprint, waiting, resume, single LINE, failed LINE')
}
async function testPaperAndIntake() {
  const receipts = load('src/actions/pos-zero-appraisal.ts',deps)
  const base = {tenant_id:tenant.id,order_id:id}
  const row = {...base,id:itemId,product_name:'テストカード',quantity:3,inspected_quantity:3,unit_price:500,condition_rank:'A',created_at:'2026-12-24'}
  const order = {id,tenant_id:tenant.id,channel:'store',order_number:'ST-20261224-005',payment_method:null,
    status:'申込',updated_at:'r1',order_items:[row],paid_amount:0}
  tables.orders=[order]
  tables.order_items=[row]
  tenant.printer_address='mock.local'
  const first = await buy.confirmAppraisal(id)
  assert.equal(first.printRevision,'r1')
  const quote = await receipts.appraisalReceipt(id, first.printRevision)
  assert.equal(quote.receipt.amount,1500)
  assert.ok((await receipts.zeroAppraisalReceipt(id,'r1')).error)
  const paper = p.buildEposRequestXml(p.buildPaidReceipt(quote.receipt))
  for (const text of ['テストカード','3点 × 500円','1,500円','査定合計','取引は未成立']) assert.ok(paper.includes(text), text)
  assert.equal(paper.match(/<cut /g).length,1)
  assert.ok(!paper.includes('現金お支払い'))
  assert.equal((await buy.confirmAppraisal(id)).printRevision,undefined)
  assert.ok((await receipts.appraisalReceipt(id,'stale')).error)
  row.unit_price=0
  assert.ok((await receipts.appraisalReceipt(id,'r1')).error)
  order.updated_at='r2'
  order.inspected_total_amount=0
  const identity = {...base,id:'identity',revoked_at:null,method:'id_document',document_type:'drivers_license',
    name:'テスト',address:'山口',occupation:'会社員',birth_date:'1991-01-01',age_at_check:35}
  const display = load('src/lib/pos-display.ts',{'./pos-buyback':deps['@/lib/pos-buyback']})
  const checkout = load('src/actions/pos-checkout.ts',{...deps,
    '@/lib/pos-display':display,'@/lib/payment-display':{jstToday:()=> '2026-12-24'},
    'node:crypto':require('node:crypto'),'@/lib/pos-pdf':{generateAgreementPdf:async()=>Buffer.from('test')}
  })
  tables.store_identity_checks=[]
  tables.store_agreements=[]
  tables.kobutsu_ledger=[]
  tables.order_payments=[]
  tables.security_audit_events=[]
  const rev = display.signedRevision(order,identity,[row])
  const finish = () => checkout.completeZeroIntake(id,'r2',itemId)
  assert.ok((await finish()).error)
  tables.store_identity_checks=[identity]
  assert.ok((await finish()).error)
  const png = 'data:image/png;base64,'+'A'.repeat(540)
  assert.ok((await checkout.signAgreement(id,png,'cash',rev)).error)
  assert.ok((await checkout.signAgreement(id,png,'no_payment','stale')).error)
  db.storage={from(bucket){assert.equal(bucket,'store-documents');return {upload:async()=>({error:null})}}}
  const moves=[]
  db.rpc=async(name,args)=>{assert.equal(name,'store_intake_paid_orders');assert.equal(args.p_tenant,tenant.id);moves.push(name);return {data:1}}
  const result = await checkout.signAgreement(id,png,'no_payment',rev)
  assert.equal(result.agreementId,itemId)
  const signed=tables.store_agreements[0]
  const snap=signed.content_snapshot
  assert.equal(snap.total,0)
  assert.equal(snap.payment_method,'no_payment')
  assert.match(snap.pledges.join(''),/無償/)
  assert.doesNotMatch(snap.pledges.join(''),/現金を?で?受領/)
  assert.ok((await checkout.recordStoreCashPayment(id,'r2',itemId)).error)
  assert.ok((await checkout.completeZeroIntake(id,'r1',itemId)).error)
  row.quantity=2
  assert.ok((await finish()).error)
  row.quantity=3
  row.unit_price=100
  assert.ok((await finish()).error)
  row.unit_price=0
  assert.equal(order.status,'検品完了')
  assert.equal(moves.length,0)
  const done=await finish()
  assert.equal(done.error,undefined)
  assert.equal(done.amount,0)
  assert.equal(order.status,'振込済')
  assert.equal(order.payment_method,null)
  assert.equal(order.paid_amount,0)
  assert.ok((await finish()).error)
  assert.equal(moves.length,1)
  assert.equal(tables.kobutsu_ledger[0].total_amount,0)
  assert.equal(tables.order_payments.length,0)
  assert.equal(tables.security_audit_events[0].action,'store_zero_intake')
  p.queueReceipt(id,0)
  assert.equal(p.takeReceipt(id,0),true)
  assert.equal(p.takeReceipt(id,0),false)
  delete db.rpc; delete db.storage; delete tenant.printer_address
  console.log('PASS: single quote on confirmation, reprint guards, signed zero intake, duplicate/stale rejection, stock call without payment')
}

async function batchReturns(){
  const other='2dd437ba-a2b2-4135-b473-96965dfbe760'
  const order={tenant_id:tenant.id,id,channel:'store',status:'検品完了',updated_at:'v1',paid_amount:0,high_value_approval_status:null,
    inspected_total_amount:15500,line_push_user_id:'no-second-message',notes:''}
  const a={...item,tenant_id:tenant.id,order_id:id,id:itemId,condition_rank:'A',inspected_quantity:3}
  const b={...a,id:other,product_name:'B',unit_price:1000,quantity:2,condition_rank:'B',inspected_quantity:2}
  const z={...b,id,product_name:'0円引取',quantity:1,unit_price:0,inspected_quantity:1}
  const setup=()=>Object.assign(tables,{orders:[{...order}],order_items:[{...a},{...b},{...z}],store_agreements:[],order_payments:[],store_identity_checks:[],security_audit_events:[],store_products:[]})
  setup()
  const line=(row,n)=>({itemId:row.id,unitPrice:row.unit_price,rank:row.condition_rank,quantity:n,original:row.quantity})
  const lines=[line(a,2),line(b,2)]
  const run=patch=>buy.returnAppraisalItems({stage:'present',orderId:id,updatedAt:'v1',total:15500,count:6,lines,finish:false,...patch})
  for(const patch of [{lines:[]},{lines:[lines[0],lines[0]]},{lines:[lines[0],line(b,3)]},
    {lines:[lines[0],{...lines[1],rank:'A'}]},{count:5},{updatedAt:'old'},{stage:'grading'},{finish:true},
    {lines:[line(a,3),line(b,2),line(z,1)]}]) assert.ok((await run(patch)).error)
  for(const table of ['store_agreements','order_payments','store_identity_checks']){
    tables[table].push({tenant_id:tenant.id,order_id:id,voided_at:null,revoked_at:null})
    assert.ok((await run()).error)
    tables[table].pop()
  }
  assert.deepEqual(tables.order_items,[a,b,z])
  assert.equal(tables.security_audit_events.length,0)
  const done=await run()
  assert.equal(done.total,4500)
  assert.equal(done.printRevision,'v1')
  assert.equal(done.notified,undefined)
  assert.deepEqual(tables.order_items,[{...a,quantity:1,inspected_quantity:1},z])
  assert.equal(tables.orders[0].inspected_total_amount,4500)
  assert.equal(tables.security_audit_events.length,2)
  assert.ok((await run()).error)
  setup()
  assert.equal((await run({lines:[line(a,3),line(b,2)]})).total,0)
  assert.deepEqual(tables.order_items,[z])
  assert.equal(tables.orders[0].status,'検品完了')
  setup()
  tables.orders[0].status='申込'
  tables.order_items[0].condition_rank=null
  const pending=[{...lines[0],rank:null},line(b,1)]
  const partial=await run({stage:'grading',lines:pending})
  assert.equal(partial.total,5500)
  assert.equal(partial.printRevision,undefined)
  assert.deepEqual(tables.order_items.map(r=>r.quantity),[1,1,1])
  assert.equal(tables.orders[0].status,'申込')
  assert.ok((await buy.confirmAppraisal(id)).error)
  const all={stage:'grading',lines:tables.order_items.map(r=>line(r,1)),count:3,total:5500}
  assert.ok((await run(all)).error)
  assert.equal((await run({...all,finish:true})).total,0)
  assert.equal(tables.orders[0].status,'キャンセル')
  assert.equal(tables.order_payments.length,0)
  console.log('PASS multi-row returns: partial, full, zero intake, stale and duplicate guards, single revision without LINE')
}

async function gradingReturns(){
  const order={tenant_id:tenant.id, id, channel:'store', status:'申込', updated_at:'v1', paid_amount:0, high_value_approval_status:null, notes:'受付メモ'}
  const target={...item, tenant_id:tenant.id, order_id:id, id:itemId, condition_rank:null, inspected_quantity:null}
  const zero={...target, id, product_name:'0円引取', quantity:1, unit_price:0, condition_rank:'D'}
  Object.assign(tables,{orders:[order],order_items:[target,zero],store_agreements:[],order_payments:[],store_identity_checks:[],security_audit_events:[],store_products:[]})
  const v={orderId:id,itemId,updatedAt:'v1',quantity:1,original:3,unitPrice:4500,total:13500,rank:null,finish:false}
  const run=patch=>buy.returnGradingItem({...v,...patch})
  for (const patch of [{updatedAt:'old'},{itemId:id},{total:0},{unitPrice:0},{rank:'A'},{quantity:0},{quantity:4},{quantity:1.5},{original:2},{finish:true}]) {
    assert.ok((await run(patch)).error)
  }
  for (const table of ['store_agreements','order_payments','store_identity_checks']) {
    tables[table].push({tenant_id:tenant.id,order_id:id,voided_at:null,revoked_at:null})
    assert.ok((await run()).error)
    tables[table].pop()
  }
  for (const patch of [{channel:'online'},{status:'検品完了'},{status:'振込済'},{paid_amount:10},{high_value_approval_status:'pending'}]) {
    tables.orders=[{...order,...patch}]
    assert.ok((await run()).error)
  }
  tables.orders=[order]
  tenant.slug='different'
  assert.ok((await run()).error)
  tenant.slug='yamaguchi-cardshop'
  target.price_band_id=id
  assert.ok((await run()).error)
  target.price_band_id=null
  assert.equal(tables.security_audit_events.length,0)
  assert.equal(target.quantity,3)
  const partial=await run()
  assert.equal(partial.total,9000)
  assert.equal(partial.printRevision,undefined)
  assert.equal(order.status,'申込')
  assert.equal(target.quantity,2)
  assert.equal(target.condition_rank,null)
  assert.ok((await run()).error)
  assert.equal(tables.security_audit_events[0].action,'store_grading_return')
  assert.equal(tables.security_audit_events[0].details.returned,1)
  assert.ok((await buy.confirmAppraisal(id)).error)
  target.condition_rank='A'
  assert.equal((await run({rank:'A',quantity:2,original:2,total:9000})).total,0)
  assert.deepEqual(tables.order_items,[zero])
  assert.equal(order.status,'申込')
  assert.equal(tables.security_audit_events.length,2)
  const last={itemId:id,original:1,rank:'D',unitPrice:0,total:0}
  assert.ok((await run(last)).error)
  assert.equal((await run({...last,finish:true})).total,0)
  assert.equal(order.status,'キャンセル')
  assert.match(order.notes,/受付メモ[\s\S]*全品返却/)
  assert.ok((await run({...last,finish:true})).error)
  assert.equal(tables.order_payments.length,0)
  console.log('PASS: ungraded partial return, guarded retries, whole row, zero intake distinction, all-return close')
}

async function handoffTest() {
  const row = {id:itemId,order_id:id,tenant_id:tenant.id,product_name:'カード',quantity:4,unit_price:1000,list_price:1200,
    pos_pricing:{base:1000,mode:'yen',adjustment:0},deduction_reason:'受付調整',condition_rank:null,price_band_id:null,
    created_at:'2026-12-26T00:00:00Z',catalog_product_id:id}
  const order={id,tenant_id:tenant.id,line_push_user_id:'member',channel:'store',order_items:[row],paid_amount:0,
    status:'申込',updated_at:'r1',high_value_approval_status:null,created_at:new Date().toISOString()}
  Object.assign(tables,{orders:[order],order_items:order.order_items,security_audit_events:[],store_agreements:[]})
  const list=async()=>(await buy.listOpenIntakes()).intakes[0]
  const submit=quantity=>buy.handOffAppraisal(id,[{id:itemId,quantity}])
  assert.equal((await list()).appraisalWaiting,false)
  assert.ok((await submit(3)).error)
  tenant.slug='another'
  assert.ok((await submit(4)).error)
  tenant.slug='yamaguchi-cardshop'
  assert.ok(!(await submit(4)).error)
  assert.equal(order.status,'申込')
  assert.equal(tables.security_audit_events[0].actor_id,'staff')
  assert.equal((await list()).appraisalWaiting,true)
  const split={orderId:id,updatedAt:'r1',original:4,itemId,rank:null,unitPrice:1000}
  for(const bad of [{quantity:0},{quantity:4},{quantity:2,updatedAt:'stale'},{quantity:2,unitPrice:999},{quantity:'each',original:51}])
    assert.ok((await buy.splitGradingItem({...split,...bad})).error)
  assert.ok(!(await buy.splitGradingItem({...split,quantity:1})).error)
  assert.ok((await buy.splitGradingItem({...split,quantity:1})).error)
  const [first,rest]=tables.order_items
  assert.equal(first.quantity,1)
  assert.equal(rest.quantity,3)
  assert.equal((await list()).appraisalWaiting,false)
  assert.ok(!(await buy.splitGradingItem({...split,itemId:rest.id,original:3,quantity:'each'})).error)
  assert.equal(new Set(tables.order_items.map(r=>r.id)).size,4)
  assert.ok(tables.order_items.every(r=>r.quantity===1 && r.pos_pricing.base===1000 && r.unit_price===1000 && r.catalog_product_id===id && r.deduction_reason==='受付調整'))
  tables.condition_ranks=[{tenant_id:tenant.id,code:'B',rate:0.8}]
  assert.ok(!(await buy.updateAppraisalItem(id,first.id,{condition_rank:'B',quantity:1,unit_price:800,deduction_reason:'受付調整',
    pricing:first.pos_pricing,expected:{quantity:1,unit_price:1000,condition_rank:null,pricing:first.pos_pricing,reason:'受付調整'}})).error)
  assert.equal((await list()).gradingStarted,true)
  assert.equal(rest.condition_rank,null)
  assert.equal(deps['@/lib/pos-buyback'].sumAppraisal(tables.order_items).total,3800)
  assert.ok((await buy.confirmAppraisal(id)).error)
  order.status='検品完了'
  assert.ok((await submit(4)).error)
  console.log('PASS manual handoff, tenant and quantity checks, 1+3 then individual split, independent price and rank')
}

async function minorTest() {
  const sharp=require('sharp')
  const checkout=load('src/actions/pos-checkout.ts',{...deps,sharp:{default:sharp},
    '@/lib/pos-pdf':{generateAgreementPdf:async(s,b,t,g)=>{assert.ok(g);assert.ok(s.guardian);return Buffer.from('signed')}}})
  const order={id,order_number:'ST-20261226-001',tenant_id:tenant.id,channel:'store',status:'検品完了',inspected_total_amount:13500,order_items:[{...item,created_at:'now'}],store_customer_id:itemId}
  Object.assign(tables,{orders:[order],store_identity_checks:[],store_agreements:[],store_customers:[],security_audit_events:[]})
  const year=new Date(Date.now()+9*3600000).getUTCFullYear()
  const form={name:'氏名',birth_date:(year-16)+'-01-01',occupation:'学生',address:'山口',method:'id_document',visually_confirmed:true,
    document_type:'drivers_license',front_image:null,handwritten_image:null}
  const save=patch=>checkout.saveIdentityCheck(id,{...form,...patch})
  assert.equal((await save({})).minor,true)
  const png=async stroke=>'data:image/png;base64,'+(await sharp(Buffer.from('<svg width="870" height="320"><path d="M20 20L120 100L210 60" fill="none" stroke-width="5" stroke="'+stroke+'"/></svg>')).png().toBuffer()).toString('base64')
  const signature=await png('black')
  const consent={guardian_name:'保護者',guardian_relation:'mother',guardian_signature:signature}
  assert.match((await save(consent)).error,/店頭署名/)
  assert.ok((await save({...consent,guardian_witnessed:true,guardian_signature:await png('white')})).error)
  assert.equal(tables.store_identity_checks.length,0)
  const previous=db.storage
  let download=false
  db.storage={from(){return {upload:async()=>({}),remove:async()=>({}),download:async()=>download?{data:new Blob([Buffer.from(signature.split(',')[1],'base64')])}:{error:'offline'}}}}
  const input=await save({...consent,guardian_witnessed:true})
  assert.equal(input.age,16,input.error)
  const identity=tables.store_identity_checks[0]
  identity.id='check-1'
  identity.revoked_at=null
  const path=identity.guardian_signature_path
  identity.guardian_signature_path=null
  assert.ok((await checkout.signAgreement(id,signature)).error)
  assert.ok((await checkout.recordStoreCashPayment(id,'v1',itemId)).error)
  identity.guardian_signature_path=path
  assert.ok((await checkout.signAgreement(id,signature)).error)
  assert.equal(tables.store_agreements.length,0)
  download=true
  assert.equal((await checkout.signAgreement(id,signature)).agreementId,itemId)
  assert.equal(tables.store_agreements[0].content_snapshot.guardian_identity_id,identity.id)
  identity.id='check-2'
  assert.match((await checkout.recordStoreCashPayment(id,'v1',itemId)).error,/同意書/)
  db.storage=previous
  console.log('PASS under-18 guard, blank signature, witness, missing PDF, guardian consent and identity-change guard')
}

async function run(){
  await handoffTest()
  await minorTest()
  await testPaperAndIntake()
  await testZeroWait()
  await ticketChecks()
  await pricingTest()
  await grading()
  await gradingReturns()
  await batchReturns()
  const base = { tenant_id:tenant.id, channel:'store', line_user_id:'owner', line_push_user_id:'notify', created_at:new Date().toISOString() }
  tables.orders = [{...base, id, status:'検品完了', updated_at:'v1', inspected_total_amount:13500, paid_amount:0, high_value_approval_status:null}]
  tables.order_items = [{ ...item, tenant_id:tenant.id, order_id:id, id:itemId, inspected_quantity:3 }]
  tables.order_payments = []
  tables.store_agreements = []
  tables.store_identity_checks = []
  tables.security_audit_events = []
  const v = { orderId:id, itemId, original:3, quantity:1, total:13500, unitPrice:4500, updatedAt:'v1' }
  for (const patch of [{quantity:3},{quantity:4},{quantity:0},{quantity:0.5},{original:2},{total:5},{updatedAt:'stale'},{itemId:id}]) {
    assert.ok((await buy.cancelPresentedItem({...v,...patch})).error)
  }
  for (const table of ['store_agreements','order_payments','store_identity_checks']) {
    tables[table].push({tenant_id:tenant.id,order_id:id,voided_at:null,revoked_at:null})
    assert.ok((await buy.cancelPresentedItem(v)).error)
    tables[table].pop()
  }
  assert.equal(tables.order_items[0].quantity,3)
  assert.equal((await buy.cancelPresentedItem(v)).total,9000)
  assert.equal(tables.order_items[0].inspected_quantity,2)
  assert.equal(tables.orders[0].status,'検品完了')
  assert.equal(tables.orders[0].inspected_total_amount,9000)
  assert.equal(tables.security_audit_events.length,1)
  assert.ok((await buy.cancelPresentedItem(v)).error)
  tables.order_items.push({...tables.order_items[0], id, quantity:1, inspected_quantity:1})
  tables.orders[0].inspected_total_amount=13500
  assert.equal((await buy.cancelPresentedItem({...v, original:2, quantity:2})).total,4500)
  assert.equal(tables.order_items.length,1)
  const open = {...base, status:'申込', order_items:[]}
  tables.orders.push(open, {...open, created_at:'2020-01-01'}, {...open, channel:'online'})
  assert.equal((await buy.listOpenIntakes()).queue.waiting,1)
  const payment = {tenant_id:tenant.id, created_at:base.created_at, amount:4500, voided_at:null}
  const paid = {...base,status:'振込済',order_items:tables.order_items,order_payments:[payment],customer_name:'PRIVATE'}
  tables.orders = [{...paid,line_user_id:'someone-else'},{...paid,channel:'online'},{...paid,tenant_id:'other'},
    {...paid,status:'申込'},{...paid,order_payments:[{...payment,voided_at:'void'}]},
    ...Array.from({length:6},(_,i)=>({...paid,order_number:'ST-'+i}))]
  assert.ok((await line.linePurchases('bad',0)).error)
  const page = await line.linePurchases('good',0)
  assert.equal(page.more,true)
  assert.equal(page.purchases.length,5)
  assert.equal(page.purchases[0].number,'ST-0')
  assert.ok(!/PRIVATE|owner|notify|tenant_id|order_id/.test(JSON.stringify(page)))
  const last = await line.linePurchases('good',5)
  assert.equal(last.purchases.length,1)
  assert.equal(last.purchases[0].number,'ST-5')
  const helper = deps['@/lib/pos-buyback']
  const header = helper.resolveReceiptHeader({ ...tenant, name:'山口', invoice_registration_number:'T1234567890123' })
  assert.equal(header.invoice,'T1234567890123')
  assert.ok(!header.notes.includes('誓約書'))
  const snap = helper.buildAgreementSnapshot({ yamaguchi:true, transfer:true, store:header,
    orderNumber:'ST-003', identity:{name:'テスト',method:'handwritten'}, items:[item] })
  assert.equal(snap.title,'買取申込書')
  assert.ok(!JSON.stringify(snap).includes('現金で受領'))
  const receipt = p.buildEposRequestXml(p.buildPaidReceipt({items:[item],store:header,transfer:true,
    customerName:'試験 太郎',amount:13500,orderNumber:'ST-003',intakeNumber:'003',paidAtJst:'2026/12/24'}))
  for(const x of ['試験 太郎 様','銀行振込','登録番号 T1234567890123']) assert.ok(receipt.includes(x))
  assert.ok(!receipt.includes('現金'))
  assert.equal(receipt.match(/<cut /g).length,1)
  deps['@/lib/shared-rate-limit']={limitPublicRequest:async()=>true}
  deps['@/lib/pos-transfer']=load('src/lib/pos-transfer.ts',deps)
  deps['@/lib/payment-display']={jstToday:()=> '2026-12-24'}
  deps['@/lib/pos-pdf']={generateReceiptPdf:async data=>Buffer.from(JSON.stringify(data))}
  const transfer = load('src/actions/pos-transfer.ts',deps)
  const checkout = load('src/actions/pos-checkout.ts',deps)
  const order = {...base,id,order_number:'ST-003',line_user_id:'owner',status:'検品完了',paid_amount:0,inspected_total_amount:13500,order_items:[item]}
  tables.orders=[order]
  tables.store_agreements=[{id:itemId,order_id:id,tenant_id:tenant.id,voided_at:null,content_snapshot:snap,
    'content_snapshot->>payment_method':'bank_transfer',amount:'13500'}]
  tables.store_transfer_accounts=[]
  tables.store_identity_checks=[{tenant_id:tenant.id,order_id:id,revoked_at:null,name:'テスト',method:'handwritten',birth_date:'1991-01-01',age_at_check:35}]
  const account={bank:'銀行',branch:'本店',kind:'普通',holder:'テスト',account_no:'００１２３４５',confirmed:true}
  const save=(input=account)=>transfer.submitTransferAccount('good','ST-003',13500,input)
  assert.ok((await transfer.pendingTransfers('bad')).error)
  assert.ok((await checkout.lineTransferReceipt('good','ST-003')).error)
  assert.ok((await checkout.recordStoreCashPayment(id,base.updated_at,itemId)).error)
  order.line_user_id='other'
  assert.ok((await save()).error)
  order.line_user_id='owner'
  for(const patch of [{holder:'名義'},{confirmed:false},{account_no:'1234'}]) assert.ok((await save({...account,...patch})).error)
  assert.equal((await save()).error,'')
  assert.equal(tables.store_transfer_accounts[0].account_no,'0012345')
  assert.ok((await save()).error)
  const status=await transfer.pendingTransfers('good')
  assert.ok(status.rows[0].registered)
  assert.ok(!JSON.stringify(status).includes('0012345'))
  order.status='振込済'
  order.paid_amount=13500
  tables.order_payments=[{...payment,amount:13500,method:'bank_transfer',order_id:id}]
  const issued=await checkout.lineTransferReceipt('good','ST-003')
  assert.equal(JSON.parse(Buffer.from(issued.base64,'base64')).customerName,'テスト')
  tables.order_payments[0].voided_at='void'
  assert.ok((await checkout.lineTransferReceipt('good','ST-003')).error)
  tables.order_payments[0].voided_at=null
  order.line_user_id='other'
  assert.ok((await checkout.lineTransferReceipt('good','ST-003')).error)
  console.log('PASS LINE registration, ownership, cash guard, receipt contents and paid-only issue')
  tenant.slug='other'
  assert.ok((await line.linePurchases('good',0)).error)
  console.log('PASS Yamaguchi: QR scope, single receipt, partial cancellation, waiting count, private LINE history')
}
run().catch(err=>{console.error(err);process.exitCode=1})
