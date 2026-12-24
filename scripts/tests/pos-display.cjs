// Local-only tests. No production transactions, authentication or customer data.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const ts = require('typescript')
const { webcrypto } = require('node:crypto')
const vm = require('node:vm')
function load(file,deps={}) {
  const m={exports:{}}
  const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
  }}).outputText
  vm.runInNewContext(js,{module:m,exports:m.exports,crypto:webcrypto,TextEncoder,TextDecoder,btoa,atob,
    require:k=>deps[k],Uint8Array,DataView})
  return m.exports
}
const display=load('src/lib/pos-display.ts',{'./pos-buyback':load('src/lib/pos-buyback.ts')})
const link=load('src/lib/pos-display-link.ts')
async function test(){
  const invite=await link.createInvite()
  const pad=await link.joinInvite(invite.fragment)
  const secret=await invite.unwrap(pad.wrapped)
  assert.equal(secret,pad.secret)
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
  assert.ok(!/private|cost/.test(JSON.stringify(bill)))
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
