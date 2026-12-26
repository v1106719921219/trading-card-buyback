import { notFound } from 'next/navigation'
import Link from 'next/link'
import { requirePosUser } from '@/lib/pos-auth'
import { catalogTenantId, listCatalogCategories, listCatalogSubcategories } from '@/lib/pos-catalog'
import { priceGroups } from '@/lib/pos-price-groups'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllUuidRows } from '@/lib/fetch-all-rows'
import { isBulkSingle } from '@/lib/single-product-groups'
import { showcaseCard, sortShowcase } from '@/lib/pos-showcase'
import { ShowcaseScreen } from '@/components/pos/showcase-screen'

export const dynamic = 'force-dynamic'

export default async function ShowcasePage({ searchParams }: { searchParams: Promise<{ cat?: string; sub?: string }> }) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id) notFound()
  const [categories, subs, params] = await Promise.all([listCatalogCategories(tenant), listCatalogSubcategories(tenant), searchParams])
  const games = categories.map(c => ({ ...c, types: priceGroups(subs ?? [], c.id).map(g => g.name) }))
    .filter(g => g.types.length)
  const game = games.find(g => g.id === params.cat) ?? games.find(g => /ポケモン|ポケカ/.test(g.name)) ?? games[0]
  const groups = game && priceGroups(subs ?? [], game.id)
  const group = groups?.find(g => g.name === params.sub) ?? groups?.find(g => g.name === 'シングルカード') ?? groups?.[0]
  const failure = <div role="alert" className="p-6">商品を取得できませんでした。再読み込みしてください。<Link href="/pos/prices" className="underline">価格表へ戻る</Link></div>
  if (!game || !group) return failure

  // 分類と店舗は必ずサーバー側で確定し、札に不要な価格・仕入情報は読み込まない。
  const db = createAdminClient()
  const { data, error } = await fetchAllUuidRows<Parameters<typeof showcaseCard>[0]>((after, size, lower, upper) => {
    let req = db.from('products').select('id, name, model_number, set_number, image_url, show_in_price_list, auto_closed_at')
      .eq('tenant_id', catalogTenantId(tenant)).eq('is_active', true)
      .eq('category_id', game.id).in('subcategory_id', group.ids)
    req = after ? req.gt('id', after) : req.gte('id', lower)
    if (upper) req = req.lt('id', upper)
    return req.order('id').limit(size)
  }, { size: 1000 })
  if (error || !data) return failure
  const pokemon = /ポケモン|ポケカ/.test(game.name)
  const cards = sortShowcase(data.filter(row => !isBulkSingle(row)).map(row => showcaseCard(row, pokemon)), pokemon)
  return <ShowcaseScreen key={game.id + ':' + group.name} games={games} game={game} type={group.name} pokemon={pokemon} cards={cards} />
}
