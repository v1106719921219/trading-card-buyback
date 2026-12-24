'use server'

import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { listCatalogCategories, listCatalogSubcategories, searchCatalog } from '@/lib/pos-catalog'
import { priceGroups } from '@/lib/pos-price-groups'
import { releaseCatalog } from '@/lib/pos-release-catalog'
import { maxProducts, type PostProduct } from '@/lib/pos-x-post'

const input = z.object({
  game: z.uuid(), type: z.string().min(1).max(100),
  q: z.string().max(50).default(''), page: z.number().int().min(1).max(2000).default(1),
  ids: z.array(z.uuid()).min(1).max(maxProducts).optional(),
})

export async function postProducts(params: z.input<typeof input>): Promise<
  { error: string } | { items: PostProduct[]; more: boolean; total: number; date: string; game: string; type: string }
> {
  const { user, tenant } = await requirePosUser()
  if (!user || user.tenant_id !== tenant.id || tenant.slug !== 'yamaguchi-cardshop') return { error: '店舗にログインし直してください' }
  const valid = input.safeParse(params)
  if (!valid.success) return { error: '商品と絞り込み条件をご確認ください' }
  const { game, type, q, page, ids } = valid.data
  const [games, subs] = await Promise.all([listCatalogCategories(tenant), listCatalogSubcategories(tenant)])
  const category = games.find(g => g.id === game)
  const group = subs && priceGroups(subs, game).find(g => g.name === type)
  if (!category || !group || !subs) return { error: 'ゲームと商品種別を選び直してください' }
  const scope = { categoryId: game, subcategoryIds: group.ids }
  // At export, read the current store prices and enforce the same category for every selected ID.
  const result = ids
    ? await searchCatalog(tenant, { ...scope, productIds: ids, limit: ids.length, requireOverrides: true })
    : await releaseCatalog(tenant, games, priceGroups(subs, ''), { ...scope, q, limit: 50, offset: (page - 1) * 50, series: '', oldest: false })
  if ('error' in result && result.error) return { error: result.error }
  const rows = new Map(result.products.map(p => [p.id, p]))
  if (ids && (rows.size !== ids.length || ids.some(id => !rows.get(id)?.price))) {
    return { error: '価格が未設定、または取扱い・分類が変わった商品があります。商品を選び直してください。' }
  }
  const items = (ids ? ids.map(id => rows.get(id)!) : result.products)
    .map(({ id, name, model_number, set_number, image_url, price, hidden_online }): PostProduct =>
      ({ id, name, model_number, set_number, image_url, price, hidden_online }))
  return { items, more: result.hasMore, total: 'release' in result && result.release ? result.release.total : items.length,
    date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }), game: category.name, type: group.name }
}
