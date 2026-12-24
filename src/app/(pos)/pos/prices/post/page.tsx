import { notFound } from 'next/navigation'
import { requirePosUser } from '@/lib/pos-auth'
import { listCatalogCategories, listCatalogSubcategories } from '@/lib/pos-catalog'
import { priceGroups } from '@/lib/pos-price-groups'
import { XPostScreen } from '@/components/pos/x-post-screen'

export const dynamic = 'force-dynamic'

export default async function PostPage({ searchParams }: { searchParams: Promise<{ cat?: string; sub?: string }> }) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) notFound()
  const [categories, subs, params] = await Promise.all([listCatalogCategories(tenant), listCatalogSubcategories(tenant), searchParams])
  const games = categories.map(c => ({ ...c, types: priceGroups(subs ?? [], c.id).map(g => g.name) }))
    .filter(g => g.types.length)
  if (!games.length) return <p className="p-6">価格表の分類を読み込めませんでした。再読み込みしてください。</p>
  const initial = games.find(g => g.id === params.cat) ?? games.find(g => g.name.includes('ポケモン')) ?? games[0]
  return <XPostScreen games={games} initialGame={initial.id} initialType={initial.types.find(t => t === params.sub) ?? initial.types[0]} />
}
