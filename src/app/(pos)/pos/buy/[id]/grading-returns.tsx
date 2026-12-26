import { Suspense } from 'react'
import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'

// 返却分は買取明細に含めず、スタッフ画面だけで引き渡す商品を確認できるようにする。
export function GradingReturns({ orderId }: { orderId: string }) {
  return <Suspense fallback={null}><ReturnList orderId={orderId} /></Suspense>
}

async function ReturnList({ orderId }: { orderId: string }) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) return null
  const { data, error } = await createAdminClient().from('security_audit_events')
    .select('details').eq('tenant_id', tenant.id).eq('record_id', orderId)
    .in('action', ['store_grading_return', 'store_partial_cancel']).order('created_at')
  if (error) return <p role="alert" className="p-2 text-sm text-destructive">返却記録を取得できません。お渡し前に現物をご確認ください。</p>
  if (!data?.length) return null
  const counts = new Map<string, number>()
  for (const { details } of data) {
    const { product_name, rank, returned } = details
    const name = rank ? product_name + '（' + rank + '）' : product_name
    counts.set(name, (counts.get(name) ?? 0) + returned)
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0)
  return (
    <details className="mx-4 mt-2 rounded-xl border border-red-200 bg-red-50 px-4 text-sm text-red-900">
      <summary className="cursor-pointer py-3 font-bold">返却履歴　累計 {total}点（買取合計に含みません）</summary>
      <ul className="max-h-40 space-y-1 overflow-y-auto pb-3">
        {[...counts].map(([name, n]) => <li key={name} className="flex justify-between gap-3">
          <span className="break-words">{name}</span><b className="shrink-0">{n}点</b>
        </li>)}
      </ul>
    </details>
  )
}
