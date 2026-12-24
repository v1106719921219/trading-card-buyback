// In-memory POS list + server rendering. No production writes or account data.
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
const React = require('react'), server = require('react-dom/server')
function load(path, deps = {}) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  vm.runInNewContext(js, { exports: m.exports, module: m, require: k => deps[k] })
  return m.exports
}
const buy = load('src/lib/pos-buyback.ts')
const now = new Date('2026-12-24T03:00:00Z')
let fail = false
const fixtures = []
const calls = []
const query = new Proxy({}, { get: (_, method) => (...args) => {
  calls.push([method, ...args])
  if (method === 'range') return fail ? {error:true} : {data: fixtures.slice(args[0], args[1] + 1)}
  return query
} })
const { transferList, shiftMonth } = load('src/lib/pos-transfer-list.ts', {
  '@/lib/pos-buyback': buy, '@/lib/supabase/admin': {createAdminClient: () => query},
})
const { TransferScreen } = load('src/components/pos/transfer-screen.tsx', {
  react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'next/navigation': {useRouter: () => ({})},
  'next/link': {default: ({href,children}) => React.createElement('a',{href},children)}, 'lucide-react': {Search:'i',ChevronRight:'i',RefreshCw:'i'},
  '@/components/ui/button': {Button: ({ children }) => children}, '@/lib/pos-buyback': buy,
})
function ticket(id, owner, amount, registered, paidOn) {
  const date = '2026-11-01T04:10:00Z'
  const row = {
    id, order_number:'ST-20261101-' + id, status:paidOn ? '振込済' : '検品完了', created_at:date, line_user_id:owner,
    total_amount:amount + 100, inspected_total_amount:amount + 10, inspection_discount:10, paid_amount:paidOn ? amount : 0,
    store_agreements:[{id, signed_at:date, total:String(amount), person:'担当テスト' + id,
      store_transfer_accounts: registered ? { agreement_id:id, account_no:'private-bank' } : null}],
    order_payments:paidOn ? [{paid_on:paidOn, method:'bank_transfer', amount}] : [],
  }
  fixtures.push(row)
  return row
}
async function run() {
  const get = (m='2026-12') => transferList('shop', 5000, m, now)
  assert.equal(shiftMonth('2026-12',1),'2027-01')
  assert.equal((await get()).pending.length,0)
  ticket('001','private-owner',1000,false)
  ticket('002','private-owner',1000,true)
  ticket('003','other',5000,true)
  const approved = ticket('004','ok',6000,true)
  approved.high_value_approval_status = 'approved'
  approved.store_agreements[0].store_transfer_accounts = [{agreement_id:'004'}]
  ticket('005','paid',900,true,'2026-12-01')
  ticket('006','other',1200,true,'2026-12-24').status = '振込確認済'
  ticket('007','prior',2000,true,'2026-11-28')
  ticket('008','cash',3000,true,'2026-12-01').order_payments[0].method = 'cash'
  ticket('009','void',4000,true,'2026-12-01').order_payments = []
  ticket('010','zero',0,true,'2026-12-01')
  ticket('011','bad',8000,true).inspected_total_amount = 3
  const data = await get()
  assert.equal(data.pending.map(r => r.state).join(','),'口座入力待ち,振込待ち,承認待ち,振込待ち,要確認')
  assert.match(data.pending[0].warning,/002/)
  assert.match(data.pending[1].warning,/001/)
  assert.match(data.pending[2].warning,/本日振込済み/)
  assert.equal(data.paid.map(r=>r.id).join(','),'006,005')
  assert.equal((await get('2026-11')).paid[0].id, '007')
  assert.doesNotMatch(JSON.stringify(data), /private-|line_user_id|account_no/)
  const clauses = calls.map(c => c.join(' ')).join('\n')
  for (const part of ['eq tenant_id shop','eq channel store','eq store_agreements.content_snapshot->>payment_method bank_transfer',
    'is store_agreements.voided_at','is order_payments.voided_at','eq store_agreements.store_transfer_accounts.tenant_id shop']) assert.ok(clauses.includes(part))
  assert.doesNotMatch(clauses,/account_no|holder|signature_path/)
  const render = (paid, manager, source=data) => server.renderToStaticMarkup(React.createElement(TransferScreen,
    { data:source, month:'2026-12', current:'2026-12', paid, manager }))
  const pending = render(false,true)
  assert.match(pending,/13,000/)
  assert.match(pending,/二重振込に注意/)
  assert.match(pending,/\/pos\/buy\/002\/pay/)
  assert.doesNotMatch(pending,/private-|振込完了を記録<\//)
  assert.doesNotMatch(render(false,false),/>振込手続き</)
  const paid = render(true,true)
  assert.match(paid,/2,100/)
  assert.match(paid,/振込日 2026-12-24/)
  assert.doesNotMatch(paid,/\/pay"/)
  assert.match(render(true,true,null),/取得できません/)
  const t = fixtures[1]
  t.status = '振込済'
  t.order_payments = [{amount:1000, method:'bank_transfer', paid_on:'2026-12-24'}]
  t.store_agreements[0].store_transfer_accounts = null
  const changed = await get()
  assert.equal(changed.pending.some(r=>r.id === t.id),false)
  assert.equal(changed.paid.filter(r=>r.id === t.id).length,1)
  for(let i=0;i<251;i++) ticket('more'+i,'x'+i,200,true)
  assert.equal((await get()).pending.length,255)
  fail = true
  assert.equal(await get(),null)
  console.log('PASS transfer lists, calendar, duplicates, permissions, totals, paid transition, paging, privacy and failed loads')
}
run().catch(e=>{ console.error(e.message.slice(0,260),e.stack.split('\n').filter(s=>s.includes('at run')).slice(-1));process.exitCode=1 })
