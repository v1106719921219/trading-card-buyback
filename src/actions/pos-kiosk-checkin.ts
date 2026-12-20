'use server'

/**
 * 店頭の受付用の端末からのチェックイン（docs/pos/design.md 6.4 節）。
 *
 * 権限: 呼び出し元はスタッフではなく、店頭のタブレットを触っているお客様。
 * requirePosUser は使わず、「この店舗の受付用の端末として登録されたクッキーを持っているか」で確かめる。
 * 書き込みは RLS を経由しないので、必ず管理クライアントで tenant_id を明示する。
 * この処理は書き込むだけで、過去のお客様の情報を画面へ返さない（他人の住所が端末に出ないようにする）。
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { isRegisteredKiosk } from '@/lib/pos-kiosk'
import { intakeNumberFromOrderNumber } from '@/lib/pos-buyback'
import { validateKioskCheckin, type KioskCheckinInput } from '@/lib/pos-kiosk-form'

type Result = { error: string } | { error?: undefined; intakeNumber: string; minor: boolean }

export async function checkinFromKiosk(input: KioskCheckinInput): Promise<Result> {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) return { error: 'この店舗では受付を利用できません' }
  if (!(await isRegisteredKiosk(tenant))) return { error: 'この端末は受付用として登録されていません。スタッフにお声がけください' }

  const checked = validateKioskCheckin(input)
  if (!checked.ok) return { error: checked.error }
  const v = checked.value

  const admin = createAdminClient()

  // 前回のお客様を探す。電話番号と生年月日の両方が合い、1 人に決まるときだけ同じお客様として扱う。
  // 電話番号が無いとき・決まらないときは新しく作る（スタッフが本人確認の画面で確かめる）
  let customerId: string | null = null
  if (v.phoneNormalized) {
    const { data: hits } = await admin
      .from('store_customers')
      .select('id')
      .eq('tenant_id', tenant.id)
      .eq('phone_normalized', v.phoneNormalized)
      .eq('birth_date', v.birthDate)
      .limit(2)
    if (hits?.length === 1) customerId = hits[0].id
  }
  const customerFields = { name: v.name, phone: v.phoneNormalized, occupation: v.occupation, address: v.address, birth_date: v.birthDate }
  if (customerId) {
    await admin.from('store_customers').update(customerFields).eq('tenant_id', tenant.id).eq('id', customerId)
  } else {
    const { data: created, error: insertError } = await admin
      .from('store_customers')
      .insert({ tenant_id: tenant.id, ...customerFields })
      .select('id')
      .single()
    if (insertError || !created) return { error: '受付を作れませんでした。スタッフにお声がけください' }
    customerId = created.id
  }

  const { data: order, error: orderError } = await admin
    .from('orders')
    .insert({
      tenant_id: tenant.id,
      channel: 'store',
      status: '申込',
      customer_name: v.name,
      customer_phone: v.phone,
      customer_email: null,
      customer_id: null,
      customer_address: v.address,
      customer_birth_date: v.birthDate,
      customer_occupation: v.occupation,
      store_customer_id: customerId,
      intake_count: null,
      intake_kind: null,
      total_amount: 0,
      planned_payment_method: 'cash',
      planned_payment_note: '店頭買取（現金払い）',
      kyc_deferred: false,
      assigned_to: null,
      checkin_source: 'kiosk',
    })
    .select('order_number')
    .single()
  if (orderError || !order) return { error: '受付を作れませんでした。スタッフにお声がけください' }

  for (const p of ['/pos/buy', '/pos/standby', '/pos/status']) revalidatePath(p)
  return { intakeNumber: intakeNumberFromOrderNumber(order.order_number), minor: v.minor }
}
