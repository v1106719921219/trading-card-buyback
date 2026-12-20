const assert=require('node:assert/strict')
const fs=require('node:fs'),ts=require('typescript')
function load(path) {
 const source=ts.transpileModule(fs.readFileSync('src/'+path.slice(2)+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const ex={}
 new Function('exports','require',source)(ex,load)
 return ex
}
const {parseRows,combineRows}=load('@/lib/square-line/bulk')
const products=[
 ['蒼空ストリーム',195000],['イーブイヒーローズ',100000],['フェアリーライズ',82000],
 ['ミュウex SAR [SV4A 347/190]',50000,'シングルカード'],['ミュウex SAR [SV2A 205/165]',20000,'シングルカード'],
 ['ミュウex SAR [SV4A 347/190]',70000,'PSA10'],
 ['30th CELEBRATION',17100],['ハドウシーカー',6100],['ARコンプ（ハドウシーカー）',4500,'シングルカード']
].map(([name,price,sub='シュリンク付きBOX'],i)=>({id:String(i+1),name,price,subcategory:{name:sub},max_quantity:sub==='PSA10'?1:9999}))
const read=(text)=>parseRows(text,products)
const sum=(s,existing={})=>combineRows(read(s),products,existing)
for(const sample of ['蒼空ストリーム 2箱\nイーブイヒーローズ 2箱\nフェアリーライズ 1箱','蒼空ストリーム２箱、イーブイヒーローズ×2、フェアリーライズ 1','蒼空ストリームを２箱 イーブイヒーローズ２BOX フェアリーライズ １箱','蒼空ストリーム\t2\nイーブイヒーローズ\t2\nフェアリーライズ\t1']) {
 const result=sum(sample)
 assert.equal(result.error,'')
 assert.equal(result.total,672000)
 assert.equal(result.count,5)
}
assert.equal(sum('ハドウシーカー 2').total,12200)
assert.equal(sum('30th CELEBRATION 3BOX').total,51300)
assert.equal(sum('蒼空ストリーム 1箱\n蒼空ストリーム 2箱',sum('蒼空ストリーム 3箱').next).next['1'].qty,6)
assert.equal(read('ミュウex SAR 1枚')[0].ids.length,3)
assert.equal(read('ミュウex SAR 1枚')[0].id,'')
assert.equal(read('ミュウex SAR 347/190 1枚')[0].ids.length,2)
assert.equal(read('ミュウex SAR 348/190 1枚')[0].ids.length,0)
assert.equal(sum('PSA10 ミュウex SAR 1枚').total,70000)
for(const bad of ['蒼空ストリーム -2箱','蒼空ストリーム 0','蒼空ストリーム 1.5箱','蒼空ストリーム','蒼空ストリーム 10000','ミュウex SAR 1枚','蒼空ストリーム 1枚','PSA10 ミュウex SAR 2枚','未登録 1箱','イーブイヒーローズ 1箱\n不明 2箱']) assert(sum(bad).error,bad)
for (const name of ['30th CELEBRATION カードセット（全9種・プロモカード27枚のみ）','ニャース 192/SV-P 他3枚同封（未開封）']) {
 const bundle=[{...products[0],name,subcategory:{name:'プロモカード'},price:3100}]
 const result=combineRows(parseRows(name+' ×2',bundle),bundle,{})
 assert.equal(result.total,6200)
 assert.equal(result.count,2)
}
const row=read('蒼空ストリーム 1箱')
assert(combineRows(row,products.slice(1),{}).error)
assert.equal(combineRows(row,[{...products[0],price:1}],{}).total,1)
console.log('PASS Japanese units, model/grade ambiguity, duplicate quantities, 672000 yen, limits and catalog refresh')

// Test the external suggestion boundary without network calls or live credentials.
async function suggestions() {
 let allowed=true, calls=0, numbers=[1,0]
 const fixtures={
  '@anthropic-ai/sdk':{default:class Mock {
   messages={create:async req=>{
    calls++
    const input=JSON.parse(req.messages[0].content)
    assert.deepEqual(input.入力,['蒼空スト','不明'])
    assert(!req.messages[0].content.includes('195000'))
    return {stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({numbers})}]}
   }}
  }},
  '@/lib/supabase/admin':{createAdminClient:()=>({})},
  '@/lib/public-price-catalog':{publicPriceCatalog:async()=>({products})},
  '@/lib/square-line/inbox':{available:async()=>true},
  '@/lib/square-line/estimate':{quadra:'tenant'},
  '@/lib/shared-rate-limit':{consumeLimit:async()=>allowed,limitPublicRequest:async()=>true},
 }
 const source=ts.transpileModule(fs.readFileSync('src/actions/estimate-suggestions.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const ex={}
 new Function('exports','require','process',source)(ex,k=>fixtures[k],{env:{ANTHROPIC_API_KEY:'test'}})
 const suggest=ex.suggestEstimateProducts, q=['蒼空スト','不明']
 assert.deepEqual(await suggest(['住所']),[])
 assert.deepEqual(await suggest(Array(31).fill('蒼空スト')),[])
 assert.equal(calls,0)
 assert.deepEqual(await suggest(q),['1',null])
 numbers=[99999,1.1]
 assert.deepEqual(await suggest(q),[null,null])
 numbers=[1]
 assert.deepEqual(await suggest(q),[])
 allowed=false
 assert.deepEqual(await suggest(q),[])
 assert.equal(calls,3)
 console.log('PASS suggestion schema, no prices sent, invalid index, request limits and fallback')
}
suggestions().catch(e=>{console.error(e);process.exitCode=1})
