import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePosUser } from '@/lib/pos-auth'
import { buildDailyRows, jstDateOf, netSaleItems, topSellers, type DailyRow } from '@/lib/pos-sales'
import { oripaRemainingEstimate } from '@/lib/pos-oripa'

/**
 * 「本日の状況」「分析」用の集計。買取の支払い（order_payments）はスタッフの RLS では読めないので、
 * POS の利用者であることを確かめたうえで管理クライアントで tenant_id を明示して読む。
 * 段階 2 の移行（sales など）が未適用の DB でも、買取の数字だけは出るようにする。
 */
export interface PosOverview {
  rows: DailyRow[]
  /** 売れ筋（期間内、返品・取消を除く） */
  top: { name: string; quantity: number; amount: number; profit: number }[]
  /** 期間内の販売のうち、返品・取消があった件数と返金の合計 */
  voidedCount: number
  voidedAmount: number
  /** 期間内に終了したオリパの仕入れ値の調整（粗利には反映済み。正なら粗利が減っている） */
  oripaAdjustments: { name: string; date: string; amount: number }[]
  /** 販売のテーブルが読めたか（移行前は false） */
  salesReady: boolean
}

export async function loadPosOverview(from: string, to: string): Promise<PosOverview | { error: string }> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error: error ?? '認証が必要です' }
  const admin = createAdminClient()
  const start = `${from}T00:00:00+09:00`
  const end = `${to}T23:59:59.999+09:00`
  const [payments, sales, closedOripas] = await Promise.all([
    admin
      .from('order_payments')
      .select('amount, created_at, orders!inner(channel)')
      .eq('tenant_id', user.tenant_id)
      .eq('method', 'cash')
      .is('voided_at', null)
      .eq('orders.channel', 'store')
      .gte('created_at', start)
      .lte('created_at', end)
      .limit(10000),
    admin
      .from('sales')
      .select('id, total, refunded_total, created_at, voided_at, sale_items(name, quantity, returned_quantity, unit_price, unit_cost)')
      .eq('tenant_id', user.tenant_id)
      .gte('created_at', start)
      .lte('created_at', end)
      .limit(10000),
    // 期間内に終了したオリパの仕入れ値の調整（移行 20261220000001 が未適用なら空）
    admin
      .from('oripas')
      .select('name, closed_at, cost_adjustment')
      .eq('tenant_id', user.tenant_id)
      .eq('status', 'closed')
      .neq('cost_adjustment', 0)
      .gte('closed_at', start)
      .lte('closed_at', end)
      .limit(1000),
  ])
  const oripaAdjustments = ((closedOripas.data ?? []) as { name: string; closed_at: string; cost_adjustment: number }[]).map((o) => ({ name: o.name, date: jstDateOf(o.closed_at), amount: o.cost_adjustment }))
  type SaleRow = {
    id: string
    total: number
    refunded_total: number | null
    created_at: string
    voided_at: string | null
    sale_items: { name: string; quantity: number; returned_quantity: number | null; unit_price: number; unit_cost: number }[]
  }
  const saleRows = (sales.data ?? []) as SaleRow[]
  // すべて返品した販売（取消）は売上から外す。一部返品は、返品分を引いた額と数量で数える
  const live = saleRows.filter((s) => !s.voided_at).map((s) => ({ ...s, net: s.total - (s.refunded_total ?? 0), items: netSaleItems(s.sale_items ?? []) }))
  const refunded = saleRows.filter((s) => (s.refunded_total ?? 0) > 0)
  const rows = buildDailyRows(from, to, {
    buybacks: (payments.data ?? []).map((p) => ({ paid_on: jstDateOf(p.created_at), amount: Number(p.amount) })),
    sales: live.map((s) => ({
      sold_on: jstDateOf(s.created_at),
      total: s.net,
      cost: s.items.reduce((a, i) => a + i.quantity * i.unit_cost, 0),
    })),
    costAdjustments: oripaAdjustments.map((a) => ({ on: a.date, amount: a.amount })),
  })
  return {
    rows,
    top: topSellers(live.flatMap((s) => s.items)),
    voidedCount: refunded.length,
    voidedAmount: refunded.reduce((a, s) => a + (s.refunded_total ?? 0), 0),
    oripaAdjustments,
    salesReady: !sales.error,
  }
}

export interface StockSummary {
  pendingCount: number
  storeCount: number
  /** 店頭在庫の仕入原価の合計と、売価の合計（売価未設定は除く） */
  storeCost: number
  storeValue: number
  unpricedCount: number
  /** 入庫から 60 日以上たった店頭在庫 */
  staleCount: number
  /** 販売中のオリパの売れ残り: 口数と、仕入原価・売価の見積もり（店頭在庫の数字には含まない） */
  oripaSlots: number
  oripaCost: number
  oripaValue: number
  ready: boolean
}

export async function loadStockSummary(): Promise<StockSummary | { error: string }> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error: error ?? '認証が必要です' }
  const admin = createAdminClient()
  const { data, error: dbError } = await admin
    .from('inventory_items')
    .select('allocation, cost, sale_price, quantity, created_at')
    .eq('tenant_id', user.tenant_id)
    .eq('status', 'in_stock')
    .limit(20000)
  const rows = data ?? []
  const oripa = await loadOripaRemaining(user.tenant_id)
  const store = rows.filter((r) => r.allocation === 'store')
  const staleBefore = Date.now() - 60 * 86_400_000
  return {
    pendingCount: rows.filter((r) => r.allocation === 'pending').reduce((a, r) => a + r.quantity, 0),
    storeCount: store.reduce((a, r) => a + r.quantity, 0),
    storeCost: store.reduce((a, r) => a + r.cost * r.quantity, 0),
    storeValue: store.reduce((a, r) => a + (r.sale_price ?? 0) * r.quantity, 0),
    unpricedCount: store.filter((r) => r.sale_price === null).length,
    staleCount: store.filter((r) => new Date(r.created_at).getTime() < staleBefore).length,
    oripaSlots: oripa.slots,
    oripaCost: oripa.cost,
    oripaValue: oripa.value,
    ready: !dbError,
  }
}

/**
 * 販売中のオリパの売れ残り（口数と、仕入原価・売価の見積もり）。
 * 中身は確定のときに店頭の在庫から外れているので、在庫金額にはここで足す。
 * 移行 20261220000001 が未適用の環境では 0 を返す。
 */
async function loadOripaRemaining(tenantId: string): Promise<{ slots: number; cost: number; value: number }> {
  const admin = createAdminClient()
  const { data: oripas, error } = await admin
    .from('oripas')
    .select('id, slots, sold_slots, content_cost, content_value')
    .eq('tenant_id', tenantId)
    .eq('status', 'on_sale')
    .limit(200)
  if (error || !oripas || oripas.length === 0) return { slots: 0, cost: 0, value: 0 }
  const { data: drawn } = await admin
    .from('oripa_items')
    .select('oripa_id, unit_cost, unit_value, drawn_quantity')
    .eq('tenant_id', tenantId)
    .in('oripa_id', oripas.map((o) => o.id))
    .gt('drawn_quantity', 0)
    .limit(5000)
  const total = { slots: 0, cost: 0, value: 0 }
  for (const o of oripas) {
    const est = oripaRemainingEstimate(o, (drawn ?? []).filter((d) => d.oripa_id === o.id))
    total.slots += est.slots
    total.cost += est.cost
    total.value += est.value
  }
  return total
}
