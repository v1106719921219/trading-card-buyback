import { createClient } from '@/lib/supabase/server'
import { requireTenantId } from '@/lib/tenant'
import { StocktakeCountScreen, StocktakeStartScreen } from '@/components/pos/stocktake-screen'
import Link from 'next/link'
import { oripaRemaining, type SellOripa } from '@/lib/pos-oripa'
import type { Stocktake, StocktakeLine } from '@/types/database'

export const dynamic = 'force-dynamic'

const CHUNK = 1000
const MAX_LINES = 10000

/** 棚卸し（docs/pos/design.md 6.4 節）。進行中があれば実数の入力、なければ開始と履歴 */
export default async function PosStocktakePage() {
  const tenantId = await requireTenantId()
  const supabase = await createClient()
  const { data: open } = await supabase.from('stocktakes').select('*').eq('tenant_id', tenantId).eq('status', 'open').maybeSingle()

  // 販売中のオリパ（中身は店頭の在庫から外れているので、棚卸しではパックの数を数える）。移行が未適用なら空
  const { data: oripaRows } = await supabase.from('oripas').select('id, name, slots, unit_price, sold_slots').eq('tenant_id', tenantId).eq('status', 'on_sale').order('created_at').limit(50)
  const packs = <OripaPackNote oripas={(oripaRows ?? []) as SellOripa[]} />

  if (!open) {
    const { data: history } = await supabase.from('stocktakes').select('*').eq('tenant_id', tenantId).neq('status', 'open').order('started_at', { ascending: false }).limit(30)
    return (
      <>
        {packs}
        <StocktakeStartScreen history={(history ?? []) as Stocktake[]} />
      </>
    )
  }

  // 1 回の読み取りは 1,000 行までなので、位置の順に続きを読む
  const lines: StocktakeLine[] = []
  let truncated = false
  for (let after = 0; ; ) {
    const { data } = await supabase
      .from('stocktake_lines')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('stocktake_id', open.id)
      .gt('position', after)
      .order('position')
      .limit(CHUNK)
    const rows = (data ?? []) as StocktakeLine[]
    lines.push(...rows)
    if (rows.length < CHUNK) break
    if (lines.length >= MAX_LINES) {
      truncated = true
      break
    }
    after = rows[rows.length - 1].position
  }
  return (
    <>
      {packs}
      <StocktakeCountScreen key={open.id} stocktake={open as Stocktake} initialLines={lines} truncated={truncated} />
    </>
  )
}

/** 販売中のオリパの残り口数。パックの実数と合うかを目で確かめる（数えた結果は記録しない） */
function OripaPackNote({ oripas }: { oripas: SellOripa[] }) {
  if (oripas.length === 0) return null
  return (
    <div className="mx-4 mt-4 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950 print:hidden">
      <h2 className="font-bold">販売中のオリパ（パックの数を数える）</h2>
      <p className="mt-1 text-xs">オリパの中身は下の一覧には出ません。残っているパックの数が、下の残り口数と合うかを確かめてください。合わないときは <Link href="/pos/oripa" className="underline">オリパの画面</Link> と販売の履歴を確認します。</p>
      <ul className="mt-2 space-y-1">
        {oripas.map((o) => (
          <li key={o.id} className="flex justify-between gap-3">
            <span className="truncate">{o.name}</span>
            <span className="whitespace-nowrap font-bold tabular-nums">残り {oripaRemaining(o)} 口（{o.slots} 口中）</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
