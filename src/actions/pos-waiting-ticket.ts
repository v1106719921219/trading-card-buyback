'use server'

import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { createClient } from '@/lib/supabase/server'
import { consumeLimit } from '@/lib/shared-rate-limit'
import { intakeNumberFromOrderNumber, resolveReceiptHeader } from '@/lib/pos-buyback'
import type { WaitingTicketPair } from '@/lib/pos-print'

type Reservation = { ticket: WaitingTicketPair; address: string } | { error: string } | { skip: true }

// 時間がたった受付を、開店時や通信復旧時にまとめて出さない。手動発行は引き続き可能。
const AUTO_WINDOW = 15 * 60
const since = () => new Date(Date.now() - AUTO_WINDOW * 1000).toISOString()

export async function pendingWaitingTickets(): Promise<{ ids: string[]; error?: string }> {
  const { user, tenant, error } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id || !tenant.printer_address) {
    return { ids: [], error: error ?? '番号札のプリンタ設定をご確認ください' }
  }
  const db = await createClient()
  const result = await db.from('orders').select('id')
    .eq('tenant_id', user.tenant_id).eq('channel', 'store').eq('status', '申込')
    .not('line_push_user_id', 'is', null).is('ticket_printed_at', null)
    .gte('created_at', since()).order('created_at').limit(50)
  if (result.error) return { ids: [], error: '番号札の発行待ちを取得できません' }
  return { ids: result.data.map(row => row.id) }
}

export async function reserveWaitingTicket(id: string, manual: boolean, checkedAddress?: string): Promise<Reservation> {
  const { user, tenant, error } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id || !tenant.printer_address) {
    return { error: error ?? '番号札のプリンタ設定をご確認ください' }
  }
  if (!z.uuid().safeParse(id).success || typeof manual !== 'boolean') return { error: '受付を確認してください' }
  // 古いタブや接続先の変更前に確認した端末が自動発行を先取りしないようにする。
  if (!manual && checkedAddress !== tenant.printer_address) {
    return { error: 'プリンタの設定を再取得するためPOSを再読み込みしてください' }
  }
  const db = await createClient()
  let query = db.from('orders').select('order_number, created_at, ticket_printed_at, customer_name')
    .eq('tenant_id', user.tenant_id).eq('channel', 'store').eq('id', id)
    .not('line_push_user_id', 'is', null)
  query = manual ? query.in('status', ['申込', '検品完了'])
    : query.eq('status', '申込').is('ticket_printed_at', null).gte('created_at', since())
  const { data, error: readError } = await query.maybeSingle()
  if (readError) return { error: '番号札の受付情報を取得できません' }
  if (!data) return { skip: true }

  // 既存の DB の原子的な回数制限を使い、複数の iPad やタブでも送信を一つにする。
  // 自動送信は受付ごとに一度。応答不明時は現物を確認してから手動で再発行する。
  const key = user.tenant_id + ':waiting-ticket:' + id
  const first = await consumeLimit(key + ':auto', 1, AUTO_WINDOW + 60)
  if (!manual && !first) return { error: '番号札 ' + intakeNumberFromOrderNumber(data.order_number) +
    ' はすでに発行処理が開始されています。用紙が出ていない場合は「進行中の受付」から印刷してください' }
  if (!(await consumeLimit(key, 1, 20))) return { error: 'ほかの端末で処理中か、発行直後です。20秒後にご確認ください' }
  return {
    address: tenant.printer_address,
    ticket: {
      storeName: resolveReceiptHeader(tenant).store_name,
      intakeNumber: intakeNumberFromOrderNumber(data.order_number),
      createdAt: data.created_at,
      orderId: id,
      orderNumber: data.order_number,
      customerName: data.customer_name ?? '',
      reprint: !!data.ticket_printed_at || !first,
    },
  }
}
