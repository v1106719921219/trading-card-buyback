import { getCurrentUser } from '@/actions/auth'
import { getTenant } from '@/lib/tenant'
import { createClient } from '@/lib/supabase/server'
import { catalogSourceName, listCatalogCategories, searchCatalog } from '@/lib/pos-catalog'
import { pricingFromTenant } from '@/lib/pos-prices'
import { PricesScreen } from '@/components/pos/prices-screen'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50

/**
 * 価格表（docs/pos/design.md 6.3 節）。
 * 通販の商品を読み、店舗の買取価格（通販 × 率、または商品ごとの調整）と売価の目安を並べる。
 * 調整できるのは admin / manager。staff は見るだけ。
 */
export default async function PosPricesPage({ searchParams }: { searchParams: Promise<{ q?: string; cat?: string; adj?: string; page?: string }> }) {
  const sp = await searchParams
  const [tenant, user] = await Promise.all([getTenant(), getCurrentUser()])
  if (!tenant || !user) return null
  const q = (sp.q ?? '').normalize('NFKC').trim().slice(0, 50)
  const categoryId = /^[0-9a-f-]{36}$/i.test(sp.cat ?? '') ? (sp.cat as string) : ''
  const adjustedOnly = sp.adj === '1'
  const pageNumber = Math.min(Math.max(Number.parseInt(sp.page ?? '1', 10) || 1, 1), 200)

  const supabase = await createClient()
  const [result, categories, sourceName, pending] = await Promise.all([
    searchCatalog(tenant, { q, categoryId: categoryId || null, adjustedOnly, limit: PAGE_SIZE, offset: (pageNumber - 1) * PAGE_SIZE }),
    listCatalogCategories(tenant),
    catalogSourceName(tenant),
    supabase.from('store_products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending'),
  ])

  return (
    <PricesScreen
      // 絞り込みや調整のあとは行の入力欄を作り直す
      key={`${q}:${categoryId}:${adjustedOnly}:${pageNumber}`}
      canEdit={user.role === 'admin' || user.role === 'manager'}
      products={result.products}
      hasMore={result.hasMore}
      loadError={result.error ?? null}
      categories={categories}
      sourceName={sourceName}
      pricing={pricingFromTenant(tenant)}
      filter={{ q, categoryId, adjustedOnly, page: pageNumber }}
      pendingRequests={pending.count ?? 0}
    />
  )
}
