import { redirect } from 'next/navigation'
import { requirePosUser } from '@/lib/pos-auth'
import { todayJst } from '@/lib/pos-buyback'
import { transferList } from '@/lib/pos-transfer-list'
import { TransferScreen } from '@/components/pos/transfer-screen'

export const dynamic = 'force-dynamic'

export default async function TransfersPage({ searchParams }: { searchParams: Promise<{ month?: string; tab?: string }> }) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) redirect('/pos')
  const params = await searchParams
  const current = todayJst().slice(0, 7)
  const month = typeof params.month === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(params.month) && params.month <= current
    ? params.month : current
  const data = await transferList(tenant.id, tenant.high_value_approval_threshold ?? null, month)
  return <TransferScreen data={data} month={month} current={current} paid={params.tab === 'paid'} manager={user.role !== 'staff'} />
}
