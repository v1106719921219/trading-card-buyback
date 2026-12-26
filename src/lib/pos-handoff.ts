import 'server-only'
import { createHash } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { needsItemRank } from '@/lib/pos-buyback'
import type { OrderItem } from '@/types/database'

type Row = Pick<OrderItem, 'id' | 'quantity' | 'unit_price' | 'condition_rank' | 'price_band_id'>
export const handoffAction = 'store_appraisal_waiting'

// 受付・決済のステータスは変えない。引き継いだ明細を変更したら待ち表示を解除する。
export function handoffRevision(items: Row[]) {
  const snapshot = items.map(i => [i.id, i.quantity, i.unit_price, i.condition_rank, i.price_band_id])
    .sort((a,b) => String(a[0]).localeCompare(String(b[0])))
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

export async function waitingOrderIds(tenantId: string, orders: {id: string; status: string; order_items: Row[]}[]) {
  const waiting = new Set<string>()
  const revisions = new Map(orders.filter(o => o.status === '申込' && o.order_items?.some(needsItemRank))
    .map(o => [o.id, handoffRevision(o.order_items)]))
  if (!revisions.size) return waiting
  const admin = createAdminClient()
  const ids = [...revisions.keys()]
  for (let i = 0; i < ids.length; i += 60) {
    const { data, error } = await admin.from('security_audit_events').select('record_id, details')
      .eq('tenant_id', tenantId).eq('action', handoffAction).in('record_id', ids.slice(i, i + 60))
      .order('created_at', { ascending: false })
    if (error) {
      console.error('[pos] handoff lookup failed', error.code)
      continue
    }
    for (const event of data) {
      if (!revisions.has(event.record_id)) continue
      if (event.details?.revision === revisions.get(event.record_id)) waiting.add(event.record_id)
      revisions.delete(event.record_id)
    }
  }
  return waiting
}
