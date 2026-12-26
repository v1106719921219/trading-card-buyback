import { notFound } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { publishedAds } from '@/lib/pos-play-ads-server'
import { PlayDisplay } from './screen'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'トレカLOBBY｜プレイ席', robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'プレイ席' } }

export default async function DisplayPage() {
  const tenant = await getTenant()
  if (tenant?.slug !== 'yamaguchi-cardshop' || tenant.mode !== 'store') notFound()
  const publicData = await publishedAds(tenant.id)
  return <PlayDisplay {...publicData} />
}
