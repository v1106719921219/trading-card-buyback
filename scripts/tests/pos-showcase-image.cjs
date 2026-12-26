const fs = require('node:fs')
const ts = require('typescript')
const assert = require('node:assert/strict')
const lib = {}
new Function('exports', ts.transpileModule(fs.readFileSync('src/lib/pos-showcase-image.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(lib)

function fixture(w, h, x, y, width, height, fill=255) {
  const data = new Uint8ClampedArray(w*h*4).fill(fill)
  for (let row=y; row<y+height; row++) {
    for (let col=x; col<x+width; col++) data.set([23,44,60,255],(row*w+col)*4)
  }
  data.set([70,80,90,255],4)
  return data
}

function checkFit(w,h,x,y,width,height,bg) {
  const transform = lib.cardTransform(fixture(w,h,x,y,width,height,bg),w,h)
  const [dx,dy,scale] = transform.match(/-?[\d.]+/g).map(Number)
  const frameWidth = 63*0.98, frameHeight = 88*0.93
  const mm = Math.min(frameWidth/w,frameHeight/h)*scale
  assert(width*mm>55.5 && width*mm<62 && height*mm>80 && height*mm<82)
  assert(Math.abs(dx*frameWidth/100 + (x+width/2-w/2)*mm)<0.001)
  assert(Math.abs(dy*frameHeight/100 + (y+height/2-h/2)*mm)<0.001)
  return transform
}
for (const bg of [255,0]) {
  checkFit(192,192,42,19,108,154,bg)
  checkFit(192,192,37,13,108,154,bg)
  checkFit(192,140,55,13,82,118,bg)
  checkFit(128,192,8,10,108,154,bg)
}
for (const [w,h,width,height] of [[192,192,192,192],[192,140,0,0],[192,140,162,120],[137,192,137,192]]) {
  assert.equal(lib.cardTransform(fixture(w,h,0,0,width,height),w,h),'')
}
// 上段の拡大見本が独立しているM2aの箔押しエラー品。カードの端まで残す。
const sample = fixture(192,140,65,41,62,88)
const cardOnly = lib.cardTransform(sample,192,140)
assert.match(cardOnly, /scale\(2\.82/)
for (let y=11; y<=36; y++) sample.fill(70, (y*192+32)*4, (y*192+160)*4)
assert.equal(lib.cardTransform(sample,192,140),cardOnly)
// 帯がカードとつながっていれば勝手に分割しない。
for (let y=37; y<=40; y++) sample.fill(70, (y*192+65)*4, (y*192+127)*4)
assert.equal(lib.cardTransform(sample,192,140),'')
// M6 RR の実際の画像サイズで、正方形限定の処理に戻らないことを確認する。
const canvas = {getContext:()=>({
  drawImage:()=>{},
  getImageData:(_x,_y,w,h)=>({data:fixture(w,h,55,13,82,118)}),
})}
global.document = {createElement:()=>canvas}
assert.equal(lib.printImageTransform({naturalWidth:398,naturalHeight:291}),checkFit(192,140,55,13,82,118,255))
assert.deepEqual([canvas.width,canvas.height],[192,140])
canvas.getContext = ()=>{ throw new Error('unreadable') }
assert.equal(lib.printImageTransform({naturalWidth:398,naturalHeight:291}),'')
delete global.document
console.log('PASS print photo bounds, size and centering')
