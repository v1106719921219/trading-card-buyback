import { notFound } from 'next/navigation'
import { requirePosUser } from '@/lib/pos-auth'
import { readPlayBoard } from '@/actions/pos-play'
import { PlayScreen } from '@/components/pos/play-screen'
import { PlayAdsEditor } from '@/components/pos/play-ads-editor'
import { readAds } from '@/lib/pos-play-ads-server'

export const dynamic = 'force-dynamic'

export default async function PlayPage() {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id) notFound()
  const edit = user.role === 'admin' || user.role === 'manager'
  const [result, initial] = await Promise.all([readPlayBoard(), edit ? readAds(tenant.id) : null])
  return <>
    <PlayScreen initial={result.board ?? null} />
    {initial && <PlayAdsEditor initial={initial} />}
    {edit && !initial && <p className="p-4">広告を取得できません。画面を再読み込みしてください。</p>}
  </>
}
