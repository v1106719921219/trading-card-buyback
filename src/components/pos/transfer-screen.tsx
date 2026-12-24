'use client'

import { useEffect, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronRight, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatDateTimeJst, formatYen, intakeNumberFromOrderNumber } from '@/lib/pos-buyback'
import type { TransferRow } from '@/lib/pos-transfer-list'

const filters = ['すべて', '口座入力待ち', '承認待ち', '振込待ち', '要確認'] as const
const normalize = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

export function TransferScreen({ data, month, current, paid, manager }: {
  data: { pending: TransferRow[]; paid: TransferRow[] } | null
  month: string; current: string; paid: boolean; manager: boolean
}) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [filter, setFilter] = useState<typeof filters[number]>('すべて')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const reload = () => { if (!document.hidden) start(() => router.refresh()) }
    const timer = window.setInterval(reload, 30000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [router])

  const refresh = <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={() => start(() => router.refresh())}>
    <RefreshCw className={busy ? 'size-4 animate-spin' : 'size-4'} />更新
  </Button>
  if (!data) return <section role="alert" className="space-y-3 p-6"><p>振込状況を取得できませんでした。更新してからご確認ください。</p>{refresh}</section>
  const q = normalize(query)
  const rows = (paid ? data.paid : data.pending).filter(r =>
    (paid || filter === 'すべて' || r.state === filter) && (!q || normalize(r.name).includes(q) || normalize(r.number).includes(q)))
  const total = rows.reduce((sum, r) => sum + (r.state === '要確認' ? 0 : r.amount), 0)
  const url = (isPaid: boolean, m = month) => '/pos/transfers?tab=' + (isPaid ? 'paid' : 'pending') + '&month=' + m
  return <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6">
    <header className="flex items-center justify-between">
      <h1 className="text-xl font-bold">振込管理</h1>
      {refresh}
    </header>
    <nav aria-label="振込状況" className="flex gap-2 border-b">
      {[false, true].map(done => <Link key={String(done)} href={url(done)} aria-current={done === paid ? 'page' : undefined}
        onClick={() => { setFilter('すべて'); setQuery('') }}
        className={'border-b-2 px-3 py-3 text-sm font-bold ' + (done === paid ? 'border-primary text-primary' : 'border-transparent text-muted-foreground')}>
        {done ? '振込済み ' + month.replace('-', '/') : '振込待ち'}（{done ? data.paid.length : data.pending.length}）
      </Link>)}
    </nav>
    <div className="flex flex-wrap items-center gap-2">
      {paid ? <label className="flex items-center gap-2 text-sm font-medium">振込月
        <input type="month" min="2000-01" max={current} value={month} className="min-h-11 rounded-lg border bg-card px-3 text-base"
          onChange={e => { const m = e.target.value; if (m && m <= current) start(() => router.replace(url(true, m))) }} />
      </label> : filters.map(s => {
        const n = s === 'すべて' ? data.pending.length : data.pending.filter(r => r.state === s).length
        if (s === '要確認' && !n && s !== filter) return null
        return <button type="button" key={s} aria-pressed={filter === s} onClick={() => setFilter(s)}
          className={'min-h-11 rounded-full border px-3 text-sm font-medium ' + (filter === s ? 'border-primary bg-primary text-primary-foreground' : 'bg-card')}>
          {s === '振込待ち' ? '振込手続き可' : s} {n}
        </button>
      })}
      <label className="relative ml-auto min-w-48 flex-1 md:max-w-xs">
        <Search className="absolute left-3 top-3.5 size-4 text-muted-foreground" />
        <input type="search" aria-label="氏名・受付番号で検索" className="h-11 w-full rounded-lg border bg-card pl-9 pr-3 text-base"
          placeholder="氏名・受付番号" value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </div>
    <section className="overflow-hidden rounded-2xl border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 bg-muted/60 px-4 py-3">
        <h2 className="font-bold">{paid ? month.replace('-', '年') + '月の振込済み' : '未振込の受付（全期間）'}　{rows.length}件</h2>
        <span className="text-sm">表示分の合計　<strong className="text-xl tabular-nums">{formatYen(total)}</strong></span>
      </div>
      {!rows.length && <p className="p-10 text-center text-muted-foreground">{q || (!paid && filter !== 'すべて') ? '該当する受付はありません' : paid ? 'この月の振込記録はありません' : '振込待ちの受付はありません'}</p>}
      {rows.map(r => <article key={r.id} className="border-t px-4 py-4">
        <div className="grid grid-cols-2 items-center gap-3 md:grid-cols-[1.3fr_1.1fr_1fr_auto]">
          <div className="min-w-0">
            <div className="text-sm text-muted-foreground">受付 {intakeNumberFromOrderNumber(r.number)} ・ {formatDateTimeJst(r.received)}</div>
            <p className="break-words font-bold">{r.name} 様</p>
            <p className="break-all text-xs text-muted-foreground">{r.number}</p>
          </div>
          <div className="text-right text-sm md:text-left">
            <span className={'inline-block rounded-md px-2 py-1 font-semibold ' +
              (paid ? 'bg-emerald-50 text-emerald-800' : r.state === '振込待ち' ? 'bg-blue-50 text-blue-800' : 'bg-amber-50 text-amber-900')}>{r.state}</span>
            <p className="mt-1 text-xs">{paid ? '振込日 ' + r.paidOn : '署名 ' + formatDateTimeJst(r.signed)}</p>
            <p className="text-xs text-muted-foreground">査定担当　{r.inspector}</p>
          </div>
          <strong className="text-lg tabular-nums md:text-right">{r.state === '要確認' ? '合計対象外' : formatYen(r.amount)}</strong>
          <Button asChild variant={manager && r.state === '振込待ち' ? 'default' : 'outline'} className="h-11 min-w-32">
            <Link prefetch={false} href={'/pos/buy/' + r.id + (paid ? '' : '/pay')}>
              {paid ? '明細を見る' : r.state === '口座入力待ち' ? '登録状況' : manager && r.state === '振込待ち' ? '振込手続き' : '詳細を確認'}
              <ChevronRight className="size-4" />
            </Link>
          </Button>
        </div>
        {r.warning && <p className="mt-3 rounded-lg bg-red-50 p-2 text-sm font-semibold text-red-800">二重振込に注意　{r.warning}</p>}
      </article>)}
    </section>
    <p className="text-sm text-muted-foreground">{paid ? '銀行での振込日を基準に表示しています。' :
      '銀行での送金後、責任者が「振込完了を記録」を押すと振込済みに移ります。POSからの送金は行いません。'}</p>
  </div>
}
