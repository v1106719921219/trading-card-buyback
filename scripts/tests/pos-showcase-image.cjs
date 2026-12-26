const fs = require('node:fs')
const ts = require('typescript')
const assert = require('node:assert/strict')
const lib = {}
new Function('exports', ts.transpileModule(fs.readFileSync('src/lib/pos-showcase-image.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(lib)
function fixture(x, y, w, h, fill=255) {
  const data = new Uint8ClampedArray(192*192*4).fill(fill)
  for (let row=y; row<y+h; row++) {
    for (let col=x; col<x+w; col++) data.set([23,44,60,255],(row*192+col)*4)
  }
  data.set([70,80,90,255],4)
  return lib.cardTransform(data,192)
}
for (const bg of [255,0]) {
  const transform = fixture(42,19,108,154,bg)
  const scale = Number(transform.match(/scale\(([^)]+)\)/)[1])
  const width = 63*0.98*108/192*scale, height = width*154/108
  assert(width>56 && width<62 && height>80 && height<82)
  console.log('Card mm:',width.toFixed(1),height.toFixed(1))
}
assert.match(fixture(37,13,108,154),/^translate\([1-9]/)
assert.equal(fixture(0,0,192,192),'')
assert.equal(fixture(0,0,0,0),'')
assert.equal(fixture(15,21,162,150),'')
assert.equal(lib.printImageTransform({naturalWidth:360,naturalHeight:504}),'')
console.log('PASS print photo bounds')
