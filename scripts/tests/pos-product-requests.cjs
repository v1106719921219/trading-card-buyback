// 店舗 POS: 価格表にない商品の追加申請の検証（商品名・型番・買取価格）、名前確認待ちの判定、確認時の変更点
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, require: n => deps[n] ?? {} });
  return m.exports;
}
const pr = load('src/lib/pos-product-requests.ts');
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

// 全角・余分な空白をそろえる。型番は任意
same(pr.validateStoreProduct({ name: '　リザードン　ｅｘ  ＳＡＲ ', model_number: ' ２０１/１６５ ', buy_price: '１５，０００円' }),
  { ok: true, value: { name: 'リザードン ex SAR', model_number: '201/165', buy_price: 15000 } });
same(pr.validateStoreProduct({ name: 'プロモ', model_number: '', buy_price: 0 }), { ok: true, value: { name: 'プロモ', model_number: null, buy_price: 0 } });
for (const bad of [
  { name: '', model_number: '', buy_price: '100' },
  { name: '   ', model_number: '', buy_price: '100' },
  { name: 'あ'.repeat(201), model_number: '', buy_price: '100' },
  { name: 'x', model_number: 'm'.repeat(101), buy_price: '100' },
  { name: 'x', model_number: '', buy_price: '' },
  { name: 'x', model_number: '', buy_price: '-1' },
  { name: 'x', model_number: '', buy_price: '1.5' },
  { name: 'x', model_number: '', buy_price: '999999999999' },
]) assert.equal(pr.validateStoreProduct(bad).ok, false, JSON.stringify(bad).slice(0, 60));

// 申請中だけ在庫を止める。承認・却下・申請なしは止めない
assert.equal(pr.isHeldForNameCheck('pending'), true);
for (const s of ['approved', 'rejected', null, undefined, '']) assert.equal(pr.isHeldForNameCheck(s), false);

assert.equal(pr.isStoreProductStatus('pending'), true);
assert.equal(pr.isStoreProductStatus('done'), false);
same(Object.keys(pr.STORE_PRODUCT_STATUS_LABELS), ['pending', 'approved', 'rejected']);

// 確認で変わったところ
same(pr.describeReviewChanges({ name: 'りざーどん', model_number: null, buy_price: 9000 }, { name: 'リザードン ex', model_number: '201/165', buy_price: 9500 }),
  ['商品名: りざーどん → リザードン ex', '型番: なし → 201/165', '買取価格: 9000 円 → 9500 円']);
same(pr.describeReviewChanges({ name: 'a', model_number: 'b', buy_price: 1 }, { name: 'a', model_number: 'b', buy_price: 1 }), []);
console.log('pos-product-requests: ok');
