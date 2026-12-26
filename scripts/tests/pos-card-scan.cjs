// node scripts/tests/pos-card-scan.cjs — no store, network or API key required
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
function load(path, deps = {}) {
  const exports = {}
  const { outputText } = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  vm.runInNewContext(outputText, { exports, require: k => deps[k], process: { env: { ANTHROPIC_API_KEY: 'mock' } }, Buffer, Response, URL })
  return exports
}
const lib = load('src/lib/pos-card-scan.ts')
const reading = { name: 'テストドラゴン', set: 'SV4a', number: '349/190', rarity: 'SAR', clear: true }
const id = '265ccd11-ff8a-45de-a738-f4365047749c'
const product = { name: 'テストドラゴン [SV4a 349/190] SAR', kind: 'catalog', price: 200, id }
assert.equal(lib.suggestCard(reading, [product]), product)
assert.equal(lib.suggestCard(reading, [product, product]), null)
for (const wrong of [{ clear: false }, { number: '49/190' }, { set: 'SV4' }, { rarity: 'AR' }, { number: '' }]) {
  assert.equal(lib.suggestCard({ ...reading, ...wrong }, [product]), null)
}
for (const suffix of [' PSA10', ' ミラー', ' BOX']) {
  assert.equal(lib.suggestCard(reading, [{ ...product, name: product.name + suffix }]), null)
}
assert.equal(lib.liveMatch(reading, [product]), product)
const plain = { ...product, name: 'テストドラゴン SAR', model_number: '349/190', set_number: 'SV4a' }
assert.equal(lib.liveMatch(reading, [plain]), plain)
assert.equal(lib.liveMatch(reading, [plain, { ...plain, kind: 'store' }]), null)
assert.equal(lib.liveMatch(reading, [plain, { ...plain, name: plain.name + ' ミラー' }]), null)
assert.equal(lib.liveMatch(reading, [{ ...plain, name: 'テストドラゴンex SAR' }]), null)
assert.equal(lib.liveMatch({ ...reading, clear: false }, [plain]), null)
assert.equal(lib.liveMatch({ ...reading, number: '49/190' }, [plain]), null)
assert.equal(lib.liveMatch(reading, [{ ...plain, name: plain.name + ' PSA10' }]), null)
assert.equal(lib.liveMatch(reading, []), null)
const tenant = { id: 'store', slug: 'yamaguchi-cardshop' }
const user = { id: 'cashier', tenant_id: tenant.id }
let open = true, incomplete = false, calls = 0, inserted = [], request
class Model {
  messages = { create: async input => {
    request = input
    calls++
    return { content: [{ type: 'text', text: JSON.stringify(reading) }] }
  } }
}
const db = { from(table) {
  const filters = {}
  let deleting = false
  return {
    select() { return this },
    eq(k, v) { filters[k] = v; return this },
    delete() { deleting = true; return this },
    is(k, v) { filters[k] = v; return this },
    maybeSingle() {
      if (deleting) {
        assert.equal(table, 'order_items')
        assert.equal(filters.tenant_id, tenant.id)
        assert.equal(filters.order_id, id)
        assert.equal(filters.condition_rank, null)
        const idx = inserted.findIndex(r => Object.entries(filters).every(([key,val]) => (r[key] ?? null) === val))
        return { data: idx < 0 ? null : inserted.splice(idx, 1)[0] }
      }
      assert.equal(table, 'orders')
      assert.deepEqual(filters, { id, channel: 'store', status: '申込', tenant_id: tenant.id })
      return { data: open ? { id } : null }
    },
    insert(rows) {
      assert.equal(table, 'order_items')
      if (rows.some(r => inserted.some(i => i.id === r.id))) return { error: { code: '23505' } }
      inserted.push(...rows)
      return {}
    }
  }
} }
const api = load('src/actions/pos-card-scan.ts', {
  'node:crypto': require('node:crypto'), zod: require('zod'), 'next/cache': { revalidatePath() {} },
  '@/lib/pos-card-scan': lib, '@/lib/supabase/server': { createClient: async () => db },
  '@/lib/pos-auth': { requirePosUser: async () => ({ tenant, user }) },
  '@/lib/pos-catalog': { catalogTenantId: () => 'online', loadCatalogProduct: async () => product },
  '@/lib/shared-rate-limit': { consumeLimit: async () => true },
  '@anthropic-ai/sdk': { default: Model }, sharp: { default: require('sharp') },
  './pos-buyback': { searchStoreProducts: async () => ({ products: [product], incomplete }) },
})
async function test() {
  const jpeg = (await require('sharp')({ create: { width: 200, height: 300, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
  // Live recognition transports just the JPEG and order ID, never writes an item here.
  let sent = 0
  const route = load('src/app/api/pos/card-scan/route.ts', {
    zod: require('zod'),
    '@/actions/pos-card-scan': { readCard: async (orderId, image) => {
      sent++
      assert.equal(orderId, id)
      assert.equal(image, jpeg)
      return { reading, products: [product] }
    } },
  })
  const origin = 'https://store.example'
  const post = (headers = {}, body = Buffer.from(jpeg, 'base64')) => route.POST(new Request(origin+'/api/pos/card-scan', {
    method: 'POST', headers: { origin, 'content-type': 'image/jpeg', 'x-pos-order': id, ...headers }, body,
  }))
  assert.equal((await post({origin:'https://other.example'})).status,403)
  assert.equal((await post({'x-pos-order':'invalid'})).status,400)
  assert.equal((await post({'content-type':'text/plain'})).status,400)
  assert.equal((await post({},Buffer.alloc(1350001))).status,413)
  assert.equal(sent,0)
  const live = await post()
  assert.equal(live.headers.get('cache-control'),'private, no-store')
  assert.equal((await live.json()).reading.number,reading.number)
  assert.equal(sent,1)
  console.log('PASS live JPEG transport, origin, type, order and size checks')
  const a = { kind: 'catalog', id, price: 200, hash: 'b'.repeat(64) }
  const b = { ...a, hash: 'c'.repeat(64) }
  user.tenant_id = 'other'
  assert.ok((await api.readCard(id, jpeg)).error)
  assert.ok((await api.importCards(id, [a])).error)
  user.tenant_id = tenant.id
  open = false
  assert.ok((await api.readCard(id, jpeg)).error)
  assert.ok((await api.importCards(id, [a])).error)
  open = true
  assert.ok((await api.readCard(id, 'invalid')).error)
  assert.equal(calls, 0)
  assert.equal((await api.readCard(id, jpeg)).products[0].name, product.name)
  assert.equal(calls, 1)
  incomplete = true
  assert.ok((await api.readCard(id, jpeg)).error)
  incomplete = false
  assert.ok(!JSON.stringify(request).includes(id))
  assert.ok((await api.importCards(id, [a, a])).error)
  assert.ok((await api.importCards(id, [{ ...a, price: 201 }])).error)
  assert.equal(inserted.length, 0)
  assert.ok(!(await api.importCards(id, [a, b])).error)
  assert.ok((await api.importCards(id, [b])).error)
  assert.equal(inserted.length, 2)
  for (const row of inserted) {
    assert.equal(row.condition_rank, null)
    assert.equal(row.quantity, 1)
    assert.equal(row.product_id, null)
    assert.equal(row.catalog_product_id, id)
    assert.equal(row.unit_price, 200)
  }
  const first = inserted[0].id
  assert.ok((await api.undoScannedCard(id, { ...b, price: 201 })).error)
  inserted[1].condition_rank = 'A'
  assert.ok((await api.undoScannedCard(id, b)).error)
  inserted[1].condition_rank = null
  inserted[1].quantity = 2
  assert.ok((await api.undoScannedCard(id, b)).error)
  inserted[1].quantity = 1
  open = false
  assert.ok((await api.undoScannedCard(id, b)).error)
  open = true
  user.tenant_id = 'other'
  assert.ok((await api.undoScannedCard(id, b)).error)
  user.tenant_id = tenant.id
  assert.equal(inserted.length, 2)
  assert.ok(!(await api.undoScannedCard(id, b)).error)
  assert.ok((await api.undoScannedCard(id, b)).error)
  assert.equal(inserted.length, 1)
  assert.equal(inserted[0].id, first)
  console.log('PASS card scan: match, privacy, scope, repricing, individual ranks and duplicate protection')
}
test().catch(e => { console.error(e); process.exitCode = 1 })
