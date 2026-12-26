import { getTenant } from '@/lib/tenant'
import { pricingFromTenant } from '@/lib/pos-prices'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/actions/auth'
import { canSeePosFigures } from '@/lib/store-mode'
import { OripaBuilder } from '@/components/pos/oripa-builder'

export const dynamic = 'force-dynamic'

/** オリパを作る（条件を入れて、店頭の在庫から中身の候補を出す）。仕入れ値と粗利が出るので admin / manager だけ */
export default async function PosOripaNewPage() {
  const me = await getCurrentUser()
  if (!canSeePosFigures(me?.role)) redirect('/pos')
  return <OripaBuilder pricing={pricingFromTenant(await getTenant())} />
}
