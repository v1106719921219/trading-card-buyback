// 店舗 POS の受付用の端末: 入力内容の確認、端末の合言葉、移行（列と制約）
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict'), nodeCrypto = require('node:crypto');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, Buffer, process, require: (id) => deps[id] ?? {} });
  return m.exports;
}
(async () => {
const buyback = load('src/lib/pos-buyback.ts');
const form = load('src/lib/pos-kiosk-form.ts', { '@/lib/pos-buyback': buyback });
const base = { name: ' 山本　拓也 ', phone: '０９０-1234-5678', occupation: '会社員', address: ' 山口県山口市1-2-3 ', birthDate: '1990-04-05' };

// 正常: 前後の空白を取り、全角を半角にそろえる。電話番号は数字だけの形も返す
let r = form.validateKioskCheckin(base);
assert.equal(r.ok, true);
assert.equal(r.value.name, '山本 拓也'); assert.equal(r.value.phone, '090-1234-5678'); assert.equal(r.value.phoneNormalized, '09012345678');
assert.equal(r.value.address, '山口県山口市1-2-3'); assert.equal(r.value.minor, false);
// 電話番号は任意
r = form.validateKioskCheckin({ ...base, phone: '' }); assert.equal(r.ok, true); assert.equal(r.value.phone, null); assert.equal(r.value.phoneNormalized, null);
r = form.validateKioskCheckin({ ...base, phone: undefined }); assert.equal(r.ok, true);
// 18 歳未満も受付は作る（保護者の同席が要ることを画面に出す）
const y = new Date().getFullYear();
r = form.validateKioskCheckin({ ...base, birthDate: `${y - 10}-01-01` }); assert.equal(r.ok, true); assert.equal(r.value.minor, true);
// 必須の不足・おかしな値
for (const [patch, msg] of [
  [{ name: '   ' }, /お名前/], [{ occupation: '' }, /ご職業/], [{ address: '' }, /ご住所/],
  [{ birthDate: '' }, /生年月日/], [{ birthDate: '1990-02-31' }, /生年月日/], [{ birthDate: `${y + 1}-01-01` }, /生年月日/], [{ birthDate: '1800-01-01' }, /生年月日/],
  [{ phone: '12345' }, /電話番号/], [{ phone: '090123456789012' }, /電話番号/],
]) { const x = form.validateKioskCheckin({ ...base, ...patch }); assert.equal(x.ok, false, JSON.stringify(patch)); assert.match(x.error, msg); }
assert.equal(form.validateKioskCheckin(null).ok, false);
// 長すぎる入力は切り詰める
assert.equal(form.validateKioskCheckin({ ...base, name: 'あ'.repeat(500) }).value.name.length, 100);

// 端末の合言葉: ハッシュが合うときだけ通す
const kiosk = load('src/lib/pos-kiosk.ts', { 'node:crypto': nodeCrypto, 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const key = kiosk.newKioskKey(), other = kiosk.newKioskKey();
assert.notEqual(key, other); assert.ok(key.length >= 40);
const hash = kiosk.hashKioskKey(key);
assert.match(hash, /^[a-f0-9]{64}$/);
assert.equal(kiosk.kioskKeyMatches(key, hash), true);
for (const [k, h] of [[other, hash], ['', hash], [null, hash], [key, null], [key, ''], [key, 'zz'], ['x'.repeat(300), hash], [hash, hash]]) assert.equal(kiosk.kioskKeyMatches(k, h), false);
assert.equal(await kiosk.isRegisteredKiosk({ kiosk_token_hash: hash }), false);
assert.equal(kiosk.kioskCookieOptions.httpOnly, true);

// 移行: 列が増え、checkin_source は kiosk か NULL だけ。2 回流しても壊れない
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
await db.exec('CREATE TABLE tenants(id uuid primary key); CREATE TABLE orders(id serial primary key, tenant_id uuid);');
const sql = fs.readFileSync('supabase/migrations/20261220000003_store_kiosk_checkin.sql', 'utf8');
await db.exec(sql); await db.exec(sql);
await db.query("INSERT INTO orders(checkin_source) VALUES (NULL), ('kiosk')");
await assert.rejects(() => db.query("INSERT INTO orders(checkin_source) VALUES ('line')"));
await db.query("INSERT INTO tenants(id, kiosk_token_hash) VALUES (gen_random_uuid(), $1)", [hash]);
console.log('pos-kiosk: ok');
})().catch((e) => { console.error(e); process.exit(1); });
