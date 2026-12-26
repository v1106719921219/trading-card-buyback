// POS server actions against a scoped, in-memory query builder and atomic limit stub.
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
function load(path, deps) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, require: k => deps[k], process: {env: {}} })
  return m.exports
}
const tenant = { id:'store1', slug:'yamaguchi-cardshop', name:'山口店', printer_address:'printer.local' }
const id = '144320dc-bde5-4436-a0c4-83973fa77101'
const row = { id, customer_name:'買取 花子', order_number:'ST-20261224-012', tenant_id:'store1', channel:'store', status:'申込', created_at:new Date().toISOString(), line_push_user_id:'secret', ticket_printed_at:null }
const rows = [row, ...[{channel:'online'}, {tenant_id:'store2'}, {status:'キャンセル'}, {line_push_user_id:null}, {ticket_printed_at:'done'}, {created_at:'2020-01-01'}].map((attrs, i)=>({...row, ...attrs, id:'excluded'+i}))]
const db = { from(table) {
  assert.equal(table, 'orders')
  let result = rows.slice()
  return {
    select(fields){
      if (fields !== 'id') assert.ok(fields.split(', ').includes('customer_name'))
      return this
    },
    eq(k,v){result = result.filter(r=>r[k]===v); return this},
    is(k,v){return this.eq(k,v)},
    not(k,op,v){assert.equal(op,'is'); result=result.filter(r=>r[k]!==v); return this},
    gte(k,v){result=result.filter(r=>r[k]>=v); return this},
    in(k,values){result=result.filter(r=>values.includes(r[k]));return this},
    order(){return this}, limit(n){return {data:result.slice(0,n)}},
    maybeSingle(){return {data:result[0]}}
  }
}}
const locks = new Set()
const actions = load('src/actions/pos-waiting-ticket.ts', {
  zod:require('zod'),
  '@/lib/pos-auth':{ requirePosUser:async()=>({user:{tenant_id:'store1'},tenant}) },
  '@/lib/supabase/server':{createClient:async()=>db},
  '@/lib/shared-rate-limit':{consumeLimit:async key=>{if(locks.has(key))return false; locks.add(key);return true}},
  '@/lib/pos-buyback':load('src/lib/pos-buyback.ts', {}),
})
;(async()=>{
  assert.deepEqual(Array.from((await actions.pendingWaitingTickets()).ids),[id])
  assert.ok((await actions.reserveWaitingTicket(id,false)).error)
  const issue = (manual=false)=>actions.reserveWaitingTicket(id,manual,tenant.printer_address)
  const results = await Promise.all([issue(),issue(),issue()])
  assert.equal(results.filter(r=>r.ticket).length,1)
  assert.equal(results[0].ticket.intakeNumber,'012')
  assert.equal(results[0].ticket.orderNumber,'ST-20261224-012')
  assert.equal(results[0].ticket.customerName,'買取 花子')
  assert.equal(results[0].ticket.createdAt,row.created_at)
  const printer = load('src/lib/pos-print.ts', { '@/lib/tenant-slug': load('src/lib/tenant-slug.ts', {}) })
  const commands = printer.buildWaitingPrintJob(results[0].ticket, 'both')
  assert.equal(commands.filter(c => c.type === 'cut').length,2)
  assert.equal(commands.filter(c => c.value === '012\n').length,2)
  assert.equal(commands.filter(c => c.value?.includes('買取 花子')).length,1)
  assert.ok(!JSON.stringify(results).includes('secret'))
  assert.ok((await issue(true)).error)
  locks.delete('store1:waiting-ticket:'+id)
  row.ticket_printed_at = new Date().toISOString()
  assert.ok((await issue()).skip)
  const manual = await issue(true)
  assert.ok(manual.ticket.reprint && manual.ticket.intakeNumber==='012')
  row.ticket_printed_at=null
  row.status='キャンセル'
  assert.ok((await issue(true)).skip)
  tenant.slug='elsewhere'
  assert.ok((await issue()).error)
  assert.equal((await actions.pendingWaitingTickets()).ids.length,0)
  console.log('pos-waiting-ticket: ok')
})().catch(e=>{console.error(e);process.exitCode=1})
