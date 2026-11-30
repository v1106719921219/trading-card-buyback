// 店舗 POS の価格の決め方: 通販の買取価格 × 率（切り捨て）、仕入単価 × 上乗せ率（切り上げ）、商品ごとの調整、設定の検証
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, require: n => deps[n] ?? {} });
  return m.exports;
}
const pp = load('src/lib/pos-prices.ts');
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
const d = pp.DEFAULT_STORE_PRICING;

// 買取 = 通販の 95% を 10 円単位で切り捨て（2026-11-23 決定）
assert.equal(pp.storeBuyPrice(16000, d), 15200);
assert.equal(pp.storeBuyPrice(1000, d), 950);
assert.equal(pp.storeBuyPrice(1010, d), 950);   // 959.5 → 950
assert.equal(pp.storeBuyPrice(155, d), 140);    // 147.25 → 140
assert.equal(pp.storeBuyPrice(10, d), 0);       // 9.5 → 0
assert.equal(pp.storeBuyPrice(0, d), 0);
assert.equal(pp.storeBuyPrice(null, d), 0);
assert.equal(pp.storeBuyPrice(-100, d), 0);
// 小数の誤差で 1 単位ずれないこと（割り切れる値はそのまま）
for (const price of [200, 2000, 20000, 123400, 9999800]) assert.equal(pp.storeBuyPrice(price, d), price * 95 / 100);
assert.equal(pp.storeBuyPrice(16000, { ...d, buyRate: 1 }), 16000);
assert.equal(pp.storeBuyPrice(16050, { ...d, buyRate: 0.9, buyRoundUnit: 100 }), 14400);
assert.equal(pp.storeBuyPrice(999, { ...d, buyRate: 0.955, buyRoundUnit: 1 }), 954);

// 売価 = 仕入単価の +10% を 10 円単位で切り上げ
assert.equal(pp.storeSalePrice(15200, d), 16720);
assert.equal(pp.storeSalePrice(1000, d), 1100);  // ちょうどは上げない
assert.equal(pp.storeSalePrice(950, d), 1050);   // 1045 → 1050
assert.equal(pp.storeSalePrice(101, d), 120);    // 111.1 → 120
assert.equal(pp.storeSalePrice(0, d), null);
assert.equal(pp.storeSalePrice(null, d), null);
for (const cost of [100, 300, 500, 7000, 123000]) assert.equal(pp.storeSalePrice(cost, d), cost * 110 / 100);
assert.equal(pp.storeSalePrice(1234, { ...d, saleMarkupRate: 1.2, saleRoundUnit: 100 }), 1500);

// 商品ごとの調整が率の計算より優先。0 円の調整（買い取らない）も有効
same(pp.resolveBuyPrice(16000, null, d), { price: 15200, auto: 15200, adjusted: false });
same(pp.resolveBuyPrice(16000, undefined, d), { price: 15200, auto: 15200, adjusted: false });
same(pp.resolveBuyPrice(16000, 14000, d), { price: 14000, auto: 15200, adjusted: true });
same(pp.resolveBuyPrice(16000, 0, d), { price: 0, auto: 15200, adjusted: true });

// テナントの設定を読む。移行前（列なし）や壊れた値は既定値
same(pp.pricingFromTenant({ store_price_rate: '0.9500', store_buy_round_unit: 10, store_sale_markup_rate: '1.1000', store_sale_round_unit: 10 }), d);
same(pp.pricingFromTenant({ store_price_rate: 0.9 }), { buyRate: 0.9, buyRoundUnit: 10, saleMarkupRate: 1.1, saleRoundUnit: 10 });
same(pp.pricingFromTenant(null), { buyRate: 1, buyRoundUnit: 10, saleMarkupRate: 1.1, saleRoundUnit: 10 });
same(pp.pricingFromTenant({ store_price_rate: 0, store_buy_round_unit: 7, store_sale_markup_rate: 0.5, store_sale_round_unit: 100 }), { buyRate: 1, buyRoundUnit: 10, saleMarkupRate: 1.1, saleRoundUnit: 100 });

// 設定の入力
const ok = pp.validateStorePricing({ buy_rate_percent: '９５', buy_round_unit: '10', sale_markup_percent: '10%', sale_round_unit: '10' });
assert.equal(ok.ok, true); same(ok.value, d);
same(pp.validateStorePricing({ buy_rate_percent: '92.5', buy_round_unit: '100', sale_markup_percent: '0', sale_round_unit: '1' }).value, { buyRate: 0.925, buyRoundUnit: 100, saleMarkupRate: 1, saleRoundUnit: 1 });
for (const bad of [
  { buy_rate_percent: '', buy_round_unit: '10', sale_markup_percent: '10', sale_round_unit: '10' },
  { buy_rate_percent: '0', buy_round_unit: '10', sale_markup_percent: '10', sale_round_unit: '10' },
  { buy_rate_percent: '201', buy_round_unit: '10', sale_markup_percent: '10', sale_round_unit: '10' },
  { buy_rate_percent: '95.123', buy_round_unit: '10', sale_markup_percent: '10', sale_round_unit: '10' },
  { buy_rate_percent: '95', buy_round_unit: '7', sale_markup_percent: '10', sale_round_unit: '10' },
  { buy_rate_percent: '95', buy_round_unit: '10', sale_markup_percent: '-5', sale_round_unit: '10' },
  { buy_rate_percent: '95', buy_round_unit: '10', sale_markup_percent: '401', sale_round_unit: '10' },
  { buy_rate_percent: '95', buy_round_unit: '10', sale_markup_percent: '', sale_round_unit: '10' },
]) assert.equal(pp.validateStorePricing(bad).ok, false, JSON.stringify(bad));
// 設定 → 入力 → 設定で元に戻る
same(pp.validateStorePricing(pp.pricingToInput(d)).value, d);
same(pp.validateStorePricing(pp.pricingToInput({ buyRate: 0.925, buyRoundUnit: 50, saleMarkupRate: 1.155, saleRoundUnit: 100 })).value, { buyRate: 0.925, buyRoundUnit: 50, saleMarkupRate: 1.155, saleRoundUnit: 100 });

// 商品ごとの買取価格の入力
same(pp.validateBuyPriceOverride('１５，０００円'), { ok: true, value: 15000 });
same(pp.validateBuyPriceOverride('0'), { ok: true, value: 0 });
for (const bad of ['', 'abc', '-1', '1.5', '999999999999']) assert.equal(pp.validateBuyPriceOverride(bad).ok, false, bad);

// 検索語: 全角をそろえ、PostgREST の区切り文字を落とし、5 語まで
same(pp.searchTerms('　リザードン　ＳＶ２ａ  201/165 '), ['リザードン', 'SV2a', '201/165']);
same(pp.searchTerms('a,b (c) %d% "e"'), ['ab', 'c', 'd', 'e']);
same(pp.searchTerms('1 2 3 4 5 6 7'), ['1', '2', '3', '4', '5']);
same(pp.searchTerms(null), []);

assert.match(pp.describePricing(d), /通販の 95%（10 円単位で切り捨て）／売価 = 仕入単価の \+10%（10 円単位で切り上げ）/);
console.log('pos-prices: ok');
