import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'

/** Reprice only the tenant's saved usual PSA10 products at 93%, rounded up to ¥100. */
export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin')
  if (origin && origin !== req.nextUrl.origin) {
    return NextResponse.json({ error: '不正な送信元です' }, { status: 403 })
  }

  const authorization = await requireRole(['admin', 'manager'])
  if (authorization.error || !authorization.user) {
    const status = authorization.error === '認証が必要です' ? 401 : 403
    return NextResponse.json({ error: authorization.error ?? '権限がありません' }, { status })
  }

  const tenantId = authorization.user.tenant_id
  const db = createAdminClient()
  const settingKey = `default_psa10_buyback_${tenantId}`
  const { data: setting, error: settingError } = await db.from('app_settings')
    .select('tenant_id,value').eq('key', settingKey).maybeSingle()
  if (settingError) return NextResponse.json({ error: 'いつものPSA10設定を確認できませんでした' }, { status: 503 })
  if (!setting || setting.tenant_id !== tenantId) {
    return NextResponse.json({ error: '保存済みの「いつものPSA10」設定が見つかりません' }, { status: 409 })
  }

  let savedIds: string[]
  try {
    const parsed: unknown = JSON.parse(setting.value)
    if (!Array.isArray(parsed) || parsed.some(id => typeof id !== 'string')) throw new Error('invalid')
    savedIds = [...new Set(parsed)]
  } catch {
    return NextResponse.json({ error: 'いつものPSA10設定の形式を確認できませんでした' }, { status: 409 })
  }
  if (!savedIds.length) return NextResponse.json({ success: true, updated: 0, skippedMissingMarket: 0 })

  const { data: subcategories, error: subcategoryError } = await db.from('subcategories').select('id').eq('name', 'PSA10')
  if (subcategoryError) return NextResponse.json({ error: 'PSA10区分を確認できませんでした' }, { status: 503 })
  const subcategoryIds = (subcategories ?? []).map(row => row.id)
  if (!subcategoryIds.length) return NextResponse.json({ error: 'PSA10区分が見つかりません' }, { status: 409 })

  const { data: products, error: productError } = await db.from('products')
    .select('id,price,market_price,updated_at')
    .eq('tenant_id', tenantId)
    .in('id', savedIds)
    .in('subcategory_id', subcategoryIds)
  if (productError) return NextResponse.json({ error: 'いつものPSA10商品を読み込めませんでした' }, { status: 503 })

  const savedIdSet = new Set(savedIds)
  const selectedProducts = (products ?? []).filter(product => savedIdSet.has(product.id))
  const missingMarketCount = selectedProducts.filter(product => product.market_price == null || product.market_price <= 0).length
  const updates = selectedProducts.flatMap(product => {
    if (product.market_price == null || product.market_price <= 0) return []
    const price = Math.ceil(product.market_price * 0.93 / 100) * 100
    return price === product.price ? [] : [{ id: product.id, currentPrice: product.price, marketPrice: product.market_price, updatedAt: product.updated_at, price }]
  })

  let updated = 0
  const errors: string[] = []
  for (const item of updates) {
    const { data, error } = await db.from('products').update({ price: item.price })
      .eq('tenant_id', tenantId)
      .eq('id', item.id)
      .in('subcategory_id', subcategoryIds)
      .eq('price', item.currentPrice)
      .eq('market_price', item.marketPrice)
      .eq('updated_at', item.updatedAt)
      .select('id')
    if (error || data?.length !== 1) errors.push(item.id)
    else updated++
  }

  return NextResponse.json({ success: errors.length === 0, updated, skippedMissingMarket: missingMarketCount, failed: errors.length }, {
    status: errors.length ? 503 : 200,
    headers: { 'Cache-Control': 'no-store' },
  })
}
