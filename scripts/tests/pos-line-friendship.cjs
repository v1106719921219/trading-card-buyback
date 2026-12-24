// Exercise LINE responses and the actual server actions without contacting LINE or the store.
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict')
function load(file, deps = {}) {
  const m = { exports: {} }
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(js, { module: m, exports: m.exports, require: k => deps[k], URLSearchParams, AbortSignal, fetch: fakeLine })
  return m.exports
}
let flag = true, owner = 'U1', channel = '123', expires = 900, failure = '', existing = false
const writes = []
async function fakeLine(url, options) {
  assert.equal(options.cache, 'no-store')
  if (failure === 'timeout') throw Error('timeout')
  const { pathname, searchParams } = new URL(url)
  let response
  if (pathname === '/oauth2/v2.1/verify') {
    assert.equal(searchParams.get('access_token'), 'a+/=')
    response = { client_id: channel, expires_in: expires }
  } else {
    assert.equal(options.headers.Authorization, 'Bearer a+/=')
    assert.ok(['/v2/profile', '/friendship/v1/status'].includes(pathname))
    response = pathname === '/v2/profile' ? { userId: owner } : { friendFlag: flag }
  }
  return { ok: failure !== '401', json: async () => response }
}
const tenant = { mode: 'store', id: 'shop', slug: 'yamaguchi-cardshop', line_channel_id: '456',
  line_login_channel_id: '123', line_liff_id: '123-X', line_channel_secret: 'test' }
const db = { from(table) {
  return {
    select() { return this }, eq() { return this },
    insert(data) { writes.push({ table, data }); return this },
    update(data) { writes.push({ table, data, update: true }); return this },
    async maybeSingle() { return { data: existing ? { id: 'old' } : null } },
    async single() { return { data: { id: 'new', order_number: 'ST-20261224-011' } } },
  }
} }
const api = load('src/actions/pos-line-checkin.ts', {
  zod: require('zod'), 'next/cache': { revalidatePath() {} },
  '@/lib/tenant': { getTenant: async () => tenant }, '@/lib/store-mode': { isStoreMode: mode => mode === 'store' },
  '@/lib/line-store': { verifyLiffIdToken: async id => id === 'good' ? { userId: 'U1' } : null },
  '@/lib/pos-line-friendship': load('src/lib/pos-line-friendship.ts'),
  '@/lib/pos-buyback': load('src/lib/pos-buyback.ts'), '@/lib/order-access': { grantOrderAccess: async () => {} },
  '@/lib/supabase/admin': { createAdminClient: () => db },
})
const input = { idToken: 'good', accessToken: 'a+/=', name: 'テスト', occupation: '会社員', address: '山口', birthDate: '1990-12-12' }
const verify = () => api.checkStoreFriendship(input.idToken, input.accessToken)
async function denied(reason, override = {}) {
  const res = await api.checkinFromLine({ ...input, friendFlag: true, ...override })
  assert.ok(res.error)
  assert.equal(res.friendship, reason)
  assert.equal(writes.length, 0)
}
async function run() {
  assert.equal(await verify(), 'friend')
  flag = false // customer blocked after opening the form
  assert.equal(await verify(), 'missing')
  await denied('missing')
  existing = true
  await denied('missing')
  flag = 'true'
  await denied('unavailable')
  flag = true
  for (failure of ['401', 'timeout']) await denied('unavailable')
  failure = ''
  channel = 'other'
  await denied('unavailable')
  channel = '123'
  owner = 'U2'
  await denied('unavailable')
  owner = 'U1'
  expires = 0
  await denied('unavailable')
  expires = 900
  await denied('unavailable', { accessToken: undefined })
  await denied(undefined, { idToken: 'wrong' })
  for (existing of [false, true]) {
    assert.equal(await verify(), 'friend')
    assert.equal(writes.length, 0)
    assert.equal((await api.checkinFromLine(input)).intakeNumber, '011')
    assert.equal(writes.length, 2)
    assert.equal(!!writes[0].update, existing)
    assert.equal(writes[1].table, 'orders')
    assert.equal(writes[1].data.line_push_user_id, 'U1')
    assert.equal(writes[1].data.store_customer_id, existing ? 'old' : 'new')
    assert.ok(!JSON.stringify(writes).includes(input.accessToken))
    writes.length = 0
  }
  tenant.slug = 'another-store'
  assert.equal((await api.checkinFromLine({ ...input, accessToken: undefined })).intakeNumber, '011')
  console.log('OK: QR friendship, new and returning customers, recheck, failures, tenant isolation')
}
run().catch(e => { console.error(e); process.exitCode = 1 })
