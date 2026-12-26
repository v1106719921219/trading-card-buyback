import { retailCaps } from '@/lib/pos-retail'
import { syncBuybackIntake } from '@/actions/pos-sales'
import { createClient } from '@/lib/supabase/server'
import { getTenant, requireTenantId } from '@/lib/tenant'
import { pricingFromTenant } from '@/lib/pos-prices'
import { heldInventoryRequests } from '@/lib/pos-catalog'
import { getCurrentUser } from '@/actions/auth'
import { StockScreen, type StockTab } from '@/components/pos/stock-screen'
import { receiptDigits, type StockItem } from '@/lib/pos-receipt-stock'
import type { ConditionRank, PriceBand } from '@/types/database'

export const dynamic = 'force-dynamic'

/** 在庫（docs/pos/design.md 4 章 #9） */
export default async function PosStockPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; receipt?: string; page?: string }> }) {
  const sp = await searchParams
  const tab: StockTab = (['pending', 'store', 'bands'] as const).includes(sp.tab as StockTab) ? (sp.tab as StockTab) : 'pending'
  const q = (sp.q ?? '').normalize('NFKC').trim().slice(0, 50)
  const receipt = tab === 'pending' ? receiptDigits(sp.receipt ?? '') : ''
  const page = tab === 'pending' && /^\d{1,5}$/.test(sp.page ?? '') ? Math.max(1, Number(sp.page)) : 1
  const tenantId = await requireTenantId()
  const tenant = await getTenant()
  // 支払済の買取でまだ在庫に入っていない分を先に取り込む（支払い時の取り込みが失敗していても、ここで揃う）
  await syncBuybackIntake()
  const supabase = await createClient()

  const live = () => supabase.from('inventory_items').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('status', 'in_stock')
  let itemsReq = supabase
    .from('inventory_items')
    .select(tab !== 'pending' ? '*' : receipt
      ? '*,receipt:orders!source_order_id!inner(order_number,created_at)'
      : '*,receipt:orders!source_order_id(order_number,created_at)')
    .eq('tenant_id', tenantId)
    .eq('status', 'in_stock')
    .eq('allocation', tab === 'store' ? 'store' : 'pending')
    .order('created_at', { ascending: tab === 'pending' })
    .order('source_order_id').order('id')
    .range((page - 1) * 300, page * 300)
  if (receipt) itemsReq = itemsReq.ilike('receipt.order_number', '%-' + receipt.padStart(3, '0'))
  if (q) {
    for (const t of q.split(/[\s　]+/).map((x) => x.replace(/[,%()."'\\]/g, '')).filter(Boolean).slice(0, 5)) {
      itemsReq = itemsReq.or(`name.ilike.%${t}%,model_number.ilike.%${t}%,barcode.ilike.%${t}%,psa_cert_number.ilike.%${t}%`)
    }
  }
  const [items, bands, ranks, pendingCount, storeCount, unpricedCount] = await Promise.all([
    tab === 'bands' ? Promise.resolve({ data: [], error: null }) : itemsReq,
    supabase.from('price_bands').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    supabase.from('condition_ranks').select('*').eq('tenant_id', tenantId).order('sort_order'),
    live().eq('allocation', 'pending'),
    live().eq('allocation', 'store'),
    live().eq('allocation', 'store').is('sale_price', null),
  ])
  if (items.error) return <p className="p-5 text-red-700">在庫を読み込めませんでした。再読み込みしてください。</p>
  const list = (items.data ?? []).slice(0, 300) as unknown as StockItem[]
  if (tenant && tab === 'store' && list.length) {
    try {
      const caps = await retailCaps(tenant, list)
      for (const item of list) item.retailPrice = caps[item.id] ?? null
    } catch {
      return <p role="alert" className="p-5 text-red-700">今回のARの通販販売価格を照合できませんでした。再読み込みしてください。</p>
    }
  }
  // source_order_item_id は外部キーではない。買取明細の作成日時をまとめて取得する。
  const chunks = tab === 'pending' ? Array.from({ length: Math.ceil(list.length / 60) }, (_, i) => list.slice(i * 60, i * 60 + 60)) : []
  const [holds, user, lines] = await Promise.all([
    Promise.all(chunks.map(chunk => heldInventoryRequests(tenantId, chunk))),
    getCurrentUser(),
    Promise.all(chunks.map(async chunk => {
      const ids = chunk.flatMap(i => i.source_order_item_id ? [i.source_order_item_id] : [])
      if (!ids.length) return []
      const result = await supabase.from('order_items').select('id,created_at').eq('tenant_id', tenantId).in('id', ids)
      return result.data ?? []
    })),
  ])
  const times = new Map(lines.flat().map(line => [line.id, line.created_at]))
  for (const item of list) if (item.source_order_item_id) item.lineTime = times.get(item.source_order_item_id)
  const heldRequests = Object.assign({}, ...holds)
  return (
    <StockScreen
      arEnabled={tenant?.slug === 'yamaguchi-cardshop'}
      tab={tab}
      receipt={receipt}
      page={page}
      more={(items.data?.length ?? 0) > 300}
      q={q}
      items={list}
      heldRequests={heldRequests}
      canReview={user?.role === 'admin' || user?.role === 'manager'}
      bands={(bands.data ?? []) as PriceBand[]}
      ranks={(ranks.data ?? []) as ConditionRank[]}
      counts={{ pending: pendingCount.count ?? 0, store: storeCount.count ?? 0, storeUnpriced: unpricedCount.count ?? 0 }}
      pricing={pricingFromTenant(tenant)}
    />
  )
}
