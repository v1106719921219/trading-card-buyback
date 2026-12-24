import { getCurrentUser } from '@/actions/auth'
import { getTenant } from '@/lib/tenant'
import { createClient } from '@/lib/supabase/server'
import { catalogSourceName, listCatalogCategories, listCatalogSubcategories, searchCatalog } from '@/lib/pos-catalog'
import { pricingFromTenant } from '@/lib/pos-prices'
import { releaseCatalog } from '@/lib/pos-release-catalog'
import { priceGroups } from '@/lib/pos-price-groups'
import { PricesScreen } from '@/components/pos/prices-screen'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50

/**
 * 価格表（docs/pos/design.md 6.3 節）。
 * 通販の商品を読み、店舗の買取価格（通販 × 率、または商品ごとの調整）と売価の目安を並べる。
 * 調整できるのは admin / manager。staff は見るだけ。
 */
export default async function PosPricesPage({ searchParams }: { searchParams: Promise<{ q?: string; cat?: string; sub?: string; sort?: string; series?: string; adj?: string; page?: string }> }) {
  const sp = await searchParams
  const [tenant, user] = await Promise.all([getTenant(), getCurrentUser()])
  if (!tenant || !user) return null
  const q = (sp.q ?? '').normalize('NFKC').trim().slice(0, 50)
  const categoryId = /^[0-9a-f-]{36}$/i.test(sp.cat ?? '') ? (sp.cat as string) : ''
  const adjustedOnly = sp.adj === '1'
  const pageNumber = Math.min(Math.max(Number.parseInt(sp.page ?? '1', 10) || 1, 1), 2000)

  const supabase = await createClient()
  const grouped = tenant.slug === 'yamaguchi-cardshop'
  const selected = grouped && typeof sp.sub === 'string' ? sp.sub : ''
  const sort = !grouped || sp.sort === 'price' ? 'price'
    : sp.sort === 'name' || sp.sort === 'oldest' ? sp.sort : 'latest'
  const byRelease = sort === 'latest' || sort === 'oldest'
  const series = byRelease && typeof sp.series === 'string' ? sp.series.slice(0, 50) : ''
  const [subs, categories, sourceName, pending] = await Promise.all([
    grouped ? listCatalogSubcategories(tenant) : null,
    listCatalogCategories(tenant),
    catalogSourceName(tenant),
    supabase.from('store_products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', 'pending'),
  ])
  const groups = subs && priceGroups(subs, categoryId)
  const query = {
    q, categoryId: categoryId || null, adjustedOnly, limit: PAGE_SIZE, offset: (pageNumber - 1) * PAGE_SIZE,
    subcategoryIds: !selected ? undefined : selected === 'unassigned' ? 'unassigned' as const
      : groups?.find(g => g.name === selected)?.ids ?? [],
  }
  const result = byRelease
    ? await releaseCatalog(tenant, categories, priceGroups(subs ?? [], ''), { ...query, oldest: sort === 'oldest', series })
    : await searchCatalog(tenant, { ...query, byName: sort === 'name' })

  return (
    <PricesScreen
      // 絞り込みや調整のあとは行の入力欄を作り直す
      key={`${q}:${categoryId}:${selected}:${sort}:${series}:${adjustedOnly}:${pageNumber}`}
      canEdit={user.role === 'admin' || user.role === 'manager'}
      products={result.products}
      hasMore={result.hasMore}
      loadError={'error' in result ? result.error ?? null : null}
      release={'release' in result ? result.release : undefined}
      categories={categories}
      groups={groups}
      groupError={grouped && !groups ? '商品種別を取得できませんでした。再読み込みしてください。'
        : selected && selected !== 'unassigned' && !groups?.some(g => g.name === selected)
          ? 'この商品種別は現在使用できません。絞り込みを解除してください。' : null}
      sourceName={sourceName}
      pricing={pricingFromTenant(tenant)}
      filter={{ q, categoryId, sub: selected, sort, series, adjustedOnly, page: pageNumber }}
      pendingRequests={pending.count ?? 0}
    />
  )
}
