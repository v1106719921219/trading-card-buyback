import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllUuidRows } from '@/lib/fetch-all-rows'
import { ADJUSTED_LIST_LIMIT, catalogTenantId, searchCatalog, type CatalogQuery } from '@/lib/pos-catalog'
import { releaseIndex, releasePage, type ReleaseKey } from '@/lib/pos-release-order'

type Tenant = Parameters<typeof searchCatalog>[0]
type Categories = Parameters<typeof releaseIndex>[1]
type Groups = Parameters<typeof releaseIndex>[2]
type Index = ReturnType<typeof releaseIndex>

// 山口店専用。取り込み元・分類別に並び替え用の項目だけを短時間共有。金額は毎回50件ずつ読む。
let cache: { key: string; until: number; value: Promise<Index> } | undefined
async function indexFor(source: string, categories: Categories, groups: Groups) {
  const key = JSON.stringify([source, categories, groups])
  if (cache?.key === key && cache.until > Date.now()) return cache.value
  const admin = createAdminClient()
  const value = fetchAllUuidRows<ReleaseKey>((after, size, lower, upper) => {
    let req = admin.from('products').select('id, category_id, subcategory_id, name, model_number, set_number')
      .eq('tenant_id', source).eq('is_active', true)
    req = after ? req.gt('id', after) : req.gte('id', lower)
    if (upper) req = req.lt('id', upper)
    return req.order('id').limit(size)
  }, { size: 1000 }).then(({ data, error }) => {
    if (error || !data) throw Error('価格表の一覧を読み込めませんでした')
    return releaseIndex(data, categories, groups)
  })
  cache = { key, until: Date.now() + 120_000, value }
  try { return await value } catch (err) {
    if (cache?.value === value) cache = undefined
    throw err
  }
}

export async function releaseCatalog(tenant: Tenant, categories: Categories, groups: Groups, query: CatalogQuery & {
  oldest: boolean; series: string; limit: number; offset: number
}) {
  try {
    let adjustedIds: Set<string> | undefined
    if (query.adjustedOnly) {
      const { data, error } = await createAdminClient().from('store_product_prices')
        .select('product_id').eq('tenant_id', tenant.id).order('updated_at', { ascending: false }).limit(ADJUSTED_LIST_LIMIT)
      if (error || !data) throw Error('調整済みの一覧を読み込めませんでした')
      adjustedIds = new Set(data.map(r => r.product_id))
    }
    const index = await indexFor(catalogTenantId(tenant), categories, groups)
    const { ids, ...release } = releasePage(index, { ...query, adjustedIds })
    const current = await searchCatalog(tenant, {
      productIds: ids, categoryId: query.categoryId, subcategoryIds: query.subcategoryIds, limit: query.limit,
    })
    if (current.error) return current
    if (current.products.length !== ids.length) {
      cache = undefined
      throw Error('商品構成が変更されました')
    }
    const byId = new Map(current.products.map(p => [p.id, p]))
    return { products: ids.map(id => byId.get(id)!), hasMore: query.offset + ids.length < release.total, release }
  } catch {
    return { products: [], hasMore: false, error: '発売日順の一覧を取得できませんでした。再読み込みするか、並び順を変更してください。' }
  }
}
