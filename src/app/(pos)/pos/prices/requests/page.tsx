import { getCurrentUser } from '@/actions/auth'
import { createClient } from '@/lib/supabase/server'
import { getTenant } from '@/lib/tenant'
import { isStoreProductStatus, type StoreProductStatus } from '@/lib/pos-product-requests'
import { ProductRequestsScreen, type StoreProductRow } from '@/components/pos/product-requests-screen'

export const dynamic = 'force-dynamic'

/**
 * 追加申請・店舗で追加した商品（docs/pos/design.md 6.8 節）。
 * 現場が査定中に仮作成した商品を、管理者（admin / manager）が名前・型番を確かめて承認／却下する。staff は見るだけ。
 */
export default async function PosProductRequestsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams
  const [tenant, user] = await Promise.all([getTenant(), getCurrentUser()])
  if (!tenant || !user) return null
  const status: StoreProductStatus = isStoreProductStatus(sp.status) ? sp.status : 'pending'
  const supabase = await createClient()
  const count = (s: StoreProductStatus) => supabase.from('store_products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenant.id).eq('status', s)
  const [rows, pending, approved, rejected] = await Promise.all([
    supabase
      .from('store_products')
      .select('*, order:orders(id, order_number, status)')
      .eq('tenant_id', tenant.id)
      .eq('status', status)
      .order(status === 'pending' ? 'requested_at' : 'reviewed_at', { ascending: status === 'pending' })
      .limit(200),
    count('pending'),
    count('approved'),
    count('rejected'),
  ])
  return (
    <ProductRequestsScreen
      key={status}
      canEdit={user.role === 'admin' || user.role === 'manager'}
      status={status}
      rows={(rows.data ?? []) as StoreProductRow[]}
      loadError={rows.error ? '申請の一覧を読めませんでした' : null}
      counts={{ pending: pending.count ?? 0, approved: approved.count ?? 0, rejected: rejected.count ?? 0 }}
    />
  )
}
