'use client'

import { useState } from 'react'
import { linePurchases, type LinePurchase } from '@/actions/pos-line-checkin'
import { formatDateTimeJst, formatYen, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'

export function LinePurchases() {
  const [list, setList] = useState<LinePurchase[] | null>(null)
  const [more, setMore] = useState(false)
  const [offset, setOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load(start: number) {
    setBusy(true)
    setError('')
    try {
      const token = window.liff?.getIDToken()
      if (!token) return setError('LINEから開き直してください')
      const result = await linePurchases(token, start)
      if (result.error || !result.purchases) return setError(result.error || '履歴を取得できませんでした')
      setList(start ? [...(list ?? []), ...result.purchases] : result.purchases)
      setOffset(start + 5)
      setMore(!!result.more)
    } catch {
      setError('通信状況を確認して、もう一度お試しください')
    } finally { setBusy(false) }
  }
  return (
    <section className="w-full space-y-3 text-sm">
      <button type="button" disabled={busy}
        className="min-h-11 w-full rounded-xl border border-primary px-4 font-semibold text-primary"
        onClick={() => { if (list) { setList(null); setError('') } else void load(0) }}>
        {busy ? '履歴を取得中…' : list ? '買取履歴を閉じる' : '買取履歴・明細を見る'}
      </button>
      {list && <>
        <p className="text-xs text-muted-foreground">このLINEで受け付けた、お支払い済みの店頭買取</p>
        {!list.length && <p>まだ買取履歴はありません。</p>}
        {list.map(row => {
          const { count, total } = sumAppraisal(row.items)
          return <details key={row.number} className="rounded-xl border bg-card p-3 text-left">
            <summary className="cursor-pointer">
              {formatDateTimeJst(row.paidAt)}　受付 {intakeNumberFromOrderNumber(row.number)}
              <span className="mt-1 block text-right font-bold">明細 {count}点　{formatYen(row.amount)}</span>
            </summary>
            <p className="mt-3 text-xs text-muted-foreground">取引番号 {row.number}</p>
            {row.items.map((item, index) => <div key={index} className="mt-2 break-words border-t pt-2">
              {item.product_name} {item.condition_rank}
              <div className="flex flex-wrap justify-between tabular-nums">
                <span>{item.quantity}点 × {formatYen(item.unit_price)}</span>
                <strong>{formatYen(item.quantity * item.unit_price)}</strong>
              </div>
            </div>)}
            {total !== row.amount && <p className="mt-2 text-right">調整額 {formatYen(row.amount - total)}</p>}
            <p className="mt-2 border-t pt-2 text-right font-bold">お支払い合計　{formatYen(row.amount)}</p>
          </details>
        })}
        {more && <button type="button" className="min-h-11 w-full rounded-xl border" disabled={busy} onClick={() => void load(offset)}>以前の買取を見る</button>}
      </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}
