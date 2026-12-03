// 店舗 POS の設定タブ（受付票のプリンタ接続先、LINEチェックインのチャンネル情報）の純粋な検証
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, require: () => ({}) });
  return m.exports;
}
const s = load('src/lib/pos-settings.ts');
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

// プリンタの接続先: http(s):// と末尾のスラッシュは取り除く。IP・ホスト名・ポートは許す
assert.equal(s.normalizePrinterAddress('192.168.1.50'), '192.168.1.50');
assert.equal(s.normalizePrinterAddress('https://printer.local:8043/'), 'printer.local:8043');
assert.equal(s.normalizePrinterAddress('  '), null);
for (const bad of ['printer!.local', 'あ', 'printer.local:', '192.168.1.50/path']) assert.equal(s.normalizePrinterAddress(bad), null, bad);

// LINEチャンネル設定: 4 項目とも空なら素通し。入っていれば形式を確かめる
const empty = s.validateLineChannel({ line_channel_id: '', line_channel_secret: '', line_liff_id: '', line_login_channel_id: '' });
assert.ok(empty.ok);
same(empty.value, { line_channel_id: null, line_channel_secret: null, line_liff_id: null, line_login_channel_id: null });

const ok = s.validateLineChannel({ line_channel_id: '1234567890', line_channel_secret: 'a'.repeat(32), line_liff_id: '1234567890-abcdWXYZ', line_login_channel_id: '2012968143' });
assert.ok(ok.ok);
same(ok.value, { line_channel_id: '1234567890', line_channel_secret: 'a'.repeat(32), line_liff_id: '1234567890-abcdWXYZ', line_login_channel_id: '2012968143' });

assert.equal(s.validateLineChannel({ line_channel_id: 'abc', line_channel_secret: '', line_liff_id: '', line_login_channel_id: '' }).ok, false);
assert.equal(s.validateLineChannel({ line_channel_id: '', line_channel_secret: 'not-hex!!', line_liff_id: '', line_login_channel_id: '' }).ok, false);
assert.equal(s.validateLineChannel({ line_channel_id: '', line_channel_secret: '', line_liff_id: 'bad-format', line_login_channel_id: '' }).ok, false);
assert.equal(s.validateLineChannel({ line_channel_id: '', line_channel_secret: '', line_liff_id: '', line_login_channel_id: 'abc' }).ok, false);

console.log('pos-settings: ok');
