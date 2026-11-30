'use server'

/**
 * 価格表にない商品の追加申請の確認（docs/pos/design.md 6.8 節）。
 * 申請そのものは査定の明細追加（src/actions/pos-buyback.ts の addAppraisalItem）が作る。ここは管理者の確認だけ。
 *
 * 権限: 承認・却下・内容の修正は admin / manager。staff は一覧を見るだけ。
 * 書き込みは RLS で利用者に許していないので、役割を確かめたうえで管理クライアントで tenant_id を明示する。
 */

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { sanitizeError } from '@/lib/security'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePosUser } from '@/lib/pos-auth'
import { describeReviewChanges, validateStoreProduct, type StoreProductInput } from '@/lib/pos-product-requests'

type ActionResult<T = { ok?: true }> = ({ error: string } & Partial<T>) | ({ error?: undefined } & T)

const uuid = z.uuid()
const PATHS = ['/pos/prices', '/pos/prices/requests', '/pos/stock', '/pos/buy']

const reviewSchema = z.object({
  name: z.string().max(400),
  model_number: z.string().max(200),
  buy_price: z.string().max(20),
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(200).optional(),
})

/**
 * 追加申請を確認する。承認すると店舗の価格表と査定の検索に出る。却下すると出ない。
 * どちらの場合も、ここで確かめた商品名・型番を、その申請から入った在庫に反映して「名前確認待ち」を外す
 * （買取そのものは取り消さない）。承認済み・却下済みの商品の修正にも同じ入口を使う。
 */
export async function reviewStoreProduct(productId: string, input: StoreProductInput & { decision: 'approve' | 'reject'; note?: string }): Promise<ActionResult<{ renamed: number }>> {
  const { user, tenant, error } = await requirePosUser(['admin', 'manager'])
  if (error || !user) return { error }
  if (!uuid.safeParse(productId).success) return { error: '不正なリクエストです' }
  const parsed = reviewSchema.safeParse({ ...input, buy_price: String(input.buy_price ?? '') })
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const check = validateStoreProduct(parsed.data)
  if (!check.ok) return { error: check.error }
  const v = check.value
  const note = (parsed.data.note ?? '').normalize('NFKC').trim() || null

  const admin = createAdminClient()
  const { data: before } = await admin.from('store_products').select('id, name, model_number, buy_price, status').eq('tenant_id', tenant.id).eq('id', productId).maybeSingle()
  if (!before) return { error: '申請が見つかりません' }
  const status = parsed.data.decision === 'approve' ? 'approved' : 'rejected'

  const { error: updateError } = await admin
    .from('store_products')
    .update({
      name: v.name,
      model_number: v.model_number,
      buy_price: v.buy_price,
      status,
      reviewed_by: user.id,
      reviewed_by_name: user.display_name,
      reviewed_at: new Date().toISOString(),
      review_note: note,
    })
    .eq('tenant_id', tenant.id)
    .eq('id', productId)
  if (updateError) return { error: sanitizeError(updateError) }

  // この申請から入った在庫（まだ店にある分）の名前・型番を、確かめた内容にそろえる
  let renamed = 0
  const { data: items } = await admin.from('order_items').select('id').eq('tenant_id', tenant.id).eq('store_product_id', productId).limit(1000)
  const itemIds = ((items ?? []) as { id: string }[]).map((i) => i.id)
  if (itemIds.length > 0) {
    const { data: updated, error: renameError } = await admin
      .from('inventory_items')
      .update({ name: v.name, model_number: v.model_number })
      .eq('tenant_id', tenant.id)
      .eq('status', 'in_stock')
      .in('source_order_item_id', itemIds)
      .select('id')
    if (renameError) console.error('[pos] 追加申請の確認: 在庫の名前を直せませんでした', renameError.message)
    renamed = (updated ?? []).length
  }

  await admin.from('security_audit_events').insert({
    tenant_id: tenant.id,
    actor_id: user.id,
    action: status === 'approved' ? 'store_product_approved' : 'store_product_rejected',
    record_id: productId,
    details: { from_status: before.status, changes: describeReviewChanges(before, v), note, inventory_renamed: renamed },
  })
  for (const p of PATHS) revalidatePath(p)
  return { renamed }
}

/** 確認待ちの追加申請の件数（左メニューのバッジの自動更新用）。承認できる人にだけ返す */
export async function countPendingStoreProducts(): Promise<{ count: number | null }> {
  const { user, tenant, error } = await requirePosUser(['admin', 'manager'])
  if (error || !user) return { count: null }
  const { count, error: countError } = await createAdminClient().from('store_products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending')
  return { count: countError ? null : (count ?? 0) }
}
