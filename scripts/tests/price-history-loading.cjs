const fs=require('fs'),vm=require('vm'),ts=require('typescript'),assert=require('node:assert/strict');const source=fs.readFileSync('src/app/(admin)/admin/products/price-history/page.tsx','utf8'),ast=ts.createSourceFile('page.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let effect,csv;function visit(n){if(ts.isCallExpression(n)&&n.expression.getText(ast)==='useEffect'&&n.arguments[0].getText(ast).includes('fetchAllUuidRows'))effect=n.arguments[0].getText(ast);if(ts.isVariableDeclaration(n)&&n.name.getText(ast)==='handleCsvExport')csv=n.initializer.arguments[0].getText(ast);ts.forEachChild(n,visit)}visit(ast);assert(effect&&csv);function load(cb,context){const e={};vm.runInNewContext(ts.transpileModule('exports.run='+cb,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{...context,exports:e});return e.run;}
(async()=>{let finish,events=[];const gate=new Promise(r=>finish=r),page=[{id:'a'}];const effectFn=load(effect,{supabase:{from(){return{select(){return this},order(){return Promise.resolve({data:[],error:null})}}}},fetchAllUuidRows:async(fn,options)=>{options.onBatch(page);await gate;return {data:page,error:null}},setLoading:v=>events.push(['loading',v]),setLoadError:v=>events.push(['error',v]),setCategories(){},setSubcategories(){},setProducts:v=>events.push(['products',v.length]),setCatalogReady:v=>events.push(['ready',v]),toast:{error(){}}});const cleanup=effectFn();await new Promise(r=>setImmediate(r));assert(events.some(([k,v])=>k==='loading'&&v===false));assert(!events.some(([k])=>k==='ready'));finish();await new Promise(r=>setImmediate(r));assert(events.some(([k,v])=>k==='ready'&&v));cleanup();
let captured,clicked=false,ready=false,errors=[];const rows=Array.from({length:350},(_,i)=>({name:'商品'+i,price:i,category:{name:'分類'},subcategory:{name:'種別'}}));const context={filteredProducts:rows,selectedDate:'2026-11-03',getDisplayPrice:p=>p.price,Blob,URL:{createObjectURL:b=>{captured=b;return 'fixture'},revokeObjectURL(){}},document:{createElement(){return{click(){clicked=true}}}},toast:{error:s=>errors.push(s)},catalogReady:false,pricesReady:true};load(csv,context)();assert(!clicked);assert(errors.length);context.catalogReady=true;load(csv,context)();assert(clicked);assert((await captured.text()).includes('商品349'));assert.equal((await captured.text()).trim().split('\n').length,351);console.log('PASS real load effect shows first batch before full catalog; CSV blocked while incomplete and exports all 350 matches beyond the 100 visible rows');})().catch(e=>{console.error(e);process.exit(1)});

async function testBuybackSelection() {
  const fn = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'PriceHistoryPage')
    .body.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'fetchBuybackData')
  const pending = []
  let records = [], chosen
  const query = {
    select(fields) { assert.ok(fields.includes('product_id')); return this },
    eq() { return this }, order() { return this },
    range() { return new Promise(resolve => pending.push(resolve)) },
  }
  const run = load(fn.getText(ast), {
    supabase: { from: () => query }, buybackRequest: { current: 0 }, jstDate: () => '2026-12-26',
    setMatch: p => { chosen = p.id }, setSelectedBuybackProduct() {}, setBuybackLoading() {},
    setBuybackRecords: rows => { records = rows }, toast: { error: assert.fail },
  })
  const oldSearch = run({ name: '同名商品', id: 'a' })
  const newSearch = run({ name: '同名商品', id: 'b' })
  const row = (product_id, unit_price) => ({ product_id, unit_price, quantity: 1, order: { status: '検品完了', order_number: 'TEST' } })
  pending[1]({ data: [row('a', 1000), row('b', 2000), row(null, 3000)] })
  await newSearch
  pending[0]({ data: [row('a', 1000)] })
  await oldSearch
  assert.equal(chosen, 'b')
  assert.deepEqual(Array.from(records, r => r.unit_price), [2000, 3000])
  console.log('PASS graph: same-name product IDs, historical unlinked lines, and out-of-order responses')
}
testBuybackSelection().catch(e => { console.error(e); process.exitCode = 1 })
