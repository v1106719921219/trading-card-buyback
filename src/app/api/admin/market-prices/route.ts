import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { updateMarketPrices, repricePsa10Products } from '@/lib/market-price'
import { updateCardrushPromoPrices } from '@/lib/cardrush-price'

export const maxDuration = 300
const targetedRefreshSchema = z.object({ productIds: z.array(z.string().uuid()).min(1).max(500) }).strict()

// 管理画面の「相場を更新」ボタン用（要ログイン）
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', user.id)
    .single()
  if (!profile) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const rawBody = await request.text()
  if (rawBody) {
    let body: unknown
    try { body = JSON.parse(rawBody) } catch {
      return NextResponse.json({ success: false, error: 'リクエスト形式が正しくありません' }, { status: 400 })
    }
    const parsed = targetedRefreshSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ success: false, error: '対象商品を指定してください' }, { status: 400 })
    const result = await updateMarketPrices({ productIds: [...new Set(parsed.data.productIds)] })
    return NextResponse.json({ success: true, ...result })
  }

  const result = await updateMarketPrices()
  const holds = await repricePsa10Products({ holdOnly: true })
  const cardrush = await updateCardrushPromoPrices()
  return NextResponse.json({ success: true, ...result, holds, cardrush })
}
