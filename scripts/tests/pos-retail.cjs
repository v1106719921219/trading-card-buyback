// POSの売価だけを対象に、設定単位・通販上限・明細照合・保存前検証を確認する。
const fs = require('node:fs')
const ts = require('typescript')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
function load(file, deps = {}) {
  const exports = {}
  const js = ts.transpileModule(fs.readFileSync('src/'+file+'.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports', 'require', js)(exports, key => deps[key] ?? {})
  return exports
}
const pp = load('lib/pos-prices')
const ar = load('lib/pos-ar', { '@/lib/pos-prices': pp })
const tenant = { id: randomUUID(), slug:'yamaguchi-cardshop', store_sale_round_unit:10, price_source_tenant_id:randomUUID() }
const user = { id: randomUUID(), tenant_id:tenant.id }
const pricing = pp.pricingFromTenant(tenant)
const product = {id:randomUUID()}
const item = {id:randomUUID(), product_id:product.id, cost:350, status:'in_stock', allocation:'store', sale_price:300}
const manual = {id:randomUUID(),product_id:null,notes:null, cost:290, quantity:1, source_order_id:null}
const batch = {id:randomUUID(),product_id:null,notes:'ar:1'}
const calls = []
const db = {
  from(table) {
    if (table === 'security_audit_events' || table === 'inventory_movements') return {insert(){}}
    return {
      select(){return this},
      eq(key,value){if(key==='tenant_id')assert.equal(value,table==='products'?tenant.price_source_tenant_id:tenant.id);return this},
      in(key,ids){return {data:(table==='products' ? [product] : [manual]).filter(r=>ids.includes(r.id))}},
      maybeSingle(){return {data:item}},
      update(row){calls.push(row.sale_price);return this},
      insert(row){calls.push(row.sale_price);return this},
      single(){return {data:{id:manual.id,barcode:'S123'}}},
    }
  },
  rpc(name,args){calls.push(args.p_sale_price);return {data:item.id}}
}
const deps = {
  zod:require('zod'), 'next/cache':{revalidatePath(){}}, '@/lib/pos-prices':pp, '@/lib/pos-ar':ar,
  '@/lib/pos-ar-server':{AR_BATCH:'ar',arId:()=>batch.id,arManifest:async()=>[{base:480,units:[{}]}]},
  '@/lib/pos-catalog':{catalogTenantId:t=>t.price_source_tenant_id,heldInventoryIds:async()=>[],heldInventoryRequests:async()=>({}),
    loadCatalogProduct:async()=>({...product,retail_price:380}),transferInCost:async()=>({cost:350})},
  '@/lib/pos-sales':load('lib/pos-sales'), '@/lib/pos-receipt-stock':{MAX_RECEIPT_BATCH:25},
  '@/lib/pos-operator':{resolveOperatorName:async()=> 'test'},
  '@/lib/pos-auth':{requirePosUser:async()=>({user,tenant})},'@/lib/supabase/admin':{createAdminClient:()=>db},
}
const retail = load('lib/pos-retail',deps)
const actions = load('actions/pos-sales',{...deps,'@/lib/pos-retail':retail})
;(async()=>{
  for(const [value,expected] of [[0,0],[5,10],[80,80],[361,370],[999,1000],[1000,1000],[1001,1100],[1026,1100],[1100,1100],[10901,11000]]) {
    assert.equal(pp.enteredSale(value,pricing),expected)
    assert.equal(pp.enteredSale(expected,pricing),expected)
  }
  assert.equal(pp.enteredSale(1026,pricing,1080),1080)
  assert.equal(pp.enteredSale(1080,pricing,1080),1080)
  assert.equal(pp.enteredSale(361,pp.pricingFromTenant({...tenant,slug:'other'})),361)
  assert.equal(pp.storeSalePrice(930,pricing),1100)
  assert.equal(pp.storeSalePrice(350,pricing),390)
  assert.equal(pp.storeSalePrice(0,pricing),null)
  assert.deepEqual(await retail.retailCaps(tenant,[item,manual,batch]),{[batch.id]:480})
  const allocate = salePrice=>actions.allocateInventory({target:'store',itemId:item.id,quantity:1,salePrice})
  const receipt = salePrice=>actions.allocateReceipt({target:'store',orderId:null,lines:[{itemId:manual.id,quantity:1,cost:290,available:1,salePrice}]})
  const add = salePrice=>actions.addManualInventory({name:'sample',cost:260,quantity:1,salePrice})
  const transfer = salePrice=>actions.addTransferInInventory({productId:product.id,cost:350,quantity:1,salePrice})
  for(const act of [allocate,receipt,add,transfer,price=>actions.setInventorySalePrice(item.id,price)]) {
    const prev=calls.length
    assert.ok((await act(361)).error)
    assert.equal(calls.length,prev)
    const price=1100
    assert.ok(!(await act(price)).error)
    assert.equal(calls[prev],price)
  }
  item.notes='ar:1'
  item.id=batch.id
  assert.ok((await actions.setInventorySalePrice(item.id,500)).error)
  assert.ok(!(await actions.setInventorySalePrice(item.id,480)).error)
  assert.ok(!(await add(null)).error)
  assert.equal(calls.at(-1),null)
  console.log('PASS retail caps, tenant, AR, reference, allocation, receipt, edit, transfer, manual, null')
})().catch(e=>{console.error(e);process.exitCode=1})
