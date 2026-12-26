// node scripts/tests/pos-ar.cjs [private import file outside git]
const fs = require('node:fs'), assert = require('node:assert/strict'), ts = require('typescript')
function load(path, imports = {}) {
  const src = ts.transpileModule(fs.readFileSync('src/'+path+'.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  new Function('exports', 'require', src)(exports, k => k === 'server-only' ? {} : imports[k] || require(k))
  return exports
}
const prices = load('lib/pos-prices')
const ar = load('lib/pos-ar', { '@/lib/pos-prices': prices })
const tenant = { id: 'local-tenant', slug: 'yamaguchi-cardshop', store_sale_round_unit: 10 }
const user = { id: 'staff', tenant_id: tenant.id }
let context = { user, tenant }, raw, movementFailure = false
const inventory = new Map(), movements = new Map()
const db = { from(name) {
  if (name === 'app_settings') return {
    insert(v) { assert.equal(v.tenant_id, tenant.id); raw = v.value; return {} },
    select() { return this }, eq() { return this }, maybeSingle() { return {data: raw ? {value:raw} : null} },
  }
  if (name === 'inventory_movements') return { upsert(rows) {
    if (movementFailure) return { error: {code:'test'} }
    for (const r of rows) { assert.equal(r.quantity,1); movements.set(r.id,r) }
    return {}
  }}
  assert.equal(name,'inventory_items')
  return {
    insert(rows) {
      if (rows.some(x => inventory.has(x.id))) return { error:{code:'23505'} }
      for (const r of rows) inventory.set(r.id,{...r, status:'in_stock',barcode:'S'+String(inventory.size+1).padStart(8,'0')})
      return {}
    },
    select() {return this}, eq(k,v) {if (k==='tenant_id') assert.equal(v,tenant.id);return this},
    in(k,ids) {return {data:ids.map(id=>inventory.get(id)).filter(Boolean)}},
    like(){return this},order(){return this},gt(k,id){this.cursor=id;return this},
    limit(n){return {data:[...inventory.values()].sort((a,b)=>a.id.localeCompare(b.id)).filter(r=>!this.cursor||r.id>this.cursor).slice(0,n)}},
  }
}}
const deps = {
  '@/lib/supabase/admin':{ createAdminClient:()=>db }, '@/lib/pos-ar':ar, '@/lib/pos-prices':prices,
  '@/lib/pos-operator':{resolveOperatorName:async()=> '担当者'},
  '@/lib/pos-auth': {requirePosUser:async()=>context}, 'next/cache':{revalidatePath:()=>{}},
}
const server = load('lib/pos-ar-server',deps)
const actions = load('actions/pos-ar',{...deps,'@/lib/pos-ar-server':server})
;(async()=>{
  assert.deepEqual(['A','B','C','D'].map(g=>ar.arPrice(1380,g)),[1380,1200,1100,690])
  assert.equal(ar.arPrice(380,'A'),370)
  assert.equal(ar.arPrice(1080,'A'),1080)
  assert.equal(ar.arPrice(2000,'A'),1900)
  assert.equal(ar.arPrice(2001,'A'),2000)
  assert.equal(server.parseArFile('[]'),null)
  assert.ok((await actions.importArBatch('[]')).error)
  const u={lot:'mock1',day:'12/18',line:1,cost:200}
  assert.notEqual(server.arId('a',u),server.arId('b',u))
  const sample=[{code:'M7',num:'081/078',name:'カメックス',series:'sample',base:1380,units:[u,{...u,line:2},{...u,line:3}]}]
  let cards=sample
  if(process.argv[2]){
    const file=fs.readFileSync(process.argv[2],'utf8')
    assert.equal((await actions.importArBatch(file)).error,null)
    cards=await server.arManifest(tenant.id)
    assert.ok(cards.length>0)
    assert.equal(new Set(cards.map(c=>c.code+c.num)).size,cards.length)
    const copies=cards.flatMap(c=>c.units)
    assert.equal(new Set(copies.map(x=>server.arId(tenant.id,x))).size,copies.length)
    assert.ok(copies.every(x=>Number.isSafeInteger(x.cost)&&x.cost>=0))
    assert.ok((await actions.importArBatch(file.replace('M7','M8'))).error)
  }else server.arManifest=async()=>sample
  for (const card of cards) {
    for (const [grade,rate] of Object.entries(ar.arRates)) {
      const step=card.base*rate < 100000 ? 10 : 100
      const price=ar.arPrice(card.base,grade)
      assert.equal(price,Math.min(card.base,Math.ceil(card.base*rate/(100*step))*step))
    }
  }
  const models=await server.arDisplay(tenant.id,cards)
  const c=models.find(c=>ar.arMatch(c,'ｍ７ ０８１/０７８'))
  assert.ok(c && ar.arMatch(c,'カメックス'))
  const [a,b,d]=c.units
  const first=[{id:a.id,grade:'A'}],second=[{id:b.id,grade:'B'}]
  context={user,tenant:{...tenant,slug:'different'}}
  assert.ok((await actions.saveArGrades(first)).error)
  context={user,tenant}
  for (const bad of [[],[...first,...first],[{...first[0],grade:'A-'}],[{...first[0],cost:1}],[{...first[0],id:server.arId('wrong',u)}]]) {
    assert.ok((await actions.saveArGrades(bad)).error)
  }
  assert.equal(inventory.size,0)
  assert.equal((await actions.saveArGrades(first)).rows[0].sale_price,1380)
  assert.ok(!inventory.has(b.id)&&!inventory.has(d.id))
  movementFailure=true
  assert.ok((await actions.saveArGrades(second)).error)
  movementFailure=false
  assert.equal((await actions.saveArGrades(second)).rows[0].sale_price,1200)
  assert.equal(inventory.size,2);assert.equal(movements.size,2)
  assert.notEqual(inventory.get(a.id).barcode,inventory.get(b.id).barcode)
  assert.equal(inventory.get(b.id).cost,b.cost)
  assert.ok((await actions.saveArGrades([{id:a.id,grade:'D'}])).error)
  assert.equal(inventory.get(a.id).condition_rank,'A')
  inventory.get(a.id).status='sold'
  assert.equal(ar.arCanPrint((await actions.saveArGrades(first)).rows[0]),false)
  assert.equal(ar.arCanPrint(inventory.get(b.id)),true)
  assert.equal(ar.arCanPrint(null),false)
  assert.equal(inventory.has(d.id),false)
  const rest=models.flatMap(c=>c.units).filter(x=>!inventory.has(x.id))
  for(let i=0;i<rest.length;i+=100) assert.ok((await actions.saveArGrades(rest.slice(i,i+100).map(x=>({id:x.id,grade:'C'})))).rows)
  const reloaded=await server.arDisplay(tenant.id,cards)
  assert.ok(reloaded.every(c=>c.units.every(u=>u.stock)))
  assert.equal(inventory.size,rest.length+2)
  assert.equal(movements.size,inventory.size)
  console.log('PASS AR: model lookup, per-copy grades, deferral, duplicate, conflict, retry, sold, pagination, tenant, prices, labels',inventory.size)
})().catch(e=>{console.error(e);process.exitCode=1})
