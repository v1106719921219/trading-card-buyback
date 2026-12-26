'use server'

/**
 * 店頭買取（POS）の受付〜査定〜提示までのサーバーアクション。
 * docs/pos/design.md 3.1 節 1〜3。本人確認以降は別ファイルで足す。
 *
 * 権限: 受付・査定入力は staff でもできる（2.3 節）。
 * 注文行の INSERT は RLS が admin / manager に限られているため、受付の作成だけ
 * 管理クライアントで行い、tenant_id を明示して閉じる。明細や状態の更新は利用者のクライアント（RLS）で行う。
 */

import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { handoffAction, handoffRevision, waitingOrderIds } from '@/lib/pos-handoff'
import { revalidatePath } from 'next/cache'
import { sanitizeError } from '@/lib/security'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePosUser } from '@/lib/pos-auth'
import { catalogTenantId, loadCatalogProduct, searchCatalog } from '@/lib/pos-catalog'
import { searchTerms } from '@/lib/pos-prices'
import { validateStoreProduct } from '@/lib/pos-product-requests'
import { resolveOperatorName } from '@/lib/pos-operator'
import { pushStoreMessage } from '@/lib/line-store'
import {
  DEFAULT_CONDITION_RANKS,
  DEFAULT_PRICE_BANDS,
  applyConditionRate,
  bulkItemName,
  calculatePricing,
  pricingNeedsReason,
  intakeNumberFromOrderNumber,
  isOpenBuybackStatus,
  looksLikePhone,
  needsItemRank,
  normalizePhone,
  sumAppraisal,
  validateAppraisalItem,
} from '@/lib/pos-buyback'
import type { ConditionRank, PriceBand, StoreCustomer } from '@/types/database'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const uuid = z.uuid()

function posPaths(orderId?: string) {
  const paths = ['/pos/standby', '/pos/status', '/pos/buy']
  if (orderId) paths.push(`/pos/buy/${orderId}`, `/pos/buy/${orderId}/appraise`, `/pos/buy/${orderId}/present`)
  return paths
}

// ---------------------------------------------------------------------------
// 状態ランク・価格帯（査定画面のマスタ）
// ---------------------------------------------------------------------------

/** 店舗テナントにランク表・価格帯が 1 件も無ければ既定値を入れる（設定タブで後から変えられる） */
async function ensureStoreDefaults(tenantId: string) {
  const admin = createAdminClient()
  const [ranks, bands] = await Promise.all([
    admin.from('condition_ranks').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId),
    admin.from('price_bands').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId),
  ])
  if (!ranks.error && (ranks.count ?? 0) === 0) {
    await admin.from('condition_ranks').insert(DEFAULT_CONDITION_RANKS.map((r) => ({ ...r, tenant_id: tenantId })))
  }
  if (!bands.error && (bands.count ?? 0) === 0) {
    await admin.from('price_bands').insert(DEFAULT_PRICE_BANDS.map((b) => ({ ...b, tenant_id: tenantId })))
  }
}

export async function getAppraisalMasters(): Promise<ActionResult<{ ranks: ConditionRank[]; bands: PriceBand[] }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  await ensureStoreDefaults(user.tenant_id)
  const db = await createClient()
  const [ranks, bands] = await Promise.all([
    db.from('condition_ranks').select('*').eq('tenant_id', user.tenant_id).eq('is_active', true).order('sort_order'),
    db.from('price_bands').select('*').eq('tenant_id', user.tenant_id).eq('is_active', true).order('sort_order'),
  ])
  if (ranks.error || bands.error) return { error: '状態ランク・価格帯を読み込めませんでした' }
  return {
    ranks: (ranks.data ?? []).map((r) => ({ ...r, rate: r.rate === null ? null : Number(r.rate) })) as ConditionRank[],
    bands: (bands.data ?? []) as PriceBand[],
  }
}

// ---------------------------------------------------------------------------
// 受付
// ---------------------------------------------------------------------------

export interface StoreCustomerHit extends StoreCustomer {
  visit_count: number
  last_visit_at: string | null
}

/** 電話番号か氏名で店頭のお客様を探す（最大 20 件）。来店回数と前回来店日を付ける */
export async function searchStoreCustomers(query: string): Promise<ActionResult<{ customers: StoreCustomerHit[] }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const q = (query ?? '').normalize('NFKC').trim()
  if (q.length < 1 || q.length > 100) return { customers: [] }
  const db = await createClient()
  let req = db.from('store_customers').select('*').eq('tenant_id', user.tenant_id).order('updated_at', { ascending: false }).limit(20)
  if (looksLikePhone(q)) {
    req = req.like('phone_normalized', `%${normalizePhone(q)}%`)
  } else {
    const safe = q.replace(/[,%()."']/g, '')
    if (!safe) return { customers: [] }
    req = req.or(`name.ilike.%${safe}%,name_kana.ilike.%${safe}%`)
  }
  const { data, error: dbError } = await req
  if (dbError) return { error: sanitizeError(dbError) }
  const customers = (data ?? []) as StoreCustomer[]
  if (customers.length === 0) return { customers: [] }
  const { data: visits } = await db
    .from('orders')
    .select('store_customer_id, created_at, status')
    .eq('tenant_id', user.tenant_id)
    .eq('channel', 'store')
    .in('store_customer_id', customers.map((c) => c.id))
  const stats = new Map<string, { count: number; last: string | null }>()
  for (const v of visits ?? []) {
    if (!v.store_customer_id || v.status === 'キャンセル') continue
    const s = stats.get(v.store_customer_id) ?? { count: 0, last: null }
    s.count += 1
    if (!s.last || v.created_at > s.last) s.last = v.created_at
    stats.set(v.store_customer_id, s)
  }
  return {
    customers: customers.map((c) => ({
      ...c,
      visit_count: stats.get(c.id)?.count ?? 0,
      last_visit_at: stats.get(c.id)?.last ?? null,
    })),
  }
}

const createIntakeSchema = z.object({
  customer_id: uuid.nullable().optional(),
  name: z.string().trim().max(100).optional().default(''),
  phone: z.string().trim().max(30).optional().default(''),
  intake_count: z.number().int().min(0).max(100000).nullable().optional(),
  intake_kind: z.enum(['singles', 'bulk', 'both']).nullable().optional(),
})
export type CreateIntakeInput = z.input<typeof createIntakeSchema>

/**
 * 受付を作る。既存のお客様を選んだときはそのまま紐付け、名前か電話が入っていれば新規のお客様を登録する。
 * どちらも無ければ「店頭のお客様」として受付だけ作り、本人確認で紐付ける。
 */
export async function createStoreIntake(input: CreateIntakeInput): Promise<ActionResult<{ orderId: string; orderNumber: string }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const parsed = createIntakeSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const v = parsed.data
  const db = await createClient()

  let customer: Pick<StoreCustomer, 'id' | 'name' | 'phone'> | null = null
  if (v.customer_id) {
    const { data } = await db.from('store_customers').select('id, name, phone').eq('tenant_id', user.tenant_id).eq('id', v.customer_id).single()
    if (!data) return { error: 'お客様が見つかりません。再読み込みしてください' }
    customer = data
  } else if (v.name || v.phone) {
    const { data, error: insertError } = await db
      .from('store_customers')
      .insert({ tenant_id: user.tenant_id, name: v.name.normalize('NFKC'), phone: v.phone ? v.phone.normalize('NFKC') : null, created_by: user.id })
      .select('id, name, phone')
      .single()
    if (insertError || !data) return { error: sanitizeError(insertError ?? new Error('not found')) }
    customer = data
  }

  const admin = createAdminClient()
  const { data: order, error: orderError } = await admin
    .from('orders')
    .insert({
      tenant_id: user.tenant_id,
      channel: 'store',
      status: '申込',
      customer_name: customer?.name || '店頭のお客様',
      customer_phone: customer?.phone || null,
      customer_email: null,
      customer_id: null,
      store_customer_id: customer?.id ?? null,
      intake_count: v.intake_count ?? null,
      intake_kind: v.intake_kind ?? null,
      total_amount: 0,
      // 店頭は現金払い。支払予定の変更トリガーが理由を要求するので固定文を入れる
      planned_payment_method: 'cash',
      planned_payment_note: '店頭買取（現金払い）',
      kyc_deferred: false,
      assigned_to: user.id,
    })
    .select('id, order_number')
    .single()
  if (orderError || !order) return { error: sanitizeError(orderError ?? new Error('not found')) }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return { orderId: order.id, orderNumber: order.order_number }
}

// ---------------------------------------------------------------------------
// 査定
// ---------------------------------------------------------------------------

export interface StoreProductHit {
  id: string
  /** catalog = 通販の価格表の商品、store = 店舗で追加して承認済みの商品 */
  kind: 'catalog' | 'store'
  name: string
  model_number: string | null
  set_number: string | null
  /** 店舗の買取価格（通販の価格 × 率。商品ごとの調整があれば調整後） */
  price: number
  /** 通販の買取価格 */
  online_price: number
  adjusted: boolean
  market_price: number | null
  image_url: string | null
}

/** 価格表から型番・名前で探す（空白区切りの語をすべて含むもの、最大 50 件）。価格表は通販の商品を読む */
export async function searchStoreProducts(query: string): Promise<ActionResult<{ products: StoreProductHit[]; incomplete?: boolean }>> {
  const { user, tenant, error } = await requirePosUser()
  if (error || !user) return { error }
  if (searchTerms(query).length === 0) return { products: [] }
  const [res, own] = await Promise.all([searchCatalog(tenant, { q: query, limit: 50 }), searchApprovedStoreProducts(user.tenant_id, query)])
  if (res.error) return { error: res.error }
  return {
    ...(own === null ? { incomplete: true } : {}),
    products: [
      ...(own ?? []),
      ...res.products.map((p): StoreProductHit => ({
      id: p.id,
      kind: 'catalog',
      name: p.name,
      model_number: p.model_number,
      set_number: p.set_number,
      price: p.price,
      online_price: p.online_price,
      adjusted: p.adjusted,
      market_price: p.market_price,
      image_url: p.image_url,
    })),
    ],
  }
}

/** 店舗で追加して承認済みの商品を探す（価格表の候補の先頭に出す）。移行前でテーブルが無ければ空 */
async function searchApprovedStoreProducts(tenantId: string, query: string): Promise<StoreProductHit[] | null> {
  const db = await createClient()
  let req = db.from('store_products').select('id, name, model_number, buy_price').eq('tenant_id', tenantId).eq('status', 'approved')
  for (const t of searchTerms(query)) req = req.or(`name.ilike.%${t}%,model_number.ilike.%${t}%`)
  const { data, error } = await req.order('buy_price', { ascending: false }).limit(20)
  if (error) return null // 店舗商品を検索できないときはスキャン時の自動選択を止める
  return ((data ?? []) as { id: string; name: string; model_number: string | null; buy_price: number }[]).map((p) => ({
    id: p.id,
    kind: 'store',
    name: p.name,
    model_number: p.model_number,
    set_number: null,
    price: p.buy_price,
    online_price: 0,
    adjusted: false,
    market_price: null,
    image_url: null,
  }))
}

/** 受付中の注文を取り、テナント・店頭・状態を確かめる */
async function loadOpenOrder(db: Awaited<ReturnType<typeof createClient>>, tenantId: string, orderId: string, allowed: string[]) {
  if (!uuid.safeParse(orderId).success) return { order: null, error: '不正なリクエストです' }
  const { data, error } = await db
    .from('orders')
    .select('id, order_number, status, channel, total_amount, updated_at, store_customer_id, customer_name, line_push_user_id')
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    .single()
  if (error || !data) return { order: null, error: '受付が見つかりません' }
  if (data.channel !== 'store') return { order: null, error: '店頭買取の受付ではありません' }
  if (!allowed.includes(data.status)) return { order: null, error: `この受付は「${data.status}」のため変更できません。再読み込みしてください` }
  return { order: data, error: null }
}

const pricingSchema = z.object({
  base: z.number().int().min(0).max(100_000_000),
  mode: z.enum(['yen', 'percent']),
  adjustment: z.number().int().min(-100_000_000).max(100_000_000),
})

const appraisalItemSchema = z.object({
  intake_price: z.number().int().min(0).max(100_000_000).optional(),
  product_id: uuid.nullable(),
  product_name: z.string().max(200),
  list_price: z.number().int().min(0).nullable(),
  unit_price: z.number().int().min(0),
  quantity: z.number().int().min(1),
  condition_rank: z.string().max(20).nullable(),
  price_band_id: uuid.nullable(),
  deduction_reason: z.string().max(200).nullable(),
  /** 店舗で追加して承認済みの商品を選んだとき */
  store_product_id: uuid.nullable().optional(),
  /** 自由入力の商品を価格表への追加申請にする（買取はそのまま進む。管理者があとで名前を確かめる） */
  request_catalog: z.boolean().optional(),
  model_number: z.string().max(200).nullable().optional(),
})
export type AppraisalItemInputDto = z.input<typeof appraisalItemSchema>

async function loadRank(db: Awaited<ReturnType<typeof createClient>>, tenantId: string, code: string | null) {
  if (!code) return null
  const { data } = await db.from('condition_ranks').select('code, label, rate').eq('tenant_id', tenantId).eq('code', code).single()
  return data ? { ...data, rate: data.rate === null ? null : Number(data.rate) } : null
}

/** 明細を 1 行足す。価格表の商品、まとめ買取（価格帯）、自由入力のいずれも同じ入口 */
export async function addAppraisalItem(orderId: string, input: AppraisalItemInputDto): Promise<ActionResult<{ itemId: string }>> {
  const { user, tenant, error } = await requirePosUser()
  if (error || !user) return { error }
  const parsed = appraisalItemSchema.safeParse(input)
  if (!parsed.success) return { error: '明細の内容を確認してください' }
  const item = parsed.data
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }

  if (item.price_band_id) {
    const { data: band } = await db.from('price_bands').select('label, buy_price').eq('tenant_id', user.tenant_id).eq('id', item.price_band_id).single()
    if (!band) return { error: '価格帯が見つかりません' }
    item.product_id = null
    item.product_name = bulkItemName(band.label)
    item.list_price = band.buy_price
    item.unit_price = band.buy_price
    item.condition_rank = null
  } else if (item.product_id) {
    // 価格表は通販（取り込み元）の商品。価格は画面の値を信用せず、ここで店舗の買取価格を出し直す
    const product = await loadCatalogProduct(tenant, item.product_id)
    if (!product) return { error: '商品が見つかりません' }
    item.product_name = product.name
    item.list_price = product.price
  } else if (item.store_product_id) {
    const { data: own } = await db.from('store_products').select('id, name, buy_price').eq('tenant_id', user.tenant_id).eq('id', item.store_product_id).eq('status', 'approved').maybeSingle()
    if (!own) return { error: '商品が見つかりません' }
    item.product_name = own.name
    item.list_price = own.buy_price
  }
  // 商品登録時は、検索後に価格が変わっていても最新の価格表を仮単価にする。
  if (tenant.slug === 'yamaguchi-cardshop' && !item.condition_rank && (item.product_id || item.store_product_id) && item.list_price != null) {
    item.unit_price = item.list_price
  }
  const intake = item.intake_price
  if (intake !== undefined) {
    if (tenant.slug !== 'yamaguchi-cardshop' || item.condition_rank) return { error: '受付単価を指定できません' }
    item.unit_price = intake
  }
  // order_items.product_id は RLS で自テナントの商品に限られる。通販の商品は catalog_product_id にだけ入れる
  const catalogProductId = item.price_band_id ? null : item.product_id
  const ownProductId = catalogProductId && catalogTenantId(tenant) === user.tenant_id ? catalogProductId : null
  const rank = await loadRank(db, user.tenant_id, item.condition_rank)
  if (item.condition_rank && !rank) return { error: '状態ランクが見つかりません' }
  const check = validateAppraisalItem(item, rank)
  if (!check.ok) return { error: check.error }

  // 追加申請: 価格表にない商品を仮に作る。承認を待たずに買取は進む
  let storeProductId = item.price_band_id || item.product_id ? null : (item.store_product_id ?? null)
  let requestedId: string | null = null
  const admin = createAdminClient()
  if (!item.price_band_id && !item.product_id && !storeProductId && item.request_catalog) {
    const request = validateStoreProduct({ name: item.product_name, model_number: item.model_number ?? '', buy_price: item.unit_price })
    if (!request.ok) return { error: request.error }
    const { data: created, error: requestError } = await admin
      .from('store_products')
      .insert({
        tenant_id: user.tenant_id,
        name: request.value.name,
        model_number: request.value.model_number,
        buy_price: request.value.buy_price,
        status: 'pending',
        requested_by: user.id,
        requested_by_name: await resolveOperatorName(user.tenant_id, user.display_name ?? ''),
        source_order_id: order.id,
        requested_name: request.value.name,
        requested_model_number: request.value.model_number,
      })
      .select('id')
      .single()
    if (requestError || !created) return { error: sanitizeError(requestError ?? new Error('insert failed')) }
    storeProductId = created.id
    requestedId = created.id
    item.product_name = request.value.name
  }

  // 価格表への申請をしない自由入力でも、次の担当者が型番を見られるようにする。
  const model = item.model_number?.trim()
  if (tenant.slug === 'yamaguchi-cardshop' && !item.price_band_id && !catalogProductId && !storeProductId &&
      model && !item.product_name.includes(model)) {
    item.product_name = item.product_name.trim() + ' [' + model + ']'
    if (item.product_name.length > 200) return { error: '商品名と型番を合わせて200文字以内にしてください' }
  }
  const { data, error: insertError } = await db
    .from('order_items')
    .insert({
      tenant_id: user.tenant_id,
      order_id: order.id,
      product_id: ownProductId,
      catalog_product_id: catalogProductId,
      ...(storeProductId ? { store_product_id: storeProductId } : {}),
      product_name: item.product_name.trim(),
      unit_price: item.unit_price,
      quantity: item.quantity,
      list_price: item.list_price,
      ...(intake === undefined ? {} : { pos_pricing: { base: intake, mode: 'yen', adjustment: 0 } }),
      condition_rank: item.condition_rank,
      price_band_id: item.price_band_id,
      deduction_reason: item.deduction_reason?.trim() || null,
      added_at: new Date().toISOString(),
    })
    .select('id')
    .single()
  if (insertError || !data) {
    // 明細を作れなかったら、仮に作った申請も残さない
    if (requestedId) await admin.from('store_products').delete().eq('tenant_id', user.tenant_id).eq('id', requestedId).eq('status', 'pending')
    return { error: sanitizeError(insertError ?? new Error('insert failed')) }
  }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return { itemId: data.id }
}

// 受付担当が明示的に渡した明細だけを、別端末でも「査定待ち」にする。
export async function handOffAppraisal(orderId: string, expected: {id: string; quantity: number}[]): Promise<ActionResult> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id) return { error: '店舗スタッフ専用です' }
  const rows = z.array(z.object({ id: uuid, quantity: z.number().int().positive() })).min(1).safeParse(expected)
  if (!rows.success) return { error: '引き継ぐ商品と枚数を確認してください' }
  const db = await createClient()
  const { order, error } = await loadOpenOrder(db, tenant.id, orderId, ['申込'])
  if (!order) return { error: error ?? '受付が見つかりません' }
  const { data, error: readError } = await db.from('order_items')
    .select('id, quantity, unit_price, condition_rank, price_band_id')
    .eq('tenant_id', tenant.id).eq('order_id', order.id)
  const requested = new Map(rows.data.map(r => [r.id, r.quantity]))
  if (readError || data.length !== rows.data.length || data.some(i => i.quantity !== requested.get(i.id))) {
    return { error: '明細が変わりました。商品と枚数を確認してください' }
  }
  if (!data.some(needsItemRank)) return { error: '未査定の商品がありません。ランクを確認してください' }
  const logged = await createAdminClient().from('security_audit_events').insert({
    tenant_id: tenant.id, actor_id: user.id, action: handoffAction, record_id: order.id,
    details: { revision: handoffRevision(data) },
  })
  if (logged.error) return { error: '査定待ちにできませんでした。明細は保存済みです' }
  for (const path of posPaths(order.id)) revalidatePath(path)
  return {}
}

const splitSchema = z.object({
  orderId: uuid, itemId: uuid, updatedAt: z.string().min(1),
  original: z.number().int().min(2).max(100000),
  quantity: z.union([z.literal('each'), z.number().int().positive()]),
  rank: z.string().nullable(), unitPrice: z.number().int().nonnegative(),
})

export async function splitGradingItem(input: z.input<typeof splitSchema>): Promise<ActionResult> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id) return { error: '店舗スタッフ専用です' }
  const parsed = splitSchema.safeParse(input)
  if (!parsed.success) return { error: '分ける枚数を確認してください' }
  const v = parsed.data
  if (v.quantity === 'each' ? v.original > 50 : v.quantity >= v.original) return { error: '分ける枚数を確認してください' }
  const db = await createClient()
  const stale = { error: '受付が変更されています。再読み込みして枚数を確認してください' }
  const { order } = await loadOpenOrder(db, tenant.id, v.orderId, ['申込'])
  if (!order || order.updated_at !== v.updatedAt) return stale
  // 同じ受付の二重分割・返却と競合した場合は先着だけを受け付ける。
  const claimed = await db.from('orders').update({ status: '申込' })
    .eq('tenant_id', tenant.id).eq('id', order.id).eq('channel', 'store').eq('status', '申込')
    .eq('paid_amount', 0).is('high_value_approval_status', null).eq('updated_at', v.updatedAt).select('id').maybeSingle()
  if (claimed.error || !claimed.data) return stale
  const { data: row, error } = await db.from('order_items')
    .select('id, product_id, catalog_product_id, store_product_id, product_name, quantity, unit_price, list_price, pos_pricing, condition_rank, price_band_id, deduction_reason, added_at, created_at')
    .eq('tenant_id', tenant.id).eq('order_id', order.id).eq('id', v.itemId).single()
  if (error || !row || row.price_band_id || row.quantity !== v.original || row.unit_price !== v.unitPrice ||
      (row.condition_rank ?? null) !== v.rank) return stale
  const counts: number[] = v.quantity === 'each' ? Array(v.original).fill(1) : [v.quantity, v.original - v.quantity]
  // 1回のUPSERTで元行の枚数変更と新しい明細の追加を一括処理。単価や商品IDはサーバー側の値のみ使用。
  const parts = counts.map((quantity, i) => ({
    tenant_id: tenant.id, order_id: order.id, id: i === 0 ? row.id : randomUUID(),
    product_id: row.product_id, catalog_product_id: row.catalog_product_id, store_product_id: row.store_product_id,
    product_name: row.product_name, quantity, unit_price: row.unit_price, list_price: row.list_price,
    pos_pricing: row.pos_pricing, condition_rank: row.condition_rank, deduction_reason: row.deduction_reason,
    price_band_id: null, inspected_quantity: null, added_at: row.added_at, created_at: i === 0 ? row.created_at : new Date(Date.parse(row.created_at) + i).toISOString(),
  }))
  const saved = await db.from('order_items').upsert(parts, { onConflict: 'id' }).select('id')
  if (saved.error) return { error: sanitizeError(saved.error) }
  for (const path of posPaths(order.id)) revalidatePath(path)
  return {}
}

const updateItemSchema = z.object({
  pricing: pricingSchema.optional(),
  quantity: z.number().int().min(1),
  unit_price: z.number().int().min(0),
  deduction_reason: z.string().max(200).nullable(),
  /** 未指定なら既存のランクのまま。まとめ買取（価格帯）の明細には適用しない */
  condition_rank: z.string().max(20).nullable().optional(),
  expected: z.object({
    pricing: pricingSchema.nullable().optional(),
    reason: z.string().max(200).nullable().optional(),
    quantity: z.number().int().positive(),
    unit_price: z.number().int().nonnegative(),
    condition_rank: z.string().max(20).nullable(),
  }).optional(),
})

/** 明細の数量・単価・状態ランク・減額理由を直す。受付の下書き（ランク未選択）に後からランクを付けるときもここを通る */
export async function updateAppraisalItem(orderId: string, itemId: string, input: z.input<typeof updateItemSchema>): Promise<ActionResult> {
  const { user, tenant, error } = await requirePosUser()
  if (error || !user) return { error }
  const parsed = updateItemSchema.safeParse(input)
  if (!parsed.success || !uuid.safeParse(itemId).success) return { error: '明細の内容を確認してください' }
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }
  const { data: existing } = await db
    .from('order_items')
    .select('*')
    .eq('tenant_id', user.tenant_id)
    .eq('order_id', order.id)
    .eq('id', itemId)
    .single()
  if (!existing) return { error: '明細が見つかりません' }
  const nextRankCode = existing.price_band_id ? null : (parsed.data.condition_rank ?? existing.condition_rank)
  const { pricing, expected } = parsed.data
  const isYamaguchi = tenant.slug === 'yamaguchi-cardshop'
  if (pricing && (!isYamaguchi || expected?.pricing === undefined || expected.reason === undefined)) {
    return { error: '明細を再読み込みしてください' }
  }
  if (isYamaguchi && !pricing && existing.pos_pricing &&
      (parsed.data.unit_price !== existing.unit_price || nextRankCode !== existing.condition_rank ||
       parsed.data.deduction_reason !== existing.deduction_reason)) {
    return { error: '最新の査定画面に更新してください' }
  }
  if (!pricing && isYamaguchi && !existing.price_band_id && !nextRankCode && parsed.data.unit_price !== existing.unit_price) {
    return { error: '画面を更新して「商品と枚数を登録」の「単価変更」から受付単価を指定してください' }
  }
  const rank = await loadRank(db, user.tenant_id, nextRankCode)
  if (nextRankCode && !rank) return { error: '状態ランクが見つかりません' }
  if (pricing) {
    const calculation = calculatePricing(pricing, rank?.rate)
    if (!calculation.valid || calculation.price !== parsed.data.unit_price) {
      return { error: '単価の計算結果が一致しません。画面を更新してください' }
    }
    if (pricingNeedsReason(pricing, existing.list_price) && !parsed.data.deduction_reason?.trim()) {
      return { error: '減額理由を入力してください' }
    }
  }
  const check = validateAppraisalItem(
    { ...existing, ...parsed.data, condition_rank: nextRankCode, deduction_reason: parsed.data.deduction_reason ?? null },
    rank
  )
  if (!check.ok) return { error: check.error }
  let update = db
    .from('order_items')
    .update({
      quantity: parsed.data.quantity,
      unit_price: parsed.data.unit_price,
      condition_rank: nextRankCode,
      ...(pricing ? { pos_pricing: pricing } : {}),
      deduction_reason: parsed.data.deduction_reason?.trim() || null,
    })
    .eq('tenant_id', user.tenant_id)
    .eq('order_id', order.id)
    .eq('id', itemId)
  if (isYamaguchi && expected?.pricing !== undefined) {
    update = expected.pricing === null ? update.is('pos_pricing', null) : update.eq('pos_pricing', JSON.stringify(expected.pricing))
    if (expected.reason !== undefined) {
      update = expected.reason === null ? update.is('deduction_reason', null) : update.eq('deduction_reason', expected.reason)
    }
  }
  if (expected) {
    update = update.eq('quantity', expected.quantity).eq('unit_price', expected.unit_price)
    update = expected.condition_rank === null ? update.is('condition_rank', null) : update.eq('condition_rank', expected.condition_rank)
  }
  const { data: saved, error: updateError } = await update.select('id').maybeSingle()
  if (updateError) return { error: sanitizeError(updateError) }
  if (!saved) return { error: '明細が変更されています。画面を更新してください' }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return {}
}

export async function removeAppraisalItem(orderId: string, itemId: string): Promise<ActionResult> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  if (!uuid.safeParse(itemId).success) return { error: '不正なリクエストです' }
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }
  // 追加申請つきの明細なら、申請もいっしょに取り下げる（確認前で、この受付から出したものだけ）
  const { data: target } = await db.from('order_items').select('*').eq('tenant_id', user.tenant_id).eq('order_id', order.id).eq('id', itemId).maybeSingle()
  const requestId = (target as { store_product_id?: string | null } | null)?.store_product_id ?? null
  const { error: deleteError } = await db.from('order_items').delete().eq('tenant_id', user.tenant_id).eq('order_id', order.id).eq('id', itemId)
  if (deleteError) return { error: sanitizeError(deleteError) }
  if (requestId) {
    await createAdminClient().from('store_products').delete().eq('tenant_id', user.tenant_id).eq('id', requestId).eq('status', 'pending').eq('source_order_id', order.id)
  }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return {}
}

/**
 * 査定を確定して提示へ（申込 → 検品完了 = 査定確定）。
 * 明細が無ければ確定できない。検品完了への変更は検品者名が必須（既存トリガー）なので担当者名を入れる。
 */
type ConfirmedAppraisal = { total: number; notified?: boolean; printRevision?: string }
export async function confirmAppraisal(orderId: string): Promise<ActionResult<ConfirmedAppraisal>> {
  return finishAppraisal(orderId)
}

async function finishAppraisal(orderId: string, revisedTotal?: number): Promise<ActionResult<ConfirmedAppraisal>> {
  let printRevision: string | undefined
  const { user, tenant, error } = await requirePosUser()
  if (error || !user) return { error }
  let notified: boolean | undefined
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込', '検品完了'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }
  const { data: items, error: readError } = await db.from('order_items')
    .select('id, quantity, unit_price, inspected_quantity, condition_rank, price_band_id')
    .eq('tenant_id', user.tenant_id).eq('order_id', order.id)
  if (readError) return { error: '明細を取得できませんでした。もう一度お試しください' }
  if (tenant.slug === 'yamaguchi-cardshop' && order.status === '申込' && revisedTotal === undefined && items?.some(needsItemRank)) {
    return { error: '未設定の商品があります。商品ごとに状態ランクを選んでください' }
  }
  const { count, total } = sumAppraisal(items ?? [])
  if (count === 0) return { error: '明細がありません。商品を追加してください' }
  if (revisedTotal !== undefined && (order.status !== '申込' || total !== revisedTotal)) return { error: '査定内容をご確認ください' }
  if (order.status === '申込') {
    // 検品完了にするには、明細ごとの検品枚数が入っていて、その合計が検品合計と一致している必要がある
    // （DB のトリガー check_inspection_cost_completion）。店頭は査定した数量がそのまま検品枚数になる
    const stale = (items ?? []).filter((i) => i.inspected_quantity !== i.quantity)
    const synced = await Promise.all(
      stale.map((i) => db.from('order_items').update({ inspected_quantity: i.quantity }).eq('tenant_id', user.tenant_id).eq('order_id', order.id).eq('id', i.id)),
    )
    const syncError = synced.find((r) => r.error)?.error
    if (syncError) {
      console.error('[pos] confirmAppraisal: inspected_quantity sync failed', { orderId: order.id, code: syncError.code, message: syncError.message })
      return { error: `${sanitizeError(syncError)}${syncError.code ? `（コード: ${syncError.code}）` : ''}` }
    }
    const operatorName = (await resolveOperatorName(user.tenant_id, user.display_name ?? ''))?.trim()
    // 査定確定には担当者名が要る（DB のトリガーが空の名前を拒否する）。レジを開局していれば、そこで選んだ名前が入る
    if (!operatorName) return { error: '担当者が決まっていません。左メニューの「レジ」で担当者を選んで開局してから、もう一度押してください' }
    const { data: confirmed, error: updateError } = await db
      .from('orders')
      .update({ status: '検品完了', inspected_by: user.id, inspected_by_name: operatorName, inspected_total_amount: total })
      .eq('tenant_id', user.tenant_id)
      .eq('id', order.id)
      .eq('status', '申込')
      .select('id, updated_at').maybeSingle()
    if (updateError) {
      // 原因を追えるようにサーバーのログへ残す。DB のルールが理由を返したとき（P0001）は、その文言を画面に出す
      console.error('[pos] confirmAppraisal failed', { orderId: order.id, code: updateError.code, message: updateError.message, details: updateError.details })
      if (updateError.code === 'P0001' && updateError.message) return { error: `査定を確定できませんでした: ${updateError.message}` }
      // それ以外は中身を出さず、原因を特定するためのコードだけ添える
      return { error: `${sanitizeError(updateError)}${updateError.code ? `（コード: ${updateError.code}）` : ''}` }
    }
    if (!confirmed) return { error: '受付内容が変わりました。査定金額を確認してください' }
    if (tenant.slug === 'yamaguchi-cardshop') printRevision = confirmed.updated_at
    // LINEチェックインの客には査定完了を通知する。金額は入れない（2026-12-03 決定）。
    // 署名リンクはまだ送らない: 本人確認がまだのため開いても内容を確認できない（2026-12-04 修正）。
    // 署名リンクは本人確認の完了時（saveIdentityCheck）に送る。失敗しても査定確定は止めない
    if (revisedTotal === undefined && order.line_push_user_id) {
      const intakeNumber = intakeNumberFromOrderNumber(order.order_number)
      const message = pushStoreMessage(
        tenant,
        order.line_push_user_id,
        tenant.slug === 'yamaguchi-cardshop'
          ? [
              '🔔 査定が完了しました',
              `買取お待ち番号【${intakeNumber}】`,
              '',
              'お待たせいたしました。',
              '受付時の番号札をお持ちのうえ、買取カウンターまでお越しください。',
              '',
              'スタッフが査定内容をご説明いたします。ご不明な点はお気軽にお尋ねください。',
            ].join('\n')
          : `査定が完了しました（受付番号 ${intakeNumber}）。カウンターへお越しください。`
      ).catch(() => ({ success: false }))
      if (tenant.slug === 'yamaguchi-cardshop') notified = (await message).success
    }
  }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return { total, ...(notified === undefined ? {} : { notified }), ...(printRevision ? { printRevision } : {}) }
}

const returnItemSchema = z.object({
  orderId: uuid, updatedAt: z.string().min(1).max(64), itemId: uuid, quantity: z.number().int().positive(),
  original: z.number().int().positive(), unitPrice: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
})
const gradingReturnSchema = returnItemSchema.extend({
  rank: z.string().max(20).nullable(), finish: z.boolean(),
})

const batchReturnSchema = returnItemSchema.pick({ orderId: true, updatedAt: true, total: true }).extend({
  stage: z.enum(['grading', 'present']), finish: z.boolean(),
  count: z.number().int().positive(),
  lines: z.array(gradingReturnSchema.omit({ orderId: true, updatedAt: true, total: true, finish: true })).min(1).max(1000),
})

export async function returnAppraisalItems(input: z.input<typeof batchReturnSchema>): Promise<ActionResult<ConfirmedAppraisal>> {
  const parsed = batchReturnSchema.safeParse(input)
  if (!parsed.success) return { error: '返却する商品と点数をご確認ください' }
  return applyReturns(parsed.data, parsed.data.lines, parsed.data.stage === 'grading', parsed.data.finish)
}

// 提示後は金額を再確定。ランク入力中の返却では他行が未査定でもよく、印刷・LINE送信はしない。
export async function cancelPresentedItem(input: z.input<typeof returnItemSchema>): Promise<ActionResult<ConfirmedAppraisal>> {
  const parsed = returnItemSchema.safeParse(input)
  if (!parsed.success) return { error: '返却する商品と点数をご確認ください' }
  return applyReturns(parsed.data, [parsed.data], false, false)
}

export async function returnGradingItem(input: z.input<typeof gradingReturnSchema>) {
  const parsed = gradingReturnSchema.safeParse(input)
  if (!parsed.success) return { error: '返却する商品と枚数をご確認ください' }
  return applyReturns(parsed.data, [parsed.data], true, parsed.data.finish)
}

type ReturnLine = Pick<z.infer<typeof returnItemSchema>, 'itemId' | 'quantity' | 'original' | 'unitPrice'> & { rank?: string | null }

async function applyReturns(
  v: { orderId: string; updatedAt: string; total: number; count?: number },
  lines: ReturnLine[], grading: boolean, finish: boolean,
): Promise<ActionResult<ConfirmedAppraisal>> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) return { error: '店舗スタッフ専用です' }
  const db = await createClient()
  const stale = { error: '受付内容が変わりました。再読み込みして明細をご確認ください' }
  const { order } = await loadOpenOrder(db, tenant.id, v.orderId, [grading ? '申込' : '検品完了'])
  if (!order || order.updated_at !== v.updatedAt) return stale
  const [rows, signed, paid, identity] = await Promise.all([
    db.from('order_items').select('id, product_name, quantity, unit_price, store_product_id, condition_rank, price_band_id').eq('tenant_id', tenant.id).eq('order_id', order.id),
    db.from('store_agreements').select('id').eq('tenant_id', tenant.id).eq('order_id', order.id).is('voided_at', null).limit(1),
    db.from('order_payments').select('id').eq('tenant_id', tenant.id).eq('order_id', order.id).is('voided_at', null).limit(1),
    db.from('store_identity_checks').select('id').eq('tenant_id', tenant.id).eq('order_id', order.id).is('revoked_at', null).limit(1),
  ])
  if (rows.error || signed.error || paid.error || identity.error) return { error: '受付を確認できません。もう一度お試しください' }
  if (signed.data.length || paid.data.length) return { error: '署名後・支払後は返却できません' }
  if (identity.data.length) return { error: '返却は本人確認の前に行ってください' }
  const { total, count } = sumAppraisal(rows.data)
  if (total !== v.total || (v.count !== undefined && count !== v.count)) return stale
  const byId = new Map(rows.data.map(row => [row.id, row] as const))
  const plan = []
  let next = total
  let returned = 0
  for (const line of lines) {
    const item = byId.get(line.itemId)
    if (!item || item.quantity !== line.original || item.unit_price !== line.unitPrice || line.quantity > item.quantity ||
        (grading && item.price_band_id) || (line.rank !== undefined && (item.condition_rank ?? null) !== line.rank)) return stale
    byId.delete(line.itemId) // 同じ明細を重複して指定することはできない
    returned += line.quantity
    next -= line.quantity * item.unit_price
    plan.push({ item, quantity: line.quantity, remaining: item.quantity - line.quantity })
  }
  if (finish && (!grading || returned !== count)) return stale
  if (finish) {
    // 最後の商品を返す場合は、明細を残したまま持ち帰りとして終了する。
    const closed = await closeWalkAway(db, tenant.id, order, '全品返却', true)
    return closed.error ? { error: closed.error } : { total: 0 }
  }
  if (count <= returned || next < 0) return { error: '買取が残らない場合は「持ち帰る」を選んでください' }
  let claimQuery = db.from('orders').update({ status: '申込', inspected_total_amount: null })
    .eq('tenant_id', tenant.id).eq('channel', 'store').eq('id', order.id).eq('status', order.status)
    .eq('updated_at', order.updated_at).eq('paid_amount', 0).is('high_value_approval_status', null)
  if (!grading) claimQuery = claimQuery.eq('inspected_total_amount', total)
  const claim = await claimQuery.select('id').maybeSingle()
  if (claim.error || !claim.data) return { error: '承認中・承認済み、または変更された受付です。再読み込みしてください' }
  // 受付の更新権を一度だけ取得し、全行が成功するまで再提示・印刷しない。
  const admin = createAdminClient()
  try {
    for (let i = 0; i < plan.length; i += 8) {
      const results = await Promise.allSettled(plan.slice(i, i + 8).map(async ({ item, quantity, remaining }) => {
        const table = db.from('order_items')
        let change = (remaining ? table.update({ quantity: remaining, inspected_quantity: grading ? null : remaining }) : table.delete())
          .eq('tenant_id', tenant.id).eq('order_id', order.id).eq('id', item.id)
          .eq('quantity', item.quantity).eq('unit_price', item.unit_price)
        change = item.condition_rank == null ? change.is('condition_rank', null) : change.eq('condition_rank', item.condition_rank)
        const result = await change.select('id').maybeSingle()
        if (result.error || !result.data) return false
        const audit = await admin.from('security_audit_events').insert({
          tenant_id: tenant.id, actor_id: user.id, action: grading ? 'store_grading_return' : 'store_partial_cancel', record_id: order.id,
          details: { item_id: item.id, product_name: item.product_name, rank: item.condition_rank, returned: quantity, unit_price: item.unit_price, remaining, total: next },
        })
        if (!remaining && item.store_product_id) {
          await admin.from('store_products').delete().eq('tenant_id', tenant.id).eq('id', item.store_product_id)
            .eq('status', 'pending').eq('source_order_id', order.id)
        }
        return !audit.error
      }))
      if (results.some(r => r.status === 'rejected' || !r.value)) {
        return { error: '一部の明細が変更された可能性があります。商品をお渡しせず、査定画面で残りの点数と返却記録をご確認ください' }
      }
    }
  } finally {
    for (const path of posPaths(order.id)) revalidatePath(path)
  }
  if (grading) return { total: next }
  const confirmed = await finishAppraisal(order.id, next)
  if (confirmed.error) return { error: '明細は変更済みです。査定画面で金額を確認して再提示してください' }
  return confirmed
}

/** 提示から査定に戻す（検品完了 → 申込）。支払い前だけ */
export async function reopenAppraisal(orderId: string): Promise<ActionResult> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込', '検品完了'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }
  if (order.status === '検品完了') {
    const signed = await db.from('store_agreements').select('id').eq('tenant_id',user.tenant_id)
      .eq('order_id',orderId).is('voided_at',null).in('content_snapshot->>payment_method',['bank_transfer','no_payment']).limit(1)
    if (signed.error || signed.data.length) return { error: '振込・0円引取の署名後は査定を変更できません' }
  }
  if (order.status === '検品完了') {
    const { error: updateError } = await db
      .from('orders')
      .update({ status: '申込', inspected_total_amount: null })
      .eq('tenant_id', user.tenant_id)
      .eq('id', order.id)
      .eq('status', '検品完了')
    if (updateError) return { error: sanitizeError(updateError) }
  }
  for (const p of posPaths(order.id)) revalidatePath(p)
  return {}
}

/** 持ち帰り（査定のみで終了）。記録は残し、支払い・在庫・台帳には進まない */
export async function walkAwayAppraisal(orderId: string, note?: string): Promise<ActionResult> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const reason = (note ?? '').trim().slice(0, 200)
  const db = await createClient()
  const { order, error: orderError } = await loadOpenOrder(db, user.tenant_id, orderId, ['申込', '検品完了'])
  if (orderError || !order) return { error: orderError ?? '受付が見つかりません' }
  if (order.status === '検品完了') {
    const signed = await db.from('store_agreements').select('id').eq('tenant_id',user.tenant_id)
      .eq('order_id',orderId).is('voided_at',null).in('content_snapshot->>payment_method',['bank_transfer','no_payment']).limit(1)
    if (signed.error || signed.data.length) return { error: '振込・0円引取の署名後は査定を変更できません' }
  }
  return closeWalkAway(db, user.tenant_id, order, reason)
}

async function closeWalkAway(db: Awaited<ReturnType<typeof createClient>>, tenantId: string,
  order: { id: string; status: string; updated_at: string }, reason: string, fromGrading = false): Promise<ActionResult> {
  const stamp = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
  const { data: current, error: readError } = await db.from('orders').select('notes').eq('tenant_id', tenantId).eq('id', order.id).single()
  if (readError || !current) return { error: '受付の記録を確認できませんでした' }
  const line = `[${stamp}] 持ち帰り（査定のみで終了）${reason ? `: ${reason}` : ''}`
  const notes = current?.notes ? `${current.notes}\n${line}` : line
  let close = db
    .from('orders')
    .update({ status: 'キャンセル', notes })
    .eq('tenant_id', tenantId)
    .eq('id', order.id)
    .eq('channel', 'store').eq('status', order.status).eq('updated_at', order.updated_at)
  if (fromGrading) close = close.eq('paid_amount', 0).is('high_value_approval_status', null)
  const { data: closed, error: updateError } = await close.select('id').maybeSingle()
  if (updateError) return { error: sanitizeError(updateError) }
  if (!closed) return { error: '受付が変更されたか、承認中です。再読み込みしてください' }
  // 買い取らなかったので、この受付から出した追加申請は取り下げる（移行前でテーブルが無ければ何もしない）
  await createAdminClient()
    .from('store_products')
    .update({ status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_by_name: '（自動）', review_note: '持ち帰りのため取り下げ' })
    .eq('tenant_id', tenantId)
    .eq('source_order_id', order.id)
    .eq('status', 'pending')
  for (const p of posPaths(order.id)) revalidatePath(p)
  return {}
}

/** 価格表の単価にランク率を掛けた単価（画面の初期値用。サーバーの率で計算する） */
export async function quoteUnitPrice(listPrice: number, rankCode: string | null): Promise<ActionResult<{ unitPrice: number }>> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  const db = await createClient()
  const rank = await loadRank(db, user.tenant_id, rankCode)
  return { unitPrice: applyConditionRate(listPrice, rank?.rate ?? null) }
}

/** 進行中の受付（待機画面・受付画面の一覧用） */
export interface OpenIntake {
  id: string
  order_number: string
  status: string
  customer_name: string
  intake_count: number | null
  intake_kind: string | null
  total_amount: number
  created_at: string
  item_count: number
  appraisalWaiting?: boolean
  gradingStarted?: boolean
  /** LINEのチェックインから作られた受付か（受付票がまだ印刷されていない可能性が高い） */
  transferPending?: boolean
  line_checkin: boolean
  /** 店頭の受付用の端末でお客様が入力して作った受付か（LINE と同じく、受付票を自動で印刷する） */
  kiosk_checkin: boolean
  /** 受付票を自動印刷済みか（LINEチェックインの受付を、受付画面を開いているiPadが自動で印刷したときに記録する） */
  ticket_printed_at: string | null
}

export async function listOpenIntakes(): Promise<ActionResult<{ intakes: OpenIntake[]; queue?: { at: number; waiting: number | null } }>> {
  const { user, tenant, error } = await requirePosUser()
  if (error || !user) return { error }
  const db = await createClient()
  const yamaguchi = tenant.slug === 'yamaguchi-cardshop'
  const at = Date.now()
  const today = new Date(at + 9 * 3600000).toISOString().slice(0, 10) + 'T00:00:00+09:00'
  // 過去日の未終了分と査定確定済みを除く。一覧の件数上限とは独立して集計する。
  const [{ data, error: dbError }, waiting] = await Promise.all([
    db.from('orders')
    .select('id, order_number, status, customer_name, intake_count, intake_kind, total_amount, created_at, line_push_user_id, checkin_source, ticket_printed_at, order_items(id, quantity, unit_price, condition_rank, price_band_id)')
    .eq('tenant_id', user.tenant_id)
    .eq('channel', 'store')
    .in('status', ['申込', '検品完了'])
    .order('created_at', { ascending: !yamaguchi })
    .limit(yamaguchi ? 200 : 50),
    yamaguchi ? db.from('orders').select('id', { count: 'exact', head: true })
      .eq('tenant_id', user.tenant_id).eq('channel', 'store').eq('status', '申込').gte('created_at', today) : null,
  ])
  if (dbError) return { error: sanitizeError(dbError) }
  const ids = yamaguchi ? data.filter(o => o.status === '検品完了').map(o => o.id) : []
  const transfers = ids.length ? await db.from('store_agreements').select('order_id')
    .eq('tenant_id',user.tenant_id).in('order_id',ids).is('voided_at',null).eq('content_snapshot->>payment_method','bank_transfer') : null
  if (transfers?.error) return { error: '振込待ちの確認に失敗しました。再読み込みしてください' }
  const pending = new Set(transfers?.data.map(a => a.order_id))
  const handoffs = yamaguchi ? await waitingOrderIds(tenant.id, data) : new Set<string>()
  const intakes = (data ?? [])
    .filter((o) => isOpenBuybackStatus(o.status))
    .map((o) => ({
      id: o.id,
      order_number: o.order_number,
      status: o.status,
      customer_name: o.customer_name,
      intake_count: o.intake_count,
      intake_kind: o.intake_kind,
      total_amount: o.total_amount,
      created_at: o.created_at,
      item_count: ((o.order_items ?? []) as { quantity: number }[]).reduce((s, i) => s + i.quantity, 0),
      appraisalWaiting: handoffs.has(o.id),
      gradingStarted: yamaguchi && o.status === '申込' && !!o.order_items?.some(i => i.condition_rank),
      transferPending: pending.has(o.id),
      line_checkin: !!o.line_push_user_id,
      kiosk_checkin: o.checkin_source === 'kiosk',
      ticket_printed_at: o.ticket_printed_at,
    }))
  if (!yamaguchi) return { intakes }
  const start = Date.parse(today)
  intakes.sort((a, b) => {
    if (a.transferPending !== b.transferPending) return a.transferPending ? -1 : 1
    const x = Date.parse(a.created_at), y = Date.parse(b.created_at)
    if (x >= start && y >= start) return x - y
    return y - x
  })
  return { intakes, queue: { at, waiting: waiting?.count ?? null } }
}

/** 受付票を印刷した（できた）ことを記録する。LINEチェックインの受付を自動印刷したときに二重印刷を防ぐため呼ぶ */
export async function markTicketPrinted(orderId: string): Promise<ActionResult> {
  const { user, error } = await requirePosUser()
  if (error || !user) return { error }
  if (!uuid.safeParse(orderId).success) return { error: '受付を確認してください' }
  const db = await createClient()
  const { error: updateError } = await db
    .from('orders')
    .update({ ticket_printed_at: new Date().toISOString() })
    .eq('tenant_id', user.tenant_id)
    .eq('channel', 'store')
    .eq('id', orderId)
    .select('id').single()
  if (updateError) return { error: sanitizeError(updateError) }
  return {}
}
