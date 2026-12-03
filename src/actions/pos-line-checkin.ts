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
import { findApprovedKyc } from '@/lib/kyc/shared-approval'
import { calcAge, intakeNumberFromOrderNumber, isMinor, normalizePhone } from '@/lib/pos-buyback'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const checkinSchema = z.object({
  idToken: z.string().min(1).max(4000),
  name: z.string().trim().max(100).optional().default(''),
  phone: z.string().trim().max(30).optional().default(''),
  occupation: z.string().trim().max(100).optional().default(''),
  // 古物営業法15条・施行規則15条で必須。eKYC（OCR）に任せず、まずお客様に直接入力してもらう（2026-12-03 決定）
  address: z.string().trim().max(300),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '生年月日を入力してください'),
})
export type CheckinFromLineInput = z.input<typeof checkinSchema>

/** 前回チェックインした客なら、名前・電話番号・職業・住所・生年月日を呼び出して画面にあらかじめ入れておく（2026-12-03 追加） */
export async function lookupStoreCustomerByLiff(
  idToken: string
): Promise<{ name: string; phone: string; occupation: string; address: string; birthDate: string } | null> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode) || !tenant.line_login_channel_id) return null
  const verified = await verifyLiffIdToken(idToken, tenant.line_login_channel_id)
  if (!verified?.userId) return null
  const admin = createAdminClient()
  const { data } = await admin
    .from('store_customers')
    .select('name, phone, occupation, address, birth_date')
    .eq('tenant_id', tenant.id)
    .eq('line_user_id', verified.userId)
    .maybeSingle()
  if (!data) return null
  return {
    name: data.name ?? '',
    phone: data.phone ?? '',
    occupation: data.occupation ?? '',
    address: data.address ?? '',
    birthDate: data.birth_date ?? '',
  }
}

/** 郵便番号から都道府県・市区町村・町域を引く（2026-12-03 追加。住所入力を楽にする）。zipcloudの公開API（無料・キー不要） */
export async function lookupAddressByZipcode(zipcode: string): Promise<{ address: string } | null> {
  const digits = zipcode.replace(/[^\d]/g, '')
  if (!/^\d{7}$/.test(digits)) return null
  try {
    const res = await fetch(`https://zipcloud.ibsnet.co.jp/api/search?zipcode=${digits}`, { signal: AbortSignal.timeout(4000) })
    if (!res.ok) return null
    const json = (await res.json()) as { results: { address1: string; address2: string; address3: string }[] | null }
    const r = json.results?.[0]
    if (!r) return null
    return { address: `${r.address1}${r.address2}${r.address3}` }
  } catch {
    return null
  }
}

export async function checkinFromLine(input: CheckinFromLineInput): Promise<ActionResult<{ orderNumber: string; intakeNumber: string }>> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) return { error: 'この店舗ではチェックインを利用できません' }
  if (!tenant.line_login_channel_id) return { error: 'LINEチェックインは準備中です' }

  const parsed = checkinSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const v = parsed.data

  const verified = await verifyLiffIdToken(v.idToken, tenant.line_login_channel_id)
  if (!verified) return { error: 'LINEの認証を確認できませんでした。もう一度開き直してください' }

  const name = (v.name || verified.name || '').normalize('NFKC').trim()
  const phone = v.phone ? v.phone.normalize('NFKC').trim() : ''
  const occupation = v.occupation.normalize('NFKC').trim()
  const address = v.address.normalize('NFKC').trim()
  if (!name) return { error: 'お名前を入力してください' }
  if (!address) return { error: '住所を入力してください' }
  if (!occupation) return { error: '職業を入力してください' }
  const age = calcAge(v.birthDate)
  if (age === null) return { error: '生年月日を確認してください' }
  // LINE事前チェックインは18歳以上のみ（山口県青少年健全育成条例。未成年は保護者同席の上で来店時に対応）
  if (isMinor(age)) return { error: '18歳未満の方はLINEでの事前チェックインをご利用いただけません。ご来店時にスタッフへお声がけください' }

  const admin = createAdminClient()

  // 同じ LINE アカウントの前回の客を探す。無ければ新規に作る
  const { data: existing } = await admin
    .from('store_customers')
    .select('id')
    .eq('tenant_id', tenant.id)
    .eq('line_user_id', verified.userId)
    .maybeSingle()

  let customerId: string
  const customerFields = { name, phone: phone ? normalizePhone(phone) : null, occupation, address, birth_date: v.birthDate }
  if (existing) {
    customerId = existing.id
    await admin.from('store_customers').update(customerFields).eq('tenant_id', tenant.id).eq('id', customerId)
  } else {
    const { data: created, error: insertError } = await admin
      .from('store_customers')
      .insert({ tenant_id: tenant.id, line_user_id: verified.userId, ...customerFields })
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
      customer_name: name,
      customer_phone: phone || null,
      customer_email: null,
      customer_id: null,
      customer_address: address,
      customer_birth_date: v.birthDate,
      customer_occupation: occupation,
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

  for (const p of ['/pos/buy', '/pos/standby', '/pos/status']) revalidatePath(p)
  return { orderNumber: order.order_number, intakeNumber: intakeNumberFromOrderNumber(order.order_number) }
}

// ---------------------------------------------------------------------------
// 過去のeKYC承認の再利用（2026-12-03 追加）
// 同じLINEアカウント・同じ氏名で過去に承認済みのeKYCがあれば、書類の再撮影なしで今回の受付に引き継ぐ。
// 通販側が既に持つ再照合の仕組み（src/lib/kyc/shared-approval.ts）をそのまま使う。
// ---------------------------------------------------------------------------

/** チェックイン直後に呼ぶ。過去の承認済みeKYCがあるか（あれば書類撮影の画面を飛ばせる）だけを返す */
export async function checkPriorEkyc(idToken: string, name: string): Promise<{ verified: boolean }> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode) || !tenant.line_login_channel_id) return { verified: false }
  const { verifyLineIdToken } = await import('@/lib/line-verify')
  const verified = await verifyLineIdToken(idToken, tenant.line_login_channel_id)
  if (!verified?.userId || !name.trim()) return { verified: false }
  const admin = createAdminClient()
  const prior = await findApprovedKyc(admin, tenant.id, verified.userId, name)
  return { verified: !!prior }
}

/** 過去の承認済みeKYCの内容を、今回の受付（order）に紐づく新しいkyc_requests行として複製する */
export async function reuseEkycForOrder(orderNumber: string, idToken: string, name: string): Promise<ActionResult<{ reused: boolean }>> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode) || !tenant.line_login_channel_id) return { error: '準備中です' }
  const { verifyLineIdToken } = await import('@/lib/line-verify')
  const verified = await verifyLineIdToken(idToken, tenant.line_login_channel_id)
  if (!verified?.userId) return { error: '本人確認ができませんでした' }

  const admin = createAdminClient()
  const prior = await findApprovedKyc(admin, tenant.id, verified.userId, name)
  if (!prior) return { error: '過去の本人確認が見つかりませんでした' }

  const { data: order } = await admin.from('orders').select('id').eq('tenant_id', tenant.id).eq('order_number', orderNumber).eq('channel', 'store').maybeSingle()
  if (!order) return { error: '受付が見つかりません' }

  // 住所・生年月日はお客様がチェックインで直接入力した store_customers の内容を使う（OCRには頼らない。2026-12-03 決定）。
  // ここでの kyc_requests は「本人確認済み」の記録だけを引き継ぐ（身分証の種類・承認者）
  const { data: full } = await admin.from('kyc_requests').select('kyc_method, id_document_type, reviewed_by').eq('id', prior.id).single()
  if (!full) return { error: '本人確認の記録を読み込めませんでした' }

  const { error: insErr } = await admin.from('kyc_requests').insert({
    tenant_id: tenant.id,
    order_id: order.id,
    line_user_id: verified.userId,
    customer_name: name,
    customer_email: null,
    status: 'approved',
    kyc_method: full.kyc_method,
    id_document_type: full.id_document_type,
    reviewed_by: full.reviewed_by,
    reviewed_at: new Date().toISOString(),
    ocr_result: { reused_from: prior.id },
  })
  if (insErr) return { error: '本人確認の引き継ぎに失敗しました' }
  return { reused: true }
}
