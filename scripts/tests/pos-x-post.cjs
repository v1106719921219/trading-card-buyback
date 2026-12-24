// Run with node scripts/tests/pos-x-post.cjs. Synthetic store and catalog, no external writes.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const ts = require('typescript')
const fs = require('node:fs')
const deps = {}
function load(name) {
  const js = ts.transpileModule(fs.readFileSync('src/' + name + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const out = {}
  new Function('exports', 'require', js)(out, id => deps[id] || require(id))
  deps['@/' + name] = out
  return out
}
const { postPages, makePost, postLength, mergeSelection, productLabel } = load('lib/pos-x-post')
load('lib/pos-price-groups')
const info = { type: 'シュリンク付きBOX', game: 'ポケモンカード', date: '2026-12-25', heading: '店頭買取価格' }
const products = Array.from({ length: 81 }, (_, i) => ({
  id: randomUUID(), name: '商品' + i, set_number: null, model_number: 'AB' + i, image_url: null,
  price: 1000 + i, online_price: 9999, hidden_online: false, market_price: 50000,
}))
for (const compact of [true, false]) {
  for (let n = 1; n <= 80; n++) {
    const items = products.slice(0, n)
    const pages = postPages(items, compact)
    assert.deepEqual(pages.flat(), items)
    assert.ok(pages.length <= 4 && pages.every(p => p.length && p.length <= (compact || n > 48 ? 20 : 12)))
    const text = makePost(info, items)
    assert.ok(postLength(text) <= 280 && text.includes(info.type) && !text.includes('9,999円'))
    assert.ok(text.includes('1,000円') && text.includes('12/25') && text.includes('#ポケカ'))
  }
}
assert.equal(productLabel({ name: 'ピカチュウ sv2a 001/165', model_number: 'SV2a', set_number: '001/165' }), 'ピカチュウ sv2a 001/165')
assert.equal(mergeSelection([], [...products, ...products]).length, 80)
assert.deepEqual(mergeSelection([products[0]], [products[0], { ...products[1], price: 0 }]), [products[0]])
assert.equal(postLength('買取123'), 7)
const game = randomUUID(), sub = randomUUID()
let auth = { tenant: { id: 'store', slug: 'yamaguchi-cardshop' }, user: { tenant_id: 'store' } }
let rows = products.slice(0, 2)
deps['@/lib/pos-auth'] = { requirePosUser: async () => auth }
deps['@/lib/pos-catalog'] = {
  listCatalogCategories: async () => [{ id: game, name: info.game }],
  listCatalogSubcategories: async () => [{ category_id: game, id: sub, name: 'シュリンク付きボックス' }],
  searchCatalog: async (tenant, q) => {
    assert.equal(tenant.id, 'store')
    assert.equal(q.categoryId, game)
    assert.deepEqual(q.subcategoryIds, [sub])
    assert.ok(q.requireOverrides)
    return { products: rows, hasMore: false }
  },
}
deps['@/lib/pos-release-catalog'] = {
  releaseCatalog: async (_, games, groups, q) => {
    assert.equal(q.offset, 50)
    assert.equal(q.oldest, false)
    assert.equal(q.categoryId, game)
    assert.deepEqual(q.subcategoryIds, [sub])
    return { products: rows, hasMore: false, release: { total: 52 } }
  },
}
const { postProducts } = load('actions/pos-x-post')
async function run() {
  const params = { game, type: info.type, ids: rows.map(p => p.id).reverse() }
  const result = await postProducts({ game, type: info.type, page: 2 })
  assert.equal(result.total, 52)
  assert.ok(!('online_price' in result.items[0]) && !('market_price' in result.items[0]))
  rows = [rows[0], { ...rows[1], price: 7000 }]
  const fresh = await postProducts(params)
  assert.deepEqual(fresh.items.map(p => p.price), [7000, 1000])
  assert.ok((await postProducts({ ...params, type: 'PSA10' })).error)
  assert.ok((await postProducts({ ...params, game: randomUUID() })).error)
  assert.ok((await postProducts({ ...params, ids: products.map(p => p.id) })).error)
  rows[0] = { ...rows[0], price: 0 }
  assert.ok((await postProducts(params)).error)
  rows = rows.slice(1)
  assert.ok((await postProducts(params)).error)
  auth.user.tenant_id = 'other'
  assert.ok((await postProducts({ game, type: info.type, page: 2 })).error)
  auth.tenant.id = 'other'
  auth.tenant.slug = 'other'
  assert.ok((await postProducts({ game, type: info.type, page: 2 })).error)
  console.log('PASS: POS X post, 160 layouts, store pricing, access, category and stale selection')
}
run().catch(e => { console.error(e); process.exitCode = 1 })
