// node scripts/tests/pos-play.cjs
const fs = require('node:fs'), assert = require('node:assert/strict'), ts = require('typescript')
function load(file, deps = {}) {
  const source = ts.transpileModule(fs.readFileSync('src/' + file + '.ts','utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText
  const out = {}
  new Function('exports','require',source)(out, name => deps[name] ?? require(name))
  return out
}
const play = load('lib/pos-play')
const ads = load('lib/pos-play-ads')
const tenant = {id:'yamaguchi', slug:'yamaguchi-cardshop'}
let user = {tenant_id:tenant.id,role:'staff'}
const rows = new Map()
let version = 0
const db = { from(table) {
  assert.equal(table,'app_settings')
  const where = {}
  let insert,update
  return {
    select() {return this},
    eq(k,v){where[k]=v; return this},
    insert(data){insert=data; return this},
    update(data){update=data;return this},
    maybeSingle(){
      const key = insert?.key ?? where.key
      assert.equal(insert?.tenant_id ?? where.tenant_id,tenant.id)
      assert.ok(['pos-play-v1:yamaguchi','pos-play-ads-v1:yamaguchi'].includes(key))
      const current = rows.get(key)
      if (insert && current) return {error:{code:'23505'}}
      if (update && (!where.updated_at || where.updated_at !== current?.updated_at)) return {data:null}
      if (insert || update) rows.set(key,{...current,...insert,...update,updated_at:String(++version)})
      return {data:rows.get(key) ?? null}
    }
  }
}}
const deps = {
  'server-only':{}, '@/lib/pos-play':play,'@/lib/pos-play-ads':ads,
  '@/lib/pos-auth':{requirePosUser:async roles => (!user || (roles && !roles.includes(user.role))) ? {} : {tenant,user}},
  '@/lib/supabase/admin':{createAdminClient:()=>db},
}
const api = load('actions/pos-play',deps)
const pub = load('lib/pos-play-ads-server',deps)
const edit = load('actions/pos-play-ads',{...deps,'@/lib/pos-play-ads-server':pub})
;(async()=>{
  const staff = user
  for (user of [null,{tenant_id:'other',role:'admin'}]) {
    assert.ok((await api.readPlayBoard()).error)
    assert.ok((await api.changePlayBoard(null,{kind:'wait',size:1})).error)
    assert.ok((await edit.savePlayAds(null,ads.defaultAds)).error)
  }
  user=staff
  assert.ok((await edit.savePlayAds(null, ads.defaultAds)).error)
  assert.equal(rows.size,0)
  const read = async () => (await api.readPlayBoard()).board
  const run = async cmd => api.changePlayBoard((await read()).version,cmd)
  const ok = async cmd => { const {board,error} = await run(cmd); assert.ok(board,error); return board }
  for (const seats of [[],[1,1],[0],[13],[1.5]]) assert.ok((await run({kind:'start',seats})).error)
  for (const size of [-1,0,1.5,13]) assert.ok((await run({kind:'wait',size})).error)
  for (let i=0;i<6;i++) {
    const b = await read()
    const seats = play.suggestSeats(b,2)
    assert.deepEqual(seats,[2*i+1,2*i+2])
    const results = await Promise.all([1,2].map(()=>api.changePlayBoard(b.version,{kind:'start',seats})))
    assert.equal(results.filter(r=>r.board).length,1)
    assert.ok((await api.changePlayBoard(b.version,{kind:'wait',size:1})).error)
  }
  assert.equal((await read()).active.length,6)
  assert.deepEqual(play.suggestSeats(await read(),1),[])
  assert.ok((await run({kind:'start',seats:[1]})).error)
  await ok({kind:'wait',size:2})
  await ok({kind:'wait',size:1})
  const partial = await ok({kind:'leave',no:1,seat:1})
  assert.deepEqual(partial.active[0].seats,[2])
  assert.deepEqual(play.suggestSeats(partial,1),[])
  assert.ok((await run({kind:'leave',no:1,seat:3})).error)
  assert.ok((await run({kind:'start',no:7,seats:[1]})).error)
  await ok({kind:'leave',no:1})
  const seated = await ok({kind:'start',no:7,seats:[2,1]})
  assert.equal(seated.active.at(-1).no,7)
  assert.equal(seated.waiting[0].no,8)
  await ok({kind:'cancel',no:8})
  assert.ok((await run({kind:'cancel',no:8})).error)
  assert.equal((await read()).waiting.length,0)
  user={...staff,role:'manager'}
  const custom = structuredClone(ads.defaultAds)
  custom.buy.enabled=false
  custom.buy.title='公開しない'
  custom.sale.until='2026-12-26'
  assert.equal(ads.visibleAds(custom,Date.parse('2026-12-26T14:59:59Z')).length,1)
  assert.equal(ads.visibleAds(custom,Date.parse('2026-12-26T15:00:00Z')).length,0)
  custom.sale.until=''
  assert.ok((await edit.savePlayAds(null,custom)).version)
  assert.ok((await edit.savePlayAds(null,custom)).error)
  const output = await pub.publishedAds(tenant.id)
  assert.deepEqual(output.ads,[{kind:'sale',title:custom.sale.title,body:custom.sale.body}])
  assert.deepEqual(Object.keys(output).sort(),['ads','fetchedAt'])
  assert.equal((await read()).active.length,6)
  rows.get('pos-play-v1:yamaguchi').value='invalid'
  assert.ok((await api.readPlayBoard()).error)
  assert.ok((await api.changePlayBoard(null,{kind:'wait',size:2})).error)
  console.log('PASS POS play: tenant, validation, races, capacity, queue, checkout, ads, expiry, public fields')
})().catch(e=>{ console.error(e);process.exitCode=1 })
