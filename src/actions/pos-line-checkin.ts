'use server'

/**
 * 店舗 POS の LINE QR チェックイン（docs/pos/design.md 6.3 節）。
 * 客が公式LINEのLIFFページからチェックインすると、ここで受付を作る。
 *
 * 権限: 呼び出し元はスタッフではなく客（LIFF 経由の匿名アクセス）。
 * requirePosUser は使わず、LIFF の ID トークンを LINE 側で検証して本人確認の代わりにする。
 * 書き込みは RLS を経由しないので、必ず管理クライアントで tenant_id を明示する。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { verifyLiffIdToken } from '@/lib/line-store'
import { intakeNumberFromOrderNumber, normalizePhone } from '@/lib/pos-buyback'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const checkinSchema = z.object({
  idToken: z.string().min(1).max(4000),
  name: z.string().trim().max(100).optional().default(''),
  phone: z.string().trim().max(30).optional().default(''),
  occupation: z.string().trim().max(100).optional().default(''),
  itemNames: z.array(z.string().trim().min(1).max(200)).max(50).optional().default([]),
})
export type CheckinFromLineInput = z.input<typeof checkinSchema>

export async function checkinFromLine(input: CheckinFromLineInput): Promise<ActionResult<{ orderNumber: string; intakeNumber: string }>> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) return { error: 'この店舗ではチェックインを利用できません' }
  if (!tenant.line_login_channel_id) return { error: 'LINEチェックインは準備中です' }

  const parsed = checkinSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const v = parsed.data

  const verified = await verifyLiffIdToken(v.idToken, tenant.line_login_channel_id)
  if (!verified) return { error: 'LINEの認証を確認できませんでした。もう一度開き直してください' }

  const admin = createAdminClient()
  const name = (v.name || verified.name || '').normalize('NFKC').trim()
  const phone = v.phone ? v.phone.normalize('NFKC').trim() : ''
  const occupation = v.occupation ? v.occupation.normalize('NFKC').trim() : ''

  // 同じ LINE アカウントの前回の客を探す。無ければ新規に作る
  const { data: existing } = await admin
    .from('store_customers')
    .select('id, name, phone, occupation')
    .eq('tenant_id', tenant.id)
    .eq('line_user_id', verified.userId)
    .maybeSingle()

  let customerId: string
  if (existing) {
    customerId = existing.id
    // 今回入れていれば、空だった項目だけ補う
    const patch: Record<string, string> = {}
    if (name && !existing.name) patch.name = name
    if (phone && !existing.phone) patch.phone = phone
    if (occupation && !existing.occupation) patch.occupation = occupation
    if (Object.keys(patch).length > 0) await admin.from('store_customers').update(patch).eq('tenant_id', tenant.id).eq('id', customerId)
  } else {
    const { data: created, error: insertError } = await admin
      .from('store_customers')
      .insert({
        tenant_id: tenant.id,
        name: name || 'LINEのお客様',
        phone: phone ? normalizePhone(phone) : null,
        occupation: occupation || null,
        line_user_id: verified.userId,
      })
      .select('id')
      .single()
    if (insertError || !created) return { error: '受付を作れませんでした。もう一度お試しください' }
    customerId = created.id
  }

  const { data: order, error: orderError } = await admin
    .from('orders')
    .insert({
      tenant_id: tenant.id,
      channel: 'store',
      status: '申込',
      customer_name: name || 'LINEのお客様',
      customer_phone: phone || null,
      customer_email: null,
      customer_id: null,
      store_customer_id: customerId,
      intake_count: null,
      intake_kind: null,
      total_amount: 0,
      planned_payment_method: 'cash',
      planned_payment_note: '店頭買取（現金払い）',
      kyc_deferred: false,
      assigned_to: null,
      // line_user_id: LIFF（本人確認の事前eKYCで注文の持ち主と確かめるのに使う）。line_push_user_id: 通知の送信先（別の役割、src/lib/line.ts と同じ分け方）
      line_user_id: verified.userId,
      line_push_user_id: verified.userId,
    })
    .select('id, order_number')
    .single()
  if (orderError || !order) return { error: '受付を作れませんでした。スタッフにお声がけください' }

  // 持込商品（分かる分だけ）をメモとして明細の下書きに入れる。価格表はここでは引けないので単価は査定で入れる
  if (v.itemNames.length > 0) {
    await admin.from('order_items').insert(
      v.itemNames.map((n) => ({
        tenant_id: tenant.id,
        order_id: order.id,
        product_id: null,
        product_name: n,
        unit_price: 0,
        quantity: 1,
        list_price: null,
        condition_rank: null,
        price_band_id: null,
        deduction_reason: null,
        added_at: new Date().toISOString(),
      }))
    )
  }

  for (const p of ['/pos/buy', '/pos/standby', '/pos/status']) revalidatePath(p)
  return { orderNumber: order.order_number, intakeNumber: intakeNumberFromOrderNumber(order.order_number) }
}
