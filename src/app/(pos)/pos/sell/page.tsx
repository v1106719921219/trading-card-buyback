import { createClient } from '@/lib/supabase/server'
import { requireTenantId } from '@/lib/tenant'
import { SellScreen } from '@/components/pos/sell-screen'
import type { SellOripa } from '@/lib/pos-oripa'
import type { PriceBand } from '@/types/database'

export const dynamic = 'force-dynamic'

/** 販売（docs/pos/design.md 4 章 #8） */
export default async function PosSellPage() {
  const tenantId = await requireTenantId()
  const supabase = await createClient()
  const [{ data: bands }, { data: open }, { data: oripas }] = await Promise.all([
    supabase.from('price_bands').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    supabase.from('register_sessions').select('id').eq('tenant_id', tenantId).is('closed_at', null).limit(1).maybeSingle(),
    // 販売中のオリパ（1 口ずつ売るボタンを出す）。仕入れ値などは読まない
    supabase.from('oripas').select('id, name, slots, unit_price, sold_slots').eq('tenant_id', tenantId).eq('status', 'on_sale').order('created_at').limit(50),
  ])
  return <SellScreen bands={(bands ?? []) as PriceBand[]} oripas={(oripas ?? []) as SellOripa[]} registerOpen={!!open} />
}
