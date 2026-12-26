// 店舗 POS の在庫ラベル: Code 128 の組み立て（在庫の番号 S + 8 桁）と用紙サイズ
// シンボルの表は jsbarcode の出力（コード B の全文字、コード C の 00〜99、自動切り替え）と一致することを実装時に確認済み
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, require: () => ({}) });
  return m.exports;
}
const c = load('src/lib/code128.ts'), l = load('src/lib/pos-labels.ts');
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

// 在庫の番号: 開始 B、S、コード C へ切り替え、数字 2 桁ずつ、チェック、終了
same(c.code128Values('S00000123'), [104, 51, 99, 0, 0, 1, 23, 84, 106]);
same(c.code128Values('S12345678'), [104, 51, 99, 12, 34, 56, 78, 37, 106]);
// チェック = (開始 + Σ 位置 × 値) mod 103
const v = c.code128Values('S99999999'); let sum = v[0]; for (let i = 1; i < v.length - 2; i++) sum += v[i] * i;
assert.equal(v[v.length - 2], sum % 103);
// 数字だけ・偶数桁はコード C で始める。奇数桁は 1 桁をコード B に残す。数字が 3 桁以下ならコード B のまま
same(c.code128Values('1234').slice(0, 3), [105, 12, 34]);
same(c.code128Values('12345').slice(0, 5), [104, 17, 99, 23, 45]);
same(c.code128Values('A12').slice(0, 4), [104, 33, 17, 18]);
// コード C のあとに文字が来たらコード B に戻る
same(c.code128Values('1234AB').slice(0, 6), [105, 12, 34, 100, 33, 34]);
// 使えない文字・空は null
for (const bad of ['', 'リザードン', 'S0000\n', 'x'.repeat(81)]) assert.equal(c.code128Values(bad), null, JSON.stringify(bad));
assert.equal(c.code128Modules('ｓ１'), null);

// モジュール列: 1 シンボル 11、終了 13。棒で始まり棒で終わる
const m = c.code128Modules('S00000123');
assert.equal(m.length, 8 * 11 + 13);
assert.equal(m, '11010010000110111010001011101111011011001100110110011001100110110011101101110100111101001100011101011'); // jsbarcode（CODE128 自動）の出力
assert.ok(m.startsWith('1') && m.endsWith('1'));
// 描画用の棒: 幅の合計が黒いモジュール数と一致し、左右に 10 モジュールの余白
const bars = c.code128Bars('S00000123');
assert.equal(bars.width, 101 + 20);
assert.equal(bars.bars.reduce((s, b) => s + b.width, 0), m.split('1').length - 1);
assert.equal(bars.bars[0].x, 10);
assert.ok(bars.bars.every((b, i) => i === 0 || b.x > bars.bars[i - 1].x + bars.bars[i - 1].width - 1));
assert.equal(c.code128Bars('あ'), null);

// 用紙サイズ
same(l.parseLabelSize('62x29'), { width: 62, height: 29 });
same(l.parseLabelSize(' ４０x３０ '), { width: 40, height: 30 });
for (const bad of [null, '', '62', '62x', 'x29', '10x29', '62x5', '200x30', '62×29', 'ax b']) assert.equal(l.parseLabelSize(bad), null, String(bad));
assert.ok(l.LABEL_SIZE_PRESETS.every((p) => l.parseLabelSize(p.key) && p.size.width === l.parseLabelSize(p.key).width));
// 1 モジュールの幅: 40mm 幅でも 0.25mm（203dpi の 2 ドット）を下回らない
for (const p of l.LABEL_SIZE_PRESETS) assert.ok(l.barcodeModuleWidth(p.size, l.labelFontSizes(p.size).padding) >= 0.25, p.key);
// 印字できない左右 3mm: 文字はその内側、バーコードの棒（余白 10 モジュールの先）もその内側
for (const p of l.LABEL_SIZE_PRESETS) {
  const f = l.labelFontSizes(p.size);
  assert.ok(f.paddingX > l.LABEL_EDGE_UNPRINTABLE, p.key);
  assert.ok(f.barcodeInset + 10 * l.barcodeModuleWidth(p.size, f.barcodeInset) > l.LABEL_EDGE_UNPRINTABLE, p.key);
  assert.ok(l.barcodeModuleWidth(p.size, f.barcodeInset) >= 0.25, p.key);
}
assert.equal(l.labelFontSizes({ width: 42, height: 29 }).barcodeInset, 1.5);
assert.equal(l.labelFontSizes({ width: 20, height: 29 }).barcodeInset, 3.5);
assert.equal(l.labelFontSizes({ width: 62, height: 20 }).showDetail, false);
assert.equal(l.labelFontSizes({ width: 62, height: 29 }).nameLines, 2);
// バーコードの高さ: ラベルの高さの 1/8（下限 3mm）。空いた分は商品名の行数へ。全部足してもラベルの高さを超えない
for (const p of l.LABEL_SIZE_PRESETS) for (const withPrice of [true, false]) {
  const f = l.labelFontSizes(p.size), b = l.labelBarcodeLayout(p.size, withPrice);
  assert.ok(b.barcodeHeight >= l.BARCODE_MIN_HEIGHT, p.key);
  assert.ok(b.nameLines >= f.nameLines, p.key);
  assert.ok(b.foldGap >= 0 && b.foldGap <= l.BARCODE_FOLD_GAP, p.key);
  const used = f.padding * 2 + b.barcodeHeight + b.foldGap + 0.4 + (0.3 + f.detail * 1.2) + f.name * l.NAME_LINE_HEIGHT * b.nameLines + (withPrice ? 0.6 + f.price : 0);
  assert.ok(used <= p.size.height + 1e-6, p.key + ' ' + used);
}
same(l.labelBarcodeLayout({ width: 42, height: 29 }, true), { barcodeHeight: 3.6, foldGap: 3, nameLines: 3 });
// 高さが足りないラベルは、商品名の行数を保ってすき間を狭める
assert.ok(l.labelBarcodeLayout({ width: 62, height: 20 }, true).foldGap < l.BARCODE_FOLD_GAP);
// 商品名の行: 型番と PSA 番号をかっこで付ける。名前に型番があれば重ねない。小さいラベルは名前だけ
assert.equal(l.labelNameText({ name: 'メガルカリオex', model_number: 'M1L 088/063 SAR', psa_cert_number: null }), 'メガルカリオex (M1L 088/063 SAR)');
assert.equal(l.labelNameText({ name: 'メガルカリオex M1L 088/063 SAR', model_number: 'M1L 088/063 SAR', psa_cert_number: null }), 'メガルカリオex M1L 088/063 SAR');
assert.equal(l.labelNameText({ name: 'リザードン PSA10', model_number: '006/165', psa_cert_number: '12345678' }), 'リザードン PSA10 (006/165 PSA 12345678)');
assert.equal(l.labelNameText({ name: 'ノーマルまとめ', model_number: null, psa_cert_number: null }), 'ノーマルまとめ');
assert.equal(l.labelNameText({ name: 'メガルカリオex', model_number: 'M1L 088/063 SAR', psa_cert_number: null }, false), 'メガルカリオex');
// 売価の大きさ: 99 万円台までは大きく、100 万円以上は元の大きさ
{ const f = l.labelFontSizes({ width: 42, height: 29 });
  assert.equal(l.labelPriceSize(f, '¥999,999'), 5); assert.equal(l.labelPriceSize(f, '¥1,234,560'), 4.4); assert.ok(f.priceLong < f.price); }
// 状態: ランクがあれば「状態B」、無ければ出さない
assert.equal(l.labelConditionText('B'), '状態B');
for (const none of [null, undefined, '', ' ']) assert.equal(l.labelConditionText(none), null);
console.log('pos-labels: ok');
