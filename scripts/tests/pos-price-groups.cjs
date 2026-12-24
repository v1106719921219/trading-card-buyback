// node scripts/tests/pos-price-groups.cjs
const fs = require('node:fs'), ts = require('typescript'), assert = require('node:assert/strict')
function load(path, deps = {}) {
  const out = {}
  const js = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('exports', 'require', js)(out, key => deps[key] || {})
  return out
}
const lib = load('src/lib/pos-price-groups.ts')
const subs = [
  ['single', 'pk', 'ポケモン シングルカード'], ['s1', 'pk', 'シュリンク付きBOX'],
  ['ns', 'pk', 'シュリンク無しBOX'], ['s2', 'pk', 'シュリンク付ＢＯＸ'],
  ['box', 'op', 'BOX'], ['s3', 'yg', 'シュリンク付きボックス'], ['single2', 'op', 'シングルカード'],
  ['sp', 'pk', 'スペシャルボックス'], ['psa', 'pk', 'PSA10'],
].map(([id, category_id, name]) => ({ id, name, category_id }))
const groups = lib.priceGroups(subs, '')
assert.deepEqual(groups[0], { name: 'シュリンク付きBOX', ids: ['s1', 's2', 's3'] })
assert.deepEqual(groups[1], { name: 'シュリンクなしBOX', ids: ['ns'] })
assert.deepEqual(groups.find(g => g.name === 'シングルカード').ids, ['single', 'single2'])
assert.deepEqual(lib.priceGroups(subs, 'pk')[0].ids, ['s1', 's2'])
assert.deepEqual(lib.priceGroups(subs, 'op')[0], { name: 'BOX', ids: ['box'] })

const tenant = { id: 'shop', slug: 'yamaguchi-cardshop', price_source_tenant_id: 'source' }
const requests = []
const admin = { from(table) {
  const log = []
  requests.push({ table, log })
  const req = { data: table === 'subcategories' ? subs : [] }
  for (const method of ['select','order','eq','in','or','range','is']) {
    req[method] = (...args) => { log.push([method,...args]); return req }
  }
  req.maybeSingle = () => ({ data: { name: 'Catalog' } })
  return req
} }
const pricing = load('src/lib/pos-prices.ts')
const catalog = load('src/lib/pos-catalog.ts', {
  '@/lib/pos-prices': pricing, '@/lib/supabase/admin': { createAdminClient: () => admin },
})
const page = load('src/app/(pos)/pos/prices/page.tsx', {
  'react/jsx-runtime': { jsx: (_, props) => props },
  '@/lib/pos-catalog': catalog, '@/lib/pos-price-groups': lib, '@/lib/pos-prices': pricing,
  '@/lib/tenant': { getTenant: () => tenant }, '@/actions/auth': { getCurrentUser: () => ({ role: 'staff' }) },
  '@/lib/supabase/server': { createClient: () => admin },
}).default
async function test() {
  const run = async searchParams => {
    requests.length = 0
    const props = await page({ searchParams: { sort: 'price', ...searchParams } })
    assert.equal(props.canEdit, false)
    return requests.find(r => r.table === 'products')?.log
  }
  const log = await run({ sub:'シュリンク付きBOX', q:'テスト', page:'2' })
  assert.ok(requests.find(r => r.table === 'subcategories').log.some(a => a.join() === 'eq,tenant_id,source'))
  assert.ok(log.some(a => a.join() === 'eq,tenant_id,source'))
  assert.deepEqual(log.find(a => a[0] === 'in'), ['in','subcategory_id',['s1','s2','s3']])
  assert.ok(log.some(a => a[0] === 'or' && a[1].includes('テスト')))
  assert.deepEqual(log.at(-1), ['range',50,100])
  assert.ok((await run({ sub:'unassigned' })).some(a => a[0] === 'is' && a[1] === 'subcategory_id' && a[2] === null))
  assert.equal(await run({ sub:'無効な種別' }), undefined)
  tenant.slug = 'other'
  assert.equal((await run({ sub:'シュリンク付きBOX' })).some(a => a[1] === 'subcategory_id'), false)
  assert.ok(!requests.some(r => r.table === 'subcategories'))
  console.log('PASS POS price categories, aliases, source tenant, pagination, search, unassigned and store scope')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
