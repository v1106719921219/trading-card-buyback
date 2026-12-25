// Local display tests, with a temporary invitation and no network connection.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')
const sharp = require('sharp')
const jsQR = require('jsqr')
const { QRCodeSVG } = require('qrcode.react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createElement } = require('react')
const windowMock = { matchMedia: () => ({ matches: false }) }
const nav = { standalone: false }
function load(name) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync('src/lib/' + name + '.ts','utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, window: windowMock, navigator: nav, getComputedStyle: el => el.style,
    crypto: require('node:crypto').webcrypto, TextEncoder, TextDecoder, require: () => ({}) })
  return m.exports
}
async function run() {
  const { displayInvite, displayMode, enterFullscreen } = load('pos-display-mode')
  const doc = { documentElement: {} }
  assert.equal(displayMode(doc), 'browser')
  await assert.rejects(enterFullscreen(doc), /unavailable/)
  doc.documentElement.requestFullscreen = async opts => {
    assert.equal(opts.navigationUI, 'hide')
    doc.fullscreenElement = doc.documentElement
  }
  await enterFullscreen(doc)
  assert.equal(displayMode(doc), 'fullscreen')
  delete doc.fullscreenElement
  assert.equal(displayMode(doc), 'browser')
  doc.documentElement.requestFullscreen = async () => { throw Error('denied') }
  await assert.rejects(enterFullscreen(doc), /denied/)
  doc.documentElement.webkitRequestFullscreen = function () {
    assert.equal(this, doc.documentElement)
    doc.webkitFullscreenElement = this
  }
  await enterFullscreen(doc)
  assert.equal(displayMode(doc), 'fullscreen')
  delete doc.webkitFullscreenElement
  doc.webkitFullscreenEnabled = false
  await assert.rejects(enterFullscreen(doc), /denied/)
  doc.webkitFullscreenEnabled = true
  doc.fullscreenEnabled = false
  await enterFullscreen(doc)
  assert.equal(displayMode(doc), 'fullscreen')
  delete doc.webkitFullscreenElement
  nav.standalone = true
  assert.equal(displayMode(doc), 'standalone')
  const manifest = JSON.parse(fs.readFileSync('public/customer-display.webmanifest','utf8'))
  for (const key of ['id','scope','start_url']) assert.equal(manifest[key], '/display')
  assert.equal(manifest.display, 'standalone')
  assert.match(fs.readFileSync('src/app/display/page.tsx','utf8'), /customer-display\.webmanifest/)
  const { allowDisplayPan } = load('pos-display-mode')
  const pane = { scrollHeight: 500, clientHeight: 300, scrollTop: 0, style: { overflowY:'auto' } }
  const row = { closest: () => pane }
  assert.equal(allowDisplayPan({ closest: () => null }, 25), false)
  assert.equal(allowDisplayPan(row, 25), false)
  assert.equal(allowDisplayPan(row, -25), true)
  pane.scrollTop = 100
  assert.equal(allowDisplayPan(row, 10), true)
  assert.equal(allowDisplayPan(row, -10), true)
  pane.scrollTop = 200
  assert.equal(allowDisplayPan(row, -15), false)
  assert.equal(allowDisplayPan(row, 15), true)
  pane.scrollHeight = pane.clientHeight
  assert.equal(allowDisplayPan(row, 15), false)
  assert.equal(allowDisplayPan(row, -15), false)
  pane.parentElement = { closest: () => ({ ...pane, scrollHeight: 700, scrollTop: 50 }) }
  assert.equal(allowDisplayPan(row, -15), true)
  console.log('PASS: fixed welcome screen, scrollable lines, both edges, nested signature layout')
  const { fragment } = await load('pos-display-link').createInvite()
  const origin = 'https://yamaguchi-cardshop.kaitorisquare.com'
  const value = origin + '/display#' + fragment
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value, size: 248, marginSize: 4 }))
  const { data, info } = await sharp(Buffer.from(svg), { density: 216 }).ensureAlpha().raw().toBuffer({ resolveWithObject:true })
  const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height, { inversionAttempts:'dontInvert' })
  assert.equal(displayInvite(qr.data, origin), fragment)
  for (const raw of [value+'x', value.replace('/display','/pos'), value.replace(origin,origin+'.invalid'), 'javascript:alert(1)', value.slice(0,-1)]) {
    assert.equal(displayInvite(raw, origin), null)
  }
  console.log('PASS: fullscreen, WebKit, fallback, standalone launch, real QR roundtrip, wrong invites')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
