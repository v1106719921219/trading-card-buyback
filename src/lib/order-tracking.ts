import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'

import { mergeTracking } from '@/lib/tracking-numbers'

type Scope = { column: 'line_user_id' | 'tenant_id'; value: string }
export async function saveTracking(db: ReturnType<typeof createAdminClient>, scope: Scope,
  number: string, input: string, appendOnly = false) {
  if (!scope.value || typeof number !== 'string' || !number || number.length > 100) return { error: '注文が見つかりません。' }
  // A second parcel may arrive from a different tab. Re-read before retrying an append.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: order } = await db.from('orders').select('id,status,tracking_number,updated_at')
      .eq('order_number', number).eq(scope.column, scope.value).maybeSingle()
    if (!order) return { error: '注文が見つかりません。' }
    if (order.status === '承認待ち') return { error: '承認後に追跡番号を登録してください。' }
    if (order.status !== '発送済' && (order.status !== '申込' || appendOnly))
      return { error: '追跡番号を追加できない状態です。スタッフにご相談ください。' }
    const merged = mergeTracking(order.tracking_number, input)
    if (merged.error !== undefined) return { error: merged.error }
    const write = db.from('orders').update({
      tracking_number: merged.value, ...(order.status === '申込' ? { status: '発送済' } : {}),
    })
      .eq('id', order.id).eq(scope.column, scope.value).eq('status', order.status).eq('updated_at', order.updated_at)
    const guarded = order.tracking_number === null ? write.is('tracking_number', null) : write.eq('tracking_number', order.tracking_number)
    const { data, error } = await guarded.select('id').maybeSingle()
    if (error) return { error: '追跡番号を保存できませんでした。再度ご確認ください。' }
    if (data) return { success: true, tracking: merged.value, count: merged.count }
    if (order.status === '申込') break
  }
  return { error: '注文状況が変わりました。画面を更新してからご確認ください。' }
}
