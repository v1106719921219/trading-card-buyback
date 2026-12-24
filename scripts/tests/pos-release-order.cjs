// node scripts/tests/pos-release-order.cjs
const assert = require('node:assert/strict')
const ts = require('typescript'), fs = require('node:fs')
const deps = {}
for (const file of ['single-series-catalog','single-series-release-dates','pos-onepiece-releases']) {
  deps['@/data/'+file+'.json'] = { default: require('../../src/data/'+file+'.json') }
}
function load(name) {
  const out = {}
  const js = ts.transpileModule(fs.readFileSync('src/lib/'+name+'.ts','utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports','require',js)(out, id => deps[id] || {})
  deps['@/lib/'+name] = out
  return out
}
for (const name of ['single-series','pos-prices','pos-price-groups','product-display','fetch-all-rows']) load(name)
const { releaseIndex, releasePage } = load('pos-release-order')
const games = [{id:'p',name:'ポケモンカード'},{id:'o',name:'ワンピースカード'},{id:'y',name:'遊戯王'}]
const groups = [{name:'シュリンク付きBOX',ids:['a']},{name:'シュリンクなしBOX',ids:['b']},
  {name:'BOX',ids:['op']},{name:'シングルカード',ids:['s']},{name:'プロモカード',ids:['pr']}]
function row(id,name,cat='p',sub='a',set=null,model=null) {
  return {id,name,category_id:cat,subcategory_id:sub,set_number:set,model_number:model}
}
const all = [
  row('old','SM7b フェアリーライズ シュリンク付き 1BOX'),
  row('older','オルタージェネシス'),row('op','神の支配','o','op'),
  row('latest','ハドウシーカー シュリンク付きBOX'), row('loose','ハドウシーカー','p','b'),
  row('p1','ポケモンカード151'), row('ts','テラスタルフェスex'),
  row('op2','キャラクター','o','s',null,'OP17-001'),
  row('oth','テラスタルフェスex','y','a','SV8a'),row('unknown','未確認','p',null),
  row('promo','特典','p','pr','M7'),row('ar','カード [M7 100/999]','p','s'),
  row('rr','カード','p','s','M7','002/999'),row('sv','カード [SV4a 349/190]','p','s'),
]
const index = releaseIndex(all,games,groups)
const page = (opts={}) => releasePage(index,{offset:0,limit:50,oldest:false,series:'',...opts})
const list = page()
assert.deepEqual(list.ids.slice(0,5),['latest','loose','rr','ar','op'])
assert.equal(list.seriesById.op.code,'OP-18')
assert.equal(list.seriesById.op2.code,'OP-17')
assert.equal(list.seriesById.p1.code,'SV2A')
assert.equal(list.seriesById.older.code,'SM12')
assert.equal(list.seriesById.ts.code,'SV8A')
assert.equal(list.seriesById.sv.code,'SV4A')
assert.equal(list.options.length,8)
assert.equal(page({oldest:true}).ids[0],'old')
assert.deepEqual(new Set(page({oldest:true}).ids.slice(-3)),new Set(['promo','oth','unknown']))
assert.deepEqual(page({q:'Ｍ７', subcategoryIds:['b']}).ids,['loose'])
assert.deepEqual(page({q:'神の支配',categoryId:'o'}).ids,['op'])
assert.deepEqual(page({series:'M7',adjustedIds:new Set(['rr','ar','op'])}).ids,['rr','ar'])
assert.equal(page({series:'unknown'}).total,3)
assert.equal(page({subcategoryIds:'unassigned'}).total,1)
const many = Array.from({length:115},(_,i)=>row(String(i),'シングル','p','s','SV8a',String(i)+'/190')).reverse()
const long = releaseIndex(many,games,groups)
const flat = [0,50,100].flatMap(offset=>releasePage(long,{offset,limit:50,oldest:false,series:''}).ids)
assert.deepEqual(flat,Array.from({length:115},(_,i)=>String(i)))
console.log('PASS release identification, newest and oldest, variants, unknown last, filters and pagination')

async function verifyCatalog() {
  // Adversarial order across the 1000-row boundary. Values change while the index is warm.
  const data = Array.from({length:1002}, (_,i) => row(String(i).padStart(8,'0')+'-0000-4000-8000-000000000000',
    i === 1001 ? 'ハドウシーカー' : 'テラスタルフェスex'))
  let price = 1250, reads = 0
  deps['@/lib/supabase/admin'] = { createAdminClient: () => ({ from(table) {
    const filters = {}
    let rows = data, columns
    const req = {
      select(fields) { columns = fields; return this },
      eq(k,v) { filters[k] = v; return this },
      gt(k,v) { rows = rows.filter(r=>r[k]>v); return this },
      gte(k,v) { rows = rows.filter(r=>r[k]>=v); return this },
      lt(k,v) { rows = rows.filter(r=>r[k]<v); return this },
      order() { return this },
      limit(n) {
        assert.equal(columns.includes('price'), false)
        assert.equal(filters.tenant_id,'source')
        assert.equal(filters.is_active,true)
        reads++
        return {data:rows.slice(0,n)}
      },
      in(k,ids) {
        if (table==='store_product_prices') {
          assert.equal(filters.tenant_id,'shop')
          return {data:[]}
        }
        rows = rows.filter(r=>ids.includes(r[k]))
        return this
      },
      range() {
        assert.equal(filters.tenant_id,'source')
        assert.equal(filters.is_active,true)
        assert.ok(rows.length<=50)
        return {data:rows.map(r=>({...r,price})).reverse()}
      }
    }
    return req
  } }) }
  load('pos-catalog')
  const {releaseCatalog} = load('pos-release-catalog')
  const run = () => releaseCatalog({id:'shop',price_source_tenant_id:'source'},games,groups,
    {limit:50,offset:0,series:'',oldest:false})
  const first = await run()
  assert.equal(first.release.total,1002)
  assert.equal(first.products[0].id,data[1001].id)
  assert.equal(first.products[0].price,1250)
  assert.equal(first.hasMore,true)
  const firstReads=reads
  price = 3000
  assert.equal((await run()).products[0].price,3000)
  assert.equal(firstReads,reads)
  console.log('PASS release index across 1,000 rows, fresh scoped prices and ordering')
}
verifyCatalog().catch(err => { console.error(err); process.exitCode = 1 })
