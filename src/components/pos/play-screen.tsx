'use client'

import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { issuePlayInvite, playDoorUrl, playInviteStatus } from '@/actions/pos-play-checkin'
import { RefreshCw, Monitor } from 'lucide-react'
import { toast } from 'sonner'
import { readPlayBoard, changePlayBoard } from '@/actions/pos-play'
import { capacity, seatLabel, suggestSeats, desks, ticket, type Command, type Snapshot } from '@/lib/pos-play'

const btn = 'min-h-11 rounded-xl border bg-card px-4 font-semibold disabled:opacity-45'
const primary = 'min-h-12 rounded-xl bg-primary px-5 font-bold text-primary-foreground disabled:opacity-40'
const clock = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })
const duration = (now: number, since: number) => Math.max(0, Math.floor((now - since) / 60000)) + '分'
const format = (seats: number[]) => seats.map(seatLabel).join('・')

export function PlayScreen({ initial }: { initial: Snapshot | null }) {
  const [board, setBoard] = useState(initial)
  const [error, setError] = useState(initial ? '' : '席の状態を取得できません。更新してください。')
  const [saving, setSaving] = useState(false)
  const [reset, setReset] = useState(0)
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
      setReset(i => i + 1)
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
        <FixedPlaySign />
        <Link href="/play-display" target="_blank" rel="noopener" className="flex items-center gap-2 rounded-lg border px-3 py-3 text-sm"><Monitor size={18} />案内モニター</Link>
        <button className={btn} disabled={saving} onClick={refresh}><RefreshCw size={16} className="mr-2 inline" />更新</button>
      </header>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 font-bold text-red-800">{error}</p>}
      {board && <fieldset className="min-w-0 disabled:opacity-60" disabled={saving || !!error}>
        <Desk key={reset} board={board} submit={submit} />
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
  const selected = manual?.filter(n => !used.has(n)) ?? suggestSeats(board, size)
  const stillWaiting = no === undefined || waiting.some(w => w.no === no && w.size === size)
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
  const queued = waiting.find(w => w.no === no)
  function start(invite?: string) {
    if (shared && !confirm('相席です。双方のお客様の了承を得ましたか？')) return
    if (waiting.length && no !== waiting[0].no && !confirm('先にお待ちの方がいます。この組を先に案内しますか？')) return
    submit({ kind: 'start', seats: selected, no, invite })
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 font-bold">
      <span className="text-xl text-primary">{used.size === capacity ? '満席' : '空き ' + (capacity - used.size) + ' / ' + capacity + '席'}</span>
      <span>利用中 {active.length}組・{used.size}人</span>
      <span className={waiting.length ? 'text-amber-700' : ''}>待ち {waiting.length}組</span>
      <span className="ml-auto text-sm font-normal text-muted-foreground">{clock.format(now)} 更新</span>
    </div>
    <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_17rem] lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="space-y-3">
        <div aria-label="プレイ席の配置" className="grid grid-cols-[1.5rem_minmax(0,1fr)_2rem] items-stretch gap-2 sm:grid-cols-[2rem_minmax(0,1fr)_3rem]">
          <div className="grid place-items-center border-l-4 border-slate-400 bg-slate-100 text-sm font-semibold tracking-widest text-slate-600 [writing-mode:vertical-rl]">壁側</div>
          <div className="space-y-3">
            {[...desks].reverse().map(({ label, pairs }) => (
              <section key={label} aria-label={label + 'の卓'} className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-2xl border bg-stone-100 p-2">
                {[1, 0].map(side => <div key={side} className="contents">
                  {side === 0 && <h2 className="col-span-2 text-center text-xs font-bold tracking-widest text-stone-600">{label}の卓</h2>}
                  {pairs.map(pair => {
                    const n = pair[side]
                    const p = used.get(n)
                    const on = selected.includes(n)
                    return <button key={n} type="button" aria-label={seatLabel(n) + (p ? ' ' + ticket(p.no) + ' 退席' : ' 選択')}
                      aria-pressed={p ? undefined : on}
                      className={'flex min-h-12 flex-wrap items-center justify-center gap-x-2 rounded-lg border px-1 py-1 text-sm font-bold tabular-nums ' +
                        (p ? 'border-slate-600 bg-slate-700 text-white' : on ? 'border-primary bg-primary text-primary-foreground' : 'border-emerald-300 bg-emerald-50 text-emerald-900')}
                      onClick={() => {
                        if (!p) return toggle(n)
                        if (confirm(ticket(p.no) + ' の ' + seatLabel(n) + '（1席）を退席にしますか？'))
                          submit({ kind: 'leave', no: p.no, seat: n })
                      }}>
                      <span className="text-base">{seatLabel(n)}</span>
                      {p ? <span className="text-xs">{ticket(p.no)}　{duration(now, p.started)}</span> : on ? '選択中' : '空席'}
                    </button>
                  })}
                </div>)}
              </section>
            ))}
          </div>
          <div className="grid place-items-center border-x border-dashed border-slate-300 text-sm font-semibold tracking-widest text-slate-500 [writing-mode:vertical-rl]">通路</div>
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
        {!stillWaiting && <p role="alert">待ち状況が変更されました。新規に戻ってください。</p>}
        {queued?.representative ? <>
          <p className="font-bold text-emerald-800">LINE受付済み　{board.names?.[queued.no]}</p>
          <button className={primary} disabled={!stillWaiting || selected.length !== size} onClick={() => start()}>{size}人で利用開始</button>
        </> : <PlayEntry key={String(no) + '-' + size} size={size} no={no} seatsReady={stillWaiting && selected.length === size} start={start} />}
        {!no && <button className={btn} disabled={waiting.length >= 60} onClick={() => submit({ kind: 'wait', size })}>順番待ちで受付</button>}
      </section>
    </div>
    <section>
      <h2 className="mb-2 font-bold">順番待ち（{waiting.length}組）</h2>
      {waiting.map(p => <div key={p.no} className="flex flex-wrap items-center gap-3 border-t py-2">
        <b>{ticket(p.no)}　{p.size}人</b>{board.names?.[p.no] && <span className="break-all">{board.names[p.no]} 様</span>}<span className="mr-auto">{clock.format(p.at)} 受付・{duration(now,p.at)}待ち</span>
        <button className={btn} onClick={() => {if (confirm(ticket(p.no) + ' の順番待ちを取り消しますか？')) submit({kind:'cancel', no:p.no})}}>取消</button>
        <button className={primary} onClick={() => {choose(p.size,p.no); window.scrollTo(0,0)}}>席を選ぶ</button>
      </div>)}
    </section>
    <section>
      <h2 className="mb-2 font-bold">利用中（開始順）</h2>
      {active.length === 0 && <p className="text-muted-foreground">利用中の組はありません。</p>}
      {active.map(p => <div key={p.no} className="flex flex-wrap items-center gap-3 border-t py-2">
        <b>{ticket(p.no)}　{p.size}人</b>{board.names?.[p.no] && <span className="break-all">{board.names[p.no]} 様</span>}<span>{format(p.seats)}</span>
        <span className="mr-auto">{clock.format(p.started)} 開始・{duration(now,p.started)}</span>
        <button className={btn} onClick={() => {if (confirm(ticket(p.no) + ' の全員（' + p.size + '人）を退席にしますか？')) submit({kind:'leave', no:p.no})}}>全員退席</button>
      </div>)}
    </section>
  </div>
}

function PlayEntry({ size, no, seatsReady, start }: {
  size: number; no?: number; seatsReady: boolean; start: (id: string) => void
}) {
  const [invite, setInvite] = useState<{ id: string; url: string }>()
  const [issuing, setIssuing] = useState(false)
  const [name, setName] = useState('')
  const [remaining, setRemaining] = useState(0)
  const [error, setError] = useState('')

  async function issue() {
    if (issuing) return
    setIssuing(true)
    setName('')
    setError('')
    setInvite(undefined)
    try {
      const result = await issuePlayInvite({ size, no }, invite?.id)
      if (result.id && result.url) setInvite({ id: result.id, url: result.url })
      else setError(result.error ?? 'QRを発行できません。')
    } catch { setError('通信できません。もう一度お試しください。') }
    finally { setIssuing(false) }
  }

  useEffect(() => {
    if (!invite || error || name) return
    let stopped = false
    let timer: number
    async function poll(id: string) {
      try {
        const result = await playInviteStatus(id)
        if (stopped) return
        if (result.error) return setError(result.error)
        if (result.name) {
          setRemaining(result.remainingMs)
          return setName(result.name)
        }
      } catch { /* 一時的な通信エラーは再試行する */ }
      if (!stopped) timer = window.setTimeout(() => poll(id), 3000)
    }
    void poll(invite.id)
    return () => { stopped = true; clearTimeout(timer) }
  }, [invite, error, name])

  useEffect(() => {
    if (!name) return
    const timer = window.setTimeout(() => {
      setName('')
      setError('QRの期限が切れました。再発行してください。')
    }, remaining)
    return () => clearTimeout(timer)
  }, [name, remaining])

  return <div className="space-y-2 border-t pt-3 text-sm">
    <p className="font-bold">スタッフ案内用・個別QR（代表者1名）</p>
    {error ? <p role="alert" className="text-destructive">{error}</p> : name ?
      <p role="status" className="break-words rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-900">受付済み　{name} 様</p> :
      invite ? <div className="space-y-1 rounded-xl bg-white p-2 text-center text-stone-800">
        <QRCodeSVG value={invite.url} size={186} marginSize={4} className="mx-auto h-auto max-w-full" />
        <p className="text-xs">LINEで読み取り・10分間有効</p>
      </div> : null}
    <button type="button" className={invite && !error ? 'min-h-10 w-full underline' : btn + ' w-full'}
      disabled={issuing || !seatsReady} onClick={issue}>
      {issuing ? '発行中…' : invite ? 'QRを再発行' : '専用QRを表示'}
    </button>
    <button type="button" className={primary + ' w-full'} disabled={!seatsReady || !invite || !name || issuing}
      onClick={() => { if (invite && name) start(invite.id) }}>{size}人で利用開始</button>
  </div>
}

function FixedPlaySign() {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (url) dialog.current?.showModal()
  }, [url])
  async function show() {
    setBusy(true)
    try {
      const result = await playDoorUrl()
      if (result.url) setUrl(result.url)
      else toast.error(result.error)
    } catch { toast.error('通信できません。もう一度お試しください。') }
    finally { setBusy(false) }
  }
  return <>
    <button className={primary} disabled={busy} onClick={show}>{busy ? '準備中…' : '固定QRを表示・印刷'}</button>
    {url && createPortal(
      <dialog aria-label="店頭掲示用の固定QR" ref={dialog} onClose={() => setUrl('')}
        className="play-sign m-auto max-h-[95dvh] max-w-[96vw] overflow-auto rounded-xl bg-white p-3 text-stone-900 backdrop:bg-black/60">
        <style>{`
          @media print {
            @page { size: A4 portrait; margin: 12mm }
            body:has(> .play-sign) > :not(.play-sign), .play-sign nav { display:none!important }
            html:has(.play-sign), body:has(> .play-sign), dialog.play-sign {
              display:block!important; position:static!important; overflow:visible!important;
              width:auto!important; max-width:none!important; height:auto!important; max-height:none!important;
              min-height:0!important; padding:0!important; margin:0!important; background:white!important;
            }
            dialog.play-sign::backdrop { background:transparent }
            .play-sign article { width:100mm; height:148mm; break-inside:avoid; print-color-adjust:exact }
          }
        `}</style>
        <nav className="sticky top-0 mb-3 space-y-2 bg-white pb-2">
          <div className="flex justify-between gap-2">
            <button className={btn} onClick={() => dialog.current?.close()}>閉じる</button>
            <button className={primary} onClick={() => window.print()}>印刷する</button>
          </div>
          <p className="text-center text-xs">店内掲示専用 ｜ A4・倍率100%で印刷し、点線で切り取り</p>
        </nav>
        <article className="mx-auto flex w-[100mm] max-w-full flex-col items-center justify-center gap-2 border border-dashed border-stone-400 px-3 py-5 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/store/logo-stacked.png" alt="トレカLOBBY" className="h-14 w-auto object-contain" />
          <h2 className="text-3xl font-black tracking-wide">プレイ席受付</h2>
          <p className="font-bold text-emerald-800">代表者1名がLINEで読み取ってください</p>
          <QRCodeSVG value={url} size={240} level="M" marginSize={4} className="h-auto max-w-full" />
          <p className="text-xl font-bold">人数を押すと席が決まります</p>
          <p className="text-sm leading-relaxed">初回は代表者の氏名・住所をご登録ください。<br />満席時は順番待ちになります。<br />退席時は受付番号をレジでお伝えください。</p>
        </article>
      </dialog>, document.body)}
  </>
}
