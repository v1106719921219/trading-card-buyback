import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { todayJst } from '@/lib/pos-buyback'

type Source = {
  id: string; order_number: string; status: string; created_at: string; line_user_id: string | null
  inspected_by_name: string | null; high_value_approval_status: string | null
  inspected_total_amount: number | null; total_amount: number; inspection_discount: number | null; paid_amount: number
  store_agreements: {
    id: string; signed_at: string; total: string; person: string | null
    store_transfer_accounts: { agreement_id: string } | { agreement_id: string }[] | null
  }[]
  order_payments: { amount: number; paid_on: string; method: string }[]
}

export type TransferRow = {
  id: string; number: string; name: string; amount: number; received: string; signed: string; inspector: string
  paidOn: string | null; state: '口座入力待ち' | '承認待ち' | '振込待ち' | '振込済み' | '要確認'; warning?: string
}

export function shiftMonth(month: string, offset: number) {
  const d = new Date(month + '-01T00:00:00Z')
  d.setUTCMonth(d.getUTCMonth() + offset)
  return d.toISOString().slice(0, 7)
}

// Only active bank-transfer agreements reach this query. Cash and zero intakes
// also use the order status 振込済, so require a non-void bank payment for history.
export async function transferList(tenantId: string, threshold: number | null, month: string, now = new Date()) {
  const today = todayJst(now)
  const since = todayJst(new Date(+now - 3 * 86400000))
  const db = createAdminClient()
  const rows: Source[] = []
  const size = 250
  for (let start = 0; ; start += size) {
    const result = await db.from('orders')
      .select('id,order_number,status,created_at,line_user_id,inspected_by_name,high_value_approval_status,inspected_total_amount,total_amount,inspection_discount,paid_amount,store_agreements!inner(id,signed_at,total:content_snapshot->>total,person:content_snapshot->customer->>name,store_transfer_accounts(agreement_id)),order_payments(amount,paid_on,method)')
      .eq('tenant_id', tenantId).eq('channel', 'store').in('status', ['検品完了','振込済','振込確認済'])
      .or(`status.eq.検品完了,payment_date.gte.${since},and(payment_date.gte.${month}-01,payment_date.lt.${shiftMonth(month, 1)}-01)`)
      .eq('store_agreements.tenant_id', tenantId).eq('store_agreements.content_snapshot->>payment_method', 'bank_transfer')
      .is('store_agreements.voided_at', null).eq('store_agreements.store_transfer_accounts.tenant_id', tenantId)
      .eq('order_payments.tenant_id', tenantId).is('order_payments.voided_at', null)
      .order('id').range(start, start + size - 1)
    if (result.error || !result.data) return null
    rows.push(...result.data as unknown as Source[])
    if (result.data.length < size) break
  }
  const pending: TransferRow[] = [], paid: TransferRow[] = []
  const sameAmount = new Map<string, TransferRow>()
  const paidToday = new Map<string, TransferRow>()
  const recent = new Map<string, TransferRow>()
  const keys = new Map<string, string>()
  for (const o of rows) {
    const a = o.store_agreements[0]
    if (!a) continue
    const amount = Number(a.total)
    const row: TransferRow = { id: o.id, number: o.order_number, name: a.person || '氏名未確認', amount,
      received: o.created_at, signed: a.signed_at, inspector: o.inspected_by_name || '—', paidOn: null, state: '要確認' }
    const owner = o.line_user_id
    const key = owner + '/' + amount
    if (o.status === '検品完了') {
      const accounts = a.store_transfer_accounts
      const registered = (Array.isArray(accounts) ? accounts[0] : accounts)?.agreement_id === a.id
      const match = Number.isSafeInteger(amount) && amount > 0 &&
        amount === (o.inspected_total_amount ?? o.total_amount) - (o.inspection_discount ?? 0)
      if (match && owner && a.person && o.store_agreements.length === 1 && o.paid_amount === 0 && !o.order_payments.length) {
        row.state = !registered ? '口座入力待ち'
          : threshold != null && amount >= threshold && o.high_value_approval_status !== 'approved' ? '承認待ち' : '振込待ち'
        const other = sameAmount.get(key)
        if (other) {
          other.warning = '同じLINE・同額の未処理あり ' + row.number
          row.warning = '同じLINE・同額の未処理あり ' + other.number
        }
        keys.set(o.id, owner)
        sameAmount.set(key, row)
      }
      pending.push(row)
    } else {
      const p = o.order_payments.find(p => p.method === 'bank_transfer' && p.amount > 0 && p.paid_on)
      if (!p) continue
      row.paidOn = p.paid_on
      row.amount = p.amount
      row.state = '振込済み'
      if (p.paid_on.startsWith(month + '-')) paid.push(row)
      if (owner && p.paid_on === today) paidToday.set(owner, row)
      if (owner && p.paid_on >= since) recent.set(owner + '/' + p.amount, row)
    }
  }
  for (const row of pending) {
    const owner = keys.get(row.id)
    if (!owner) continue
    const other = paidToday.get(owner) ?? recent.get(owner + '/' + row.amount)
    if (other) row.warning = [row.warning, (other.paidOn === today ? '同じLINEで本日振込済み ' : '同じLINEで直近に同額振込済み ') + other.number].filter(Boolean).join(' ／ ')
  }
  pending.sort((a, b) => a.signed.localeCompare(b.signed))
  paid.sort((a, b) => b.paidOn!.localeCompare(a.paidOn!) || b.signed.localeCompare(a.signed))
  return { pending, paid }
}
