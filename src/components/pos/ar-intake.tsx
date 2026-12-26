'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { saleRoundingLabel } from '@/lib/pos-prices'
import { arCanPrint, arMatch, arPrice, arRates, type ArDisplay, type ArGrade, type ArStock } from '@/lib/pos-ar'
import { formatYen } from '@/lib/pos-buyback'
import { importArBatch, saveArGrades } from '@/actions/pos-ar'

export function ArImport() {
  const [busy, start] = useTransition()
  const router = useRouter()
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <h2 className="font-bold">初回のみ・仕入れ明細を取り込む</h2>
      <p>山口店の専用JSONファイルを選択してください。ほかの端末でも同じ入力状況を確認できます。</p>
      <p>取り込みだけでは在庫は増えません。現物を確認して状態を確定した分だけ店頭に入庫します。</p>
      <input type="file" accept=".json,application/json" aria-label="AR仕入れ明細" disabled={busy}
        className="w-full rounded-lg border p-3 file:mr-4 file:font-bold" onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          if (file.size > 500000) return toast.error('専用ファイルを選んでください。')
          start(async () => {
            try {
              const result = await importArBatch(await file.text())
              if (result.error) toast.error(result.error)
              else { toast.success('明細を取り込みました'); router.refresh() }
            } catch { toast.error('取り込めませんでした。ファイルと通信をご確認ください。') }
          })
        }} />
    </section>
  )
}

const grades = Object.keys(arRates) as ArGrade[]
const pageSize = 18

export function ArIntake({ cards }: { cards: ArDisplay[] }) {
  const [q, setQ] = useState('')
  const [series, setSeries] = useState('')
  const [filter, setFilter] = useState('todo')
  const [page, setPage] = useState(0)
  const [draft, setDraft] = useState<Record<string, ArGrade>>({})
  const [printIds, setPrintIds] = useState<string[]>([])
  const [busy, start] = useTransition()
  const [issue, setIssue] = useState('')
  const [recent, setRecent] = useState<Record<string, ArStock>>({})
  const data = cards.map(card => ({ ...card, units: card.units.map(u => ({ ...u, stock: u.stock ?? recent[u.id] ?? null })) }))
  const entries = data.flatMap(card => card.units.map(unit => ({ card, unit, grade: draft[unit.id] })))
  const picks = entries.filter(e => !e.unit.stock && e.grade)
  const below = picks.filter(e => arPrice(e.card.base, e.grade) < e.unit.cost).length
  const remaining = entries.filter(e => !e.unit.stock).length
  const opts = Array.from(new Map(cards.map(c => [c.code, c.series])))
  const filtered = data.filter(c => (!series || series === c.code) && arMatch(c, q) &&
    (filter === 'all' || c.units.some(u => filter === 'done' ? !!u.stock : filter === 'draft' ? !u.stock && draft[u.id] : !u.stock)))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const p = Math.min(page, pages - 1)
  const visible = filtered.slice(p * pageSize, (p + 1) * pageSize)
  const printable = visible.flatMap(c => c.units.filter(u => arCanPrint(u.stock)).map(u => u.id))
  const currentPrint = entries.filter(({ unit }) => arCanPrint(unit.stock) && printIds.includes(unit.id)).map(e => e.unit.id)

  useEffect(() => {
    if (!picks.length) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [picks.length])

  function choose(id: string, grade: ArGrade) {
    if (!draft[id] && picks.length >= 100) return toast.error('100枚ずつ確定してください。')
    const next = { ...draft }
    if (next[id] === grade) delete next[id]
    else next[id] = grade
    setDraft(next)
  }

  function save() {
    if (busy || !picks.length) return
    const warning = below ? '\nうち ' + below + ' 枚は売価が仕入単価を下回ります。' : ''
    if (!window.confirm('選択した ' + picks.length + ' 枚を店頭在庫に入れます。現物と状態を確認しましたか？' + warning + '\n未選択分は保留になります。')) return
    setIssue('')
    start(async () => {
      try {
        const result = await saveArGrades(picks.map(({ unit, grade }) => ({ id: unit.id, grade })))
        if ('error' in result) { setIssue(result.error); return }
        setRecent(prev => ({ ...prev, ...Object.fromEntries(result.rows.map(r => [r.id, r])) }))
        setDraft({})
        setPrintIds(result.rows.filter(arCanPrint).map(row => row.id))
        toast.success('確定しました。今回の入庫分を印刷対象にしました。')
      } catch { setIssue('通信が中断しました。同じ内容で再試行してください。') }
    })
  }

  return (
    <>
      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p className="font-bold">{cards.length} 型番・{entries.length.toLocaleString()} 枚　未確定 {remaining.toLocaleString()} 枚</p>
        <p className="text-sm">12/25 カードラッシュ通常価格から A 5％引・B 15％引・C 25％引・D 50％引（税込）。{saleRoundingLabel}。今回のARのみ、通販販売価格が上限です。</p>
        <p className="text-sm text-muted-foreground">購入日と取引番号の末尾で現物を照合。各取引の原価は通販価格の比率で配分しています。A-・未着・要相談は選択せず保留してください。</p>
        <div className="flex flex-wrap gap-2">
          <Input className="h-11 min-w-44 flex-1" type="search" placeholder="型番・カード名・バーコード" aria-label="型番検索" value={q} onChange={e => {setQ(e.target.value); setPage(0)}} />
          <select aria-label="シリーズ" className="h-11 max-w-full rounded-md border bg-background px-2" value={series} onChange={e => {setSeries(e.target.value); setPage(0)}}>
            <option value="">全シリーズ</option>
            {opts.map(([code, name]) => <option key={code} value={code}>{code}　{name}</option>)}
          </select>
          <select aria-label="状態の入力状況" className="h-11 rounded-md border bg-background px-2" value={filter} onChange={e => {setFilter(e.target.value); setPage(0)}}>
            <option value="todo">未確定あり</option><option value="draft">選択中</option><option value="done">確定済みあり</option><option value="all">すべて</option>
          </select>
        </div>
      </section>
      <section className="sticky top-0 z-10 space-y-2 rounded-xl border bg-background p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Button className="h-11" disabled={busy || !picks.length} onClick={save}>{busy ? '保存中…' : '選択した ' + picks.length + ' 枚を確定・入庫'}</Button>
          <Button variant="outline" className="h-11" disabled={!currentPrint.length || busy}
            onClick={() => window.open('/pos/stock/labels?ar=1&ids=' + currentPrint.join(','), '_blank', 'noopener')}>シール印刷（{currentPrint.length}枚）</Button>
          <Button variant="ghost" disabled={!printIds.length} onClick={() => setPrintIds([])}>印刷選択を解除</Button>
        </div>
        {issue && <p role="alert" className="text-sm font-bold text-red-700">{issue}</p>}
        <p className="text-xs text-muted-foreground">{picks.length ? '検索で隠れた選択分も確定します。画面を離れる前に確定してください。' : '状態をもう一度押すと選択解除。確定後は今回分が印刷対象になります。'}</p>
      </section>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <b>{filtered.length} 型番</b>
        {!!printable.length && <button type="button" className="underline" onClick={() => setPrintIds(printable)}>表示中の販売可能分だけ印刷対象にする</button>}
        <Button className="ml-auto" variant="outline" disabled={!p} onClick={() => setPage(p - 1)}>前へ</Button>
        {p + 1} / {pages}
        <Button variant="outline" disabled={p + 1 >= pages} onClick={() => setPage(p + 1)}>次へ</Button>
      </div>
      {!visible.length && <p>該当する型番がありません。検索条件と入力状況をご確認ください。</p>}
      {visible.map(c => <section key={c.code + c.num} className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center gap-x-3 bg-muted px-4 py-3">
          <h2 className="font-bold">{c.code} {c.num}　{c.name} AR</h2>
          <span className="text-sm">{c.series}</span><span className="ml-auto text-sm">通販 {formatYen(c.base)}</span>
        </div>
        {c.units.map((u, i) => {
          const grade = draft[u.id]
          const stock = u.stock
          return <div key={u.id} className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
            <div className="min-w-40 flex-1">
              <b>{i + 1}枚目</b>　<span className="text-sm">{u.day}　…{u.suffix}</span>
              <div className="text-xs text-muted-foreground">仕入 {formatYen(u.cost)}　明細 {u.line}</div>
            </div>
            {stock ? <div className="flex flex-wrap items-center gap-3">
              <b>状態{stock.condition_rank}　{stock.sale_price !== null && formatYen(stock.sale_price)}</b>
              <span className="font-mono text-sm">{stock.barcode}</span>
              {arCanPrint(stock) ? <label className="flex items-center gap-2 p-2">
                <input className="size-5" type="checkbox" checked={currentPrint.includes(u.id)} disabled={busy || (!currentPrint.includes(u.id) && currentPrint.length >= 100)}
                  onChange={e => setPrintIds(e.target.checked ? [...currentPrint, u.id] : currentPrint.filter(id => id !== u.id))} />印刷
              </label> : <span>{stock.status === 'sold' ? '販売済み' : '販売対象外'}</span>}
            </div> : <div role="group" aria-label={c.code+' '+c.num+' '+(i+1)+'枚目'} className="grid w-full grid-cols-4 gap-2 sm:w-96">
              {grades.map(g => <Button key={g} disabled={busy} aria-pressed={grade === g} onClick={() => choose(u.id, g)}
                variant={grade === g ? 'default' : 'outline'} className="h-14 flex-col gap-0 px-1">
                <b>{grade === g ? '✓ ' : ''}{g}</b><span className="text-xs tabular-nums">{formatYen(arPrice(c.base, g))}</span>
              </Button>)}
            </div>}
          </div>
        })}
      </section>)}
    </>
  )
}
