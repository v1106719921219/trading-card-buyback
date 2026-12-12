'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireRole } from '@/lib/security'

/**
 * 注文の明細を、別の注文へ移す。
 *
 * 持ち込み買取で、友達と一緒に持ち込まれた分や、別の口座で受け取りたい分を、
 * あとからその人（その口座）の注文へ分けるためのもの。
 * 別の人の分は、その人自身に申込フォームを入力してもらい、その注文へ移す
 * （代表者の注文のまま別の人の口座へ振り込む形にはしない）。
 *
 * 2 つの注文の明細と合計を同時に書き換えるので、DB の関数 1 回で行う（途中で失敗したら何も変わらない）。
 */

const MOVABLE_STATUSES = ['承認待ち', '申込', '発送済']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface MoveTarget {
  id: string
  order_number: string
  customer_name: string
  status: string
  total_amount: number
  item_count: number
}

export interface OrderItemMove {
  id: string
  source_order_id: string | null
  target_order_id: string | null
  source_order_number: string
  target_order_number: string
  product_name: string
  unit_price: number
  quantity: number
  moved_at: string
}

async function loadSource(orderId: string) {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { error: error ?? '権限がありません' } as const
  if (!UUID.test(orderId)) return { error: '注文が見つかりません' } as const
  const supabase = await createClient()
  const { data: order } = await supabase
    .from('orders')
    .select('id, order_number, status, tenant_id')
    .eq('id', orderId)
    .eq('tenant_id', user.tenant_id)
    .maybeSingle()
  if (!order) return { error: '注文が見つかりません' } as const
  return { user, supabase, order } as const
}

/** 移す先の注文を、注文番号で探す（確認用に、申込者名・ステータス・合計を返す） */
export async function findMoveTarget(orderId: string, targetOrderNumber: string): Promise<{ target?: MoveTarget; error?: string }> {
  const ctx = await loadSource(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const number = (targetOrderNumber ?? '').normalize('NFKC').trim().toUpperCase().slice(0, 40)
  if (!number) return { error: '移す先の注文番号を入力してください' }
  const { data: target } = await ctx.supabase
    .from('orders')
    .select('id, order_number, customer_name, status, total_amount')
    .eq('tenant_id', ctx.order.tenant_id)
    .eq('order_number', number)
    .maybeSingle()
  if (!target) return { error: `注文番号「${number}」が見つかりません` }
  if (target.id === ctx.order.id) return { error: '同じ注文には移せません' }
  if (!MOVABLE_STATUSES.includes(target.status)) return { error: `${target.order_number} は「${target.status}」のため、移す先にできません（検品前の注文のみ）` }
  const { count } = await ctx.supabase.from('order_items').select('id', { count: 'exact', head: true }).eq('order_id', target.id)
  return {
    target: {
      id: target.id,
      order_number: target.order_number,
      customer_name: target.customer_name,
      status: target.status,
      total_amount: target.total_amount,
      item_count: count ?? 0,
    },
  }
}

/** 選んだ行・数量を、別の注文へ移す */
export async function moveOrderItems(orderId: string, targetOrderId: string, items: { id: string; quantity: number }[]) {
  const ctx = await loadSource(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const { user, order } = ctx
  if (!MOVABLE_STATUSES.includes(order.status)) return { error: '検品前（承認待ち・申込・発送済）の注文のみ、明細を移せます' }
  if (!UUID.test(targetOrderId) || targetOrderId === order.id) return { error: '移す先の注文を確認してください' }
  if (!Array.isArray(items) || items.length === 0) return { error: '移す商品を選択してください' }
  if (items.length > 500) return { error: '一度に移せるのは500行までです' }
  for (const it of items) {
    if (typeof it?.id !== 'string' || !UUID.test(it.id)) return { error: '移す商品を確認してください' }
    if (!Number.isSafeInteger(it.quantity) || it.quantity < 1) return { error: '移す数量を確認してください' }
  }

  const { data, error } = await createAdminClient().rpc('move_order_items', {
    p_tenant: order.tenant_id,
    p_source: order.id,
    p_target: targetOrderId,
    p_items: items.map((it) => ({ id: it.id, quantity: it.quantity })),
    p_user: user.id,
  })
  if (error) {
    console.error('[moveOrderItems]', error)
    // DB のルール（支払記録がある注文で合計が支払済額を下回る、など）で止まった場合も、その理由を見せる
    return { error: `明細を移せませんでした: ${error.message}` }
  }
  revalidatePath(`/admin/orders/${order.id}`)
  revalidatePath(`/admin/orders/${targetOrderId}`)
  return { success: true, count: typeof data === 'number' ? data : items.length }
}

/** この注文から移した明細・この注文へ移ってきた明細の記録 */
export async function getOrderItemMoves(orderId: string): Promise<{ moves?: OrderItemMove[]; error?: string }> {
  const ctx = await loadSource(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const { data, error } = await createAdminClient()
    .from('order_item_moves')
    .select('id, source_order_id, target_order_id, source_order_number, target_order_number, product_name, unit_price, quantity, moved_at')
    .eq('tenant_id', ctx.order.tenant_id)
    .or(`source_order_id.eq.${ctx.order.id},target_order_id.eq.${ctx.order.id}`)
    .order('moved_at', { ascending: false })
    .limit(300)
  // 表が未作成の環境では、記録なしとして扱う
  if (error) return { moves: [] }
  return { moves: (data ?? []) as OrderItemMove[] }
}
