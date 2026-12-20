// Offline test of the new, opt-in inbox. No real messages or production writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const {randomUUID}=require('node:crypto')
const env={LINE_CHANNEL_ID:'2000740043',LINE_CHANNEL_SECRET:'mock',NEXT_PUBLIC_LIFF_ID:'2011335597-TeRNC7Jm',ORDER_ACCESS_SECRET:'a'.repeat(40)}
const hook='https://discord.com/api/webhooks/'+'1'.repeat(19)+'/'+'x'.repeat(60)
env.VERCEL_ENV='production'
env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL=hook
let notices=[],discordStatus=200,displayName=' テスト利用者 🌸 '
let profileCalls=0, profileError=false
let collisions=1
let staff=null, inbox=[], replies=[], pushes=[],fail=false
function table(name){
  assert(['line_sessions','offices'].includes(name))
  const conditions=[]
  let patch,del=false
  const query={
    select(){return query},eq(k,v){conditions.push(r=>r[k]===v);return query},gt(k,v){conditions.push(r=>r[k]>v);return query},
    lt(k,v){conditions.push(r=>r[k]<v);return query},like(k,v){conditions.push(r=>r[k].startsWith(v.slice(0,-1)));return query},
    in(k,values){conditions.push(r=>values.includes(r[k]));return query},order(){return query},limit(){return query},
    update(value){patch=value;return query},delete(){del=true;return query},
    insert(data){if(collisions>0){collisions--;return {error:{code:"23505"}}}inbox.push({id:randomUUID(),...data,created_at:new Date().toISOString()});return {error:null}},
    single(){return {data:{address:'千葉県見本',postal_code:'000',phone:'000'}}},
    async maybeSingle(){const x=await query;return {data:x.data[0]??null}},
    then(done){const hit=inbox.filter(r=>conditions.every(f=>f(r)));if(del)inbox=inbox.filter(r=>!hit.includes(r));if(patch)hit.forEach(r=>Object.assign(r,patch));done({data:structuredClone(hit)})}
  };return query
}
const main={from:table},other={from:table}
const fixtures={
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
  },replyMessage:async(t,m)=>replies.push(...m.map(x=>x.text)),sendTextMessage:async(t,m)=>replies.push(m)},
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
     return new Response(null,{status:discordStatus})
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
 const code=logic.reference(inbox[0].id)
 assert.equal(collisions,0)
 assert.match(text,/^査定申込\n見積番号 [A-F0-9]{8}\n/)
 assert(text.includes(code))
 assert.match(text,/60種類・計120点\n買取予定額 27,540円$/)
 assert(text.includes('全明細は受付後に返信'))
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
 const short=logic.reference(inbox.at(-1).id)
 assert(concurrent.message.text.includes('見積番号 '+short))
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
 const result=details.replyTexts(largeId,huge)
 const receipt=load('@/app/api/public/line-estimate/receipt/route')
 const urlLarge=result[0].split('\n').at(-1)
 assert.match(urlLarge,/^https:\/\/kaitorisquare.com\/api\/public\/line-estimate\/receipt\?t=/)
 const entryLarge={id:largeId,tenant_id:logic.quadra,line_user_id:'ks:'+logic.reference(largeId),created_at:new Date().toISOString(),state:'ks_draft',parsed_items:huge}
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
 console.log('PASS new label, old QR compatibility and amount validation')
 console.log('PASS 301 selections, isolated chat, staff access, private contact, single approval, retry key, Chiba 60-item prefill and delivery notice')
}
mainTest().catch(e=>{console.error(e);process.exitCode=1})
