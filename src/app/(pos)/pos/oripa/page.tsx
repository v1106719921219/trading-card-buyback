import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/actions/auth'
import { canSeePosFigures } from '@/lib/store-mode'
import { createClient } from '@/lib/supabase/server'
import { requireTenantId } from '@/lib/tenant'
import { formatDateTimeJst, formatYen } from '@/lib/pos-buyback'
import { ORIPA_STATUS_LABELS, oripaRate, oripaRemaining, type OripaRow } from '@/lib/pos-oripa'

export const dynamic = 'force-dynamic'

/**
 * オリパの一覧。販売中を上に、終了したものを下に出す。
 * 作る・終了するのは admin / manager（仕入れ値と粗利が出るため）。スタッフは販売画面のボタンから売る。
 */
export default async function PosOripaPage() {
  const me = await getCurrentUser()
  if (!canSeePosFigures(me?.role)) redirect('/pos')
  const tenantId = await requireTenantId()
  const supabase = await createClient()
  const { data } = await supabase.from('oripas').select('*').eq('tenant_id', tenantId).order('status', { ascending: false }).order('created_at', { ascending: false }).limit(200)
  const oripas = (data ?? []) as OripaRow[]

  return (
    <div className="flex flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-bold">オリパ</h1>
        <Link href="/pos/oripa/new" className="rounded-md bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:opacity-90">
          オリパを作る
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">
        口数・1 口の値段・還元率・等級を入れると、店頭の在庫から中身の候補を出します。確定したオリパは販売画面にボタンが出て、1 口ずつ会計できます。
      </p>

      {oripas.length === 0 ? (
        <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">まだオリパがありません。「オリパを作る」から始めてください。</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-normal">名前</th>
                <th className="px-4 py-2 font-normal">状態</th>
                <th className="px-4 py-2 text-right font-normal">売れた口数</th>
                <th className="px-4 py-2 text-right font-normal">1 口</th>
                <th className="px-4 py-2 text-right font-normal">総額</th>
                <th className="px-4 py-2 text-right font-normal">還元率</th>
                <th className="px-4 py-2 font-normal">確定した日時</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {oripas.map((o) => {
                const total = o.slots * o.unit_price
                return (
                  <tr key={o.id} className="hover:bg-muted/40">
                    <td className="px-4 py-3">
                      <Link href={`/pos/oripa/${o.id}`} className="font-medium underline underline-offset-4">
                        {o.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${o.status === 'on_sale' ? 'bg-emerald-100 text-emerald-800' : 'bg-muted text-muted-foreground'}`}>
                        {o.status === 'on_sale' && oripaRemaining(o) === 0 ? '完売' : ORIPA_STATUS_LABELS[o.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {o.sold_slots} / {o.slots}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatYen(o.unit_price)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatYen(total)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{oripaRate(o.content_value, total)}%</td>
                    <td className="px-4 py-3 text-muted-foreground">{formatDateTimeJst(o.created_at)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
