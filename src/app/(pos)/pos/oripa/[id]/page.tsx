import { notFound, redirect } from 'next/navigation'
import { getCurrentUser } from '@/actions/auth'
import { canSeePosFigures } from '@/lib/store-mode'
import { createClient } from '@/lib/supabase/server'
import { requireTenantId } from '@/lib/tenant'
import { OripaDetailScreen, type OripaDrawLog } from '@/components/pos/oripa-detail-screen'
import type { OripaItemRow, OripaRow } from '@/lib/pos-oripa'

export const dynamic = 'force-dynamic'

/** オリパの詳細（中身・売れた口数・終了）。admin / manager だけ */
export default async function PosOripaDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser()
  if (!canSeePosFigures(me?.role)) redirect('/pos')
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const tenantId = await requireTenantId()
  const supabase = await createClient()
  const { data: oripa } = await supabase.from('oripas').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle()
  if (!oripa) notFound()
  // 中身は多くても口数（10,000）まで。1 回の読み取りは 1,000 行なので続きを読む
  const items: OripaItemRow[] = []
  for (let from = 0; from < 10000; from += 1000) {
    const { data } = await supabase
      .from('oripa_items')
      .select('id, tier_index, tier_name, inventory_item_id, price_band_id, name, quantity, unit_value, unit_cost, drawn_quantity, returned_quantity')
      .eq('tenant_id', tenantId)
      .eq('oripa_id', id)
      .order('tier_index')
      .order('unit_value', { ascending: false })
      .order('id')
      .range(from, from + 999)
    items.push(...((data ?? []) as OripaItemRow[]))
    if ((data ?? []).length < 1000) break
  }
  const { data: draws } = await supabase
    .from('oripa_draws')
    .select('id, oripa_item_id, quantity, method, created_by_name, created_at')
    .eq('tenant_id', tenantId)
    .eq('oripa_id', id)
    .order('created_at', { ascending: false })
    .limit(100)
  return <OripaDetailScreen oripa={oripa as OripaRow} items={items} draws={(draws ?? []) as OripaDrawLog[]} />
}
