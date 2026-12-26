const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('node:assert/strict');const e={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/price-history-view.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:e,Map,Intl,Date});
assert.equal(e.jstDate(new Date('2026-11-02T15:00:00Z')),'2026-11-03');assert.equal(e.jstDate(new Date('2026-11-03T14:59:59Z')),'2026-11-03');
const products=[{id:'a',price:900},{id:'b',price:400},{id:'c',price:100}];const history=[{product_id:'a',old_price:500,new_price:900,changed_at:'2026-11-02T15:00:00Z'},{product_id:'a',old_price:300,new_price:500,changed_at:'2026-11-02T14:59:59.999Z'},{product_id:'b',old_price:200,new_price:400,changed_at:'2026-11-03T15:00:00Z'}];let m=e.pricesAtJstDate(products,history,'2026-11-02');assert.equal(m.get('a'),500);assert.equal(m.get('b'),200);assert.equal(m.get('c'),100);assert.equal(e.pricesAtJstDate(products,history,'2026-11-01').get('a'),300);assert.equal(e.pricesAtJstDate(products,history,'2026-11-03').get('a'),900);assert.equal(e.pricesAtJstDate(products,history,'2026-11-03').get('b'),200);assert.equal(e.pricesAtJstDate(products,history,'2026-11-04').get('b'),400);
const catalog=Array.from({length:36117},(_,i)=>({id:String(i),price:0})),events=Array.from({length:9170},(_,i)=>({product_id:String(i),old_price:100,new_price:200,changed_at:'2026-11-02T15:00:00Z'}));let start=performance.now();m=e.pricesAtJstDate(catalog,events,'2026-11-03');assert.equal(m.size,36117);assert.equal(m.get('0'),200);assert.equal(m.get('36116'),0);console.log('PASS JST boundary, history without latest, no-history fallback, unsorted changes; full catalog',Math.round(performance.now()-start),'ms');

const cards = [
  { name: 'ポケモン SAR', model_number: '110/110', set_number: 'M7' },
  { name: 'ポケモン [M7 １１０ ／ １１０]', model_number: null, set_number: 'M7' },
  { name: 'PSA10', model_number: null, set_number: 'M7 110∕110' },
  { name: '別商品', model_number: '110/111', set_number: null },
  { name: 'カード 110', model_number: null, set_number: '110' },
].map(e.indexHistoryProduct)
for (const query of ['110/110', '１１０／１１０', ' 110 ／ 110　', '110⁄110', 'ｍ７ 110/110', '110/110 M7']) {
  assert.deepEqual(cards.filter(e.historySearch(query)), cards.slice(0, 3), query)
}
assert.deepEqual(cards.filter(e.historySearch('SAR 110/110')), [cards[0]])
assert.equal(cards[0].codeLabel, 'M7 110/110')
assert.equal(cards[1].codeLabel, '')
assert.equal(cards.filter(e.historySearch('110/119')).length, 0)
assert.equal(e.shorterCardQuery('１１０ ／１１９'), '110/11')
assert.equal(cards.filter(e.historySearch(e.shorterCardQuery('110/119'))).length, 4)
assert.equal(e.shorterCardQuery('PSA10'), '')
assert.equal(cards.filter(e.historySearch('')).length, cards.length)
const many = Array.from({ length: 36000 }, (_, i) => e.indexHistoryProduct({ name: '商品' + i, model_number: i === 35999 ? '110/110' : '110/111', set_number: null }))
assert.equal(many.filter(e.historySearch('110/110'))[0].name, '商品35999')
console.log('PASS history search: names, model/set numbers, full width, spacing, combined terms, partial retry and late rows')
