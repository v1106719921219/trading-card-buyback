import { waitingOrderIds } from '@/lib/pos-handoff'
import { catalogTenantId } from '@/lib/pos-catalog'
import { createAdminClient } from '@/lib/supabase/admin'
import { splitProductCode } from '@/lib/product-display'
import type { OrderItem } from '@/types/database'
import type { Tenant } from '@/lib/tenant'
import { GradingReturns } from '../grading-returns'
import { redirect } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { getAppraisalMasters } from '@/actions/pos-buyback'
import { AppraiseScreen } from '@/components/pos/appraise-screen'
import { loadBuybackOrder } from '../load'

// 型番だけで似た商品を見分ける場合に備え、引き継ぎ先でも商品マスタの型番を表示する。
async function withProductCodes(tenant: Tenant, rows: OrderItem[]) {
  const db = createAdminClient()
  const codes = new Map<string, string>()
  async function read(source: 'products' | 'store_products', ids: string[]) {
    const unique = [...new Set(ids)]
    for (let i = 0; i < unique.length; i += 80) {
      const batch = unique.slice(i, i + 80)
      const result = source === 'products'
        ? await db.from('products').select('id, model_number, set_number').eq('tenant_id', catalogTenantId(tenant)).in('id', batch)
        : await db.from('store_products').select('id, model_number').eq('tenant_id', tenant.id).in('id', batch)
      for (const row of result.data ?? []) codes.set(row.id, splitProductCode({ name: '', ...row }).code)
    }
  }
  await Promise.all([
    read('products', rows.flatMap(i => i.catalog_product_id ? [i.catalog_product_id] : [])),
    read('store_products', rows.flatMap(i => i.store_product_id ? [i.store_product_id] : [])),
  ])
  return rows.map(row => {
    const code = codes.get(row.catalog_product_id ?? row.store_product_id ?? '')
    return code && !splitProductCode({name: row.product_name}).code && !row.product_name.includes(code)
      ? { ...row, product_name: row.product_name + ' [' + code + ']' } : row
  })
}

export const dynamic = 'force-dynamic'

/** 査定（docs/pos/design.md 4 章 #4） */
export default async function PosAppraisePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { order, items } = await loadBuybackOrder(id)
  // 支払済・取消の受付は査定画面を出さない
  if (order.status !== '申込' && order.status !== '検品完了') redirect(`/pos/buy/${id}`)
  const [masters, tenant] = await Promise.all([getAppraisalMasters(), getTenant()])
  const [handoffs, displayItems] = tenant?.slug === 'yamaguchi-cardshop' && order.status === '申込'
    ? await Promise.all([waitingOrderIds(tenant.id, [{ ...order, order_items: items }]), withProductCodes(tenant, items)])
    : [new Set<string>(), items] as const
  const startGrading = tenant?.slug === 'yamaguchi-cardshop' && order.status === '申込' &&
    (handoffs.has(order.id) || items.some(i => !!i.condition_rank))
  return <>
    <GradingReturns orderId={order.id} />
    <AppraiseScreen key={order.id} perItem={tenant?.slug === 'yamaguchi-cardshop'} order={order} startGrading={startGrading} items={displayItems} ranks={masters.ranks ?? []} bands={masters.bands ?? []} />
  </>
}
