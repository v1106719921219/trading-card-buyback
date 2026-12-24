import { redirect } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { PayScreen } from '@/components/pos/pay-screen'
import { loadAgreement, loadBuybackOrder, loadIdentityCheck } from '../load'

export const dynamic = 'force-dynamic'

/** 現金支払い（docs/pos/design.md 4 章 #7） */
export default async function PosPayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { order, items } = await loadBuybackOrder(id)
  if (order.status === '申込') redirect(`/pos/buy/${id}/appraise`)
  if (order.status === '振込済' || order.status === '振込確認済') redirect(`/pos/buy/${id}/done`)
  if (order.status !== '検品完了') redirect(`/pos/buy/${id}`)
  const [identity, agreement, tenant] = await Promise.all([loadIdentityCheck(id), loadAgreement(id), getTenant()])
  if (tenant?.slug === 'yamaguchi-cardshop' && order.inspected_total_amount === 0 && items.length && items.every(i => i.unit_price === 0)) redirect(`/pos/buy/${id}/present`)
  if (!identity) redirect(`/pos/buy/${id}/identity`)
  if (!agreement) redirect(`/pos/buy/${id}/sign`)
  let transfer
  if (agreement.content_snapshot.payment_method === 'bank_transfer') {
    const { user } = await requirePosUser()
    if (!user || user.tenant_id !== tenant?.id || tenant.slug !== 'yamaguchi-cardshop') redirect('/pos')
    const result = await createAdminClient().from('store_transfer_accounts').select('agreement_id')
      .eq('tenant_id',tenant.id).eq('order_id',id).eq('agreement_id',agreement.id).maybeSingle()
    transfer = { agreement: agreement.id, registered: !!result.data, failed: !!result.error, manager: user.role !== 'staff', name: identity.name }
  }
  return (
    <PayScreen key={agreement.id} transfer={transfer}
      order={order}
      items={items}
      approvalThreshold={tenant?.high_value_approval_threshold ?? null}
      adminLineLinked={!!tenant?.line_admin_user_id}
    />
  )
}
