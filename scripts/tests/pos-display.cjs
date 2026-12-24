// Local-only tests. No production transactions, authentication or customer data.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const ts = require('typescript')
const { webcrypto } = require('node:crypto')
const vm = require('node:vm')
function load(file,deps={},globals={}) {
  const m={exports:{}}
  const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }}).outputText
  vm.runInNewContext(js,{module:m,exports:m.exports,crypto:webcrypto,TextEncoder,TextDecoder,btoa,atob,
    require:k=>deps[k],Uint8Array,DataView,...globals})
  return m.exports
}
const display=load('src/lib/pos-display.ts',{'./pos-buyback':load('src/lib/pos-buyback.ts')})
const link=load('src/lib/pos-display-link.ts')
async function reconnectTest(secret) {
  // A connection being torn down must not be reused for the next subscription.
  const clients=[]
  const timers=new Map()
  let i=0
  const doc={hidden:false}
  function createClient() {
    const fake={
      removed:false,
      channel(){return fake},
      on(event,options,receive){fake.receive=receive;return fake},
      subscribe(fn){queueMicrotask(()=>fn('SUBSCRIBED'));return fake},
      removeChannel(){fake.removed=true},
    }
    clients.push(fake)
    return fake
  }
  const api=load('src/lib/pos-display-link.ts',{'@supabase/supabase-js':{createClient}},{
    document:doc,process:{env:{}},
    setTimeout(fn,ms){timers.set(++i,{fn,ms});return i},
    clearTimeout(id){timers.delete(id)},
  })
  async function until(fn) {
    for(let k=0;k<100&&!fn();k++) await new Promise(r=>setTimeout(r,2))
    assert.ok(fn())
  }
  function tick(){
    assert.equal(timers.size,1)
    const [id,t]=[...timers.entries()][0]
    timers.delete(id); t.fn()
    return t.ms
  }
  let joined=0
  const delivered=[]
  const setup=api.connectTopic('temporary',()=>{})
  setup.close()
  const channel=api.connectDisplay(secret,m=>delivered.push(m.view),()=>joined++)
  await until(()=>joined===1)
  assert.ok(clients[0].removed&&!clients[1].removed)
  doc.hidden=true
  assert.equal(tick(),12000)
  assert.equal(clients.length,2)
  doc.hidden=false
  tick()
  await until(()=>joined===2)
  assert.ok(clients[1].removed)
  const pad=await api.displayCipher(secret)
  async function beat(view) {return {payload:{data:await pad.seal({kind:'ready',view})}}}
  await clients[1].receive(await beat('stale'))
  await clients[2].receive(await beat('active'))
  await until(()=>delivered.length===1)
  assert.deepEqual(delivered,['active'])
  assert.equal([...timers.values()][0].ms,12000)
  channel.retry()
  await until(()=>joined===3)
  assert.ok(clients[2].removed)
  await clients[3].receive(await beat('manual'))
  await until(()=>delivered.length===2)
  channel.close()
  channel.retry()
  assert.equal(timers.size,0)
  assert.ok(clients[3].removed)
  assert.deepEqual(delivered,['active','manual'])
  console.log('PASS separate invite and live sockets, silence recovery, manual retry, hidden tab, late messages, cleanup')
}
async function test(){
  const invite=await link.createInvite()
  const pad=await link.joinInvite(invite.fragment)
  const secret=await invite.unwrap(pad.wrapped)
  assert.equal(secret,pad.secret)
  await reconnectTest(secret)
  assert.ok(!invite.fragment.includes(secret))
  assert.match((await link.linkCode(secret)).code,/^\d{6}$/)
  await assert.rejects(link.joinInvite('old'))
  const unrelated=await link.createInvite()
  await assert.rejects(unrelated.unwrap(pad.wrapped))
  const [register,screen]=await Promise.all([secret,pad.secret].map(link.displayCipher))
  const items=[{id:'private',product_name:'商品',unit_price:1250,quantity:3,condition_rank:'A',deduction_reason:'private',cost:1234}]
  const bill=display.buyDisplay('ST-20261224-014',items)
  assert.equal(bill.total,3750)
  assert.equal(bill.number,'014')
  assert.ok(!/private|cost|商品|rank|price/.test(JSON.stringify(bill)))
  assert.equal(bill.lines.length,0)
  const message=await register.seal({kind:'show',view:'device',bill})
  assert.ok(!message.includes('商品'))
  assert.equal(await register.open(message),null)
  assert.equal(await screen.open('invalid'),null)
  assert.equal((await screen.open(message)).bill.total,3750)
  assert.equal(await screen.open(message),null)
  const first=await register.seal({kind:'show',bill})
  const last=await register.seal({kind:'show',bill:null})
  assert.equal((await screen.open(last)).bill,null)
  assert.equal(await screen.open(first),null)
  const sign={...bill,mode:'sign',request:'fresh'}
  const reply=await screen.seal({kind:'signature',view:'device',request:'fresh',png:'data:image/png;base64,iVBORw0KGgo'+'x'.repeat(600)})
  const data=await register.open(reply)
  assert.equal(display.matchesSignature(data,'device',sign),true)
  for(const other of [bill,null,{...sign,received:true},{...sign,request:'other'}])
    assert.ok(!display.matchesSignature(data,'device',other))
  assert.ok(!display.matchesSignature(data,'other',sign))
  assert.ok(!display.matchesSignature({...data,png:'data:text/html,'},'device',sign))
  const revision=rows=>display.signedRevision({updated_at:'1'},{id:'2'},rows)
  assert.notEqual(revision(items),revision([{...items[0],unit_price:1000}]))
  console.log('PASS QR, device isolation, reconnect frame order, privacy, totals, signature scope and stale edits')
}
test().catch(e=>{console.error(e); process.exitCode=1})
