'use client'

import { lineTransferReceipt } from '@/actions/pos-checkout'
import { pendingTransfers, submitTransferAccount, type PendingTransfer } from '@/actions/pos-transfer'
import { useEffect, useState } from 'react'
import { linePurchases, type LinePurchase } from '@/actions/pos-line-checkin'
import { formatDateTimeJst, formatYen, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'

export function LinePurchases() {
  const [pending, setPending] = useState<PendingTransfer[]>([])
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
      if (!start) {
        const status = await pendingTransfers(token)
        setPending(status.rows ?? [])
        if (status.error) setError(status.error)
      }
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
        {busy ? '履歴を取得中…' : list ? '閉じる' : '振込先の入力・買取履歴・明細発行'}
      </button>
      {list && <>
        <button type="button" className="min-h-11 w-full rounded-xl border" disabled={busy} onClick={() => void load(0)}>振込状況・履歴を更新</button>
        {pending.map(row => <AccountForm key={row.number} row={row} reload={() => load(0)} />)}
        <p className="text-xs text-muted-foreground">このLINEで受け付けた、お支払い済みの店頭買取</p>
        {!list.length && <p>まだ買取履歴はありません。</p>}
        {list.map(row => {
          const { count, total } = sumAppraisal(row.items)
          return <details key={row.number} className="rounded-xl border bg-card p-3 text-left">
            <summary className="cursor-pointer">
              {row.transfer ? '振込完了 ' + formatDateTimeJst(row.paidAt).slice(0,10) : formatDateTimeJst(row.paidAt)}　受付 {intakeNumberFromOrderNumber(row.number)}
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
            {row.transfer && <ReceiptLink number={row.number} />}
          </details>
        })}
        {more && <button type="button" className="min-h-11 w-full rounded-xl border" disabled={busy} onClick={() => void load(offset)}>以前の買取を見る</button>}
      </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  )
}

function AccountForm({ row, reload }: { row: PendingTransfer; reload: () => Promise<void> }) {
  const [input, setInput] = useState({ bank: '', branch: '', kind: '普通', account_no: '', holder: '' })
  const [review, setReview] = useState(false)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const fields = [
    ['bank', '金融機関名'], ['branch', '支店名'], ['kind', '預金種別'],
    ['account_no', '口座番号（7桁）'], ['holder', '口座名義（カナ）'],
  ] as const
  return <section className="space-y-3 rounded-xl border border-primary bg-card p-4 text-left">
    <h3 className="font-bold">受付 {intakeNumberFromOrderNumber(row.number)}　{formatYen(row.amount)}</h3>
    <p className="text-xs">{row.number}</p>
    {row.registered || sent ? <p>口座登録済み・振込待ちです。振込完了後、下の買取履歴から明細書を発行できます。</p> :
      <form className="space-y-3" autoComplete="off" onSubmit={async event => {
        event.preventDefault()
        if (!review) { setReview(true); return }
        if (sending) return
        setError('')
        setSending(true)
        try {
          const result = await submitTransferAccount(window.liff?.getIDToken() ?? '', row.number, row.amount, { ...input, confirmed: true })
          if (result.error) { setError(result.error); setReview(false); return }
          setSent(true)
          setInput({ bank: '', branch: '', kind: '普通', account_no: '', holder: '' })
          await reload()
        } catch { setError('通信状況を確認し、振込状況を更新してください') }
        finally { setSending(false) }
      }}>
        <p>{review ? '登録後に変更はできません。振込先をご確認ください。' : '買取代金の振込先として、ご本人名義の口座を入力してください。'}</p>
        {fields.map(([key, title]) => <label key={key} className="block">
          {title}
          {review ? <strong className="block break-all">{input[key]}</strong> :
            key === 'kind' ? <select className="block h-11 w-full rounded-lg border px-2 text-base" value={input.kind}
              onChange={e => setInput({...input, kind: e.target.value})}><option>普通</option><option>当座</option></select> :
              <input className="block h-11 w-full rounded-lg border px-2 text-base" required value={input[key]}
                maxLength={key === 'account_no' ? 7 : key === 'holder' ? 80 : 60}
                pattern={key === 'account_no' ? '[0-9０-９]{7}' : undefined}
                inputMode={key === 'account_no' ? 'numeric' : 'text'}
                onChange={e => setInput({...input, [key]:e.target.value})}/>}
        </label>)}
        {review && <button type="button" className="min-h-11 w-full rounded-xl border" disabled={sending} onClick={() => setReview(false)}>修正する</button>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <button type="submit" disabled={sending} className="min-h-12 w-full rounded-xl bg-primary font-bold text-primary-foreground">
          {sending ? '登録中…' : review ? '本人名義の口座として登録する' : '入力内容を確認する'}
        </button>
      </form>}
  </section>
}

function ReceiptLink({ number }: { number: string }) {
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return <div className="mt-3 text-center">
    {url ? <div className="flex justify-around">
      {file && <button type="button" className="p-3 font-semibold underline" onClick={async () => {
        try { await navigator.share({files:[file]}) }
        catch (err) { if (!(err instanceof Error && err.name === 'AbortError')) setError('「PDFを開く」から保存してください') }
      }}>共有・保存</button>}
      <a className="p-3 font-semibold underline" href={url} target="_blank" rel="noopener">PDFを開く</a>
      <a className="p-3 font-semibold underline" href={url} download={'買取明細書_' + number + '.pdf'}>保存する</a>
    </div> : <button type="button" disabled={busy} className="min-h-11 w-full rounded-xl bg-primary text-primary-foreground"
      onClick={async () => {
        setBusy(true)
        setError('')
        try {
          const res = await lineTransferReceipt(window.liff?.getIDToken() ?? '', number)
          if (!res.base64) return setError(res.error || '発行できませんでした')
          const bytes = Uint8Array.from(atob(res.base64), c => c.charCodeAt(0))
          const pdf = new File([bytes], res.filename ?? '買取明細書.pdf', { type:'application/pdf' })
          setUrl(URL.createObjectURL(pdf))
          if (navigator.canShare?.({files:[pdf]})) setFile(pdf)
        } catch { setError('通信状況を確認して再度お試しください') }
        finally { setBusy(false) }
      }}>{busy ? '発行中…' : '買取明細書を発行（PDF）'}</button>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>
}
