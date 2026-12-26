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
const tenant = {id:'yamaguchi', slug:'yamaguchi-cardshop',mode:'store',line_liff_id:'liff',line_channel_id:'channel',line_login_channel_id:'login'}
let user = {id:'staff',tenant_id:tenant.id,role:'staff'}
const rows = new Map()
let version = 0
const db = { from(table) {
  assert.ok(['app_settings','store_customers'].includes(table))
  const where = {}
  let insert,update,remove
  return {
    select() {return this},
    eq(k,v){where[k]=v; return this},
    in(k,ids) {
      assert.equal(table,'store_customers')
      assert.equal(where.tenant_id,tenant.id)
      return {data:[...customers.values()].filter(c=>c.tenant_id===where.tenant_id && ids.includes(c[k]))}
    },
    insert(data){insert=data; return this},
    update(data){update=data;return this},
    like(k,prefix){assert.equal(prefix,'pos-play-invite:yamaguchi:%');return this},
    lt(k){assert.equal(k,'updated_at');return this},
    delete(){remove=true;return this},
    then(resolve){resolve(this.maybeSingle())},
    maybeSingle(){
      if (table==='store_customers') {
        assert.equal(insert?.tenant_id ?? where.tenant_id,tenant.id)
        const current = [...customers.values()].find(c=>Object.keys(where).every(k=>c[k]===where[k]))
        if(insert) {
          if (customers.has(insert.id)) return {error:{code:'23505'}}
          const row={...insert,id:insert.id??crypto.randomUUID(),updated_at:String(++version)}
          customers.set(row.id,row)
          return {data:row}
        }
        if(update && current) Object.assign(current,update,{updated_at:String(++version)})
        return {data:current??null}
      }
      const key = insert?.key ?? where.key
      if (remove && !key) return {}
      assert.equal(insert?.tenant_id ?? where.tenant_id,tenant.id)
      assert.ok(key.startsWith('pos-play-invite:yamaguchi:') || ['pos-play-door:yamaguchi','pos-play-v1:yamaguchi','pos-play-ads-v1:yamaguchi'].includes(key))
      const current = rows.get(key)
      if (insert && current) return {error:{code:'23505'}}
      if ((update || remove) && (!where.updated_at || where.updated_at !== current?.updated_at)) return {data:null}
      if(remove) {rows.delete(key);return {data:current}}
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
const customers=new Map()
deps['@/lib/pos-play-invite']=load('lib/pos-play-invite',deps)
deps['@/lib/pos-play-board']=load('lib/pos-play-board',deps)
const entry=load('actions/pos-play-checkin',{
  ...deps,'@/lib/tenant':{getTenant:async()=>tenant},'@/lib/store-mode':load('lib/store-mode'),
  '@/lib/line-store':{verifyLiffIdToken:async(t,c)=>t.startsWith('good') && c==='login'?{userId:t}:null},
  '@/lib/pos-line-friendship':{storeFriendship:async(c,id,a)=>a==='friend'?'friend':'missing'},
})
async function checkIn(no) {
  const {id,url}=await entry.issuePlayInvite({size:2,no})
  assert.equal(url,'https://liff.line.me/liff?play='+id)
  assert.equal((await entry.playInviteStatus(id)).name,null)
  const data={id,idToken:'good'+customers.size,accessToken:'friend',name:'代表 テスト',address:'テスト住所'}
  assert.equal((await entry.playProfile(data)).size,2)
  assert.ok((await entry.checkInForPlay(data)).ok)
  assert.ok((await entry.checkInForPlay(data)).error)
  assert.equal((await entry.playInviteStatus(id)).name,data.name)
  return id
}
const api = load('actions/pos-play',deps)
const pub = load('lib/pos-play-ads-server',deps)
const edit = load('actions/pos-play-ads',{...deps,'@/lib/pos-play-ads-server':pub})
;(async()=>{
  const staff = user
  for (user of [null,{tenant_id:'other',role:'admin'}]) {
    assert.ok((await entry.issuePlayInvite({size:2})).error)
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
  assert.deepEqual(play.desks.map(d=>d.pairs),[[[1,2],[3,4]],[[5,6],[7,8]],[[9,10],[11,12]]])
  assert.deepEqual(play.suggestSeats({active:[{seats:[1,2]}]},4),[5,6,7,8])
  assert.deepEqual(play.suggestSeats({active:[{seats:[1,2]}]},2),[3,4])
  assert.ok((await run({kind:'start',seats:[1,2]})).error)
  const first=await entry.issuePlayInvite({size:2})
  const {id}=await entry.issuePlayInvite({size:2},first.id)
  assert.ok((await entry.playInviteStatus(first.id)).error)
  assert.ok((await run({kind:'start',seats:[1,2],invite:id})).error)
  const data={id,idToken:'good0',accessToken:'friend',name:'代表 テスト',address:'テスト住所'}
  for (const patch of [{idToken:'bad'},{accessToken:'missing'},{name:'  '},{address:'　'}])
    assert.ok((await entry.checkInForPlay({...data,...patch})).error)
  const old=rows.get('pos-play-invite:yamaguchi:'+id)
  old.value=JSON.stringify({...JSON.parse(old.value),expires:1})
  assert.ok((await entry.checkInForPlay(data)).error)
  assert.equal(customers.size,0)
  for (let i=0;i<6;i++) {
    const b = await read()
    const seats = play.suggestSeats(b,2)
    assert.deepEqual(seats,[2*i+1,2*i+2])
    const invite=await checkIn()
    assert.ok((await run({kind:'start',seats:[seats[0]],invite})).error)
    const results = await Promise.all([1,2].map(()=>api.changePlayBoard(b.version,{kind:'start',seats,invite})))
    assert.ok((await entry.playInviteStatus(invite)).error)
    assert.ok((await read()).active.at(-1).representative)
    assert.ok(!JSON.stringify(await read()).includes('テスト住所'))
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
  assert.equal(play.playView(partial).available,0)
  assert.ok((await run({kind:'leave',no:1,seat:3})).error)
  assert.ok((await run({kind:'start',no:7,seats:[1]})).error)
  await ok({kind:'leave',no:1})
  const invite=await checkIn(7)
  assert.ok((await run({kind:'start',seats:[2,1],invite})).error)
  const seated = await ok({kind:'start',no:7,seats:[2,1],invite})
  const nextId=(await entry.issuePlayInvite({size:2})).id
  assert.equal((await entry.playProfile({...data,id:nextId})).address,data.address)
  assert.ok((await entry.checkInForPlay({...data,id:nextId,address:'新しい住所'})).ok)
  assert.equal(customers.size,7)
  assert.equal([...customers.values()][0].address,'新しい住所')
  console.log('PASS 3 desks, facing pairs, LINE check-in, friend, address, returning visitor, queue binding, expiry and replay')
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
  rows.delete('pos-play-v1:yamaguchi')
  assert.equal(entry.playDoorUrl,undefined)
  assert.deepEqual(play.assignedDesks([12,1,4,5,8,9]),[
    {label:'入口側',seats:[1,4]},{label:'中央',seats:[5,8]},{label:'店内奥',seats:[9,12]},
  ])
  const door=crypto.randomUUID()
  rows.set('pos-play-door:yamaguchi',{value:door})
  const token={id:door,idToken:'good-self',accessToken:'friend'}
  const self=(idToken,action)=>entry.selfPlay({...token,idToken,action})
  const join=(size,profile)=>({kind:'join',size,profile})
  const profile={name:'代表 新規',address:'登録住所'}
  const open={kind:'open'},status={kind:'status'}
  for (const patch of [{id:crypto.randomUUID()},{idToken:'bad'},{accessToken:'missing'}])
    assert.ok((await entry.selfPlay({...token,action:join(2,profile),...patch})).error)
  for (const payload of [join(2),join(0,profile),join(13,profile),join(1,{...profile,address:'  '})])
    assert.ok((await self(token.idToken,payload)).error)
  assert.equal((await read()).next,1)
  assert.deepEqual((await self(token.idToken,join(4,profile))).view.own,{kind:'active',no:1,seats:[1,2,3,4]})
  assert.equal((await self(token.idToken,open)).view.own.no,1)
  assert.equal((await self(token.idToken,join(4))).view.own.no,1)
  assert.equal((await read()).names[1],profile.name)
  const other=await self('good0',open)
  assert.equal(other.profile.address,'新しい住所')
  assert.deepEqual(other.view,{own:null,ahead:0,available:8})
  const duplicates=await Promise.all([1,2].map(()=>self('good0',join(6))))
  assert.ok(duplicates.every(r=>r.view.own.no===2))
  const race=await Promise.all(['good1','good2'].map(t=>self(t,join(2))))
  assert.deepEqual(race.map(r=>r.view.own.kind).sort(),['active','waiting'])
  const queued=['good1','good2'][race.findIndex(r=>r.view.own.kind==='waiting')]
  const full=await read()
  assert.equal(new Set(full.active.flatMap(a=>a.seats)).size,12)
  assert.equal(full.waiting.length,1)
  assert.equal((await self('good3',join(4))).view.ahead,1)
  await self('good3',{kind:'cancel',no:4})
  assert.equal((await read()).waiting.length,2)
  await ok({kind:'leave',no:1})
  assert.deepEqual((await self(queued,status)).view.own,{kind:'active',no:4,seats:[1,2]})
  assert.equal((await self('good3',status)).view.own.kind,'waiting')
  assert.equal((await self('good4',join(2))).view.ahead,1)
  await self('good3',{kind:'cancel',no:5})
  assert.deepEqual((await self('good4',status)).view.own.seats,[3,4])
  assert.deepEqual((await self(token.idToken,open)).profile,profile)
  await ok({kind:'wait',size:2})
  await ok({kind:'leave',no:2})
  assert.equal((await self('good0',join(2))).view.ahead,1)
  assert.ok((await run({kind:'start',no:7,seats:[5,6]})).error)
  await ok({kind:'cancel',no:7})
  assert.deepEqual((await self('good0',status)).view.own.seats,[5,6])
  console.log('PASS fixed QR, LINE identity & profile, privacy, dedup, last pair race, FIFO, cancel, automatic seating')
  rows.get('pos-play-v1:yamaguchi').value='invalid'
  assert.ok((await api.readPlayBoard()).error)
  assert.ok((await api.changePlayBoard(null,{kind:'wait',size:2})).error)
  console.log('PASS POS play: tenant, validation, races, capacity, queue, checkout, ads, expiry, public fields')
})().catch(e=>{ console.error(e);process.exitCode=1 })
