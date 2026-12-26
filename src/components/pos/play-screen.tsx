'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw, Monitor } from 'lucide-react'
import { toast } from 'sonner'
import { readPlayBoard, changePlayBoard } from '@/actions/pos-play'
import { capacity, seatLabel, suggestSeats, tables, ticket, type Command, type Snapshot } from '@/lib/pos-play'

const btn = 'min-h-11 rounded-xl border bg-card px-4 font-semibold disabled:opacity-45'
const primary = 'min-h-12 rounded-xl bg-primary px-5 font-bold text-primary-foreground disabled:opacity-40'
const clock = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })
const duration = (now: number, since: number) => Math.max(0, Math.floor((now - since) / 60000)) + '分'
const format = (seats: number[]) => seats.map(seatLabel).join('・')

export function PlayScreen({ initial }: { initial: Snapshot | null }) {
  const [board, setBoard] = useState(initial)
  const [error, setError] = useState(initial ? '' : '席の状態を取得できません。更新してください。')
  const [saving, setSaving] = useState(false)
  const serial = useRef(0)
  const locked = useRef(false)
  const refresh = useCallback(async () => {
    if (document.hidden || locked.current) return
    const id = ++serial.current
    try {
      const result = await readPlayBoard()
      if (serial.current !== id) return
      if (!result.board) return setError(result.error)
      setBoard(result.board)
      setError('')
    } catch {
      if (serial.current === id) setError('通信エラーです。更新後に席をご確認ください。')
    }
  }, [])
  useEffect(() => {
    const timer = window.setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [refresh])

  async function submit(c: Command) {
    if (!board || error || locked.current) return
    locked.current = true
    serial.current++
    setSaving(true)
    try {
      const result = await changePlayBoard(board.version, c)
      if (!result.board) return setError(result.error)
      setBoard(result.board)
      const label = ticket(('no' in c && c.no) || board.next)
      toast.success(label + '　' + (c.kind === 'start' ? format(c.seats) + ' で利用開始' :
        c.kind === 'wait' ? '順番待ちで受付しました' : c.kind === 'cancel' ? '待ちを取り消しました' : '退席しました'))
    } catch {
      setError('通信が途切れました。再登録せず、更新して結果をご確認ください。')
    } finally {
      locked.current = false
      setSaving(false)
    }
  }
  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold">プレイ席受付</h1>
        <Link href="/play-display" target="_blank" rel="noopener" className="flex items-center gap-2 rounded-lg border px-3 py-3 text-sm"><Monitor size={18} />案内モニター</Link>
        <button className={btn} disabled={saving} onClick={refresh}><RefreshCw size={16} className="mr-2 inline" />更新</button>
      </header>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 font-bold text-red-800">{error}</p>}
      {board && <fieldset className="min-w-0 disabled:opacity-60" disabled={saving || !!error}>
        <Desk key={board.version ?? 'new'} board={board} submit={submit} />
      </fieldset>}
    </div>
  )
}

function Desk({ board, submit }: { board: Snapshot; submit: (c: Command) => void }) {
  const [size, setSize] = useState(2)
  const [no, setNo] = useState<number>()
  const [manual, setManual] = useState<number[] | null>(null)
  const { active, waiting, now } = board
  const used = new Map(active.flatMap(p => p.seats.map(n => [n, p] as const)))
  const selected = manual ?? suggestSeats(board, size)
  const shared = selected.some(n => used.has(n % 2 ? n + 1 : n - 1))
  function choose(value: number, id?: number) {
    setSize(value)
    setNo(id)
    setManual(null)
  }
  function toggle(n: number) {
    if (selected.includes(n)) setManual(selected.filter(s => s !== n))
    else setManual(selected.length >= size ? [n] : [...selected, n])
  }
  function start() {
    if (shared && !confirm('相席です。双方のお客様の了承を得ましたか？')) return
    if (waiting.length && no !== waiting[0].no && !confirm('先にお待ちの方がいます。この組を先に案内しますか？')) return
    submit({ kind: 'start', seats: selected, no })
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 font-bold">
      <span className="text-xl text-primary">{used.size === capacity ? '満席' : '空き ' + (capacity - used.size) + ' / 12席'}</span>
      <span>利用中 {active.length}組・{used.size}人</span>
      <span className={waiting.length ? 'text-amber-700' : ''}>待ち {waiting.length}組</span>
      <span className="ml-auto text-sm font-normal text-muted-foreground">{clock.format(now)} 更新</span>
    </div>
    <div className="grid gap-4 lg:grid-cols-[1fr_19rem]">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tables.map(([a,b], i) => <section key={a} className="rounded-xl border bg-card p-2">
            <h2 className="mb-2 text-center font-bold">{String(i+1).padStart(2,'0')} 卓</h2>
            <div className="grid grid-cols-2 gap-1">
              {[a,b].map(n => {
                const p = used.get(n)
                const on = selected.includes(n)
                return <button key={n} type="button" aria-label={seatLabel(n) + (p ? ' ' + ticket(p.no) + ' 退席' : ' 選択')}
                  aria-pressed={p ? undefined : on}
                  className={'min-h-20 rounded-lg border py-2 text-sm font-bold ' + (p ? 'border-slate-300 bg-slate-100 text-slate-800' : on ? 'border-primary bg-primary text-primary-foreground' : 'border-emerald-300 bg-emerald-50 text-emerald-900')}
                  onClick={() => {
                    if (!p) return toggle(n)
                    if (confirm(ticket(p.no) + ' の ' + seatLabel(n) + '（1席）を退席にしますか？'))
                      submit({ kind: 'leave', no: p.no, seat: n })
                  }}>
                  <span className="block">{n === a ? 'A' : 'B'}</span>
                  {p ? <>{ticket(p.no)}<span className="block text-xs">{duration(now, p.started)}</span></> : on ? '選択中' : '空席'}
                </button>
              })}
            </div>
          </section>)}
        </div>
        <p className="text-sm text-muted-foreground">空席を押して席を変更。利用中の席を押すと1人ずつ退席できます。</p>
      </div>
      <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">{no ? ticket(no) + ' を案内' : '新規受付'}</h2>
          {no && <button className={btn} onClick={() => choose(2)}>新規に戻る</button>}
        </div>
        <div className="flex flex-wrap gap-1">
          {no ? <strong>{size}人</strong> : <>
            {[1,2,3,4].map(n => <button key={n} aria-pressed={size === n} className={'min-h-11 flex-1 rounded-lg border font-bold ' + (size === n ? 'bg-primary text-primary-foreground' : '')} onClick={() => choose(n)}>{n}人</button>)}
            <select className="rounded-lg border bg-card p-1" aria-label="5人以上" value={size > 4 ? size : ''} onChange={e => choose(Number(e.target.value))}>
              <option value="" disabled>5人〜</option>
              {Array.from({length:8}, (_,i) => <option key={i} value={i+5}>{i+5}人</option>)}
            </select>
          </>}
        </div>
        <div className="flex items-center justify-between text-sm">
          <span>選択 {selected.length} / {size}席</span>
          <button className="min-h-10 px-2 underline" onClick={() => setManual(null)}>自動選択</button>
          <button className="min-h-10 px-2 underline" onClick={() => setManual([])}>解除</button>
        </div>
        <p className="font-semibold">{selected.length ? format(selected) : '空席を選択するか、順番待ちへ'}</p>
        {shared && <p className="text-sm text-amber-700">相席になります。双方の了承を確認してください。</p>}
        <button className={primary + ' mt-auto'} disabled={selected.length !== size} onClick={start}>{size}人で利用開始</button>
        {!no && <button className={btn} disabled={waiting.length >= 60} onClick={() => submit({ kind: 'wait', size })}>順番待ちで受付</button>}
      </section>
    </div>
    <section>
      <h2 className="mb-2 font-bold">順番待ち（{waiting.length}組）</h2>
      {waiting.map(p => <div key={p.no} className="flex flex-wrap items-center gap-3 border-t py-2">
        <b>{ticket(p.no)}　{p.size}人</b><span className="mr-auto">{clock.format(p.at)} 受付・{duration(now,p.at)}待ち</span>
        <button className={btn} onClick={() => {if (confirm(ticket(p.no) + ' の順番待ちを取り消しますか？')) submit({kind:'cancel', no:p.no})}}>取消</button>
        <button className={primary} onClick={() => {choose(p.size,p.no); window.scrollTo(0,0)}}>席を選ぶ</button>
      </div>)}
    </section>
    <section>
      <h2 className="mb-2 font-bold">利用中（開始順）</h2>
      {active.length === 0 && <p className="text-muted-foreground">利用中の組はありません。</p>}
      {active.map(p => <div key={p.no} className="flex flex-wrap items-center gap-3 border-t py-2">
        <b>{ticket(p.no)}　{p.size}人</b><span>{format(p.seats)}</span>
        <span className="mr-auto">{clock.format(p.started)} 開始・{duration(now,p.started)}</span>
        <button className={btn} onClick={() => {if (confirm(ticket(p.no) + ' の全員（' + p.size + '人）を退席にしますか？')) submit({kind:'leave', no:p.no})}}>全員退席</button>
      </div>)}
    </section>
  </div>
}
