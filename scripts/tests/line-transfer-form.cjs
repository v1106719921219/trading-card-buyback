// Render the real form with a synthetic LIFF environment. No network or live customers.
const assert = require('node:assert/strict')
const ts = require('typescript')
const fs = require('node:fs')
const {renderToStaticMarkup} = require('react-dom/server')
const code = ts.transpileModule(fs.readFileSync('src/app/(public)/line-transfer/transfer-form.tsx','utf8'), {
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}
}).outputText
const tick = () => new Promise(resolve=>setImmediate(resolve))

async function fixture({inLiff=true,friend=true,answers=[]}={}){
  const hooks=[], events={}, calls=[]
  let index=0, handler, html
  const react={
    useRef(current){return hooks[index++]??={current}},
    useState(value){
      const i=index++
      const cell=hooks[i]??={value}
      return [cell.value,next=>{cell.value=next}]
    },
    useEffect(fn,deps){
      const i=index++,prev=hooks[i]
      if(!prev||prev.deps.some((v,k)=>deps[k]!==v)){
        prev?.cleanup?.()
        hooks[i]={deps,cleanup:fn()}
      }
    }
  }
  const surface={hidden:false,addEventListener:(key,fn)=>events[key]=fn,removeEventListener:key=>delete events[key]}
  const mocks={
    react,
    '@line/liff':{default:{getFriendship:async()=>({friendFlag:friend}),getAccessToken:()=>'access-fixture'}},
    '@/lib/liff-client':{initLiff:async()=>({inLiff,idToken:inLiff?'id-fixture':null})},
    '@/lib/constants':{OFFICIAL_LINE_BASIC_ID:'@215txiig'},
    '@/lib/square-line/transfer-config':{transferLiff:'test-liff',transferConsent:'consent'},
    '@/actions/line-transfer':{requestTransfer:async(...args)=>{calls.push(args);return answers.shift()}}
  }
  const out={}
  new Function('exports','require','window','document','setTimeout',code)(out,n=>mocks[n]||require(n),surface,surface,()=>{})
  function find(node){
    if(Array.isArray(node))node.forEach(find)
    else if(node?.props){
      if(node.type==='button')handler=node.props.onClick
      find(node.props.children)
    }
  }
  function render(){
    index=0;handler=null
    const tree=out.TransferForm()
    find(tree)
    html=renderToStaticMarkup(tree)
    return html
  }
  render();await tick();render()
  assert.equal(calls.length,0)
  return {render,calls,click:()=>handler(),close:()=>hooks.forEach(h=>h.cleanup?.()),
    add:async()=>{friend=true;await events.focus();render();assert.equal(calls.length,0)}}
}

async function test(){
  const done={state:'done',partial:false,kycOnly:false,reviewRequired:true}
  const challenge={state:'confirm',confirmation:'private-challenge'}
  const browser=await fixture({inLiff:false})
  assert.match(browser.render(),/QRコード/);assert.match(browser.render(),/liff.line.me\/test-liff/)
  const form=await fixture({friend:false,answers:[challenge,done]})
  assert.match(form.render(),/追加・ブロック解除/)
  await form.add()
  assert(!form.render().includes('ブロック解除'))
  assert.match(form.render(),/同意して引き継ぐ/)
  await Promise.all([form.click(),form.click()])
  assert.deepEqual(form.calls,[['id-fixture','access-fixture','consent'],['id-fixture','access-fixture','consent','private-challenge']])
  assert.match(form.render(),/引き継ぎが完了/);assert.match(form.render(),/修正/)
  assert(!form.render().includes('private-challenge'))
  const existing=await fixture({answers:[done]})
  await existing.click();assert.equal(existing.calls.length,1)
  const partial=await fixture({answers:[challenge,{...done,kycOnly:true,reviewRequired:false}]})
  await partial.click();assert.match(partial.render(),/本人確認を引き継ぎました/)
  const stuck=await fixture({answers:[{state:'manual'}]})
  await stuck.click()
  assert.match(stuck.render(),/oaMessage\/%40215txiig/)
  assert.match(decodeURIComponent(stuck.render()),/登録情報を照合できませんでした/)
  assert(!stuck.render().includes('id-fixture'))
  const changed=await fixture({answers:[challenge,{state:'stale'}]})
  await changed.click();assert.match(changed.render(),/もう一度/);assert.equal(changed.calls.length,2)
  let release
  const interrupted=await fixture({answers:[new Promise(resolve=>{release=resolve})]})
  const pending=interrupted.click();await tick();interrupted.close();release(challenge);await pending
  assert.equal(interrupted.calls.length,1)
  console.log('PASS transfer form: desktop QR, friend return, consent, double click, replay, KYC only, support, stale, unmount.')
}
test().catch(e=>{console.error(e);process.exitCode=1})
