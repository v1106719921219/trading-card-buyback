// Offline test of the new, opt-in inbox. No real messages or production writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const {randomUUID}=require('node:crypto')
const env={LINE_CHANNEL_ID:'2000740043',LINE_CHANNEL_SECRET:'mock',NEXT_PUBLIC_LIFF_ID:'2011335597-TeRNC7Jm',ORDER_ACCESS_SECRET:'a'.repeat(40)}
const hook='https://discord.com/api/webhooks/'+'1'.repeat(19)+'/'+'x'.repeat(60)
env.VERCEL_ENV='production'
env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL=hook
const discordMessages=new Map()
let notices=[],discordStatus=200,displayName=' テスト利用者 🌸 '
let profileCalls=0, profileError=false
let collisions=1
let replyBatch=[]
let staff=null, inbox=[], replies=[], pushes=[],fail=false
let orders=[],linesDB=[],kyc=true,backup=[],failItems=false
let kycExpiresAt=null
const line='U'+'c'.repeat(32)
const registryTables = {corporate_registrations:[],corporate_registration_files:[]}
function table(name){
  assert(registryTables[name] || ['line_sessions','offices','orders','order_items'].includes(name))
  const conditions=[]
  const offices=Object.entries(logic.branches).map(([place,b])=>({id:b.office,tenant_id:place==='chiba'?logic.chiba:logic.quadra,
    address:b.region+'見本',postal_code:'000-0000',phone:'000-0000-0000',name:b.name,is_active:true}))
  const rows=()=>registryTables[name] ? registryTables[name] : name==='offices'?offices:name==='orders'?orders.map(r=>Object.assign(r,{order_items:linesDB.filter(l=>l.order_id===r.id).map(l=>({...l,product:[...products,...chibaProducts].find(p=>p.id===l.product_id)}))})):inbox
  let patch,del=false,sortKey,descending,cap
  const query={
    select(){return query},is(k,v){conditions.push(r=>r[k]===v);return query},not(k){conditions.push(r=>r[k]!=null);return query},eq(k,v){conditions.push(r=>r[k]===v);return query},gt(k,v){conditions.push(r=>r[k]>v);return query},
    neq(k,v){conditions.push(r=>r[k]!=null && r[k]!==v);return query},lt(k,v){conditions.push(r=>r[k]<v);return query},like(k,v){conditions.push(r=>r[k].startsWith(v.slice(0,-1)));return query},
    in(k,values){conditions.push(r=>values.includes(r[k]));return query},order(k,options){sortKey=k;descending=options?.ascending===false;return query},limit(n){cap=n;return query},
    update(value){patch=value;return query},delete(){del=true;return query},
    insert(data){
      if(registryTables[name]){registryTables[name].push(data);return {error:null}}
      if(name==='orders'){
        assert(!orders.some(r=>r.id===data.id))
        orders.push({channel:"online",applicant_type:"individual",...data,tracking_number:null,updated_at:new Date().toISOString(),order_number:'BB-'+(orders.length+1),created_at:new Date().toISOString()})
        return {error:null}
      }
      if(name==='order_items'){
        if(failItems)return {error:{code:'fixture'}}
        linesDB.push(...data);return {error:null}
      }
      if(data.id&&inbox.some(r=>r.id===data.id))return {error:{code:"23505"}}
      if(collisions>0){collisions--;return {error:{code:"23505"}}}inbox.push({id:randomUUID(),...data,created_at:new Date().toISOString()});return {error:null}},
    single(){return query.maybeSingle()},
    async maybeSingle(){const x=await query;return {data:x.data[0]??null}},
    then(done){
      let hit=rows().filter(r=>conditions.every(f=>f(r)))
      if(sortKey)hit.sort((a,b)=>String(a[sortKey]).localeCompare(String(b[sortKey]))*(descending?-1:1))
      if(cap)hit=hit.slice(0,cap)
      if(del)inbox=inbox.filter(r=>!hit.includes(r));if(patch)hit.forEach(r=>Object.assign(r,patch));done({data:structuredClone(hit),count:hit.length})}
  };return query
}
let swaps=0
async function rpc(name,{p_tenant,p_order,p_items}){
 assert.equal(name,'replace_owned_order_items')
 const found=orders.find(o=>o.id===p_order&&o.tenant_id===p_tenant)
 assert.equal(found.status,'承認待ち')
 swaps++
 linesDB=linesDB.filter(l=>l.order_id!==p_order)
 for(const item of p_items){
   const product=[...products,...chibaProducts].find(p=>p.id===item.product_id)
   linesDB.push({...item,order_id:p_order,tenant_id:p_tenant,product_name:product.name})
 }
 found.total_amount=p_items.reduce((n,i)=>n+i.unit_price*i.quantity,0)
 return {error:null}
}
const main={from:table,rpc},other={from:table,rpc:async(name,params)=>{
 if(name!=='square_line_products')return rpc(name,params)
 assert(params.p_catalog.every(p=>products.some(q=>q.id===p.id&&q.price===p.price)))
 if(params.p_order)return rpc('replace_owned_order_items',{p_order:params.p_order,p_items:params.p_lines,p_tenant:logic.chiba})
 return {data:params.p_catalog.length}
}}
const fixtures={
 'next/server':{after:fn=>fn()},
 '@/lib/google-sheets':{appendOrderToSheet:async o=>backup.push(o)},
 '@/lib/line-verify':{verifyLineIdToken:async t=>t==='valid'?{userId:line}:t==='other'?{userId:'U'+'2'.repeat(32)}:null},
 '@/actions/kyc':{checkKycForApply:async()=>kyc?'verified':'none'},
 '@/lib/kyc/shared-approval':{findApprovedKyc:async()=>kyc?{id:'proof',id_document_type:'passport',expires_at:kycExpiresAt}:null,
   recordSharedApproval:async()=>'proof',recordChibaApproval:async()=>'shared'},
 '@/lib/corporate':{hasCorporateAccess:async()=>true,MAX_REGISTRY_FILE_BYTES:10485760,MAX_REGISTRY_FILES_TOTAL:24,
   sameCorporate:(a,b)=>a.corporate_name===b.corporate_name&&a.prefecture===b.prefecture&&a.address===b.address,
   findApprovedCorporateRegistration:async(db,tenant,uid,c)=>registryTables.corporate_registrations.find(x=>x.status==='approved'&&x.tenant_id===tenant&&x.line_user_id===uid&&x.corporate_name===c.corporate_name)},'@/lib/corporate-ai-review':{},
 '@sentry/nextjs':{suppressTracing:fn=>fn()},
 'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>main,createChibaAdminClient:()=>other},
 '@/lib/security':{requireRole:async()=>({user:staff})},
 '@/lib/tenant':{getTenant:async()=>({id:logic.quadra,slug:'quadra'})},
 '@/lib/line':{getChannelAccessToken:async()=>'mock',getLineProfile:async(uid,options)=>{
    profileCalls++
    assert.equal(uid,customer)
    assert.equal(options.token,'mock')
    if(profileError)throw Error('profile unavailable')
    return {displayName,pictureUrl:'not-for-browser'}
  },replyMessage:async(t,m)=>{replyBatch=m;replies.push(...m.filter(x=>x.type==='text').map(x=>x.text))},sendTextMessage:async(t,m)=>replies.push(m)},
 '@/lib/public-price-catalog':{publicPriceCatalog:async client=>({products:client===main?products:chibaProducts})},
 '@/lib/shared-rate-limit':{limitPublicRequest:async()=>true}
}
function load(name){
 if(fixtures[name])return fixtures[name]
 if(!name.startsWith('@/'))return require(name)
 const source=ts.transpileModule(fs.readFileSync('src/'+name.slice(2)+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const out={}
 new Function('exports','require','process','fetch',source)(out,key=>load(key.replace(/^\.\//,'@/lib/square-line/')),{env},async(url,req)=>{
   if(url===hook+'?wait=true'){
     const multipart=req.body instanceof FormData
     const file=multipart?await req.body.get('files[0]').text():null
     notices.push({body:JSON.parse(multipart?req.body.get('payload_json'):req.body),file,method:req.method,redirect:req.redirect})
     const msg={id:'1234567891234567'+String(notices.length).padStart(3,'0'),content:notices.at(-1).body.content}
     discordMessages.set(msg.id,msg)
     return Response.json(msg,{status:discordStatus})
   }
   if(url.startsWith(hook+'/messages/')){
     const msg=discordMessages.get(url.split('/').at(-1))
     assert(msg)
     if(req.method==='PATCH'){
       const patch=JSON.parse(req.body)
       assert.deepEqual(patch.allowed_mentions,{parse:[]})
       assert.deepEqual(patch.content.split('\n').slice(1),msg.content.split('\n').slice(1))
       msg.content=patch.content
     }
     return Response.json(msg)
   }
   assert.equal(url,'https://api.line.me/v2/bot/message/push')
   pushes.push({body:JSON.parse(req.body),key:req.headers['X-Line-Retry-Key']})
   return new Response(null,{status:fail?503:200})
 })
 return fixtures[name]=out
}
const logic=load('@/lib/square-line/estimate'),handler=load('@/lib/square-line/inbox'),links=load('@/lib/square-line/handoff')
const actions=load('@/actions/line-estimates'),entry=load('@/app/api/public/line-estimate/route')
const products=Array.from({length:301},(_,i)=>({name:'商品'+i,category:{name:'カード'},subcategory:{name:'シュリンク付きBOX'},model_number:null,set_number:'M1',max_quantity:100,price:200+i,id:randomUUID()}))
const chibaProducts=products.slice(0,60).map(p=>({...p,id:randomUUID(),set_number:null}))
const cart=products.slice(0,60).map(p=>[p.id,2,p.price])
const selected=logic.selection(cart,products)
assert.equal(logic.selection([cart[0],cart[0]],products),null)
assert.equal(logic.selection([[products[0].id,2,99]],products),null)
assert.equal(logic.remap(selected,[...chibaProducts,chibaProducts[0]],true),null)
assert.equal(logic.remap(selected,[],true),null)
assert.equal(logic.selection(products.map(p=>[p.id,1,p.price]),products).length,301)
const id=randomUUID()
assert.doesNotMatch(links.approvalText(id,'tokyo',selected),/千葉|ヤマト/)
assert.doesNotMatch(links.approvalText(id,'yamaguchi',selected),/千葉|ヤマト/)
const customer='U'+'b'.repeat(32)
async function mainTest(){
 const request=new Request('https://example.invalid/api/public/line-estimate',{method:'POST',headers:{host:'example.invalid',origin:'https://example.invalid','content-type':'application/json'},body:JSON.stringify(cart)})
 const draft=await entry.POST(request.clone())
 assert.equal(draft.status,200)
 const {text}=await draft.json()
 assert.equal(inbox[0].state,'ks_new')
 inbox[0].state='ks_draft' // unexpired draft from the previous release
 const code=logic.reference(inbox[0].id)
 assert.equal(collisions,0)
 assert.match(text,/^査定申込\n申込番号 [A-F0-9]{8}\n/)
 assert(text.includes(code))
 assert.match(text,/60種類・計120点\n買取予定額 27,540円$/)
 assert(text.includes('全明細は申込画面で確認'))
 assert(encodeURIComponent(text).length<=1350)
 const event={mode:'active',source:{type:'user',userId:customer},message:{text},replyToken:'mock'}
 for(const value of ['質問','連携 abc','見積番号 123','査定申込']){
   assert.equal(await handler.acceptEstimate({...event,message:{text:value}},logic.quadra),false)
 }
 assert.equal(await handler.acceptEstimate(event,logic.chiba),false)
 assert.equal(await handler.acceptEstimate({...event,source:{...event.source,type:'group'}},logic.quadra),false)
 assert.equal(replies.length,0)
 assert.equal(notices.length,0)
 await handler.acceptEstimate(event,logic.quadra)
 const notice=notices[0]
 assert.equal(notice.method,'POST')
 assert.equal(notice.redirect,'error')
 assert.deepEqual(notice.body.allowed_mentions,{parse:[]})
 assert(notice.body.content.includes(code))
 assert(replies[0].includes(code))
 assert(notice.file.includes(code))
 for(const item of selected){
   const details=item.name+' M1'
   assert(notice.file.includes(details))
   assert(replies[0].includes(details))
 }
 assert.match(notice.body.content,/LINE名　`テスト利用者 🌸`/)
 assert.match(notice.body.content,/60種類・計120点/)
 assert(notice.body.content.includes('27,540円'))
 assert(notice.body.content.includes('https://kaitorisquare.com/admin/orders#line-estimates'))
 assert(!JSON.stringify(notices).includes(customer))
 assert(!JSON.stringify(notices).includes('not-for-browser'))
 await handler.acceptEstimate(event,logic.quadra)
 assert.equal(notices.length,1)
 assert.equal(profileCalls,1)
 profileCalls=0
 console.log('PASS pending-only Discord notification, LINE name, total, staff link and duplicate prevention')
 assert.match(replies[0],/まだ確定していません/)
 assert.match(replies[0],/60種類・計120点\n買取予定額 27,540円/)
 assert(!JSON.stringify(inbox).includes(customer))
 assert.equal(await actions.getEstimates(),null)
 staff={id:'staff',tenant_id:logic.chiba}
 assert.equal(await actions.getEstimates(),null)
 assert.equal(profileCalls,0)
 staff={id:'staff',tenant_id:logic.quadra}
 const rows=await actions.getEstimates()
 assert.equal(rows.length,1)
 assert(!JSON.stringify(rows).includes('raw_text'))
 assert.equal(rows[0].lineName,'テスト利用者 🌸')
 assert(!JSON.stringify(rows).includes(customer))
 assert(!JSON.stringify(rows).includes('not-for-browser'))
 assert.equal(profileCalls,1)
 profileError=true
 assert.equal((await actions.getEstimates())[0].lineName,null)
 profileError=false
 assert.equal(pushes.length,0)
 console.log('PASS pending LINE name, tenant isolation, minimal fields and fallback')
 fail=true
 const ref=rows[0].id
 assert((await actions.decideEstimate(ref,'chiba')).error)
 assert((await actions.decideEstimate(ref,'tokyo')).error)
 fail=false
 assert((await actions.decideEstimate(ref,'chiba')).success)
 assert.equal(pushes.length,2)
 assert.deepEqual(pushes[0],pushes[1])
 assert.equal(pushes[0].body.to,customer)
 const msg=pushes[1].body.messages[0].text
 assert.equal(logic.branches.chiba.name,'千葉')
 assert.doesNotMatch(msg,/千葉店/)
 assert.match(msg,/発送先　千葉\n買取・振込は千葉が担当します。[\s\S]*必ずヤマト運輸/)
 const url=new URL(msg.split('\n').find(l=>l.startsWith('https://')))
 assert(url.href.length<=1950&&!url.href.includes(customer))
 const data=await links.prefill(logic.chiba,url.searchParams.get('office_id'),url.searchParams.get('ks_prefill'))
 assert.deepEqual(data,chibaProducts.map(p=>({id:p.id,qty:2,price:p.price})))
 assert.equal(inbox[0].raw_text,null)
 assert((await actions.decideEstimate(ref,'chiba')).error)
 assert.equal(pushes.length,2)
 assert.equal((await actions.getEstimates()).length,0)
 const legacyCode=randomUUID().replaceAll('-','')
 table('line_sessions').insert({tenant_id:logic.quadra,line_user_id:'ks:'+legacyCode,state:'ks_draft',parsed_items:selected})
 const old='査定申込\n見積番号 '+legacyCode+'\n60種類　概算合計 27,540円'
 await handler.acceptEstimate({...event,message:{text:old.replace('27,540円','27,541円')}},logic.quadra)
 assert.match(replies.at(-1),/内容が異なります/)
 assert.equal(notices.length,1)
 profileError=true
 discordStatus=503
 const errors=[]
 const log=console.error
 try {
   console.error=(...args)=>errors.push(args)
   await handler.acceptEstimate({...event,message:{text:old}},logic.quadra)
 } finally { console.error=log }
 assert.equal(notices.length,2)
 assert.match(notices[1].body.content,/未取得/)
 assert.equal(errors.length,1)
 assert.equal(errors[0].at(-1),503)
 assert(!JSON.stringify(errors).includes(hook))
 profileError=false
 discordStatus=200
 assert.match(replies.at(-1),/60種類・計120点\n買取予定額 27,540円/)
 assert.doesNotMatch(replies.at(-1),/概算/)
 assert.equal((await actions.getEstimates()).length,1)
 const notify=load('@/lib/square-line/discord').notifyPendingEstimate
 env.VERCEL_ENV='preview'
 await notify(id,customer,selected)
 env.VERCEL_ENV='production'
 delete env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL
 await notify(id,customer,selected)
 assert.equal(notices.length,2)
 env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL=hook
 displayName='`\n@everyone <@123>\u202e'
 await notify(id,customer,selected)
 assert.equal(notices.length,3)
 assert(!notices[2].body.content.includes('@'))
 assert.equal(notices[2].body.content.split('\n')[1],'LINE名　`｀ ＠everyone <＠123>`')
 console.log('PASS Discord isolation, safe name formatting and continued intake on notification failure')
 const small=await entry.POST(new Request(request,{body:JSON.stringify(cart.slice(0,3))}))
 const concurrent={...event,message:await small.json()}
 inbox.at(-1).state="ks_draft"
 const short=logic.reference(inbox.at(-1).id)
 assert(concurrent.message.text.includes('申込番号 '+short))
 assert(!concurrent.message.text.includes('ほか'))
 const lines=['商品0 M1\n200円 × 2点 ＝ 400円','商品1 M1\n201円 × 2点 ＝ 402円','商品2 M1\n202円 × 2点 ＝ 404円']
 await handler.acceptEstimate({...event,message:{text:concurrent.message.text.replace('商品0','商品X')}},logic.quadra)
 assert.match(replies.at(-1),/内容が異なります/)
 assert.equal(notices.length,3)
 assert.equal(inbox.at(-1).state,'ks_draft')
 await Promise.all([handler.acceptEstimate(concurrent,logic.quadra),handler.acceptEstimate(concurrent,logic.quadra)])
 assert.equal(notices.length,4)
 assert.equal(notices[3].file,null)
 for(const body of [concurrent.message.text,notices[3].body.content,replies.find(x=>x.includes(short))]){
   for(const line of lines)assert(body.includes(line))
   assert(body.includes(short)&&body.includes('1,206円')&&body.includes('3種類・計6点'))
 }
 const details=load('@/lib/square-line/receipt')
 const all=logic.selection(products.map(p=>[p.id,2,p.price]),products)
 const pages=details.replyTexts(id,all)
 assert(pages.length>1 && pages.length<=5 && pages.every(x=>x.length<5000))
 assert(details.detailRows(all).every(x=>pages.join('\n').includes(x)))
 const huge=Array.from({length:500},(_,i)=>({...all[0],name:'長い商品名'.repeat(20)+i}))
 const largeId=randomUUID()
 const shortReply=details.replyTexts(largeId,huge,true)
 assert.equal(shortReply.length,1)
 assert.doesNotMatch(shortReply[0],/長い商品名|明細|https:/)
 const result=details.replyTexts(largeId,huge)
 const receipt=load('@/app/api/public/line-estimate/receipt/route')
 const urlLarge=result[0].split('\n').at(-1)
 assert.match(urlLarge,/^https:\/\/kaitorisquare.com\/api\/public\/line-estimate\/receipt\?t=/)
 const entryLarge={updated_at:new Date().toISOString(),id:largeId,tenant_id:logic.quadra,line_user_id:'ks:'+logic.reference(largeId),created_at:new Date().toISOString(),state:'ks_draft',parsed_items:huge}
 inbox.push(entryLarge)
 assert.equal((await receipt.GET(new Request(urlLarge))).status,404)
 entryLarge.state='ks_sent_tokyo'
 assert.equal((await receipt.GET(new Request(urlLarge+'x'))).status,404)
 const largeResponse=await receipt.GET(new Request(urlLarge))
 assert.equal(largeResponse.status,200)
 assert.equal(await largeResponse.text(),details.receiptText(largeId,huge))
 console.log('PASS consistent short reference, complete itemization, long receipts, legacy QR, collision retry and tamper rejection')
 assert.equal(inbox.filter(row=>row.state==='ks_pending').length,2)
 console.log('PASS single staff notification for concurrent LINE submissions')
 const [quiet,withNotice]=inbox.filter(row=>row.state==='ks_pending')
 const countBefore=pushes.length
 staff={id:'other',tenant_id:logic.chiba}
 assert((await actions.decideEstimate(quiet.id,'reject_silent')).error)
 assert((await actions.decideEstimate(withNotice.id,'reject')).error)
 staff={id:'staff',tenant_id:logic.quadra}
 assert((await actions.decideEstimate(withNotice.id,'unsupported')).error)
 assert((await actions.decideEstimate(ref,'reject')).error)
 assert((await actions.decideEstimate(quiet.id,'reject_silent')).success)
 assert.equal(quiet.state,'ks_rejected')
 assert.equal(quiet.raw_text,null)
 assert((await actions.decideEstimate(quiet.id,'tokyo')).error)
 assert((await actions.decideEstimate(quiet.id,'reject')).error)
 assert.equal(pushes.length,countBefore)
 fail=true
 assert((await actions.decideEstimate(withNotice.id,'reject')).error)
 assert.equal(withNotice.state,'ks_sending_reject')
 assert.equal((await actions.getEstimates())[0].retryReject,true)
 for(const place of ['close','reject_silent','tokyo','yamaguchi','chiba']){
   assert((await actions.decideEstimate(withNotice.id,place)).error)
 }
 fail=false
 assert((await actions.decideEstimate(withNotice.id,'reject')).success)
 assert.equal(withNotice.state,'ks_rejected_notified')
 assert.equal(withNotice.raw_text,null)
 assert.deepEqual(pushes.at(-1),pushes.at(-2))
 assert.equal(pushes.at(-1).body.to,customer)
 assert.equal(pushes.at(-1).body.messages[0].text,logic.rejectionText(withNotice.id))
 assert.match(pushes.at(-1).body.messages[0].text,/発送しないでください/)
 assert.doesNotMatch(pushes.at(-1).body.messages[0].text,/https|発送先|ks_prefill/)
 assert((await actions.decideEstimate(withNotice.id,'reject')).error)
 assert.equal(pushes.length,countBefore+2)
 assert.equal(notices.length,4)
 assert.equal((await actions.getEstimates()).length,0)
 const race=structuredClone(withNotice)
 race.id=randomUUID()
 race.raw_text=load('@/lib/signed-payload').encryptSecret(customer,'estimate:'+race.id)
 race.state='ks_pending'
 inbox.push(race)
 const results=await Promise.all([actions.decideEstimate(race.id,'reject'),actions.decideEstimate(race.id,'chiba')])
 assert.equal(results.filter(r=>r.success).length,1)
 assert.equal(pushes.length,countBefore+3)
 assert.equal(race.raw_text,null)
 console.log('PASS silent/LINE rejection, preview, tenant isolation, retry safety and approval race')
 const {submitLineIntake,beginLineIntake}=load('@/actions/line-intake')
 const input={line_id_token:'valid',items:selected.slice(0,3).map(i=>({product_id:i.id,unit_price:i.price,quantity:i.qty})),
   customer:{customer_name:'テスト太郎',customer_line_name:'テスト',customer_birth_date:'1990-01-01',customer_occupation:'会社員',
    customer_prefecture:'東京都',customer_address:'見本住所',customer_not_invoice_issuer:true,invoice_issuer_number:'',
    bank_name:'テスト銀行',bank_branch:'見本支店',bank_account_type:'普通',bank_account_number:'1234567',bank_account_holder:'テストタロウ'}}
 const {lineMessages}=load('@/lib/square-line/menu')
 const editLabel='📋 申込内容を確認・変更する',trackLabel='🚚 追跡番号を登録する',helpLabel='💬 スタッフに相談する'
 function buttons(batch,labels){
   assert(batch.length<=5)
   const last=batch.at(-1)
   assert.equal(last.type,'template')
   assert.equal(last.template.type,'buttons')
   assert(last.altText.length<=400 && last.template.text.length<=60 && last.template.title.length<=40)
   const actions=last.template.actions
   assert.deepEqual(actions.map(a=>a.label),labels)
   assert(actions.every(a=>a.type==='uri' && a.label.length<=20 && a.uri.length<=1000 && new URL(a.uri).protocol==='https:'))
   assert(!JSON.stringify(batch).includes(customer))
   assert(!batch.some(m=>m.text?.includes('liff.line.me')))
   return actions.map(a=>new URL(a.uri))
 }
 const five=lineMessages(id,['1','2','3','4','5'],{stage:'approved',place:'tokyo',order:'BB-1'})
 assert.equal(five.length,5)
 assert.equal(five.at(-1).quickReply.items.length,3)
 assert.equal(five.map(x=>x.text).join(''),'12345')
 const {saveTracking}=load('@/lib/order-tracking')
 const shipment=(o,input,owner=line)=>saveTracking(main,{column:'line_user_id',value:owner},o.order_number,input)
 async function collect(){
   const before=notices.length
   const message=await (await entry.POST(new Request(request.clone().url,{method:'POST',headers:request.headers,body:JSON.stringify(cart.slice(0,3))}))).json()
   const ticket=inbox.at(-1)
   await handler.acceptEstimate({...event,message},logic.quadra)
   assert.equal(ticket.state,'ks_collect')
   assert.equal(notices.length,before)
   assert.equal(replyBatch.length,2)
   const summary=replyBatch[0].text
   assert.match(summary,/3種類・計6点\n買取予定額 1,206円/)
   assert.match(summary,/下のボタン.*お客様情報.*1時間有効.*\n.*承認後.*発送先.*\n.*届いてから.*追跡番号/)
   assert.doesNotMatch(summary,/商品[0-9]|×|小計|https:/)
   assert.equal(replyBatch[1].template.title,'申込番号 '+logic.reference(ticket.id))
   const [url]=buttons(replyBatch,['📋 お客様情報を入力する',helpLabel])
   assert(!url.href.includes(customer))
   return {ticket,token:url.searchParams.get('ks_start')}
 }
 const oldDraft=await entry.POST(request.clone())
 assert.equal(oldDraft.status,200)
 const prior=inbox.at(-1)
 const oldText=details.requestText(logic.reference(prior.id),prior.parsed_items,true).replace('申込番号 ','見積番号 ')
 assert(oldText.includes('全明細は受付後に返信'))
 for(let n=0;n<2;n++){
   await handler.acceptEstimate({...event,message:{text:oldText}},logic.quadra)
   assert.equal(prior.state,'ks_collect')
   assert.equal(replyBatch.length,2)
   assert.match(replyBatch[0].text,/60種類・計120点/)
   assert.doesNotMatch(replyBatch[0].text,/商品[0-9]|×/)
   buttons(replyBatch,['📋 お客様情報を入力する',helpLabel])
 }
 console.log('PASS concise estimate instructions, large cart, prior QR and resubmission')
 const {ticket,token}=await collect()
 assert((await submitLineIntake(token+'x',input,false)).error)
 assert((await submitLineIntake(token,{...input,line_id_token:'invalid'},false)).error)
 assert((await submitLineIntake(token,{...input,items:input.items.slice(1)},false)).error)
 kyc=false
 assert((await submitLineIntake(token,input,false)).error)
 kyc=true
 const before=notices.length
 const submissions=await Promise.all([submitLineIntake(token,input,false),submitLineIntake(token,input,false)])
 assert.equal(submissions.filter(x=>x.success).length,1)
 assert.equal(ticket.state,'ks_pending')
 assert.equal(notices.length,before+1)
 for(const row of lines)assert(pushes.at(-1).body.messages[0].text.includes(row))
 const [pendingLink]=buttons(pushes.at(-1).body.messages,[editLabel,helpLabel])
 assert.equal(load('@/lib/square-line/intake').editId(pendingLink.searchParams.get('ks_edit')),ticket.id)
 const list=await actions.getEstimates()
 assert(list[0].submitted&&!list[0].canChiba)
 for(const secret of [customer,line,'テスト銀行','見本住所','1234567']){
   assert(!JSON.stringify([list,notices.at(-1),ticket.raw_text]).includes(secret))
 }
 assert((await actions.decideEstimate(ticket.id,'chiba')).error)
 kyc=false
 assert((await actions.decideEstimate(ticket.id,'tokyo')).error)
 kyc=true
 products[0].price++
 assert((await actions.decideEstimate(ticket.id,'tokyo')).error)
 products[0].price--
 assert.equal(ticket.state,'ks_pending')
 assert.equal(orders.length,0)
 fail=true
 const oldPush=pushes.length
 await Promise.all([actions.decideEstimate(ticket.id,'tokyo'),actions.decideEstimate(ticket.id,'tokyo')])
 assert.equal(orders.length,1)
 assert.equal(orders[0].status,'申込')
 assert.equal(linesDB.length,3)
 assert.equal(pushes.length,oldPush+1)
 assert.equal(ticket.state,'ks_sending_tokyo')
 assert((await actions.decideEstimate(ticket.id,'yamaguchi')).error)
 assert((await actions.decideEstimate(ticket.id,'reject')).error)
 ticket.updated_at=new Date(Date.now()-40000).toISOString()
 fail=false
 products[0].price++
 assert((await actions.decideEstimate(ticket.id,'tokyo')).success)
 products[0].price--
 assert.deepEqual(pushes.at(-1),pushes.at(-2))
 assert.equal(orders.length,1)
 assert.equal(backup.length,1)
 const [approvedLink,track,help]=buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])
 assert.equal(track.searchParams.get('view'),'track')
 assert.equal(track.searchParams.get('shipment'),'tokyo-BB-1')
 assert(decodeURIComponent(help.href).includes('注文番号 BB-1'))
 const shipping=pushes.at(-1).body.messages[0].text
 for(const row of [...lines,'東京都見本','BB-1','3種類・計6点','買取予定額 1,206円','追跡番号'])assert(shipping.includes(row))
 assert.doesNotMatch(shipping,/ks_prefill|ks_start|テスト銀行|見本住所/)
 assert.equal(ticket.raw_text,null)
 assert.equal(ticket.state,'ks_done_tokyo')
 assert((await actions.decideEstimate(ticket.id,'tokyo')).error)
 assert((await submitLineIntake(token,input,false)).error)
 const another=await collect()
 assert((await submitLineIntake(another.token,input,logic.intakeConsent.individual)).success)
 assert((await actions.getEstimates())[0].canChiba)
 failItems=true
 const beforeFail=pushes.length
 assert((await actions.decideEstimate(another.ticket.id,'chiba')).error)
 assert.equal(pushes.length,beforeFail)
 assert.equal(orders.length,2)
 assert.equal(orders[1].status,'承認待ち')
 another.ticket.updated_at=new Date(Date.now()-40000).toISOString()
 failItems=false
 assert((await actions.decideEstimate(another.ticket.id,'chiba')).success)
 assert.equal(orders.length,2)
 assert.equal(orders[1].tenant_id,logic.chiba)
 assert.equal(orders[1].kyc_request_id,'shared')
 assert.equal(linesDB[3].product_id,products[0].id)
 assert.equal(backup.length,1)
 assert.match(pushes.at(-1).body.messages[0].text,/必ずヤマト運輸[\s\S]*千葉県見本/)
 assert.equal(buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])[1].searchParams.get('shipment'),'chiba-BB-2')
 const {shippingTexts}=load('@/lib/square-line/intake')
 const delivery=shippingTexts(id,'BB-5','yamaguchi',{address:'山口県見本',phone:'000',postal_code:'000'},all)
 assert(delivery.length<=5&&delivery.every(s=>s.length<=5000))
 assert(details.detailRows(all).every(s=>delivery.join('\n').includes(s)))
 console.log('PASS single application, identity, stale price, office consent, duplicate approval, interrupted item writes, delivery retry, complete unit/quantity/subtotals and private backup')
 const edit=load('@/actions/line-revision')
 const {editLink}=load('@/lib/square-line/intake')
 const {revise,quantities,signature}=load('@/lib/square-line/revisions')
 const codeFor=id=>new URL(editLink(id)).searchParams.get('ks_edit')
 const tokenA=approvedLink.searchParams.get('ks_edit')
 assert.match([...discordMessages.values()].find(m=>m.content.includes(logic.reference(ticket.id))).content,/🗼 東京で承認済み/)
 assert.match([...discordMessages.values()].find(m=>m.content.includes(logic.reference(another.ticket.id))).content,/🥜 千葉で承認済み/)
 assert((await edit.loadRevision(tokenA,'other')).error)
 assert((await edit.loadRevision(tokenA+'x','valid')).error)
 const previous=await edit.loadRevision(tokenA,'valid')
 assert(previous.approved)
 products[0].price=270
 const target=[[products[0].id,3],[products[1].id,1],[products[3].id,1]]
 const proposed=revise(previous.before,previous.catalog,target,true)
 assert((await edit.submitRevision(tokenA,'valid',previous.version,target,signature(proposed))).error)
 const fresh=await edit.loadRevision(tokenA,'valid')
 const after=revise(fresh.before,fresh.catalog,target,true)
 assert.deepEqual(after.map(i=>[i.price,i.qty]),[[200,2],[270,1],[201,1],[203,1]])
 assert(!revise(fresh.before,fresh.catalog,[],true))
 assert(!revise(fresh.before,fresh.catalog,[target[0],target[0]],true))
 assert(!revise(fresh.before,fresh.catalog,[[products[0].id,10000]],true))
 assert((await edit.submitRevision(tokenA,'valid',fresh.version,target,signature(after))).notice)
 buttons(pushes.at(-1).body.messages,[helpLabel])
 assert((await shipment(orders[0],'123456789012')).error)
 assert.equal(orders[0].status,'承認待ち')
 assert.equal(orders[0].total_amount,1206)
 assert((await edit.submitRevision(tokenA,'valid',fresh.version,target,signature(after))).error)
 const pending=(await actions.getEstimates()).find(r=>r.id===ticket.id)
 assert(pending.change && !JSON.stringify(pending).includes(customer))
 assert(notices.at(-1).body.content.includes('変更申請'))
 assert(notices.at(-1).body.content.includes('2点 → 3点'))
 assert((await actions.decideEstimate(ticket.id,'tokyo')).error)
 assert((await edit.decideRevision(ticket.id,'old',true)).error)
 products[0].price++
 assert((await edit.decideRevision(ticket.id,pending.time,true)).error)
 products[0].price--
 fail=true
 assert((await edit.decideRevision(ticket.id,pending.time,true)).error)
 assert.equal(orders[0].total_amount,1074)
 assert.equal(swaps,1)
 ticket.updated_at=new Date(Date.now()-60000).toISOString()
 fail=false
 assert((await edit.decideRevision(ticket.id,ticket.updated_at,false)).error)
 assert((await edit.decideRevision(ticket.id,ticket.updated_at,true)).success)
 assert.equal(swaps,1)
 buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])
 assert.equal(orders[0].status,'申込')
 assert.equal((await edit.revisionHistory(ticket.id)).length,1)
 assert([...discordMessages.values()].filter(m=>m.content.includes(logic.reference(ticket.id))).every(m=>m.content.includes('東京で承認済み')))
 const again=await edit.loadRevision(tokenA,'valid')
 const reduce=revise(again.before,[],[[products[0].id,1]],true)
 assert.equal(reduce[0].price,200)
 assert((await edit.submitRevision(tokenA,'valid',again.version,Array.from(quantities(reduce)),signature(reduce))).notice)
 assert((await edit.decideRevision(ticket.id,ticket.updated_at,false)).success)
 assert.equal(orders[0].total_amount,1074)
 assert.equal((await edit.revisionHistory(ticket.id)).length,2)
 buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])
 const shipmentOrder=orders[0]
 assert((await shipment(shipmentOrder,'123456789012','other')).error)
 assert((await shipment(shipmentOrder,'123456789012\n1234-5678-9012')).error)
 assert((await shipment(shipmentOrder,'123456789012\ninvalid')).error)
 assert.equal(shipmentOrder.status,'申込')
 assert.equal(shipmentOrder.tracking_number,null)
 const firstBatch=await shipment(shipmentOrder,'０１２３-４５６７-８９０１\r\n123456789012')
 assert.equal(firstBatch.count,2)
 assert.equal(shipmentOrder.status,'発送済')
 assert.equal(shipmentOrder.tracking_number,'012345678901\n123456789012')
 assert((await shipment(shipmentOrder,'012345678901')).error)
 const extra=await Promise.all(['222233334444','333344445555'].map(number=>shipment(shipmentOrder,number)))
 assert(extra.every(result=>result.success))
 assert.deepEqual(shipmentOrder.tracking_number.split('\n').sort(),['012345678901','123456789012','222233334444','333344445555'])
 assert.equal(shipmentOrder.total_amount,1074)
 assert((await edit.loadRevision(tokenA,'valid')).error)
 shipmentOrder.status='検品完了'
 assert((await shipment(shipmentOrder,'444455556666')).error)
 assert.equal((await shipment(orders[1],'123456789999,987654321001')).count,2)
 console.log('PASS LINE menus, owner-scoped multi-parcel submission, duplicates, concurrent append, Chiba and status locks')
 assert((await edit.loadRevision(tokenA,'valid')).error)
 products[0].price=200
 const pendingTest=await collect()
 assert((await submitLineIntake(pendingTest.token,{...input,items:input.items.slice(0,2)},false,true)).success)
 const pt=pendingTest.ticket, oldVersion=pt.updated_at
 const pendingCart=await edit.loadRevision(codeFor(pt.id),'valid')
 assert(!pendingCart.approved)
 const desired=revise(pendingCart.before,pendingCart.catalog,target,false)
 assert((await edit.submitRevision(codeFor(pt.id),'valid',pendingCart.version,target,signature(desired))).notice)
 assert((await actions.decideEstimate(pt.id,'tokyo',oldVersion)).error)
 assert((await actions.decideEstimate(pt.id,'yamaguchi',pt.updated_at)).success)
 assert.equal(orders.at(-1).office_id,logic.branches.yamaguchi.office)
 assert.equal(orders.at(-1).total_amount,1004)
 assert([...discordMessages.values()].some(m=>m.content.includes('⛰️ 山口で承認済み')))
 console.log('PASS LINE revision ownership, pending stale approval, price lots, rejection, retry, shipment lock, history and original Discord updates for 3 locations')
 // New drafts explicitly say when a LINE send will use the registered information.
 async function issue(mode='repeat',items=cart.slice(0,3)){
   const headers=new Headers(request.headers)
   headers.set('x-square-intake',mode)
   const res=await entry.POST(new Request(request.url,{method:'POST',headers,body:JSON.stringify(items)}))
   assert.equal(res.status,200)
   const message=await res.json()
   if(mode.startsWith('begin')){
     const url=new URL(message.url)
     assert.equal(url.origin,'https://liff.line.me')
     assert.equal(url.searchParams.get('from'),'line')
     assert(!message.text)
     return {row:inbox.at(-1),token:url.searchParams.get('ks_start')}
   }
   assert(encodeURIComponent(message.text).length<=1350 && message.text.includes('申込番号'))
   return {row:inbox.at(-1),message}
 }
 async function fallback(mode='repeat',sender=customer){
   const n=notices.length
   const {row,message}=await issue(mode)
   await handler.acceptEstimate({...event,message,source:{type:'user',userId:sender}},logic.quadra)
   assert.equal(row.state,'ks_collect')
   assert.equal(notices.length,n)
   assert(!load('@/lib/square-line/intake').contact(row.id,row.raw_text).application)
   buttons(replyBatch,['📋 お客様情報を入力する',helpLabel])
 }
 // A verified Chiba-only returning customer can also use quick intake.
 const allOrders=orders
 orders=allOrders.filter(o=>o.tenant_id===logic.chiba)
 const chibaOnly=await issue('repeat-chiba')
 await handler.acceptEstimate({...event,message:chibaOnly.message},logic.quadra)
 assert.equal(chibaOnly.row.state,'ks_pending')
 const priorConsent=orders[0].notes
 orders[0].notes='unrelated'
 await fallback('repeat-chiba')
 orders[0].notes=priorConsent
 orders.push({...orders[0],id:randomUUID(),tenant_id:logic.quadra,line_user_id:'U'+'7'.repeat(32)})
 await fallback('repeat-chiba')
 orders=allOrders
 console.log('PASS Chiba repeat with consent, no unrelated reuse and cross-site conflict')
 await fallback('review')
 await fallback('repeat','U'+'e'.repeat(32))
 const prevOrder=orders.at(-1)
 prevOrder.created_at=new Date(Date.now()+1000).toISOString()
 for(const override of [{bank_account_number:null},{bank_branch:'  '},{applicant_type:'corporate'},
   {identity_verified_at:null},{kyc_deferred:true},{customer_name:'【テスト】乙'},{status:'キャンセル'},
   {line_push_user_id:null},{line_push_user_id:'U'+'d'.repeat(32)}]){
   const prev={...prevOrder}
   Object.assign(prevOrder,override)
   await fallback()
   Object.assign(prevOrder,prev)
 }
 orders.push({...prevOrder,id:randomUUID(),line_user_id:'U'+'a'.repeat(32),created_at:'2025-01-01'})
 await fallback()
 orders.pop()
 kyc=false
 await fallback()
 kyc=true
 const stale=await issue()
 products[0].price++
 await handler.acceptEstimate({...event,message:stale.message},logic.quadra)
 assert.equal(stale.row.state,'ks_collect')
 products[0].price--
 // The request's 90-day timer has elapsed, but its approval is still valid for normal intake.
 kycExpiresAt=new Date(Date.now()-86400000).toISOString()
 {
   const n=notices.length
   const direct=await issue('begin')
   const prepared=await beginLineIntake(direct.token,'valid')
   assert(prepared.lineText?.includes('前回のお客様情報'))
   assert.equal(direct.row.state,'ks_ready')
   assert((await beginLineIntake(direct.token,'other')).error)
   assert.equal(notices.length,n)
   const ready={...event,message:{text:prepared.lineText}}
   await handler.acceptEstimate({...ready,source:{type:'user',userId:line}},logic.quadra)
   assert.equal(direct.row.state,'ks_ready')
   await handler.acceptEstimate(ready,logic.quadra)
   assert.equal(direct.row.state,'ks_pending')
   buttons(replyBatch,[editLabel,helpLabel])
   assert.equal(notices.length,n+1)
   const previous=await issue('begin')
   const oldPrepared=await beginLineIntake(previous.token,'valid')
   const oldMessage=oldPrepared.lineText.replace('申込番号 ','見積番号 ')
   const secrets=load('@/lib/signed-payload')
   const frozen=load('@/lib/square-line/intake').prepared(previous.row.id,previous.row.raw_text)
   previous.row.raw_text=secrets.encryptSecret(JSON.stringify({...frozen,text:oldMessage}),'prepare:'+previous.row.id)
   await handler.acceptEstimate({...event,message:{text:oldMessage}},logic.quadra)
   assert.equal(previous.row.state,'ks_pending')
   assert(!JSON.stringify(replyBatch).includes('見積'))
   const edit=await issue('begin-review')
   assert.deepEqual(await beginLineIntake(edit.token,'valid'),{})
   console.log('PASS returning LIFF customer, explicit profile edit, sender binding and single submission')
 }
 const quick=await issue()
 assert.equal(quick.row.state,'ks_repeat')
 assert(quick.message.text.includes('前回のお客様情報・振込先'))
 const orderCount=orders.length,noticeCount=notices.length
 const submit=()=>handler.acceptEstimate({...event,message:quick.message},logic.quadra)
 await Promise.all([submit(),submit()])
 assert.equal(quick.row.state,'ks_pending')
 assert.equal(notices.length,noticeCount+1)
 assert.equal(orders.length,orderCount)
 assert.match(replyBatch[0].text,/査定のお申し込みを受け付けました。/)
 assert.match(replyBatch[0].text,/買取予定額 1,206円/)
 assert.doesNotMatch(replyBatch[0].text,/まだ完了|1時間以内|商品0|×/)
 const [update]=buttons(replyBatch,[editLabel,helpLabel])
 assert(!(await edit.loadRevision(update.searchParams.get('ks_edit'),'valid')).error)
 const payload=load('@/lib/square-line/intake').contact(quick.row.id,quick.row.raw_text).application
 assert.equal(payload.line,line)
 assert.equal(payload.push,customer)
 assert.equal(payload.customer.bank_account_number,input.customer.bank_account_number)
 assert.equal(payload.chibaAllowed,false)
 for(const secret of [customer,line,'テスト銀行','見本住所','1234567']){
   assert(!JSON.stringify([quick.row.raw_text,replyBatch,notices.at(-1)]).includes(secret))
 }
 await submit()
 assert.equal(notices.length,noticeCount+1)
 assert((await actions.decideEstimate(quick.row.id,'chiba')).error)
 assert((await actions.decideEstimate(quick.row.id,'tokyo')).success)
 assert.equal(orders.length,orderCount+1)
 assert.equal(orders.at(-1).bank_account_number,input.customer.bank_account_number)
 buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])
 console.log('PASS repeat intake and staff approval with an approved KYC beyond the 90-day request window')
 kycExpiresAt=null
 const consent=await issue('repeat-chiba',cart)
 assert(consent.message.text.includes('共有に同意'))
 const changedMessage=consent.message.text.replace(/別法人.*同意します。/,'')
 await handler.acceptEstimate({...event,message:{text:changedMessage}},logic.quadra)
 assert.equal(consent.row.state,'ks_repeat_chiba')
 await handler.acceptEstimate({...event,message:consent.message},logic.quadra)
 assert.equal(consent.row.state,'ks_pending')
 assert.equal(load('@/lib/square-line/intake').contact(consent.row.id,consent.row.raw_text).application.chibaAllowed,true)
 // Registry images are transferred only on an authorized Chiba claim, never on submission.
 {
 const {corporate_registrations:regs,corporate_registration_files:files}=registryTables
 const registration=randomUUID()
 const company={corporate_name:'見本法人',corporate_number:'1234567890123',corporate_prefecture:'東京都',
   corporate_address:'登記見本',applicant_role:'representative',registration_id:registration}
 const src={id:registration,tenant_id:logic.quadra,line_user_id:line,status:'draft',corporate_name:company.corporate_name,
   address:company.corporate_address,prefecture:company.corporate_prefecture,corporate_number:company.corporate_number}
 regs.push(src)
 const folder=logic.quadra+'/corporate/'+registration+'/registry-'
 const makePage=()=>({id:randomUUID(),tenant_id:logic.quadra,registration_id:registration,storage_path:folder+randomUUID()+'.jpg'})
 files.push(makePage(),makePage())
 let writes=0,readPages=0
 const uploaded=new Map()
 main.storage={from(b){assert.equal(b,'kyc-documents');return {download:async path=>{
   assert(path.startsWith(folder));readPages++
   return {data:new Blob([new Uint8Array([255,216,0,255,217])])}
 }}}}
 other.storage={from(b){assert.equal(b,'kyc-documents');return {upload:async(path,data,opts)=>{
   assert.equal(opts.upsert,false)
   assert(path.startsWith(logic.chiba+'/corporate/'))
   assert(!uploaded.has(path))
   if(++writes===2)return {error:'test'}
   uploaded.set(path,data)
   return {error:null}
 },download:async()=>({error:'test'})}}}
 const corporateInput={...input,corporate:company}
 const oldCompany=await collect()
 assert((await submitLineIntake(oldCompany.token,corporateInput,true)).success)
 assert((await actions.decideEstimate(oldCompany.ticket.id,'chiba')).error)
 const business=await collect()
 assert((await submitLineIntake(business.token,corporateInput,logic.intakeConsent.individual)).error)
 const page=files[0],originalPath=page.storage_path
 page.storage_path=logic.quadra+'/identity/private.jpg'
 assert((await submitLineIntake(business.token,corporateInput,logic.intakeConsent.corporate)).error)
 page.storage_path=originalPath
 assert((await submitLineIntake(business.token,corporateInput,logic.intakeConsent.corporate)).success)
 const tid=business.ticket.id
 assert((await actions.getEstimates()).find(r=>r.id===tid).canChiba)
 assert.equal(readPages,0)
 for(const o of orders)o.created_at='2025-01-01'
 const nPush=pushes.length
 assert((await actions.decideEstimate(tid,'chiba')).error)
 assert.equal(pushes.length,nPush)
 assert.equal(uploaded.size,1)
 assert(!orders.some(o=>o.id===tid))
 business.ticket.updated_at=new Date(Date.now()-60000).toISOString()
 assert((await actions.decideEstimate(tid,'chiba')).success)
 assert.equal(uploaded.size,2)
 assert.equal(pushes.length,nPush+1)
 assert.equal(regs.find(r=>r.id===tid).status,'pending')
 assert.equal(files.filter(f=>f.registration_id===tid&&f.tenant_id===logic.chiba).length,2)
 const result=orders.find(o=>o.id===tid)
 assert.equal(result.tenant_id,logic.chiba)
 assert.equal(result.applicant_type,'corporate')
 assert.equal(result.corporate_registration_id,tid)
 assert.equal(result.corporate_verified_at,undefined)
 assert.equal(result.corporate_name,company.corporate_name)
 assert.match(pushes.at(-1).body.messages[0].text,/必ずヤマト運輸/)
 assert(!JSON.stringify([pushes.at(-1),notices.at(-1)]).includes(registration))
 assert((await actions.decideEstimate(tid,'chiba')).error)
 console.log('PASS combined consent, legacy exclusion, isolated corporate registry, partial copy retry, independent Chiba review and one shipping notice')
 }
 {
   orders=[]
   kyc=true
   const n=notices.length
   const first=await issue('begin')
   assert((await beginLineIntake(first.token,'invalid')).error)
   assert.deepEqual(await beginLineIntake(first.token,'valid'),{})
   assert.equal(first.row.state,'ks_begin')
   assert((await submitLineIntake(first.token,input,false)).error)
   kyc=false
   assert((await submitLineIntake(first.token,input,logic.intakeConsent.individual)).error)
   kyc=true
   const prepared=await submitLineIntake(first.token,input,logic.intakeConsent.individual)
   assert.match(prepared.lineText,/^査定申込\n申込番号 [A-F0-9]{8}\n/)
   assert(prepared.lineText?.includes('照合キー '))
   assert(encodeURIComponent(prepared.lineText).length<=1350)
   assert(!JSON.stringify([first.row.raw_text,prepared]).includes(input.customer.bank_account_number))
   assert.equal(first.row.state,'ks_ready')
   assert.deepEqual(await beginLineIntake(first.token,'valid'),prepared)
   assert((await beginLineIntake(first.token,'other')).error)
   assert(!(await actions.getEstimates()).some(r=>r.id===first.row.id))
   const submit=(text=prepared.lineText)=>handler.acceptEstimate({...event,message:{text}},logic.quadra)
   await submit(prepared.lineText.replace(/照合キー .*\n/,''))
   products[0].price++
   await submit()
   products[0].price--
   assert.equal(first.row.state,'ks_ready')
   assert.equal(notices.length,n)
   await Promise.all([submit(),submit()])
   assert.equal(first.row.state,'ks_pending')
   assert.equal(notices.length,n+1)
   assert.equal(orders.length,0)
   buttons(replyBatch,[editLabel,helpLabel])
   assert((await actions.decideEstimate(first.row.id,'tokyo')).success)
   assert.equal(orders.length,1)
   assert.equal(orders[0].line_user_id,line)
   assert.equal(orders[0].line_push_user_id,customer)
   buttons(pushes.at(-1).body.messages,[editLabel,trackLabel,helpLabel])
   assert.match(pushes.at(-1).body.messages[0].text,/東京都見本/)
   console.log('PASS first-time customer: required information and KYC before send, protected resume, stale price, duplicate send, one approval and shipping address')
 }
 console.log('PASS repeat LINE submission, missing information, manual review, KYC, unique binding, price check, encrypted details, duplicate handling and explicit Chiba consent')
 console.log('PASS new label, old QR compatibility and amount validation')
 console.log('PASS 301 selections, isolated chat, staff access, private contact, single approval, retry key, Chiba 60-item prefill and delivery notice')
}
mainTest().catch(e=>{console.error(e);process.exitCode=1})
