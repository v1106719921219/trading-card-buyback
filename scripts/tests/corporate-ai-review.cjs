// 登記簿の AI 自動チェック: すべて一致したときだけ自動で確認済みにし、それ以外はスタッフの確認待ちのまま残すことを確かめる
const fs = require('fs'), vm = require('vm'), ts = require('typescript'), assert = require('node:assert/strict');

let aiAnswer, aiCalls, stopReason, limitOk, state;
const good = () => ({
  verdict: 'pass', document_is_registry: true, document_complete: true,
  extracted_corporate_name: '株式会社テスト', extracted_address: '東京都渋谷区一丁目2番3号', extracted_company_number: '0110-01-123456',
  extracted_representatives: ['代表 太郎'], issue_date: '2026-11-20',
  corporate_name_match: true, address_match: true, representative_match: true, account_holder_match: true, concerns: [], summary: 'すべて一致',
});
class Anthropic {
  constructor() { this.messages = { create: async (params) => { aiCalls.push(params); return { stop_reason: stopReason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '```json\n' + JSON.stringify(aiAnswer) + '\n```' }] } } } }
}
const sharp = () => { const c = { rotate: () => c, resize: () => c, jpeg: () => c, toBuffer: async () => Buffer.from('jpeg') }; return c };

// Supabase クライアントの最小の代役。テーブルごとに state を読み書きする
function query(table) {
  const q = { table, op: 'select', filters: {}, patch: null };
  const run = async () => {
    if (table === 'corporate_registrations') {
      if (q.op === 'update') {
        if (q.filters.status && q.filters.status !== state.registration.status) return { data: [], error: null };
        Object.assign(state.registration, q.patch); return { data: [{ id: 'reg' }], error: null };
      }
      return { data: state.registration, error: null };
    }
    if (table === 'orders') return { data: state.orders, error: null };
    if (table === 'corporate_registration_files') return { data: state.files, error: null };
    if (table === 'security_audit_events') { state.audit.push(q.patch); return { data: null, error: null } }
    throw new Error('unexpected table ' + table);
  };
  Object.assign(q, {
    select: () => q, eq: (k, v) => { q.filters[k] = v; return q }, is: () => q, order: () => q, limit: () => q,
    update: (patch) => { q.op = 'update'; q.patch = patch; return q }, insert: (row) => { q.op = 'insert'; q.patch = row; return q },
    maybeSingle: run, then: (ok, ng) => run().then(ok, ng),
  });
  return q;
}
const db = {
  from: query,
  storage: { from: () => ({ download: async (path) => ({ data: state.missing === path ? null : { arrayBuffer: async () => new ArrayBuffer(4) }, error: null }) }) },
  rpc: async (name, args) => {
    state.rpc.push([name, args]);
    if (state.registration.status !== 'pending') return { error: { message: '確認待ちではありません' } };
    state.registration.status = 'approved'; return { error: null };
  },
};
const deps = {
  'server-only': {}, zod: require('zod'), sharp: { default: sharp }, '@anthropic-ai/sdk': { default: Anthropic },
  '@/lib/supabase/admin': { createAdminClient: () => db }, '@/lib/shared-rate-limit': { consumeLimit: async () => limitOk },
};
const mod = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/corporate-ai-review.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
  { exports: mod.exports, module: mod, require: (n) => { if (!(n in deps)) throw new Error('missing stub ' + n); return deps[n] }, process, Buffer, console: { error() {}, log() {} }, JSON, Date });
const m = mod.exports;

function reset(overrides = {}) {
  process.env.ANTHROPIC_API_KEY = 'test';
  aiAnswer = good(); aiCalls = []; stopReason = 'end_turn'; limitOk = true;
  state = {
    registration: { id: 'reg', status: 'pending', reviewed_at: null },
    orders: [{ id: 'order', customer_name: '代表 太郎', bank_account_holder: 'カ）テスト', corporate_name: '株式会社テスト', corporate_number: '9011001123456', corporate_prefecture: '東京都', corporate_address: '渋谷区1-2-3', corporate_applicant_role: 'representative' }],
    files: [{ storage_path: 'a/1.jpg', uploaded_at: '2026-12-01T00:00:00Z' }, { storage_path: 'a/2.jpg', uploaded_at: '2026-12-01T00:00:01Z' }],
    rpc: [], audit: [], missing: null, ...overrides,
  };
}
let count = 0;
async function test(name, f) { reset(); await f(); count++; console.log('PASS ' + name) }
const run = () => m.runCorporateAiReviewAndApply('tenant', 'reg');
const untouched = () => { assert.equal(state.registration.status, 'pending'); assert.equal(state.rpc.length, 0) };

(async () => {
  await test('すべて一致: 自動で確認済みにし、結果と監査ログを残す', async () => {
    await run();
    assert.equal(state.rpc.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(state.rpc[0])), ['review_corporate_registration', { p_tenant: 'tenant', p_registration: 'reg', p_approve: true, p_reason: null, p_actor: null }]);
    assert.equal(state.registration.status, 'approved');
    assert.equal(state.registration.ai_review_status, 'auto_approved');
    assert.equal(state.registration.ai_review.verdict, 'pass');
    assert.equal(state.audit[0].action, 'corporate_registration_ai_auto_approved');
    assert.equal(aiCalls[0].messages[0].content.filter((c) => c.type === 'image').length, 2);
    assert.match(aiCalls[0].messages[0].content.at(-1).text, /カ）テスト/);
  });

  for (const [name, change] of [
    ['法人名が不一致', (a) => { a.corporate_name_match = false }],
    ['住所が不一致', (a) => { a.address_match = false }],
    ['代表者が不一致', (a) => { a.representative_match = false }],
    ['代表者の照合なし（代表者の申込なのに null）', (a) => { a.representative_match = null }],
    ['口座名義が不一致', (a) => { a.account_holder_match = false }],
    ['登記簿ではない', (a) => { a.document_is_registry = false }],
    ['ページ不足', (a) => { a.document_complete = false }],
    ['懸念あり', (a) => { a.concerns = ['2ページ目が不鮮明'] }],
    ['AI の判定が needs_review', (a) => { a.verdict = 'needs_review' }],
    ['法人番号が登記簿と違う', (a) => { a.extracted_company_number = '011001999999' }],
  ]) {
    await test(`${name}: 確認済みにせず、結果だけ残す`, async () => {
      change(aiAnswer);
      await run();
      untouched();
      assert.equal(state.registration.ai_review_status, 'needs_review');
      assert.equal(state.registration.ai_review.verdict, 'needs_review');
      assert.equal(state.audit[0].action, 'corporate_registration_ai_needs_review');
    });
  }

  await test('法人番号の食い違いは懸念として残る', async () => {
    aiAnswer.extracted_company_number = '011001999999';
    await run();
    assert.match(state.registration.ai_review.concerns[0], /法人番号が登記簿と合いません/);
  });

  await test('従業員の申込: 代表者の照合なし（null）で、他がすべて一致なら確認済み', async () => {
    state.orders[0].corporate_applicant_role = 'employee';
    aiAnswer.representative_match = null;
    await run();
    assert.equal(state.registration.status, 'approved');
    assert.match(aiCalls[0].messages[0].content.at(-1).text, /申込者は従業員なので/);
  });

  await test('再提出: 差し戻し後に送られた画像だけを見る', async () => {
    state.registration.reviewed_at = '2026-12-01T00:00:00.500Z';
    await run();
    assert.equal(aiCalls[0].messages[0].content.filter((c) => c.type === 'image').length, 1);
  });

  for (const [name, setup] of [
    ['API キーなし', () => { delete process.env.ANTHROPIC_API_KEY }],
    ['回数の上限', () => { limitOk = false }],
    ['確認待ちではない', () => { state.registration.status = 'rejected' }],
    ['この登記簿の未確認の注文が 1 件ではない', () => { state.orders.push({ ...state.orders[0], id: 'order2' }) }],
    ['画像を取り出せない', () => { state.missing = 'a/2.jpg' }],
    ['AI が拒否', () => { stopReason = 'refusal' }],
    ['AI の出力が途中で切れた', () => { stopReason = 'max_tokens' }],
    ['AI の出力が形式どおりでない', () => { delete aiAnswer.address_match }],
  ]) {
    await test(`${name}: 何も変えない（スタッフの確認待ちのまま）`, async () => {
      setup();
      const before = state.registration.status;
      await run();
      assert.equal(state.registration.status, before);
      assert.equal(state.rpc.length, 0);
      assert.equal(state.registration.ai_review, undefined);
      assert.equal(state.audit.length, 0);
    });
  }

  await test('AI の実行中にスタッフが確認を済ませていたら上書きしない', async () => {
    // 画像を取り出している間（AI の応答前）に、スタッフが差し戻した状況を作る
    const original = db.storage.from;
    db.storage.from = () => ({ download: async () => { state.registration.status = 'rejected'; return { data: { arrayBuffer: async () => new ArrayBuffer(4) }, error: null } } });
    try { await run() } finally { db.storage.from = original }
    assert.equal(state.registration.status, 'rejected');
    assert.equal(state.registration.ai_review, undefined);
    assert.equal(state.rpc.length, 0);
  });

  console.log(`corporate-ai-review: ok (${count} tests)`);
})().catch((e) => { console.error(e); process.exit(1) });
