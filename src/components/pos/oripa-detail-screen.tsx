'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { closeOripa, markOripaDraw } from '@/actions/pos-oripa'
import { formatDateTimeJst, formatYen } from '@/lib/pos-buyback'
import { ORIPA_STATUS_LABELS, isPrizeTier, oripaRate, oripaRemaining, oripaRemainingEstimate, validateOripaReturns, type OripaItemRow, type OripaRow } from '@/lib/pos-oripa'

export interface OripaDrawLog {
  id: string
  oripa_item_id: string
  quantity: number
  method: string
  created_by_name: string | null
  created_at: string
}

/**
 * オリパの詳細。中身（等級ごと）と売れた口数を見て、終了の操作をする。
 * 終了のときは、売れ残った口を開けて、入っていた商品を「在庫へ戻す」に入れる。残りは販売済みになる。
 * 当たりが出た記録（販売画面でスタッフが付ける）はここで見られ、付け間違いを直せる。
 */
export function OripaDetailScreen({ oripa, items, draws = [] }: { oripa: OripaRow; items: OripaItemRow[]; draws?: OripaDrawLog[] }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [closing, setClosing] = useState(false)
  const [returns, setReturns] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')

  const total = oripa.slots * oripa.unit_price
  const remaining = oripaRemaining(oripa)
  const onSale = oripa.status === 'on_sale'
  const returnSum = items.reduce((s, i) => s + (Number(returns[i.id]) || 0), 0)
  const estimate = oripaRemainingEstimate(oripa, items)
  // 終了後: 在庫へ戻さなかった分が、実際に売れた中身
  const soldCost = items.reduce((s, i) => s + i.unit_cost * (i.quantity - i.returned_quantity), 0)
  const nameOf = new Map(items.map((i) => [i.id, i]))

  function mark(itemId: string, delta: 1 | -1) {
    startTransition(async () => {
      const res = await markOripaDraw({ itemId, delta })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(delta === 1 ? `「${res.name}」を出た当たりとして記録しました` : `「${res.name}」の記録を 1 点取り消しました`)
      router.refresh()
    })
  }

  function fillAll() {
    setReturns(Object.fromEntries(items.map((i) => [i.id, String(i.quantity - i.drawn_quantity)])))
  }

  function submitClose() {
    const parsed = Object.fromEntries(items.map((i) => [i.id, returns[i.id]?.trim() ? Number(returns[i.id]) : 0]))
    const check = validateOripaReturns(oripa, items, parsed)
    if (!check.ok) return toast.error(check.error)
    const message =
      remaining === 0
        ? `「${oripa.name}」を終了しますか？\n\n完売しています。中身はすべて販売済みになります。`
        : `「${oripa.name}」を終了しますか？\n\n売れ残り ${remaining} 口ぶんの ${remaining} 点を店頭の在庫へ戻し、残りは販売済みにします。この操作は取り消せません。`
    if (!confirm(message)) return
    startTransition(async () => {
      const res = await closeOripa({ oripaId: oripa.id, returns: check.lines, note })
      if (res.error) {
        toast.error(res.error)
        return
      }
      const adj = res.costAdjustment ?? 0
      toast.success(adj === 0 ? 'オリパを終了しました' : `オリパを終了しました。仕入れ値の差 ${formatYen(Math.abs(adj))} を今日の粗利に${adj > 0 ? 'マイナス' : 'プラス'}で反映しました`)
      setClosing(false)
      router.refresh()
    })
  }

  return (
    <div className="flex flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-bold">
          オリパ {oripa.name}
          <span className={`ml-2 rounded-full px-2 py-0.5 align-middle text-xs font-normal ${onSale ? 'bg-emerald-100 text-emerald-800' : 'bg-muted text-muted-foreground'}`}>{ORIPA_STATUS_LABELS[oripa.status]}</span>
        </h1>
        <Link href="/pos/oripa" className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
          一覧へ戻る
        </Link>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="売れた口数" value={`${oripa.sold_slots} / ${oripa.slots} 口`} sub={onSale ? `残り ${remaining} 口` : undefined} />
        <Stat label="1 口の値段 / 総額" value={formatYen(oripa.unit_price)} sub={`総額 ${formatYen(total)}`} />
        <Stat label="中身の合計（確定時の店頭売価）" value={formatYen(oripa.content_value)} sub={`還元率 ${oripaRate(oripa.content_value, total)}%${oripa.target_rate !== null ? `（目標 ${Number(oripa.target_rate)}%）` : ''}`} />
        <Stat label="仕入れ値の合計" value={formatYen(oripa.content_cost)} sub={`完売時の粗利 ${formatYen(total - oripa.content_cost)}`} />
        {onSale ? (
          <Stat
            label="売れ残りの仕入原価（見積もり）"
            value={formatYen(estimate.cost)}
            sub={`残り ${estimate.slots} 口 ・ 出た記録 ${estimate.drawnCount} 点。記録のない分は平均で計算`}
          />
        ) : null}
      </section>

      <section className="rounded-2xl border bg-card p-4 text-sm">
        <div className="text-muted-foreground">
          確定 {formatDateTimeJst(oripa.created_at)}
          {oripa.created_by_name ? `（${oripa.created_by_name}）` : ''}
          {oripa.closed_at ? ` ・ 終了 ${formatDateTimeJst(oripa.closed_at)}${oripa.closed_by_name ? `（${oripa.closed_by_name}）` : ''}` : ''}
        </div>
        {oripa.note ? <p className="mt-2 whitespace-pre-wrap">補足: {oripa.note}</p> : null}
        {oripa.close_note ? <p className="mt-2 whitespace-pre-wrap">終了のメモ: {oripa.close_note}</p> : null}
        {!onSale ? (
          <dl className="mt-3 grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t pt-3">
            <dt className="text-muted-foreground">実際に売れた中身の仕入れ値</dt>
            <dd className="text-right tabular-nums">{formatYen(soldCost)}</dd>
            <dt className="text-muted-foreground">販売のたびに計上した仕入れ値（平均）</dt>
            <dd className="text-right tabular-nums">{formatYen(soldCost - oripa.cost_adjustment)}</dd>
            <dt className="font-bold">終了した日の粗利への調整</dt>
            <dd className="text-right font-bold tabular-nums">
              {oripa.cost_adjustment === 0 ? '調整なし' : oripa.cost_adjustment > 0 ? `−${formatYen(oripa.cost_adjustment)}` : `+${formatYen(-oripa.cost_adjustment)}`}
            </dd>
          </dl>
        ) : null}
      </section>

      <section className="rounded-2xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto font-bold">中身</h2>
          {onSale && !closing ? (
            <Button type="button" variant="outline" onClick={() => setClosing(true)}>
              このオリパを終了する
            </Button>
          ) : null}
        </div>

        {closing ? (
          <div className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            {remaining === 0 ? (
              <p>完売しています。このまま終了すると、中身はすべて販売済みになります。</p>
            ) : (
              <p>
                売れ残りは <b>{remaining} 口</b>です。残った口を開けて、入っていた商品の点数を下の「在庫へ戻す」に入れてください（合計 {remaining} 点）。いまの合計: <b>{returnSum} 点</b>
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {oripa.sold_slots === 0 ? (
                <Button type="button" size="sm" variant="outline" onClick={fillAll}>
                  全部を戻す（取りやめ）
                </Button>
              ) : null}
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="終了のメモ（任意）" className="h-9 min-w-[200px] flex-1 bg-white text-foreground" />
              <Button type="button" size="sm" onClick={submitClose} disabled={pending}>
                終了を確定する
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setClosing(false)} disabled={pending}>
                やめる
              </Button>
            </div>
          </div>
        ) : null}

        {oripa.tiers.map((t, tierIndex) => {
          const tierItems = items.filter((i) => i.tier_index === tierIndex)
          const prize = isPrizeTier(tierIndex, oripa.tiers.length)
          const tierDrawn = tierItems.reduce((s, i) => s + i.drawn_quantity, 0)
          return (
            <div key={`${tierIndex}-${t.name}`} className="mt-4">
              <div className="flex items-baseline gap-3 border-b pb-1">
                <h3 className="font-bold">{t.name}</h3>
                <span className="text-sm text-muted-foreground">
                  {t.count} 本{prize || tierDrawn > 0 ? ` ・ 出た ${tierDrawn} 本${onSale ? ` ・ 残り ${t.count - tierDrawn} 本` : ''}` : ''}
                </span>
                <span className="ml-auto text-sm tabular-nums text-muted-foreground">合計 {formatYen(tierItems.reduce((s, i) => s + i.unit_value * i.quantity, 0))}</span>
              </div>
              <ul className="divide-y">
                {tierItems.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{i.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {i.price_band_id ? '価格帯' : '個別の在庫'} ・ 仕入 {formatYen(i.unit_cost)}
                        {i.drawn_quantity > 0 ? ` ・ 出た ${i.drawn_quantity} 点` : ''}
                        {oripa.status === 'closed' ? ` ・ 在庫へ戻した ${i.returned_quantity} 点` : ''}
                      </div>
                    </div>
                    <span className="whitespace-nowrap tabular-nums">
                      {formatYen(i.unit_value)} × {i.quantity}
                    </span>
                    {onSale && !closing && (prize || i.drawn_quantity > 0) ? (
                      <span className="flex items-center gap-1">
                        {i.drawn_quantity > 0 ? (
                          <Button type="button" size="sm" variant="ghost" onClick={() => mark(i.id, -1)} disabled={pending}>
                            記録を取消
                          </Button>
                        ) : null}
                        <Button type="button" size="sm" variant="outline" onClick={() => mark(i.id, 1)} disabled={pending || i.drawn_quantity >= i.quantity}>
                          {i.drawn_quantity >= i.quantity ? '出た（記録済み）' : '出た'}
                        </Button>
                      </span>
                    ) : null}
                    {closing && remaining > 0 && i.quantity - i.drawn_quantity > 0 ? (
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        在庫へ戻す
                        <Input
                          value={returns[i.id] ?? ''}
                          onChange={(e) => setReturns((r) => ({ ...r, [i.id]: e.target.value.replace(/[^\d]/g, '') }))}
                          inputMode="numeric"
                          placeholder="0"
                          className="h-9 w-16 text-center tabular-nums text-foreground"
                        />
                        / {i.quantity - i.drawn_quantity}
                      </label>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </section>

      {draws.length > 0 ? (
        <section className="rounded-2xl border bg-card p-4">
          <h2 className="font-bold">当たりの記録の履歴</h2>
          <ul className="mt-2 divide-y text-sm">
            {draws.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="text-muted-foreground">{formatDateTimeJst(d.created_at)}</span>
                <span className="min-w-0 flex-1 truncate">
                  {nameOf.get(d.oripa_item_id)?.tier_name ?? ''} {nameOf.get(d.oripa_item_id)?.name ?? '（不明）'}
                  {d.quantity < 0 ? '（取消）' : ''}
                </span>
                <span className="text-xs text-muted-foreground">
                  {d.method === 'scan' ? 'ラベルを読んだ' : '画面で押した'}
                  {d.created_by_name ? ` ・ ${d.created_by_name}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-bold tabular-nums">{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  )
}
