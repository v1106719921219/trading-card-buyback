// 店舗 POS のオリパの純粋ロジック: 目標額、等級の目安額、候補の選び方、集計、終了時の戻す点数
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
function load(file, deps = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module: m, exports: m.exports, require: n => deps[n] ?? {} });
  return m.exports;
}
const o = load('src/lib/pos-oripa.ts'), ps = load('src/lib/pos-sales.ts');
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

const tiers = (a, b, n) => [{ name: '1 等', count: a, unitValue: null }, { name: '2 等', count: b, unitValue: null }, { name: '通常枠', count: n, unitValue: null }];
const plan = { slots: 100, unitPrice: 1000, ratePercent: 80, tiers: tiers(1, 5, 94) };

// 総額と目標額（総額 × 還元率）
assert.equal(o.oripaTotal(plan), 100000);
assert.equal(o.oripaTargetValue(plan), 80000);
assert.equal(o.oripaTargetValue({ slots: 3, unitPrice: 333, ratePercent: 33.3 }), 333);
// 通常枠の本数 = 口数 − ほかの等級
assert.equal(o.normalTierCount(100, tiers(1, 5, 0)), 94);
assert.equal(o.normalTierCount(100, [{ count: 0 }]), 100);

// 入力の確認
assert.equal(o.validateOripaPlan(plan), null);
assert.match(o.validateOripaPlan({ ...plan, slots: 0 }), /口数/);
assert.match(o.validateOripaPlan({ ...plan, unitPrice: 0 }), /1 口の値段/);
assert.match(o.validateOripaPlan({ ...plan, ratePercent: NaN }), /還元率/);
assert.match(o.validateOripaPlan({ ...plan, tiers: tiers(1, 5, 90) }), /合計（96）が口数（100）/);
assert.match(o.validateOripaPlan({ ...plan, tiers: tiers(96, 5, -1) }), /通常枠.*1 以上/);
assert.match(o.validateOripaPlan({ ...plan, tiers: [{ name: 'A', count: 50, unitValue: null }, { name: 'A', count: 50, unitValue: null }] }), /重なって/);
assert.match(o.validateOripaPlan({ ...plan, tiers: [] }), /等級/);

// 目安額: おまかせは目標額の 6 割を 4:2:1… で分ける。入力があればそのまま。通常枠は null
same(o.oripaTierTargets(plan), [32000, 3200, null]);            // 80,000 × 0.6 = 48,000 → 1 等 32,000 / 2 等 16,000 ÷ 5
same(o.oripaTierTargets({ ...plan, tiers: [{ name: '1 等', count: 1, unitValue: 50000 }, { name: '2 等', count: 5, unitValue: null }, { name: '通常枠', count: 94, unitValue: null }] }), [50000, 3200, null]);
same(o.oripaTierTargets({ ...plan, tiers: [{ name: '通常枠', count: 100, unitValue: null }] }), [null]);

// 候補: 上の等級から目安額に近い在庫を取り、通常枠は残りの額に合わせる
const inv = (id, price, available = 1, cost = Math.round(price * 0.7)) => ({ kind: 'inventory', id, name: 'カード ' + id, price, cost, available });
const stock = [
  inv('a', 30000), inv('b', 35000), inv('c', 12000),
  inv('d', 3000), inv('e', 3300), inv('f', 3500), inv('g', 2800), inv('h', 4000), inv('i', 2500),
  inv('m', 800, 10), inv('n', 500, 20),
  { kind: 'band', id: 'band100', name: '100 円帯', price: 100, cost: 30, available: 500 },
  { kind: 'band', id: 'band300', name: '300 円帯', price: 300, cost: 90, available: 200 },
  { kind: 'band', id: 'empty', name: '在庫なし帯', price: 50, cost: 10, available: 0 },
];
const s = o.suggestOripaLines(plan, stock);
same(s.shortages, [0, 0, 0]);
const sum = o.summarizeOripa(plan, s.lines);
same(sum.filled, [1, 5, 94]);
assert.equal(sum.complete, true);
// 1 等は 32,000 に近い 30,000（35,000 より近い）
same(s.lines.filter((l) => l.tierIndex === 0).map((l) => [l.id, l.quantity]), [['a', 1]]);
// 2 等は 3,200 前後の 5 点
assert.equal(s.lines.filter((l) => l.tierIndex === 1).reduce((n, l) => n + l.quantity, 0), 5);
assert.ok(s.lines.filter((l) => l.tierIndex === 1).every((l) => l.unitValue >= 2500 && l.unitValue <= 4000));
// 合計は目標額（80,000）の ±3% に収まり、在庫数を超えて使わない
assert.ok(Math.abs(sum.contentValue - 80000) <= 2400, String(sum.contentValue));
for (const u of stock) assert.ok(o.oripaUsedQuantity(s.lines, u.kind, u.id) <= u.available, u.id);
assert.equal(o.oripaUsedQuantity(s.lines, 'band', 'empty'), 0);
assert.equal(sum.total, 100000);
assert.equal(sum.actualRate, Math.round(sum.contentValue / 100) / 10);
assert.equal(sum.profit, 100000 - sum.contentCost);
// 同じ条件・同じ在庫なら同じ候補
same(o.suggestOripaLines(plan, [...stock].reverse()), s);

// 在庫が足りないときは、足りない点数を等級ごとに返す
const few = o.suggestOripaLines({ ...plan, slots: 10, tiers: tiers(1, 5, 4) }, [inv('a', 30000), inv('d', 3000), inv('e', 3300)]);
same(few.shortages, [0, 3, 4]);
assert.equal(o.summarizeOripa({ ...plan, slots: 10, tiers: tiers(1, 5, 4) }, few.lines).complete, false);
same(o.suggestOripaLines(plan, []), { lines: [], shortages: [1, 5, 94] });

// 手で足す・点数を変える: 等級をまたいでも在庫数を超えない
const line = (tierIndex, u, quantity = 1) => ({ tierIndex, kind: u.kind, id: u.id, name: u.name, unitValue: u.price, unitCost: u.cost, quantity, available: u.available });
let lines = o.addOripaLine([], line(0, inv('m', 800, 3), 2)).lines;
lines = o.addOripaLine(lines, line(0, inv('m', 800, 3))).lines;
same(lines.map((l) => l.quantity), [3]);
assert.match(o.addOripaLine(lines, line(2, inv('m', 800, 3))).error, /在庫は 3 点/);
lines = o.setOripaLineQuantity(lines, o.oripaLineKey(lines[0]), 1).lines;
lines = o.addOripaLine(lines, line(2, inv('m', 800, 3), 2)).lines;
same(lines.map((l) => [l.tierIndex, l.quantity]), [[0, 1], [2, 2]]);
assert.match(o.setOripaLineQuantity(lines, o.oripaLineKey(lines[0]), 2).error, /在庫は 3 点/);
same(o.setOripaLineQuantity(lines, o.oripaLineKey(lines[0]), 0).lines.map((l) => l.tierIndex), [2]);
assert.match(o.setOripaLineQuantity(lines, o.oripaLineKey(lines[0]), 1.5).error, /整数/);

// RPC に渡す形
same(o.toOripaLinePayload([line(0, inv('a', 30000)), line(2, stock[11], 80)]), [
  { tier_index: 0, inventory_item_id: 'a', quantity: 1, unit_value: 30000 },
  { tier_index: 2, price_band_id: 'band100', quantity: 80, unit_value: 100 },
]);

// 還元率は小数 1 桁
assert.equal(o.oripaRate(79850, 100000), 79.9);
assert.equal(o.oripaRate(1, 0), 0);
assert.equal(o.oripaRemaining({ slots: 100, sold_slots: 97 }), 3);

// 終了: 戻す点数の合計 = 売れ残りの口数
const items = [{ id: 'x', name: 'A', quantity: 1 }, { id: 'y', name: 'B', quantity: 5 }, { id: 'z', name: '100 円帯', quantity: 94 }];
same(o.validateOripaReturns({ slots: 100, sold_slots: 97 }, items, { y: 1, z: 2 }), { ok: true, lines: [{ oripa_item_id: 'y', quantity: 1 }, { oripa_item_id: 'z', quantity: 2 }] });
assert.match(o.validateOripaReturns({ slots: 100, sold_slots: 97 }, items, { y: 1 }).error, /売れ残りは 3 口.*いま 1 点/);
assert.match(o.validateOripaReturns({ slots: 100, sold_slots: 97 }, items, { x: 2, z: 1 }).error, /0〜1/);
same(o.validateOripaReturns({ slots: 100, sold_slots: 100 }, items, {}), { ok: true, lines: [] });

// 「出た」と記録した分は戻せない
assert.match(o.validateOripaReturns({ slots: 100, sold_slots: 97 }, [{ id: 'y', name: 'B', quantity: 5, drawn_quantity: 3 }, { id: 'z', name: '帯', quantity: 95 }], { y: 3 }).error, /0〜2/);
same(o.validateOripaReturns({ slots: 100, sold_slots: 97 }, [{ id: 'y', name: 'B', quantity: 5, drawn_quantity: 3 }, { id: 'z', name: '帯', quantity: 95 }], { y: 2, z: 1 }).ok, true);

// 当たりの等級 = 通常枠（最後）以外。等級が 1 つなら当たりなし
same([o.isPrizeTier(0, 3), o.isPrizeTier(1, 3), o.isPrizeTier(2, 3), o.isPrizeTier(0, 1)], [true, true, false, false]);

// 売れ残りの見積もり: 記録なしは平均。出た当たりを記録すると、その分を実額で除く
const op = { slots: 100, sold_slots: 60, content_cost: 50000, content_value: 80000 };
same(o.oripaRemainingEstimate(op, []), { slots: 40, cost: 20000, value: 32000, drawnCount: 0 });
// 1 等（仕入 20,000・売価 30,000）が出た: 残り 30,000 / 50,000 を 99 点で平均し、40 口ぶん
same(o.oripaRemainingEstimate(op, [{ unit_cost: 20000, unit_value: 30000, drawn_quantity: 1 }]), { slots: 40, cost: Math.round(30000 * 40 / 99), value: Math.round(50000 * 40 / 99), drawnCount: 1 });
// 完売・売れていない・全部記録済み
same(o.oripaRemainingEstimate({ ...op, sold_slots: 100 }, []), { slots: 0, cost: 0, value: 0, drawnCount: 0 });
same(o.oripaRemainingEstimate({ ...op, sold_slots: 0 }, []), { slots: 100, cost: 50000, value: 80000, drawnCount: 0 });
same(o.oripaRemainingEstimate({ slots: 2, sold_slots: 2, content_cost: 300, content_value: 500 }, [{ unit_cost: 150, unit_value: 250, drawn_quantity: 2 }]), { slots: 0, cost: 0, value: 0, drawnCount: 2 });

// 販売のカート: オリパは残り口数を超えて入れられない。会計の RPC には oripa_id で渡す
const cartLine = { kind: 'oripa', id: 'op1', name: 'オリパ 年末', unitPrice: 1000, quantity: 1, available: 2 };
let cart = ps.addToCart([], cartLine).lines;
cart = ps.addToCart(cart, cartLine).lines;
assert.match(ps.addToCart(cart, cartLine).error, /残りは 2 口/);
assert.match(ps.setCartQuantity(cart, ps.cartKey(cartLine), 3).error, /残りは 2 口/);
same(ps.toSaleLines(cart), [{ oripa_id: 'op1', quantity: 2, unit_price: 1000 }]);
assert.equal(ps.cartTotals(cart).total, 2000);

// 分析: オリパ終了時の仕入れ値の調整は、その日の粗利から引く（負なら足す）。期間外の日は無視
const daily = ps.buildDailyRows('2026-12-30', '2026-12-31', {
  buybacks: [], sales: [{ sold_on: '2026-12-30', total: 6000, cost: 3000 }],
  costAdjustments: [{ on: '2026-12-31', amount: 6760 }, { on: '2026-12-30', amount: -500 }, { on: '2027-01-01', amount: 999 }],
});
same(daily.map((r) => [r.date, r.salesAmount, r.grossProfit]), [['2026-12-30', 6000, 3500], ['2026-12-31', 0, -6760]]);

console.log('pos-oripa: ok');
