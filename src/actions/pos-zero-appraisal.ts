'use server'

import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { createClient } from '@/lib/supabase/server'
import { formatDateTimeJst, intakeNumberFromOrderNumber, resolveReceiptHeader } from '@/lib/pos-buyback'

/** 提示用。支払い・在庫を変更せず、確定した版だけを印刷する。 */
export async function appraisalReceipt(id: string, updatedAt: string) {
  return readAppraisal(id, updatedAt, false)
}

export async function zeroAppraisalReceipt(id: string, updatedAt: string) {
  return readAppraisal(id, updatedAt, true)
}

async function readAppraisal(id: string, updatedAt: string, zeroOnly: boolean) {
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
  const amount = items.reduce((n, i) => n + i.unit_price * i.quantity, 0)
  if (!updatedAt || error || !data || data.updated_at !== updatedAt || (data.status !== '検品完了' && !returned) ||
      data.inspected_total_amount !== amount || (data.paid_amount ?? 0) !== 0 || !items.length ||
      ((zeroOnly || returned) && amount !== 0) || !Number.isSafeInteger(amount) ||
      !items.every(i => Number.isSafeInteger(i.unit_price) && i.unit_price >= 0 && Number.isSafeInteger(i.quantity) && i.quantity > 0)) {
    return { error: '確定した査定内容を確認できません。受付を開き直してください。' }
  }
  return {
    address: tenant.printer_address,
    receipt: {
      store: resolveReceiptHeader(tenant), items, customerName: data.customer_name || undefined,
      orderNumber: data.order_number, intakeNumber: intakeNumberFromOrderNumber(data.order_number),
      paidAtJst: formatDateTimeJst(new Date().toISOString()), amount, appraisalOnly: true,
      reprint: !!returned,
    },
  }
}
