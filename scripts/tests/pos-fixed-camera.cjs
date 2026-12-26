// No network or real camera: feed luminance samples at the camera sampling interval into the actual detector.
const ts = require('typescript'), fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict')
const lib = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/pos-fixed-camera.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: lib })
const { cameraCrop, gridWidth: w, gridHeight: h, CardDetector, sampleInterval } = lib
for (const [width, height] of [[1920,1080],[1080,1920],[640,480],[2560,1920]]) {
  for (const zoom of [1,1.5,3]) {
    const r = cameraCrop(width,height,zoom)
    assert.ok(r.x >= 0 && r.y >= 0 && r.x+r.w<=width && r.y+r.h<=height)
    assert.ok(Math.abs(2*r.x+r.w-width) <= 1 && Math.abs(2*r.y+r.h-height) <= 1)
    assert.ok(Math.abs(r.w/r.h-63/88)<0.01)
  }
}
const mat = new Uint8Array(w*h).fill(15)
const card = mat.map((v,i) => i%w<2 || i%w>=w-2 || i<2*w || i>=w*(h-2) ? v : 80+(i*7)%162)
const half = card.map((v,i) => i<w*h/2 ? v : 15)
const move = card.map(v=>v>40?v-26:v)
const detector = new CardDetector()
let now=0, captured=0
function feed(pixels,n,paused=false) {
  let phase
  for(let i=0;i<n;i++) {
    phase = detector.sample(pixels,now+=sampleInterval,paused)
    if (phase==='capture') captured++
  }
  return phase
}
assert.equal(feed(card,10),'setup')
detector.calibrate(mat)
assert.equal(feed(mat,10),'empty')
assert.equal(feed(mat.map(()=>115),8),'align') // light change alone
assert.equal(feed(half,8),'align')
for(let i=0;i<6;i++) { feed(move,2); feed(card,2) }
assert.equal(captured,0)
assert.equal(feed(card,6),'remove')
assert.equal(captured,1)
feed(mat,1)
feed(move,10)
feed(card,80)
assert.equal(captured,1)
assert.equal(feed(mat,2),'empty')
feed(card,12)
assert.equal(captured,2)
feed(mat,5)
detector.lock() // manual shot while automatic mode is active
feed(card,12)
assert.equal(captured,2)
feed(mat,3)
feed(card,15)
assert.equal(captured,3)
// Recognition can finish before or after the first card is removed.
feed(card,30,true)
feed(card,10)
assert.equal(captured,3)
assert.equal(feed(mat,3,true),'empty')
feed(card,20,true)
assert.equal(captured,3)
feed(card,3)
assert.equal(captured,3)
feed(card,1)
assert.equal(captured,4)
// A small auto-exposure change and a one-cell handheld wobble used to reset forever.
feed(mat,2)
const start = now + sampleInterval
const wobble = card.map((v,i)=>i%w ? card[i-1]+10 : 25)
for (const img of [card,wobble,card]) assert.equal(feed(img,1),'steady')
assert.equal(feed(wobble,1),'capture')
assert.equal(now-start,240)
assert.equal(feed(wobble,25),'remove')
feed(mat,2)
feed(card,3)
now+=1000
assert.equal(feed(card,1),'steady') // a stalled camera cannot count as still time
feed(mat,2)
for (let i=0;i<12;i++) {
  const dx = i%4
  feed(card.map((v,k)=>k%w>=dx ? card[k-dx] : 15),1)
}
assert.equal(captured,5)
console.log('PASS 240ms handheld exposure + jitter, large motion, stalled sampling')
console.log('PASS centered portrait crop, motion, hold, removal, identical cards, manual capture lock')
