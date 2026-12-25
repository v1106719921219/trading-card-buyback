// 実際の振分処理とラベル画面をメモリ上で確認する。実在庫・プリンターには接続しない。
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript')
const assert = require('node:assert/strict')
const { renderToStaticMarkup } = require('react-dom/server')
const React = require('react')
function load(path, deps = {}) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync('src/' + path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, require: k => deps[k] ?? (k.startsWith('react') ? require(k) : {}) })
  return m.exports
}
const buy = load('lib/pos-buyback.ts')
const stock = load('lib/pos-receipt-stock.ts', { './pos-buyback': buy })
assert.equal(stock.receiptDigits('００３'), '003')
const { randomUUID } = require('node:crypto')
const orderId = randomUUID(), other = randomUUID()
const item = (day, hour, quantity) => ({
  id: randomUUID(), source_order_id: day === 25 ? orderId : other, source_order_item_id: randomUUID(),
  receipt: { order_number: 'ST-202612' + day + '-003', created_at: '2026-12-' + day + 'T01:00:00Z' },
  lineTime: '2026-12-' + day + 'T' + hour + ':00:00Z', cost: 500, quantity,
})
const a = item(25, '02', 4), b = item(25, '03', 1), c = item(24, '01', 3)
const groups = stock.receiptGroups([b, c, a])
assert.equal(groups.length, 2)
assert.equal(groups[1].title, '受付番号 003')
assert.match(groups[1].time, /12\/25 10:00/)
assert.equal(groups[1].rows[0].id, a.id)
assert.equal(groups[1].quantity, 5)
assert.equal(groups[1].cost, 2500)
assert.equal(stock.receiptGroups([]).length, 0)
assert.equal(stock.receiptGroups([{ ...a, quantity: 2 }])[0].cost, 1000)

const user = { id: randomUUID(), tenant_id: randomUUID() }
let held = false, calls = [], failAt = 0, allowed = true
const splitId = randomUUID()
const db = {
  from(table) {
    assert.equal(table, 'inventory_items')
    return { select(){ return this }, eq(k,v) { if(k === 'tenant_id') assert.equal(v,user.tenant_id); return this },
      in(k,ids){ return { data: [a,b,c].filter(i => ids.includes(i.id)) } } }
  },
  async rpc(name, args) {
    assert.equal(name, 'store_allocate_inventory')
    assert.equal(args.p_tenant, user.tenant_id)
    calls.push(args)
    if (failAt === calls.length) return { error: { code: 'P0001', message: '振分済み' } }
    return { data: args.p_item === a.id ? splitId : args.p_item }
  },
}
const { allocateReceipt } = load('actions/pos-sales.ts', {
  zod: require('zod'), 'next/cache': { revalidatePath() {} },
  '@/lib/pos-receipt-stock': stock, '@/lib/supabase/admin': { createAdminClient: () => db },
  '@/lib/pos-auth': { requirePosUser: async () => allowed ? {user} : {error: 'denied'} },
  '@/lib/pos-operator': { resolveOperatorName: async () => 'test' },
  '@/lib/pos-catalog': { heldInventoryRequests: async () => held ? { [a.id]: {} } : {} },
  '@/lib/pos-product-requests': { NAME_CHECK_HOLD_MESSAGE: '保留中' },
})
const lines = [a,b].map(i => ({ itemId: i.id, available: i.quantity, quantity: i === a ? 2 : 1, cost: i.cost, salePrice: 800 }))
const data = { orderId, target: 'store', lines }
async function run() {
  allowed = false
  assert.equal((await allocateReceipt(data)).error, 'denied')
  allowed = true
  held = true
  assert.equal((await allocateReceipt(data)).error, '保留中')
  held = false
  for (const invalid of [
    { orderId: other }, { lines: [lines[0], lines[0]] }, { lines: [{ ...lines[0], available: 6 }] },
    { lines: [{ ...lines[0], quantity: 5 }] }, { lines: [{ ...lines[1], salePrice: null }] },
    { lines: [{ ...lines[0], itemId: c.id, available: 3 }] },
  ]) assert.ok((await allocateReceipt({ ...data, ...invalid })).error)
  assert.equal(calls.length, 0)
  failAt = 2
  const partial = await allocateReceipt(data)
  assert.equal(partial.error, '振分済み')
  assert.equal(partial.ids.join(), splitId)
  assert.equal(calls[0].p_quantity, 2)
  assert.equal(calls[0].p_sale_price, 800)
  failAt = 0
  await allocateReceipt({ ...data, target: 'transfer' })
  assert.equal(calls.at(-1).p_sale_price, null)
  const ok = await allocateReceipt(data)
  assert.equal(ok.ids.join(), splitId + ',' + b.id)
  const labelData = [
    { id: b.id, name: '商品B', quantity: 1, barcode: 'S00000002', sale_price: 800 },
    { id: splitId, name: '商品A', quantity: 2, barcode: 'S00000001', sale_price: 800 },
  ]
  const { LabelsScreen } = load('components/pos/labels-screen.tsx', {
    '@/lib/pos-buyback': buy, '@/lib/pos-labels': load('lib/pos-labels.ts'), '@/lib/code128': load('lib/code128.ts'),
    'next/link': {default:'a'}, 'lucide-react': { ArrowLeft:'i', Printer:'i' },
    '@/components/ui/input': {Input:'input'}, '@/components/ui/button': {Button:'button'},
  })
  const labelPage = load('app/(pos)/pos/stock/labels/page.tsx', {
    '@/lib/tenant': { requireTenantId: async () => user.tenant_id },
    '@/components/pos/labels-screen': { LabelsScreen },
    '@/lib/supabase/server': { createClient: () => ({ from: () => ({
      select(){return this}, eq(k,v){if(k==='allocation') assert.equal(v,'store'); return this},
      in(k,keys){return {data:labelData.filter(i=>keys.includes(i.id))}}
    }) }) },
  }).default
  const page = await labelPage({searchParams:{ids:ok.ids.join(),from:'pending'}})
  const html = renderToStaticMarkup(React.createElement(LabelsScreen,page.props))
  assert.equal((html.match(/class="pos-label /g) ?? []).length, 3)
  assert.ok(html.indexOf('商品A') < html.indexOf('商品B'))
  assert.equal((html.match(/商品A/g) ?? []).length, 2)
  assert.ok((await labelPage({searchParams:{ids:a.id,from:'pending'}})).props.loadError)
  console.log('PASS receipt grouping, detail order, holds, stale rows, partial allocation, split IDs, transfer and printed quantities')
}
run().catch(err => { console.error(err); process.exitCode=1 })
