// node scripts/tests/pos-showcase.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const deps = {}
for (const file of ['single-series-catalog', 'single-series-release-dates']) {
  deps['@/data/' + file + '.json'] = { default: require('../../src/data/' + file + '.json') }
}
for (const name of ['product-display', 'single-series', 'single-card-rarity', 'pos-showcase']) {
  const js = ts.transpileModule(fs.readFileSync('src/lib/' + name + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const out = {}
  new Function('exports', 'require', js)(out, id => deps[id])
  deps['@/lib/' + name] = out
}
const { showcaseCard, rrAndAbove, filterCards, sortShowcase, sheets } = deps['@/lib/pos-showcase']
const fixture = { id: '1', name: 'マダツボミ AR [M7 079/078]', model_number: '079/078',
  set_number: 'M7 079/078', image_url: 'https://example.test/card.jpg', show_in_price_list: true, auto_closed_at: null }
const ar = showcaseCard(fixture, true)
const sar = showcaseCard({ ...fixture, id:'2', name: '別のカード SAR [M7 105/078]' }, true)
const old = showcaseCard({ ...fixture, id:'3', name:'別のカード AR [SV2a 166/165]', set_number:null,
  image_url:null, show_in_price_list:false }, true)
assert.equal(ar.rarity, 'AR')
assert.equal(ar.series, 'M7')
assert.equal(old.series, 'SV2A')
assert.equal(old.hidden, true)
assert.equal(old.image, null)
assert.equal(showcaseCard({ ...fixture, name:'ミュウツーVSTAR' }, true).rarity, '未判定')
assert.equal(showcaseCard({ ...fixture, name:'ルフィ SEC [OP17-001]' }, false).rarity, 'SEC')
const all = sortShowcase([old,sar,ar], true)
assert.deepEqual(filterCards(all,["AR"],[],''),[ar,old])
assert.deepEqual(filterCards(all,["AR"],["M7"],''),[ar])
assert.deepEqual(filterCards(all,null,[],'Ｍ７ ０７９／０７８'),[ar])
assert.deepEqual(filterCards(all,["SAR"],[],'マダツボミ'),[])
const more = [...all, { ...ar, id: '4', series: 'M6', code: 'M6 088/080' },
  { ...sar, id: '5', series: 'M6', code: 'M6 117/080' }, { ...ar, id: '6', rarity: 'RR' }]
const ids = (rs, boxes, q = '') => filterCards(more, rs, boxes, q).map(c => c.id)
assert.deepEqual(ids(null, ['M7']), ['1', '2', '6'])
assert.deepEqual(ids(['AR', 'SAR'], []), ['1', '2', '3', '4', '5'])
assert.deepEqual(ids(['AR', 'SAR'], ['M7', 'M6']), ['1', '2', '4', '5'])
assert.deepEqual(ids(['AR'], ['M6', 'M6', 'M7']), ['1', '4'])
assert.deepEqual(ids(['AR', 'SAR'], ['M7', 'M6'], 'Ｍ６ １１７'), ['5'])
assert.deepEqual(ids(['RR'], ['SV2A']), [])
assert.deepEqual(ids(null, []), more.map(c => c.id))
assert.deepEqual(ids([], []), [])
const rr = rrAndAbove(['SAR','R','RR','C','AR','RRR','U','TR','ACE','S','P','未判定','MUR','SR'])
assert.deepEqual(rr, ['MUR','SAR','SR','AR','RRR','RR'])
assert.deepEqual(rrAndAbove(['C','U','R']), [])
assert.deepEqual(ids(rr, ['M6','M7']), ['1','2','4','5','6'])
assert.deepEqual(ids(rr.filter(r => r !== 'RR'), ['M6','M7']), ['1','2','4','5'])
assert.deepEqual(ids(rr.filter(r => r !== 'AR'), ['M6','M7'],'Ｍ７'), ['2','6'])
for (const n of [0,1,9,10,36,542,1001]) {
  const cards = Array.from({length:n}, (_,id)=>({...ar,id}))
  const pages = sheets(cards)
  assert.equal(pages.length, Math.ceil(n/9))
  assert(pages.every(page => page.length<=9))
  assert.deepEqual(pages.flat(),cards)
}
console.log('pos-showcase OK')
