'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePosUser } from '@/lib/pos-auth'
import { verifyTransferOwner } from '@/lib/pos-transfer'

const text = z.string().max(160).transform(v => v.normalize('NFKC').trim())
const label = text.pipe(z.string().min(1).max(60).regex(/^[\p{L}\p{N} ・ー().-]+$/u))
const form = z.object({
  bank: label, branch: label, kind: z.enum(['普通','当座']),
  account_no: text.pipe(z.string().regex(/^\d{7}$/).refine(v => v !== '0000000')),
  holder: text.pipe(z.string().max(80).regex(/^[ァ-ヺー ・.()-]+$/).regex(/[ァ-ヺ]/)),
  confirmed: z.literal(true),
})

export type PendingTransfer = { number: string; amount: number; registered: boolean }

async function pendingOrders(tenant: string, owner: string, number?: string) {
  const db = createAdminClient()
  let query = db.from('orders').select('id,order_number,inspected_total_amount,total_amount,inspection_discount')
    .eq('tenant_id',tenant).eq('channel','store').eq('line_user_id',owner).eq('status','検品完了').eq('paid_amount',0)
  if (number) query = query.eq('order_number',number)
  const orders = await query.order('created_at',{ ascending:false }).limit(100)
  if (orders.error) return null
  if (!orders.data.length) return []
  const ids = orders.data.map(o => o.id)
  const [signed, registered] = await Promise.all([
    db.from('store_agreements').select('id,order_id,amount:content_snapshot->>total')
      .eq('tenant_id',tenant).in('order_id',ids).is('voided_at',null).eq('content_snapshot->>payment_method','bank_transfer'),
    db.from('store_transfer_accounts').select('agreement_id').eq('tenant_id',tenant).eq('line_user_id',owner).in('order_id',ids),
  ])
  if (signed.error || registered.error) return null
  return orders.data.flatMap(o => {
    const agreement = signed.data.find(a => a.order_id === o.id)
    const amount = (o.inspected_total_amount ?? o.total_amount) - (o.inspection_discount ?? 0)
    if (!agreement || amount <= 0 || amount !== Number(agreement.amount)) return []
    return [{ number: o.order_number as string, amount, order: o.id, agreement: agreement.id,
      registered: registered.data.some(a => a.agreement_id === agreement.id) }]
  })
}

export async function pendingTransfers(token: string): Promise<{ rows?: PendingTransfer[]; error?: string }> {
  const owner = await verifyTransferOwner(token)
  if (!owner) return { error: 'LINEから開き直してください' }
  const pending = await pendingOrders(owner.tenant.id,owner.userId)
  if (!pending) return { error: '振込状況を確認できません。再度お試しください' }
  return { rows: pending.map(({ number, amount, registered }) => ({ number, amount, registered })) }
}

export async function submitTransferAccount(token: string, number: string, amount: number, input: unknown) {
  const parsed = form.safeParse(input)
  if (!parsed.success || !z.string().trim().min(1).max(100).safeParse(number).success)
    return { error: '金融機関・支店・口座番号（7桁）・本人名義（カナ）をご確認ください' }
  const owner = await verifyTransferOwner(token)
  if (!owner) return { error: 'LINEから開き直してください' }
  const rows = await pendingOrders(owner.tenant.id, owner.userId, number)
  const row = rows?.[0]
  if (!row || rows?.length !== 1 || row.registered || row.amount !== amount) return { error: '受付が変わったか登録済みです。振込状況を更新してください' }
  const { bank, branch, kind, account_no, holder } = parsed.data
  const { error } = await createAdminClient().from('store_transfer_accounts').insert({
    tenant_id:owner.tenant.id, order_id:row.order, agreement_id:row.agreement, line_user_id:owner.userId,
    bank, branch, kind, account_no, holder,
  })
  if (error) return { error: '登録結果を確認できません。振込状況を更新してください' }
  revalidatePath('/pos/buy/' + row.order + '/pay')
  return { error: '' }
}

export type TransferAccount = { bank: string; branch: string; kind: string; account_no: string; holder: string; created_at: string }

// Full details are fetched only on explicit staff action, never in page props or list responses.
export async function showTransferAccount(order: string, agreement: string): Promise<{ account?: TransferAccount; error?: string }> {
  const { user, tenant } = await requirePosUser(['admin','manager'])
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || !z.uuid().safeParse(order).success || !z.uuid().safeParse(agreement).success)
    return { error: '振込先の確認は責任者が行ってください' }
  const db = createAdminClient()
  const { data } = await db.from('orders').select('line_user_id,high_value_approval_status')
    .eq('tenant_id',tenant.id).eq('id',order).eq('channel','store').eq('status','検品完了').eq('paid_amount',0).maybeSingle()
  if (!data?.line_user_id) return { error: '振込待ちの受付を確認してください' }
  const rows = await db.from('store_agreements').select('amount:content_snapshot->>total').eq('tenant_id',tenant.id)
    .eq('id',agreement).eq('order_id',order).is('voided_at',null).eq('content_snapshot->>payment_method','bank_transfer').maybeSingle()
  if (!rows.data || (tenant.high_value_approval_threshold != null && Number(rows.data.amount) >= tenant.high_value_approval_threshold && data.high_value_approval_status !== 'approved'))
    return { error: '署名と高額承認を確認してください' }
  const result = await db.from('store_transfer_accounts').select('bank,branch,kind,account_no,holder,created_at')
    .eq('tenant_id',tenant.id).eq('agreement_id',agreement).eq('order_id',order).eq('line_user_id',data.line_user_id).maybeSingle()
  if (result.error || !result.data) return { error: '登録状況を再確認してください' }
  const audit = await db.from('security_audit_events').insert({ tenant_id:tenant.id, actor_id:user.id, action:'store_transfer_viewed', record_id:order, details:{} })
  if (audit.error) return { error: '確認を記録できませんでした' }
  return { account: result.data }
}
