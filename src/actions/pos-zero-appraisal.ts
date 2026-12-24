'use server'

import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { createClient } from '@/lib/supabase/server'
import { formatDateTimeJst, intakeNumberFromOrderNumber, resolveReceiptHeader } from '@/lib/pos-buyback'

/** 読み取り専用。確定した0円査定の現在の明細だけを返す。 */
export async function zeroAppraisalReceipt(id: string, updatedAt: string) {
  const { tenant, user } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id || !z.uuid().safeParse(id).success) {
    return { error: '山口店の受付をご確認ください。' }
  }
  if (!tenant.printer_address) return { error: '設定でレシートプリンタを登録してください。' }
  const db = await createClient()
  const { data, error } = await db.from('orders')
    .select('status, notes, updated_at, order_number, customer_name, inspected_total_amount, paid_amount, order_items(product_name, condition_rank, quantity, unit_price)')
    .eq('tenant_id', tenant.id).eq('channel', 'store').eq('id', id).maybeSingle()
  const items = data?.order_items ?? []
  const returned = data?.status === 'キャンセル' && data.notes?.includes('持ち帰り（査定のみで終了）')
  if (error || !data || data.updated_at !== updatedAt || (data.status !== '検品完了' && !returned) ||
      data.inspected_total_amount !== 0 || (data.paid_amount ?? 0) !== 0 || !items.length ||
      !items.every(i => i.unit_price === 0 && i.quantity > 0)) {
    return { error: '確定した0円の査定を確認できません。受付を開き直してください。' }
  }
  return {
    address: tenant.printer_address,
    receipt: {
      store: resolveReceiptHeader(tenant), items, customerName: data.customer_name || undefined,
      orderNumber: data.order_number, intakeNumber: intakeNumberFromOrderNumber(data.order_number),
      paidAtJst: formatDateTimeJst(new Date().toISOString()), amount: 0, appraisalOnly: true,
      reprint: !!returned,
    },
  }
}
