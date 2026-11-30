'use server'

/**
 * 店舗の価格表（docs/pos/design.md 6.1・6.3 節）のサーバーアクション。
 * 通販の商品は読むだけ。店舗で変えられるのは「商品ごとの買取価格の調整」と「率・端数」の 2 つ。
 *
 * 権限: 商品ごとの調整は admin / manager、率・端数は admin だけ。staff は見るだけ。
 * 書き込みはどれも RLS で利用者に許していないので、役割を確かめたうえで管理クライアントで tenant_id を明示する。
 */

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { sanitizeError } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePosUser } from '@/lib/pos-auth'
import { loadCatalogProduct } from '@/lib/pos-catalog'
import { validateBuyPriceOverride, validateStorePricing, type StorePricingInput } from '@/lib/pos-prices'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const uuid = z.uuid()
const PRICE_PATHS = ['/pos/prices', '/pos/settings', '/pos/buy', '/pos/stock']

function revalidatePrices() {
  for (const p of PRICE_PATHS) revalidatePath(p)
}

/** 商品の店舗買取価格を調整する。以後、通販の価格や率が変わってもこの価格のまま */
export async function setStoreBuyPrice(productId: string, rawPrice: string): Promise<ActionResult<{ price: number }>> {
  const { user, tenant, error } = await requirePosUser(['admin', 'manager'])
  if (error || !user) return { error }
  if (!uuid.safeParse(productId).success) return { error: '不正なリクエストです' }
  const check = validateBuyPriceOverride(String(rawPrice ?? ''))
  if (!check.ok) return { error: check.error }
  const product = await loadCatalogProduct(tenant, productId)
  if (!product) return { error: '商品が見つかりません' }

  const admin = createAdminClient()
  const { error: upsertError } = await admin.from('store_product_prices').upsert(
    {
      tenant_id: tenant.id,
      product_id: product.id,
      buy_price: check.value,
      updated_by: user.id,
      updated_by_name: user.display_name,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,product_id' },
  )
  if (upsertError) return { error: sanitizeError(upsertError) }
  await admin.from('security_audit_events').insert({
    tenant_id: tenant.id,
    actor_id: user.id,
    action: 'store_buy_price_adjusted',
    record_id: product.id,
    details: { name: product.name, online_price: product.online_price, auto_price: product.auto_price, from: product.price, to: check.value },
  })
  revalidatePrices()
  return { price: check.value }
}

/** 調整をやめて、率で計算した価格に戻す */
export async function resetStoreBuyPrice(productId: string): Promise<ActionResult<{ price: number }>> {
  const { user, tenant, error } = await requirePosUser(['admin', 'manager'])
  if (error || !user) return { error }
  if (!uuid.safeParse(productId).success) return { error: '不正なリクエストです' }
  const product = await loadCatalogProduct(tenant, productId)

  const admin = createAdminClient()
  const { error: deleteError } = await admin.from('store_product_prices').delete().eq('tenant_id', tenant.id).eq('product_id', productId)
  if (deleteError) return { error: sanitizeError(deleteError) }
  await admin.from('security_audit_events').insert({
    tenant_id: tenant.id,
    actor_id: user.id,
    action: 'store_buy_price_reset',
    record_id: productId,
    details: { name: product?.name ?? null, from: product?.price ?? null, to: product?.auto_price ?? null },
  })
  revalidatePrices()
  return { price: product?.auto_price ?? 0 }
}

const pricingSchema = z.object({
  buy_rate_percent: z.string().max(10),
  buy_round_unit: z.string().max(5),
  sale_markup_percent: z.string().max(10),
  sale_round_unit: z.string().max(5),
})

/** 買取率・売価の上乗せ・端数を変える。調整済みの商品は変わらない */
export async function saveStorePricing(input: StorePricingInput): Promise<ActionResult> {
  const { user, tenant, error } = await requirePosUser(['admin'])
  if (error || !user) return { error }
  const parsed = pricingSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const check = validateStorePricing(parsed.data)
  if (!check.ok) return { error: check.error }
  const v = check.value

  const admin = createAdminClient()
  const { error: updateError } = await admin
    .from('tenants')
    .update({
      store_price_rate: v.buyRate,
      store_buy_round_unit: v.buyRoundUnit,
      store_sale_markup_rate: v.saleMarkupRate,
      store_sale_round_unit: v.saleRoundUnit,
    })
    .eq('id', tenant.id)
    .eq('mode', 'store')
  if (updateError) return { error: sanitizeError(updateError) }
  await admin.from('security_audit_events').insert({
    tenant_id: tenant.id,
    actor_id: user.id,
    action: 'store_settings_updated',
    record_id: tenant.id,
    details: { section: 'pricing', ...v },
  })
  revalidatePrices()
  return { ok: true }
}
