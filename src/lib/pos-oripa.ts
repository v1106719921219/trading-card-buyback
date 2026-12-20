/**
 * 店舗 POS のオリパ（店頭の在庫から中身を選んで作り、1 口ずつ売る）の純粋ロジック。
 * DB やネットワークに触れない（scripts/tests/pos-oripa.cjs で検証する）。
 *
 * 決めごと（2026-12-20）:
 * - 還元率 = 中身の店頭売価（税込）の合計 ÷ 総額（口数 × 1 口の値段）
 * - 等級と本数は作る人が決める。最後の等級が「通常枠」で、本数は 口数 − ほかの等級の本数
 * - 1 口 = 中身 1 点。通常枠には価格帯のカード（1 枚ごとの記録がない在庫）も使う
 */

export interface OripaTierInput {
  name: string
  /** 本数。最後の等級（通常枠）は 口数 − ほかの本数 に合わせる */
  count: number
  /** 1 本あたりの目安額（店頭売価）。null はおまかせ。通常枠では使わない */
  unitValue: number | null
}

export interface OripaPlan {
  slots: number
  /** 1 口の値段（税込） */
  unitPrice: number
  /** 目標の還元率（%） */
  ratePercent: number
  tiers: OripaTierInput[]
}

/** 中身に使える在庫 1 種類。個別の在庫は 1 行、価格帯は 1 帯 */
export interface OripaStockUnit {
  kind: 'inventory' | 'band'
  id: string
  name: string
  detail?: string
  /** 店頭の売価（税込） */
  price: number
  /** 仕入単価（価格帯は買取単価） */
  cost: number
  /** 使える点数 */
  available: number
}

/** 中身の 1 行（どの等級に、どの在庫を何点） */
export interface OripaLine {
  tierIndex: number
  kind: 'inventory' | 'band'
  id: string
  name: string
  detail?: string
  unitValue: number
  unitCost: number
  quantity: number
  available: number
}

export const ORIPA_MAX_SLOTS = 10000
export const ORIPA_MAX_TIERS = 20
/** 目安額がおまかせのとき、当たりの等級（通常枠以外）全体に回す割合 */
export const ORIPA_PRIZE_SHARE = 0.6

export function oripaTotal(plan: Pick<OripaPlan, 'slots' | 'unitPrice'>): number {
  return plan.slots * plan.unitPrice
}

/** 中身の目標額 = 総額 × 還元率 */
export function oripaTargetValue(plan: Pick<OripaPlan, 'slots' | 'unitPrice' | 'ratePercent'>): number {
  return Math.round((oripaTotal(plan) * plan.ratePercent) / 100)
}

/** 通常枠（最後の等級）の本数 = 口数 − ほかの等級の本数 */
export function normalTierCount(slots: number, tiers: Pick<OripaTierInput, 'count'>[]): number {
  return slots - tiers.slice(0, -1).reduce((s, t) => s + (Number.isInteger(t.count) ? t.count : 0), 0)
}

/** 入力の確認。問題がなければ null、あれば最初の 1 件の文言 */
export function validateOripaPlan(plan: OripaPlan): string | null {
  if (!Number.isInteger(plan.slots) || plan.slots < 1 || plan.slots > ORIPA_MAX_SLOTS) return `口数は 1〜${ORIPA_MAX_SLOTS.toLocaleString('ja-JP')} で入力してください`
  if (!Number.isInteger(plan.unitPrice) || plan.unitPrice < 1 || plan.unitPrice > 10_000_000) return '1 口の値段を入力してください'
  if (!Number.isFinite(plan.ratePercent) || plan.ratePercent <= 0 || plan.ratePercent > 1000) return '還元率を入力してください'
  if (plan.tiers.length === 0 || plan.tiers.length > ORIPA_MAX_TIERS) return `等級は 1〜${ORIPA_MAX_TIERS} 個にしてください`
  const names = new Set<string>()
  for (const t of plan.tiers) {
    const name = t.name.trim()
    if (!name || name.length > 40) return '等級の名前を入力してください（40 文字まで）'
    if (names.has(name)) return `等級の名前「${name}」が重なっています`
    names.add(name)
    if (!Number.isInteger(t.count) || t.count < 1) return `「${name}」の本数を 1 以上にしてください`
    if (t.unitValue !== null && (!Number.isInteger(t.unitValue) || t.unitValue < 0 || t.unitValue > 100_000_000)) return `「${name}」の目安額が正しくありません`
  }
  const sum = plan.tiers.reduce((s, t) => s + t.count, 0)
  if (sum !== plan.slots) return `等級の本数の合計（${sum}）が口数（${plan.slots}）と合いません`
  return null
}

/**
 * 当たりの等級（通常枠以外）の 1 本あたりの目安額。
 * 入力があればそのまま。おまかせ（null）は、目標額の 6 割を上の等級ほど厚く分ける（1 等 : 2 等 : 3 等 = 4 : 2 : 1 …）。
 * 最後の等級（通常枠）は、当たりを選んだあとの残りで決まるので null を返す。
 */
export function oripaTierTargets(plan: OripaPlan): (number | null)[] {
  const prizes = plan.tiers.length - 1
  if (prizes <= 0) return plan.tiers.map(() => null)
  const target = oripaTargetValue(plan)
  const weights = Array.from({ length: prizes }, (_, i) => 2 ** (prizes - 1 - i))
  const weightSum = weights.reduce((s, w) => s + w, 0)
  return plan.tiers.map((t, i) => {
    if (i === prizes) return null
    if (t.unitValue !== null) return t.unitValue
    const share = (target * ORIPA_PRIZE_SHARE * weights[i]) / weightSum
    return Math.max(0, Math.round(share / Math.max(1, t.count) / 10) * 10)
  })
}

interface PoolEntry {
  unit: OripaStockUnit
  remaining: number
}

/**
 * 合計が targetSum に近くなるよう、pool から n 点を選ぶ。
 * 1 点ずつ「残りの額 ÷ 残りの点数」に売価がいちばん近い在庫を取る（同じ近さなら安いほう）。
 * pool は売価の昇順に並んでいること。選んだ分だけ remaining を減らす。
 */
function pickUnits(pool: PoolEntry[], n: number, targetSum: number): Map<PoolEntry, number> {
  const picked = new Map<PoolEntry, number>()
  let sum = 0
  for (let j = 0; j < n; j++) {
    const want = (targetSum - sum) / (n - j)
    // want 以上で最初の位置を二分探索し、そこから左右へ、残りのある在庫を探す
    let lo = 0
    let hi = pool.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pool[mid].unit.price < want) lo = mid + 1
      else hi = mid
    }
    let right = lo
    while (right < pool.length && pool[right].remaining <= 0) right++
    let left = lo - 1
    while (left >= 0 && pool[left].remaining <= 0) left--
    let chosen: PoolEntry | null = null
    if (left >= 0 && right < pool.length) {
      chosen = Math.abs(pool[left].unit.price - want) <= Math.abs(pool[right].unit.price - want) ? pool[left] : pool[right]
    } else if (left >= 0) chosen = pool[left]
    else if (right < pool.length) chosen = pool[right]
    if (!chosen) break
    chosen.remaining -= 1
    sum += chosen.unit.price
    picked.set(chosen, (picked.get(chosen) ?? 0) + 1)
  }
  return picked
}

export interface OripaSuggestion {
  lines: OripaLine[]
  /** 等級ごとの不足点数（在庫が足りず埋められなかった分） */
  shortages: number[]
}

/**
 * 条件に合う中身の候補を在庫から出す。
 * 上の等級から順に目安額へ近い在庫を選び、最後の通常枠は「目標額 − 当たりの合計」に合うよう残りの在庫と価格帯から埋める。
 */
export function suggestOripaLines(plan: OripaPlan, stock: OripaStockUnit[]): OripaSuggestion {
  const pool: PoolEntry[] = stock
    .filter((u) => u.available > 0 && Number.isFinite(u.price) && u.price >= 0)
    .map((unit) => ({ unit, remaining: unit.available }))
    .sort((a, b) => a.unit.price - b.unit.price || a.unit.cost - b.unit.cost || a.unit.id.localeCompare(b.unit.id))
  const targets = oripaTierTargets(plan)
  const targetValue = oripaTargetValue(plan)
  const lines: OripaLine[] = []
  const shortages: number[] = []
  let used = 0
  plan.tiers.forEach((tier, tierIndex) => {
    const unitTarget = targets[tierIndex]
    const targetSum = unitTarget === null ? targetValue - used : unitTarget * tier.count
    const picked = pickUnits(pool, tier.count, targetSum)
    let filled = 0
    // 高いものから並べる
    for (const [entry, quantity] of [...picked.entries()].sort((a, b) => b[0].unit.price - a[0].unit.price)) {
      const u = entry.unit
      lines.push({ tierIndex, kind: u.kind, id: u.id, name: u.name, detail: u.detail, unitValue: u.price, unitCost: u.cost, quantity, available: u.available })
      filled += quantity
      used += u.price * quantity
    }
    shortages.push(tier.count - filled)
  })
  return { lines, shortages }
}

export function oripaLineKey(line: Pick<OripaLine, 'tierIndex' | 'kind' | 'id'>): string {
  return `${line.tierIndex}:${line.kind}:${line.id}`
}

/** 同じ在庫を等級をまたいで使っている点数（在庫数を超えていないかの確認用） */
export function oripaUsedQuantity(lines: OripaLine[], kind: OripaLine['kind'], id: string): number {
  return lines.filter((l) => l.kind === kind && l.id === id).reduce((s, l) => s + l.quantity, 0)
}

/** 中身に 1 行足す（同じ等級・同じ在庫なら点数を足す）。在庫数を超えたら止める */
export function addOripaLine(lines: OripaLine[], line: OripaLine): { lines: OripaLine[] } | { error: string } {
  if (!Number.isInteger(line.quantity) || line.quantity < 1) return { error: '点数は 1 以上にしてください' }
  if (oripaUsedQuantity(lines, line.kind, line.id) + line.quantity > line.available) return { error: `「${line.name}」の在庫は ${line.available} 点です` }
  const key = oripaLineKey(line)
  if (lines.some((l) => oripaLineKey(l) === key)) return { lines: lines.map((l) => (oripaLineKey(l) === key ? { ...l, quantity: l.quantity + line.quantity } : l)) }
  return { lines: [...lines, line] }
}

/** 点数を変える。0 以下は行を消す */
export function setOripaLineQuantity(lines: OripaLine[], key: string, quantity: number): { lines: OripaLine[] } | { error: string } {
  if (!Number.isInteger(quantity)) return { error: '点数は整数で入力してください' }
  if (quantity <= 0) return { lines: lines.filter((l) => oripaLineKey(l) !== key) }
  const target = lines.find((l) => oripaLineKey(l) === key)
  if (!target) return { lines }
  const others = oripaUsedQuantity(lines, target.kind, target.id) - target.quantity
  if (others + quantity > target.available) return { error: `「${target.name}」の在庫は ${target.available} 点です` }
  return { lines: lines.map((l) => (oripaLineKey(l) === key ? { ...l, quantity } : l)) }
}

export interface OripaSummary {
  /** 総額（口数 × 1 口の値段） */
  total: number
  /** 中身の目標額 */
  targetValue: number
  /** 中身の店頭売価の合計 */
  contentValue: number
  /** 中身の仕入れ値の合計 */
  contentCost: number
  /** 実際の還元率（%）。小数 1 桁 */
  actualRate: number
  /** 完売したときの粗利（総額 − 仕入れ値。どちらも税込のまま） */
  profit: number
  /** 等級ごとに入っている点数 */
  filled: number[]
  /** すべての等級が本数ちょうどに埋まっているか */
  complete: boolean
}

export function summarizeOripa(plan: OripaPlan, lines: OripaLine[]): OripaSummary {
  const total = oripaTotal(plan)
  const contentValue = lines.reduce((s, l) => s + l.unitValue * l.quantity, 0)
  const contentCost = lines.reduce((s, l) => s + l.unitCost * l.quantity, 0)
  const filled = plan.tiers.map((_, i) => lines.filter((l) => l.tierIndex === i).reduce((s, l) => s + l.quantity, 0))
  return {
    total,
    targetValue: oripaTargetValue(plan),
    contentValue,
    contentCost,
    actualRate: oripaRate(contentValue, total),
    profit: total - contentCost,
    filled,
    complete: plan.tiers.every((t, i) => filled[i] === t.count),
  }
}

/** 還元率（%）。小数 1 桁に丸める */
export function oripaRate(contentValue: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.round((contentValue / total) * 1000) / 10
}

/** 確定の RPC（store_create_oripa）に渡す形 */
export type OripaLinePayload =
  | { tier_index: number; inventory_item_id: string; quantity: number; unit_value: number }
  | { tier_index: number; price_band_id: string; quantity: number; unit_value: number }

export function toOripaLinePayload(lines: OripaLine[]): OripaLinePayload[] {
  return lines.map((l) =>
    l.kind === 'inventory'
      ? { tier_index: l.tierIndex, inventory_item_id: l.id, quantity: l.quantity, unit_value: l.unitValue }
      : { tier_index: l.tierIndex, price_band_id: l.id, quantity: l.quantity, unit_value: l.unitValue }
  )
}

// ---------------------------------------------------------------------------
// 確定後（販売中・終了）
// ---------------------------------------------------------------------------

export interface OripaRow {
  id: string
  name: string
  status: 'on_sale' | 'closed'
  slots: number
  unit_price: number
  target_rate: number | null
  note: string | null
  tiers: { name: string; count: number }[]
  content_value: number
  content_cost: number
  sold_slots: number
  /** 終了のときの仕入れ値の調整（実際に売れた中身 − 販売のたびに平均で計上した分）。正なら粗利が減る */
  cost_adjustment: number
  created_by_name: string | null
  created_at: string
  closed_at: string | null
  closed_by_name: string | null
  close_note: string | null
}

export interface OripaItemRow {
  id: string
  tier_index: number
  tier_name: string
  inventory_item_id: string | null
  price_band_id: string | null
  name: string
  quantity: number
  unit_value: number
  unit_cost: number
  /** 「出た」と記録した点数 */
  drawn_quantity: number
  returned_quantity: number
}

/** 当たりの記録に出す 1 行（スタッフ向け。仕入れ値は含めない） */
export interface OripaPrize {
  itemId: string
  oripaId: string
  oripaName: string
  tierIndex: number
  tierName: string
  name: string
  unitValue: number
  quantity: number
  drawn: number
}

/** 当たりの等級か（最後の等級＝通常枠 以外）。等級が 1 つだけなら当たりはない */
export function isPrizeTier(tierIndex: number, tierCount: number): boolean {
  return tierCount > 1 && tierIndex < tierCount - 1
}

/**
 * 販売中のオリパの売れ残りの見積もり（月末の在庫金額用）。
 * 「出た」と記録した商品は実額で除き、記録のない売れた口は、残りの中身の平均で除く。
 *   売れ残り = （中身の合計 − 出た分）× 残り口数 ÷（口数 − 出た点数）
 * 当たりをすべて記録していれば、ずれるのは通常枠の平均ぶんだけになる。
 */
export function oripaRemainingEstimate(
  oripa: Pick<OripaRow, 'slots' | 'sold_slots' | 'content_cost' | 'content_value'>,
  drawn: { unit_cost: number; unit_value: number; drawn_quantity: number }[]
): { slots: number; cost: number; value: number; drawnCount: number } {
  const drawnCount = drawn.reduce((s, d) => s + d.drawn_quantity, 0)
  const drawnCost = drawn.reduce((s, d) => s + d.unit_cost * d.drawn_quantity, 0)
  const drawnValue = drawn.reduce((s, d) => s + d.unit_value * d.drawn_quantity, 0)
  const slots = oripaRemaining(oripa)
  const pool = oripa.slots - drawnCount
  if (pool <= 0 || slots <= 0) return { slots, cost: 0, value: 0, drawnCount }
  const ratio = Math.min(1, slots / pool)
  return {
    slots,
    cost: Math.max(0, Math.round((oripa.content_cost - drawnCost) * ratio)),
    value: Math.max(0, Math.round((oripa.content_value - drawnValue) * ratio)),
    drawnCount,
  }
}

/** 販売画面のボタンに出す分（仕入れ値は含めない） */
export type SellOripa = Pick<OripaRow, 'id' | 'name' | 'slots' | 'unit_price' | 'sold_slots'>

export const ORIPA_STATUS_LABELS: Record<OripaRow['status'], string> = {
  on_sale: '販売中',
  closed: '終了',
}

export function oripaRemaining(o: Pick<OripaRow, 'slots' | 'sold_slots'>): number {
  return Math.max(0, o.slots - o.sold_slots)
}

/**
 * 終了のときの「在庫へ戻す点数」の確認。合計が売れ残りの口数と同じでなければ止める。「出た」と記録した分は戻せない。
 * returns は oripa_items.id → 戻す点数。
 */
export function validateOripaReturns(
  oripa: Pick<OripaRow, 'slots' | 'sold_slots'>,
  items: (Pick<OripaItemRow, 'id' | 'name' | 'quantity'> & { drawn_quantity?: number })[],
  returns: Record<string, number>
): { ok: true; lines: { oripa_item_id: string; quantity: number }[] } | { ok: false; error: string } {
  const lines: { oripa_item_id: string; quantity: number }[] = []
  let sum = 0
  for (const item of items) {
    const n = returns[item.id] ?? 0
    // 「出た」と記録した分は売れているので戻せない
    const max = item.quantity - (item.drawn_quantity ?? 0)
    if (!Number.isInteger(n) || n < 0 || n > max) return { ok: false, error: `「${item.name}」を戻す点数は 0〜${max} にしてください` }
    if (n > 0) lines.push({ oripa_item_id: item.id, quantity: n })
    sum += n
  }
  const unsold = oripaRemaining(oripa)
  if (sum !== unsold) return { ok: false, error: `売れ残りは ${unsold} 口です。在庫へ戻す商品を合計 ${unsold} 点にしてください（いま ${sum} 点）` }
  return { ok: true, lines }
}
