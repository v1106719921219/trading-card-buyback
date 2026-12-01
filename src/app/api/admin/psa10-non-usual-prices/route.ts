import { NextRequest, NextResponse } from 'next/server'
import { requireRole } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'

/** Set PSA10 products outside the saved usual list to zero for this tenant. */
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
    return NextResponse.json({ error: '保存済みの「いつものPSA10」設定が見つかりません。先に設定を保存してください' }, { status: 409 })
  }

  let savedIds: string[]
  try {
    const parsed: unknown = JSON.parse(setting.value)
    if (!Array.isArray(parsed) || parsed.some(id => typeof id !== 'string')) throw new Error('invalid')
    savedIds = parsed
  } catch {
    return NextResponse.json({ error: 'いつものPSA10設定の形式を確認できませんでした' }, { status: 409 })
  }

  const { data: subcategories, error: subcategoryError } = await db.from('subcategories').select('id').eq('name', 'PSA10')
  if (subcategoryError) return NextResponse.json({ error: 'PSA10区分を確認できませんでした' }, { status: 503 })
  const subcategoryIds = (subcategories ?? []).map(row => row.id)
  if (!subcategoryIds.length) return NextResponse.json({ success: true, updated: 0 })

  const candidates: { id: string; price: number; show_in_price_list: boolean }[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.from('products')
      .select('id,price,show_in_price_list')
      .eq('tenant_id', tenantId)
      .in('subcategory_id', subcategoryIds)
      .order('id')
      .range(offset, offset + 999)
    if (error) return NextResponse.json({ error: '対象PSA10商品を読み込めませんでした' }, { status: 503 })
    const rows = data ?? []
    candidates.push(...rows.filter(row => !savedIds.includes(row.id) && (row.price !== 0 || row.show_in_price_list)))
    if (rows.length < 1000) break
  }

  let updated = 0
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const ids = candidates.slice(offset, offset + 200).map(row => row.id)
    const { data, error } = await db.from('products')
      .update({ price: 0, show_in_price_list: false })
      .eq('tenant_id', tenantId)
      .in('subcategory_id', subcategoryIds)
      .in('id', ids)
      .select('id')
    if (error) {
      console.error('PSA10 non-usual price reset failed', error.code)
      return NextResponse.json({ error: `一部を更新できませんでした（${updated}件更新済み）。再読み込みして状態を確認してください` }, { status: 503 })
    }
    updated += data?.length ?? 0
  }

  return NextResponse.json({ success: true, updated }, { headers: { 'Cache-Control': 'no-store' } })
}
