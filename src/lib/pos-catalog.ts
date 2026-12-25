import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { pricingFromTenant, resolveBuyPrice, searchTerms, storeSalePrice, type StorePricing } from '@/lib/pos-prices'
import type { Tenant } from '@/lib/tenant'

/**
 * 店舗の価格表（docs/pos/design.md 6.1 節）。
 * 通販（取り込み元テナント）の商品をコピーせずにそのまま読み、店舗の率と商品ごとの調整を掛けて返す。
 * products には書かない（通販側の商品マスタは別の開発者の領域）。
 * 取り込み元は別テナントなので RLS では読めない。呼び出し側で POS の利用者を確かめたうえで、
 * ここで管理クライアントに取り込み元の tenant_id を必ず付けて読む。
 */

export interface CatalogProduct {
  id: string
  name: string
  model_number: string | null
  set_number: string | null
  image_url: string | null
  category_id: string | null
  subcategory_id: string | null
  /** 通販の買取価格 */
  online_price: number
  /** 通販のシュリンクなし価格（ボックス）。無ければ null */
  online_price_no_shrink: number | null
  market_price: number | null
  /** 店舗の買取価格（調整があれば調整後） */
  price: number
  /** 率で計算した店舗の買取価格 */
  auto_price: number
  adjusted: boolean
  /** この買取価格で仕入れたときの売価の目安 */
  sale_guide: number | null
  /** 通販の価格表で非表示（受付を止めている）商品 */
  hidden_online: boolean
}

type CatalogTenant = Pick<Tenant, 'id' | 'price_source_tenant_id'> & Parameters<typeof pricingFromTenant>[0]

/** 価格表の取り込み元。未設定なら自テナントの商品を使う */
export function catalogTenantId(tenant: Pick<Tenant, 'id' | 'price_source_tenant_id'>): string {
  return tenant.price_source_tenant_id ?? tenant.id
}

const COLUMNS = 'id, name, model_number, set_number, image_url, category_id, subcategory_id, price, price_no_shrink, market_price, show_in_price_list, auto_closed_at'

interface ProductRow {
  id: string
  name: string
  model_number: string | null
  set_number: string | null
  image_url: string | null
  category_id: string | null
  subcategory_id: string | null
  price: number | null
  price_no_shrink: number | null
  market_price: number | null
  show_in_price_list: boolean | null
  auto_closed_at: string | null
}

type Admin = ReturnType<typeof createAdminClient>

/** 商品ごとの調整を読む。移行前でテーブルが無いときは「調整なし」として動く */
async function loadOverrides(admin: Admin, tenantId: string, productIds: string[], strict = false): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (productIds.length === 0) return map
  const { data, error } = await admin.from('store_product_prices').select('product_id, buy_price').eq('tenant_id', tenantId).in('product_id', productIds)
  if (error) {
    if (strict) throw new Error('店舗の調整価格を読めませんでした')
    console.error('店舗の調整価格を読めませんでした', error.message)
    return map
  }
  for (const r of (data ?? []) as { product_id: string; buy_price: number }[]) map.set(r.product_id, r.buy_price)
  return map
}

function toCatalogProduct(row: ProductRow, override: number | undefined, pricing: StorePricing): CatalogProduct {
  const online = row.price ?? 0
  const buy = resolveBuyPrice(online, override, pricing)
  return {
    id: row.id,
    name: row.name,
    model_number: row.model_number,
    set_number: row.set_number,
    image_url: row.image_url,
    category_id: row.category_id,
    subcategory_id: row.subcategory_id,
    online_price: online,
    online_price_no_shrink: row.price_no_shrink,
    market_price: row.market_price,
    price: buy.price,
    auto_price: buy.auto,
    adjusted: buy.adjusted,
    sale_guide: storeSalePrice(buy.price, pricing),
    hidden_online: row.show_in_price_list === false || row.auto_closed_at !== null,
  }
}

/** 調整済みだけを見るときに読む件数の上限（新しい順） */
export const ADJUSTED_LIST_LIMIT = 200

export interface CatalogQuery {
  q?: string
  categoryId?: string | null
  subcategoryIds?: string[] | 'unassigned'
  productIds?: string[]
  byName?: boolean
  requireOverrides?: boolean
  adjustedOnly?: boolean
  limit?: number
  offset?: number
}

/** 価格表を探す。語はすべて含むもの（名前・型番・セット番号）。通販の買取価格の高い順 */
export async function searchCatalog(tenant: CatalogTenant, query: CatalogQuery): Promise<{ products: CatalogProduct[]; hasMore: boolean; error?: string }> {
  const admin = createAdminClient()
  const pricing = pricingFromTenant(tenant)
  if (query.subcategoryIds?.length === 0 || query.productIds?.length === 0) return { products: [], hasMore: false }
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100)
  const offset = Math.max(query.offset ?? 0, 0)

  let req = admin.from('products').select(COLUMNS).eq('tenant_id', catalogTenantId(tenant)).eq('is_active', true)
  if (query.productIds) req = req.in('id', query.productIds)
  if (query.adjustedOnly) {
    const { data: adjusted, error } = await admin
      .from('store_product_prices')
      .select('product_id')
      .eq('tenant_id', tenant.id)
      .order('updated_at', { ascending: false })
      .limit(ADJUSTED_LIST_LIMIT)
    if (error) return { products: [], hasMore: false, error: '調整済みの一覧を読めませんでした' }
    const ids = ((adjusted ?? []) as { product_id: string }[]).map((r) => r.product_id)
    if (ids.length === 0) return { products: [], hasMore: false }
    req = req.in('id', ids)
  }
  if (query.categoryId) req = req.eq('category_id', query.categoryId)
  if (query.subcategoryIds === 'unassigned') req = req.is('subcategory_id', null)
  else if (query.subcategoryIds) req = req.in('subcategory_id', query.subcategoryIds)
  for (const t of searchTerms(query.q)) {
    req = req.or(`name.ilike.%${t}%,model_number.ilike.%${t}%,set_number.ilike.%${t}%`)
  }
  // 1 件多く読んで「続きがあるか」を知る（件数の集計はしない）
  req = query.byName ? req.order('name') : req.order('price', { ascending: false })
  const { data, error } = await req.order('id').range(offset, offset + limit)
  if (error) {
    console.error('価格表を読めませんでした', error.message)
    return { products: [], hasMore: false, error: '価格表を読めませんでした。時間をおいてもう一度お試しください' }
  }
  const rows = (data ?? []) as unknown as ProductRow[]
  const page = rows.slice(0, limit)
  const overrides = await loadOverrides(admin, tenant.id, page.map((r) => r.id), query.requireOverrides).catch(() => null)
  if (!overrides) return { products: [], hasMore: false, error: '店舗の価格を確認できませんでした。時間をおいてもう一度お試しください' }
  return { products: page.map((r) => toCatalogProduct(r, overrides.get(r.id), pricing)), hasMore: rows.length > limit }
}

/** 価格表の商品を 1 件（査定の明細に入れるとき、価格を調整するとき） */
export async function loadCatalogProduct(tenant: CatalogTenant, productId: string): Promise<CatalogProduct | null> {
  const admin = createAdminClient()
  const { data, error } = await admin.from('products').select(COLUMNS).eq('tenant_id', catalogTenantId(tenant)).eq('is_active', true).eq('id', productId).maybeSingle()
  if (error || !data) return null
  const row = data as unknown as ProductRow
  const overrides = await loadOverrides(admin, tenant.id, [row.id])
  return toCatalogProduct(row, overrides.get(row.id), pricingFromTenant(tenant))
}

/** 価格表の絞り込み用のカテゴリ */
export async function listCatalogCategories(tenant: Pick<Tenant, 'id' | 'price_source_tenant_id'>): Promise<{ id: string; name: string }[]> {
  const admin = createAdminClient()
  const { data } = await admin.from('categories').select('id, name').eq('tenant_id', catalogTenantId(tenant)).eq('is_active', true).order('sort_order').order('name')
  return (data ?? []) as { id: string; name: string }[]
}

/** 商品種別も商品と同じ取り込み元から取得。商品名や価格から包装状態を推測しない。 */
export async function listCatalogSubcategories(tenant: Pick<Tenant, 'id' | 'price_source_tenant_id'>) {
  const { data, error } = await createAdminClient().from('subcategories').select('id, category_id, name')
    .eq('tenant_id', catalogTenantId(tenant)).eq('is_active', true).order('sort_order').order('name')
  if (error) return null
  return data as { id: string; category_id: string; name: string }[]
}

/** 取り込み元テナントの表示名（設定・価格表の見出し用） */
export async function catalogSourceName(tenant: Pick<Tenant, 'id' | 'price_source_tenant_id'>): Promise<string | null> {
  if (!tenant.price_source_tenant_id || tenant.price_source_tenant_id === tenant.id) return null
  const admin = createAdminClient()
  const { data } = await admin.from('tenants').select('display_name, name').eq('id', tenant.price_source_tenant_id).maybeSingle()
  const row = data as { display_name: string | null; name: string | null } | null
  return row ? row.display_name || row.name : null
}

/** 通販で支払いまで済んだ注文の状態（買い取りが成立したもの） */
const PAID_ORDER_STATUSES = ['振込済', '振込確認済', '精算済']

export interface TransferInCost {
  /** 仕入単価の初期値 */
  cost: number
  /** recent = 通販での直近の買取単価、online_price = 買取の記録が無いので今の通販買取価格、none = どちらも無い */
  basis: 'recent' | 'online_price' | 'none'
  /** basis が recent のとき、その買取の日（JST の日付） */
  date: string | null
}

/**
 * 本部から入庫する商品の仕入単価の初期値（docs/pos/design.md 6.5 節）。
 * 通販側には在庫の仕組みが無く、1 点ごとの仕入れ値は分からない。その商品を通販で直近に買い取った単価を使う（2026-12-01 決定）。
 */
export async function transferInCost(tenant: CatalogTenant, product: Pick<CatalogProduct, 'id' | 'online_price'>): Promise<TransferInCost> {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('order_items')
    .select('unit_price, created_at, orders!inner(status, created_at)')
    .eq('tenant_id', catalogTenantId(tenant))
    .eq('product_id', product.id)
    .gt('unit_price', 0)
    .in('orders.status', PAID_ORDER_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) console.error('直近の買取単価を読めませんでした', error.message)
  const row = ((data ?? []) as unknown as { unit_price: number; created_at: string; orders: { created_at: string } | { created_at: string }[] }[])[0]
  if (row) {
    const order = Array.isArray(row.orders) ? row.orders[0] : row.orders
    const at = new Date(order?.created_at ?? row.created_at)
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(at)
    return { cost: row.unit_price, basis: 'recent', date }
  }
  if (product.online_price > 0) return { cost: product.online_price, basis: 'online_price', date: null }
  return { cost: 0, basis: 'none', date: null }
}

export interface HeldRequest {
  /** 追加申請（store_products）の ID */
  requestId: string
  name: string
  model_number: string | null
  buy_price: number
}

/**
 * 「名前確認待ち」の在庫（追加申請中の商品から入り、管理者の確認がまだのもの）と、その申請の内容を返す。
 * 在庫 → 買取の明細（source_order_item_id）→ 申請（store_product_id）とたどる。移行前でテーブルが無ければ空。
 */
export async function heldInventoryRequests(tenantId: string, items: { id: string; source_order_item_id: string | null }[], strict = false): Promise<Record<string, HeldRequest>> {
  const sourceIds = [...new Set(items.map((i) => i.source_order_item_id).filter((v): v is string => !!v))]
  if (sourceIds.length === 0) return {}
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('order_items')
    .select('id, store_products!inner(id, name, model_number, buy_price, status)')
    .eq('tenant_id', tenantId)
    .in('id', sourceIds)
    .eq('store_products.status', 'pending')
  if (error && strict) throw new Error('商品名の確認状況を取得できませんでした')
  if (error) return {}
  type Product = { id: string; name: string; model_number: string | null; buy_price: number }
  const bySource = new Map<string, HeldRequest>()
  for (const row of (data ?? []) as unknown as { id: string; store_products: Product | Product[] }[]) {
    const p = Array.isArray(row.store_products) ? row.store_products[0] : row.store_products
    if (p) bySource.set(row.id, { requestId: p.id, name: p.name, model_number: p.model_number, buy_price: p.buy_price })
  }
  const out: Record<string, HeldRequest> = {}
  for (const item of items) {
    const held = item.source_order_item_id ? bySource.get(item.source_order_item_id) : undefined
    if (held) out[item.id] = held
  }
  return out
}

/** 「名前確認待ち」の在庫の ID だけ */
export async function heldInventoryIds(tenantId: string, items: { id: string; source_order_item_id: string | null }[]): Promise<string[]> {
  return Object.keys(await heldInventoryRequests(tenantId, items))
}

/**
 * 在庫の画面で確認を待っている追加申請の件数（左メニューの「在庫」のバッジ用）。
 * 支払いまで済んだ買取から出た、確認前の申請を数える。会計前の申請は在庫にまだ無いので数えない。
 */
export async function countHeldRequests(tenantId: string): Promise<number> {
  const admin = createAdminClient()
  const { data: pending, error } = await admin.from('store_products').select('source_order_id').eq('tenant_id', tenantId).eq('status', 'pending').not('source_order_id', 'is', null).limit(500)
  if (error) return 0
  const rows = (pending ?? []) as { source_order_id: string }[]
  if (rows.length === 0) return 0
  const { data: paid } = await admin.from('orders').select('id').eq('tenant_id', tenantId).in('id', [...new Set(rows.map((r) => r.source_order_id))]).in('status', PAID_ORDER_STATUSES)
  const paidIds = new Set(((paid ?? []) as { id: string }[]).map((o) => o.id))
  return rows.filter((r) => paidIds.has(r.source_order_id)).length
}
