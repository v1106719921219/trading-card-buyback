// Run with node scripts/tests/pos-ticket-priority.cjs. Fake timers and a paperless mock printer.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')
const js = ts.transpileModule(fs.readFileSync('src/components/pos/waiting-tickets.tsx', 'utf8'), {
  fileName: 'waiting-tickets.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const turn = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

function setup(overrides = {}) {
  const logs = [], print = [], marks = [], timers = new Map(), m = { exports: {} }
  let poll
  const deps = {
    react: {
      createContext: () => ({}), useState: v => [v, next => logs.push(next)],
      useEffect: effect => effect(), useRef: current => ({ current }), useSyncExternalStore: () => true,
    },
    'react/jsx-runtime': { jsx: (_, props) => props },
    'next/navigation': { usePathname: () => '/pos/buy', useRouter: () => ({ refresh() {} }) },
    sonner: { toast: { success() {}, info() {}, error() {} } },
    '@/actions/pos-buyback': { markTicketPrinted: async id => { marks.push(id); return {} } },
    '@/actions/pos-waiting-ticket': {
      pendingWaitingTickets: overrides.pending ?? (async () => ({ ids: ['a'] })),
      reserveWaitingTicket: overrides.reserve ?? (async (id, manual) => ({ address: 'printer', ticket: { id, manual, intakeNumber: '001' } })),
    },
    '@/lib/pos-print': {
      defaultTicketDevice: () => true,
      checkWaitingPrinter: overrides.probe ?? (async () => ({ ok: true })),
      sendWaitingTicket: async (address, ticket, copies) => {
        print.push([ticket.id, ticket.manual, copies])
        return overrides.send ? overrides.send() : { ok: true }
      },
    },
  }
  vm.runInNewContext(js, {
    exports: m.exports, require: k => deps[k], navigator: {}, localStorage: { getItem: () => '1' },
    document: { visibilityState: 'visible', addEventListener() {} },
    window: { setInterval: fn => { poll = fn } },
    setTimeout: (fn, ms) => { timers.set(ms, fn); return ms }, clearTimeout: key => timers.delete(key),
  })
  const ctx = m.exports.WaitingTickets({ address: 'printer' }).value
  return { ctx, poll, logs, print, marks, timers }
}

async function test() {
  for (const stage of ['pending', 'probe']) {
    const read = deferred()
    const p = setup({ [stage]: () => read.promise })
    await turn()
    await p.ctx.issue('a', 'both')
    read.resolve(stage === 'pending' ? { ids: ['a'] } : { ok: true })
    await turn()
    assert.deepEqual(p.print, [['a', true, 'both']])
    assert.deepEqual(p.marks, ['a'])
  }
  const sending = deferred()
  const p = setup({ send: () => sending.promise })
  await turn()
  await p.ctx.issue('a', 'both')
  await p.poll()
  assert.deepEqual(p.print, [['a', false, 'both']])
  sending.resolve({ ok: true })
  await turn()
  assert.deepEqual(p.marks, ['a'])

  for (const [stage, timeout] of [['pending', 20000], ['probe', 18000], ['reserve', 25000], ['send', 20000]]) {
    const late = deferred()
    const stuck = setup({ [stage]: () => late.promise })
    await turn()
    stuck.timers.get(timeout)()
    await turn()
    assert.ok(stuck.logs.some(x => /タイムアウト|不明/.test(x)), stage)
    late.resolve({ ok: true, ids: ['a'], ticket: { id: 'a' } })
    await turn()
    if (stage === 'send') await stuck.poll()
    assert.equal(stuck.print.length, stage === 'send' ? 1 : 0)
    assert.deepEqual(stuck.marks, [])
  }
  console.log('PASS manual priority, stale polls and probes, duplicate prevention, four timeout stages')
}
test().catch(e => { console.error(e); process.exitCode = 1 })
