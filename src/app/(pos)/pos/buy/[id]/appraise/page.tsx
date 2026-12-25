import { GradingReturns } from '../grading-returns'
import { redirect } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { getAppraisalMasters } from '@/actions/pos-buyback'
import { AppraiseScreen } from '@/components/pos/appraise-screen'
import { loadBuybackOrder } from '../load'

export const dynamic = 'force-dynamic'

/** 査定（docs/pos/design.md 4 章 #4） */
export default async function PosAppraisePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { order, items } = await loadBuybackOrder(id)
  // 支払済・取消の受付は査定画面を出さない
  if (order.status !== '申込' && order.status !== '検品完了') redirect(`/pos/buy/${id}`)
  const [masters, tenant] = await Promise.all([getAppraisalMasters(), getTenant()])
  return <>
    <GradingReturns orderId={order.id} />
    <AppraiseScreen key={order.id} perItem={tenant?.slug === 'yamaguchi-cardshop'} order={order} items={items} ranks={masters.ranks ?? []} bands={masters.bands ?? []} />
  </>
}
