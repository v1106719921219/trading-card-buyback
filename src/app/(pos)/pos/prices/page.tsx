import { getCurrentUser } from '@/actions/auth'
import { getTenant } from '@/lib/tenant'
import { createClient } from '@/lib/supabase/server'
import { catalogSourceName, listCatalogCategories, listCatalogSubcategories, searchCatalog } from '@/lib/pos-catalog'
import { pricingFromTenant } from '@/lib/pos-prices'
import { priceGroups } from '@/lib/pos-price-groups'
import { PricesScreen } from '@/components/pos/prices-screen'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50

/**
 * 価格表（docs/pos/design.md 6.3 節）。
 * 通販の商品を読み、店舗の買取価格（通販 × 率、または商品ごとの調整）と売価の目安を並べる。
 * 調整できるのは admin / manager。staff は見るだけ。
 */
export default async function PosPricesPage({ searchParams }: { searchParams: Promise<{ q?: string; cat?: string; sub?: string; adj?: string; page?: string }> }) {
  const sp = await searchParams
  const [tenant, user] = await Promise.all([getTenant(), getCurrentUser()])
  if (!tenant || !user) return null
  const q = (sp.q ?? '').normalize('NFKC').trim().slice(0, 50)
  const categoryId = /^[0-9a-f-]{36}$/i.test(sp.cat ?? '') ? (sp.cat as string) : ''
  const adjustedOnly = sp.adj === '1'
  const pageNumber = Math.min(Math.max(Number.parseInt(sp.page ?? '1', 10) || 1, 1), 200)

  const supabase = await createClient()
  const grouped = tenant.slug === 'yamaguchi-cardshop'
  const selected = grouped && typeof sp.sub === 'string' ? sp.sub : ''
  const groupsPromise = grouped
    ? listCatalogSubcategories(tenant).then(rows => rows && priceGroups(rows, categoryId))
    : Promise.resolve(null)
  const fetchProducts = (subcategoryIds?: string[] | 'unassigned') => searchCatalog(tenant, {
    q, categoryId: categoryId || null, subcategoryIds, adjustedOnly,
    limit: PAGE_SIZE, offset: (pageNumber - 1) * PAGE_SIZE,
  })
  const [groups, result, categories, sourceName, pending] = await Promise.all([
    groupsPromise,
    !selected ? fetchProducts() : selected === 'unassigned' ? fetchProducts('unassigned')
      : groupsPromise.then(list => fetchProducts(list?.find(g => g.name === selected)?.ids ?? [])),
    listCatalogCategories(tenant),
    catalogSourceName(tenant),
    supabase.from('store_products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending'),
  ])

  return (
    <PricesScreen
      // 絞り込みや調整のあとは行の入力欄を作り直す
      key={`${q}:${categoryId}:${selected}:${adjustedOnly}:${pageNumber}`}
      canEdit={user.role === 'admin' || user.role === 'manager'}
      products={result.products}
      hasMore={result.hasMore}
      loadError={result.error ?? null}
      categories={categories}
      groups={groups}
      groupError={grouped && !groups ? '商品種別を取得できませんでした。再読み込みしてください。'
        : selected && selected !== 'unassigned' && !groups?.some(g => g.name === selected)
          ? 'この商品種別は現在使用できません。絞り込みを解除してください。' : null}
      sourceName={sourceName}
      pricing={pricingFromTenant(tenant)}
      filter={{ q, categoryId, sub: selected, adjustedOnly, page: pageNumber }}
      pendingRequests={pending.count ?? 0}
    />
  )
}
