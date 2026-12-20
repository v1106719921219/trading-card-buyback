import 'server-only'
import type { createClient } from '@/lib/supabase/server'
import { getChannelAccessToken } from '@/lib/line'
import { paymentCompletedMessage } from '@/lib/line-messages'
import { chiba, quadra } from './estimate'

type DB = Awaited<ReturnType<typeof createClient>>

// Only a committed final bank payment can trigger a push. Never accept a destination
// or display amount from the browser. A retry of the same record has the same LINE key.
export async function notifyBankPayment(db: DB, tenant: string, orderId: string, paymentId: string) {
  if (tenant !== quadra && tenant !== chiba) return
  let label = '対象注文'
  try {
    const { data: order, error } = await db.from('orders')
      .select('order_number,status,line_push_user_id,bank_paid_amount')
      .eq('tenant_id', tenant).eq('id', orderId).single()
    if (error || !order) throw Error()
    if (order.status !== '振込済') return
    label = order.order_number
    if (!/^U[a-f0-9]{32}$/i.test(order.line_push_user_id ?? '')) return label + ' はLINE未連携です'
    if (process.env.LINE_CHANNEL_ID !== '2000740043') throw Error()
    const { data: paid, error: err } = await db.from('order_payments')
      .select('id,method,created_at').eq('tenant_id', tenant).eq('order_id', orderId)
      .is('voided_at', null).order('created_at', { ascending: false }).limit(1).single()
    if (err || !paid) throw Error()
    if (paid.id !== paymentId || paid.method !== 'bank_transfer') return
    const age = Date.now() - Date.parse(paid.created_at)
    if (!Number.isFinite(age) || age < -60000 || age > 600000) return
    const amount = Number(order.bank_paid_amount)
    if (!Number.isSafeInteger(amount) || amount <= 0) throw Error()
    const token = await getChannelAccessToken(AbortSignal.timeout(4000))
    if (!token) throw Error()
    const body = JSON.stringify({ to: order.line_push_user_id,
      messages: [{ type: 'text', text: paymentCompletedMessage(order.order_number, amount) }] })
    for (let n = 0; n < 2; n++) {
      const res = await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Line-Retry-Key': paymentId },
        body,
      }).catch(() => null)
      if (res?.ok || (res?.status === 409 && res.headers.get('x-line-accepted-request-id'))) return
      if (res && res.status < 500) break
    }
  } catch { /* Payment is committed. Never surface an ambiguous push as a failed payment. */ }
  return label + ' のLINE通知を確認できません。振込を再登録せず、トークをご確認ください'
}
