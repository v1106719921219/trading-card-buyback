'use server'

/**
 * 店舗 POS のオリパ（店頭の在庫から中身を選んで作り、1 口ずつ売る）。
 *
 * 作る・終了するのは admin / manager（仕入れ値と粗利が出るため）。販売と「当たりが出た」の記録はスタッフも販売画面からできる。
 * 在庫を押さえる・戻す操作は DB の関数（移行 20261220000001）で 1 トランザクションにまとめる。
 */

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { sanitizeError } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'
import { enteredSale, pricingFromTenant } from '@/lib/pos-prices'
import { requirePosUser } from '@/lib/pos-auth'
import { resolveOperatorName } from '@/lib/pos-operator'
import {
  ORIPA_MAX_SLOTS,
  ORIPA_MAX_TIERS,
  isPrizeTier,
  suggestOripaLines,
  validateOripaPlan,
  type OripaLine,
  type OripaPlan,
  type OripaPrize,
  type OripaStockUnit,
} from '@/lib/pos-oripa'
import { looksLikeBarcode } from '@/lib/pos-sales'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const uuid = z.string().uuid()
const ORIPA_ROLES = ['admin', 'manager'] as const
const ORIPA_PATHS = ['/pos/oripa', '/pos/sell', '/pos/stock', '/pos/status', '/pos/analytics']
/** 候補に使う個別の在庫の上限。これを超える分は売価の高い順に切る */
const STOCK_LIMIT = 10000
const PAGE = 1000

function revalidateOripa() {
  for (const p of ORIPA_PATHS) revalidatePath(p)
}

/** DB の関数が業務エラー（P0001）で止めたときは、その文言をそのまま画面に出す */
function rpcError(error: { code?: string; message: string }, fallback: string): string {
  return error.code === 'P0001' ? error.message : fallback
}

const tierSchema = z.object({
  name: z.string().trim().min(1).max(40),
  count: z.number().int().min(1).max(ORIPA_MAX_SLOTS),
  unitValue: z.number().int().min(0).max(100_000_000).nullable(),
})
const planSchema = z.object({
  slots: z.number().int().min(1).max(ORIPA_MAX_SLOTS),
  unitPrice: z.number().int().min(1).max(10_000_000),
  ratePercent: z.number().gt(0).max(1000),
  tiers: z.array(tierSchema).min(1).max(ORIPA_MAX_TIERS),
})

function detailOf(row: { model_number: string | null; condition_rank: string | null; psa_cert_number: string | null; barcode: string }): string {
  return [row.model_number, row.condition_rank ? `ランク ${row.condition_rank}` : null, row.psa_cert_number ? `PSA ${row.psa_cert_number}` : null, row.barcode].filter(Boolean).join(' ・ ')
}

/** 中身に使える在庫（店頭販売中で売価のある個別の在庫と、在庫のある価格帯）を読む */
async function loadOripaStock(tenantId: string): Promise<{ stock: OripaStockUnit[]; truncated: boolean } | { error: string }> {
  const admin = createAdminClient()
  const stock: OripaStockUnit[] = []
  let truncated = false
  // 1 回の読み取りは 1,000 行までなので、売価の高い順に続きを読む
  for (let from = 0; from < STOCK_LIMIT; from += PAGE) {
    const { data, error } = await admin
      .from('inventory_items')
      .select('id, name, model_number, condition_rank, psa_cert_number, barcode, sale_price, cost, quantity')
      .eq('tenant_id', tenantId)
      .eq('status', 'in_stock')
      .eq('allocation', 'store')
      .not('sale_price', 'is', null)
      .gt('quantity', 0)
      .order('sale_price', { ascending: false })
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) return { error: sanitizeError(error) }
    for (const r of data ?? []) {
      stock.push({ kind: 'inventory', id: r.id, name: r.name, detail: detailOf(r), price: r.sale_price as number, cost: r.cost, available: r.quantity })
    }
    if ((data ?? []).length < PAGE) break
    if (from + PAGE >= STOCK_LIMIT) truncated = true
  }
  const { data: bands, error: bandError } = await admin
    .from('price_bands')
    .select('id, label, buy_price, sell_price, sleeve_color, stock_quantity')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .not('sell_price', 'is', null)
    .gt('stock_quantity', 0)
    .order('sort_order')
  if (bandError) return { error: sanitizeError(bandError) }
  for (const b of bands ?? []) {
    stock.push({ kind: 'band', id: b.id, name: b.label, detail: b.sleeve_color ? `価格帯 ・ スリーブ: ${b.sleeve_color}` : '価格帯', price: b.sell_price as number, cost: b.buy_price, available: b.stock_quantity })
  }
  return { stock, truncated }
}

/** 条件（口数・1 口の値段・還元率・等級）に合う中身の候補を、店頭の在庫から出す。在庫は動かさない */
export async function suggestOripa(input: OripaPlan): Promise<ActionResult<{ lines: OripaLine[]; shortages: number[]; bands: OripaStockUnit[]; truncated: boolean }>> {
  const { user, tenant, error } = await requirePosUser([...ORIPA_ROLES])
  if (error || !user) return { error }
  const parsed = planSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  parsed.data.unitPrice = enteredSale(parsed.data.unitPrice, pricingFromTenant(tenant))
  const planError = validateOripaPlan(parsed.data)
  if (planError) return { error: planError }
  const loaded = await loadOripaStock(user.tenant_id)
  if ('error' in loaded) return { error: loaded.error }
  const { lines, shortages } = suggestOripaLines(parsed.data, loaded.stock)
  // 価格帯は画面で手で足せるよう一覧も返す
  return { lines, shortages, bands: loaded.stock.filter((u) => u.kind === 'band'), truncated: loaded.truncated }
}

/** 手で足すときの検索。店頭販売中で売価のある在庫を、名前・型番・鑑定番号・バーコードで探す */
export async function searchOripaStock(query: string): Promise<ActionResult<{ items: OripaStockUnit[] }>> {
  const { user, error } = await requirePosUser([...ORIPA_ROLES])
  if (error || !user) return { error }
  const q = (query ?? '').normalize('NFKC').trim().slice(0, 80)
  if (!q) return { items: [] }
  const terms = q.split(/\s+/).map((t) => t.replace(/[%_,()\\]/g, '')).filter(Boolean).slice(0, 5)
  if (terms.length === 0) return { items: [] }
  const admin = createAdminClient()
  let req = admin
    .from('inventory_items')
    .select('id, name, model_number, condition_rank, psa_cert_number, barcode, sale_price, cost, quantity')
    .eq('tenant_id', user.tenant_id)
    .eq('status', 'in_stock')
    .eq('allocation', 'store')
    .not('sale_price', 'is', null)
    .gt('quantity', 0)
  for (const t of terms) req = req.or(`name.ilike.%${t}%,model_number.ilike.%${t}%,psa_cert_number.ilike.%${t}%,barcode.ilike.%${t}%`)
  const { data, error: dbError } = await req.order('sale_price', { ascending: false }).limit(30)
  if (dbError) return { error: sanitizeError(dbError) }
  return {
    items: (data ?? []).map((r) => ({ kind: 'inventory' as const, id: r.id, name: r.name, detail: detailOf(r), price: r.sale_price as number, cost: r.cost, available: r.quantity })),
  }
}

const lineSchema = z.union([
  z.object({ tier_index: z.number().int().min(0).max(ORIPA_MAX_TIERS - 1), inventory_item_id: uuid, quantity: z.number().int().min(1).max(10000), unit_value: z.number().int().min(0) }).strict(),
  z.object({ tier_index: z.number().int().min(0).max(ORIPA_MAX_TIERS - 1), price_band_id: uuid, quantity: z.number().int().min(1).max(10000), unit_value: z.number().int().min(0) }).strict(),
])
const createSchema = z.object({
  oripaId: uuid,
  name: z.string().trim().min(1, 'オリパの名前を入力してください').max(100),
  note: z.string().max(1000).optional(),
  plan: planSchema,
  lines: z.array(lineSchema).min(1, '中身が選ばれていません').max(5000),
})

/**
 * オリパを確定する。中身の在庫を押さえて販売中にする。
 * oripaId は画面側で作った UUID で、通信の再送があっても二重に作らない。売価は DB の現在値で確かめる。
 */
export async function createOripa(input: z.input<typeof createSchema>): Promise<ActionResult<{ oripaId: string }>> {
  const { user, tenant, error } = await requirePosUser([...ORIPA_ROLES])
  if (error || !user) return { error }
  const parsed = createSchema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? '入力内容を確認してください' }
  const v = parsed.data
  if (enteredSale(v.plan.unitPrice, pricingFromTenant(tenant)) !== v.plan.unitPrice)
    return { error: '売価の端数設定が変わりました。再読み込みしてください' }
  const planError = validateOripaPlan(v.plan)
  if (planError) return { error: planError }
  const admin = createAdminClient()
  const { data, error: rpcErr } = await admin.rpc('store_create_oripa', {
    p_tenant: user.tenant_id,
    p_oripa: v.oripaId,
    p_name: v.name,
    p_slots: v.plan.slots,
    p_unit_price: v.plan.unitPrice,
    p_target_rate: v.plan.ratePercent,
    p_note: v.note ?? '',
    p_tiers: v.plan.tiers.map((t) => ({ name: t.name.trim(), count: t.count })),
    p_lines: v.lines,
    p_user: user.id,
    p_user_name: await resolveOperatorName(user.tenant_id, user.display_name),
  })
  if (rpcErr || !data) return { error: rpcErr ? rpcError(rpcErr, 'オリパを確定できませんでした。オリパの一覧を確認してから、もう一度お試しください') : 'オリパを確定できませんでした' }
  revalidateOripa()
  return { oripaId: (data as { oripa_id: string }).oripa_id }
}

const closeSchema = z.object({
  oripaId: uuid,
  returns: z.array(z.object({ oripa_item_id: uuid, quantity: z.number().int().min(1).max(10000) }).strict()).max(5000),
  note: z.string().max(500).optional(),
})

/** オリパを終了する。売れ残った口の中身（returns）を在庫へ戻し、残りは販売済みにする。平均で計上した仕入れ値と実際の差も記録する */
export async function closeOripa(input: z.input<typeof closeSchema>): Promise<ActionResult<{ returned: number; costAdjustment: number }>> {
  const { user, error } = await requirePosUser([...ORIPA_ROLES])
  if (error || !user) return { error }
  const parsed = closeSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const v = parsed.data
  const admin = createAdminClient()
  const { data, error: rpcErr } = await admin.rpc('store_close_oripa', {
    p_tenant: user.tenant_id,
    p_oripa: v.oripaId,
    p_returns: v.returns,
    p_note: v.note ?? '',
    p_user: user.id,
    p_user_name: await resolveOperatorName(user.tenant_id, user.display_name),
  })
  if (rpcErr || !data) return { error: rpcErr ? rpcError(rpcErr, 'オリパを終了できませんでした') : 'オリパを終了できませんでした' }
  revalidateOripa()
  const r = data as { returned: number; cost_adjustment: number }
  return { returned: Number(r.returned ?? 0), costAdjustment: Number(r.cost_adjustment ?? 0) }
}

// ---------------------------------------------------------------------------
// 当たりが「出た」の記録（スタッフも可。仕入れ値は返さない）
// ---------------------------------------------------------------------------

type PrizeRow = { id: string; oripa_id: string; tier_index: number; tier_name: string; name: string; unit_value: number; quantity: number; drawn_quantity: number }
type OnSaleOripa = { id: string; name: string; tiers: unknown }

function toPrize(row: PrizeRow, oripa: OnSaleOripa): OripaPrize {
  return { itemId: row.id, oripaId: oripa.id, oripaName: oripa.name, tierIndex: row.tier_index, tierName: row.tier_name, name: row.name, unitValue: row.unit_value, quantity: row.quantity, drawn: row.drawn_quantity }
}

const tierCountOf = (o: OnSaleOripa) => (Array.isArray(o.tiers) ? o.tiers.length : 0)

/** 販売中のオリパの当たり（通常枠以外）の一覧。出た点数つき */
export async function listOripaPrizes(): Promise<ActionResult<{ prizes: OripaPrize[] }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const admin = createAdminClient()
  const { data: oripas, error: oripaError } = await admin.from('oripas').select('id, name, tiers').eq('tenant_id', user.tenant_id).eq('status', 'on_sale').order('created_at').limit(50)
  if (oripaError) return { error: sanitizeError(oripaError) }
  if (!oripas || oripas.length === 0) return { prizes: [] }
  const { data: rows, error: itemError } = await admin
    .from('oripa_items')
    .select('id, oripa_id, tier_index, tier_name, name, unit_value, quantity, drawn_quantity')
    .eq('tenant_id', user.tenant_id)
    .in('oripa_id', oripas.map((o) => o.id))
    .order('tier_index')
    .order('unit_value', { ascending: false })
    .limit(2000)
  if (itemError) return { error: sanitizeError(itemError) }
  const prizes: OripaPrize[] = []
  for (const o of oripas as OnSaleOripa[]) {
    for (const r of (rows ?? []) as PrizeRow[]) {
      if (r.oripa_id === o.id && isPrizeTier(r.tier_index, tierCountOf(o))) prizes.push(toPrize(r, o))
    }
  }
  return { prizes }
}

/**
 * 在庫ラベルのバーコードから、販売中のオリパの中身を探す（当たりのカードに貼ったままのラベルを読む用）。
 * 一部だけオリパに使った在庫は行を分けているので、元の行のラベルでも見つかるようにする。
 */
export async function findOripaPrizeByBarcode(barcode: string): Promise<ActionResult<{ prize: OripaPrize | null }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const code = (barcode ?? '').normalize('NFKC').trim().toUpperCase()
  if (!looksLikeBarcode(code)) return { prize: null }
  const admin = createAdminClient()
  const { data: labeled } = await admin.from('inventory_items').select('id').eq('tenant_id', user.tenant_id).eq('barcode', code).limit(1)
  const labeledId = labeled?.[0]?.id
  if (!labeledId) return { prize: null }
  const { data: children } = await admin.from('inventory_items').select('id').eq('tenant_id', user.tenant_id).eq('parent_item_id', labeledId).eq('status', 'oripa').limit(50)
  const ids = [labeledId, ...(children ?? []).map((c) => c.id)]
  const { data: rows, error: itemError } = await admin
    .from('oripa_items')
    .select('id, oripa_id, tier_index, tier_name, name, unit_value, quantity, drawn_quantity')
    .eq('tenant_id', user.tenant_id)
    .in('inventory_item_id', ids)
    .limit(50)
  if (itemError) return { error: sanitizeError(itemError) }
  if (!rows || rows.length === 0) return { prize: null }
  const { data: oripas } = await admin.from('oripas').select('id, name, tiers').eq('tenant_id', user.tenant_id).eq('status', 'on_sale').in('id', rows.map((r) => r.oripa_id))
  const candidates = (rows as PrizeRow[])
    .map((r) => ({ r, o: (oripas as OnSaleOripa[] | null)?.find((o) => o.id === r.oripa_id) }))
    .filter((x): x is { r: PrizeRow; o: OnSaleOripa } => !!x.o)
    // まだ記録できる行を先に
    .sort((a, b) => Number(a.r.drawn_quantity >= a.r.quantity) - Number(b.r.drawn_quantity >= b.r.quantity))
  return { prize: candidates[0] ? toPrize(candidates[0].r, candidates[0].o) : null }
}

const drawSchema = z.object({ itemId: uuid, delta: z.union([z.literal(1), z.literal(-1)]), method: z.enum(['button', 'scan']).optional() })

/** 当たりが「出た」を 1 点記録する（delta = 1）、または記録を 1 点取り消す（delta = -1） */
export async function markOripaDraw(input: z.input<typeof drawSchema>): Promise<ActionResult<{ oripaName: string; tierName: string; name: string; drawn: number; quantity: number }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const parsed = drawSchema.safeParse(input)
  if (!parsed.success) return { error: '不正なリクエストです' }
  const admin = createAdminClient()
  const { data, error: rpcErr } = await admin.rpc('store_mark_oripa_draw', {
    p_tenant: user.tenant_id,
    p_oripa_item: parsed.data.itemId,
    p_delta: parsed.data.delta,
    p_method: parsed.data.method ?? 'button',
    p_user: user.id,
    p_user_name: await resolveOperatorName(user.tenant_id, user.display_name),
  })
  if (rpcErr || !data) return { error: rpcErr ? rpcError(rpcErr, '記録できませんでした') : '記録できませんでした' }
  const r = data as { oripa_name: string; tier_name: string; name: string; drawn_quantity: number; quantity: number }
  revalidateOripa()
  return { oripaName: r.oripa_name, tierName: r.tier_name, name: r.name, drawn: r.drawn_quantity, quantity: r.quantity }
}
