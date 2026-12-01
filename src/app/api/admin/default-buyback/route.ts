import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'
import { isIndividualSingle } from '@/lib/single-product-groups'

const requestSchema = z.object({
  groupKey: z.enum(['default_single_buyback', 'default_promo_buyback', 'default_psa10_buyback']),
  ids: z.array(z.string().uuid()).max(1000),
})

/** Save the admin's default buyback list after the same role, MFA, and tenant checks as the admin layout. */
export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin')
  if (origin && origin !== req.nextUrl.origin) {
    return NextResponse.json({ error: '不正な送信元です' }, { status: 403 })
  }

  const authorization = await requireRole(['admin'])
  if (authorization.error || !authorization.user) {
    const status = authorization.error === '認証が必要です' ? 401 : 403
    return NextResponse.json({ error: authorization.error ?? '権限がありません' }, { status })
  }

  const parsed = requestSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: '保存内容を確認してください' }, { status: 400 })

  const { groupKey } = parsed.data
  const tenantId = authorization.user.tenant_id
  const ids = [...new Set(parsed.data.ids)]
  const db = createAdminClient()

  if (ids.length) {
    const { data: products, error: productError } = await db
      .from('products')
      .select('id,subcategory_id')
      .eq('tenant_id', tenantId)
      .in('id', ids)
    if (productError) return NextResponse.json({ error: '商品を確認できませんでした' }, { status: 503 })
    if ((products ?? []).length !== ids.length) {
      return NextResponse.json({ error: '別テナントの商品、または存在しない商品が含まれています' }, { status: 400 })
    }

    const subcategoryIds = [...new Set((products ?? []).map(product => product.subcategory_id).filter((id): id is string => Boolean(id)))]
    const { data: subcategories, error: subcategoryError } = subcategoryIds.length
      ? await db.from('subcategories').select('id,name').in('id', subcategoryIds)
      : { data: [], error: null }
    if (subcategoryError) return NextResponse.json({ error: '商品区分を確認できませんでした' }, { status: 503 })
    const subcategoryNames = new Map((subcategories ?? []).map(subcategory => [subcategory.id, subcategory.name]))
    const allMatchGroup = (products ?? []).every(product => {
      if (groupKey === 'default_single_buyback') return isIndividualSingle(product)
      if (groupKey === 'default_promo_buyback') return subcategoryNames.get(product.subcategory_id ?? '') === 'プロモカード'
      return subcategoryNames.get(product.subcategory_id ?? '') === 'PSA10'
    })
    if (!allMatchGroup) return NextResponse.json({ error: '選択商品と保存先の種類が一致しません' }, { status: 400 })
  }

  const key = `${groupKey}_${tenantId}`
  const { error } = await db.from('app_settings').upsert({
    key,
    tenant_id: tenantId,
    value: JSON.stringify(ids),
    description: `いつもの買取商品（${groupKey === 'default_single_buyback' ? 'シングル' : groupKey === 'default_promo_buyback' ? 'プロモ' : 'PSA10'}）`,
  }, { onConflict: 'key,tenant_id' })

  if (error) {
    console.error('Default buyback selection save failed', error.code)
    return NextResponse.json({ error: 'いつもの買取商品の保存に失敗しました。再読み込みしてもう一度お試しください' }, { status: 500 })
  }
  return NextResponse.json({ success: true, savedCount: ids.length }, { headers: { 'Cache-Control': 'no-store' } })
}
