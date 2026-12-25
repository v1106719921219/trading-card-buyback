'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, PenLine } from 'lucide-react'
import { containDisplayScroll } from '@/lib/pos-display-mode'
import { DisplayPairCamera, FullscreenButton, useDisplayMode } from './display-mode'
import { SignaturePad } from '@/components/admin/signature-pad'
import { Button } from '@/components/ui/button'
import { agreementText, formatYen } from '@/lib/pos-buyback'
import { connectDisplay, connectTopic, joinInvite, linkCode } from '@/lib/pos-display-link'
import type { DisplayBill } from '@/lib/pos-display'

const key = 'lobby.customer.display.v1'
const waiting = 'レジに接続しています'
const setup = 'レジの「設定」で接続用QRを表示し、このiPadのカメラで読み取ってください。'
type Connection = ReturnType<typeof connectDisplay>

export function CustomerDisplay({store}:{store:string}) {
  const mode=useDisplayMode()
  const screen=useRef<HTMLElement>(null)
  useEffect(() => {
    if (screen.current) return containDisplayScroll(screen.current)
  }, [])
  const [status,setStatus]=useState(waiting)
  const [bill,setBill]=useState<DisplayBill|null>(null)
  const [code,setCode]=useState('')
  const [online,setOnline]=useState(false)
  const [retryable,setRetryable]=useState(false)
  const canScan=mode==='standalone' && !online && !code && (retryable || status===setup || status.startsWith('接続時間') || status.startsWith('接続できません'))
  const channel=useRef<Connection|null>(null)
  const view=useRef('')
  useEffect(() => {
    let closed=false, last=0, pairing=false, started=0
    let invite:ReturnType<typeof connectTopic> | undefined
    let repeat:ReturnType<typeof setInterval> | undefined
    let timeout:ReturnType<typeof setTimeout> | undefined
    const fragment=location.hash.slice(1)
    function stopPairing() {
      pairing=false
      clearInterval(repeat); clearTimeout(timeout)
      invite?.close()
      setCode('')
    }
    function blank() {
      setBill(null)
      setOnline(false)
      last=0
      view.current=crypto.randomUUID()
    }
    function idle() {
      if (closed || document.hidden) return
      if (last && Date.now()-last > 12000) {
        blank()
        started=Date.now()
        setStatus('接続を確認しています。レジの画面を開いてください。')
      }
      if (!last && channel.current && Date.now()-started > 10000) {
        setRetryable(true)
        setStatus(pairing ? 'レジで番号を確認してください。確認済みなら「再接続」を押してください。' :
          'レジの応答を待っています。スタッフ用のPOSも開いてください。')
      }
      void channel.current?.send({kind:'ready', view:view.current})
    }
    function connect(secret:string) {
      view.current=crypto.randomUUID()
      started=Date.now()
      channel.current=connectDisplay(secret, msg => {
        if (closed || document.hidden) return
        if (msg.kind==='unlink') {
          blank(); stopPairing(); channel.current?.close()
          channel.current=null; setRetryable(false)
          localStorage.removeItem(key); setStatus(setup)
        } else if (msg.kind==='show' && msg.view===view.current) {
          if (pairing) {
            localStorage.setItem(key,secret)
            stopPairing()
            history.replaceState(null,'',location.pathname)
          }
          last=Date.now()
          setRetryable(false)
          setOnline(true)
          setBill(msg.bill)
          setStatus('いらっしゃいませ')
        }
      },idle)
    }
    async function start() {
      try {
        const saved=localStorage.getItem(key)
        if (!fragment) {
          if (saved) connect(saved)
          else setStatus(setup)
          return
        }
        const {id,secret,wrapped}=await joinInvite(fragment)
        const {code}=await linkCode(secret)
        if (closed) return
        pairing=true
        setCode(code)
        setStatus('レジで同じ番号を確認し、接続してください。')
        connect(secret)
        invite=connectTopic('pair-'+id,()=>{},()=>{void invite?.send(wrapped)})
        repeat=setInterval(()=>{void invite?.send(wrapped)},2500)
        timeout=setTimeout(()=>{
          stopPairing(); channel.current?.close(); channel.current=null
          setRetryable(false)
          setStatus('接続時間を過ぎました。レジの設定で新しいQRを表示し、カメラで読み直してください。')
        },125000)
      } catch { if (!closed) setStatus('接続できません。新しい接続用QRを読み取り直してください。') }
    }
    void start()
    function visibility() {
      if (document.hidden) { blank(); if (!pairing) setStatus(localStorage.getItem(key) ? waiting : setup) }
      else { started=Date.now(); channel.current?.retry() }
    }
    const timer=setInterval(idle,3000)
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pagehide',blank)
    window.addEventListener('pageshow',idle)
    return () => {
      closed=true
      clearInterval(timer);clearInterval(repeat);clearTimeout(timeout)
      invite?.close(); channel.current?.close()
      document.removeEventListener('visibilitychange',visibility)
      window.removeEventListener('pagehide',blank)
      window.removeEventListener('pageshow',idle)
    }
  },[])
  async function sign(request:string, png:string) {
    return await channel.current?.send({kind:'signature',view:view.current,request,png})
  }
  const welcome = online && !bill
  return <main ref={screen} className="fixed inset-0 flex h-dvh flex-col overflow-hidden overscroll-none bg-[#f7f5f0] text-[#202925]"
    style={welcome ? undefined : { padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' }}>
    {!welcome && <header className="flex shrink-0 items-center justify-between border-b border-black/10 px-[4vw] py-3">
      <strong className="text-lg tracking-wide">{store}</strong>
      <div className="flex items-center gap-4">
      {bill?.number ? <span className="font-semibold tabular-nums">買取受付　{bill.number}</span> :
        <span className="flex items-center gap-2 text-sm"><span className={'size-2.5 rounded-full '+(online?'bg-emerald-600':'bg-amber-500')}/>{online?'接続中':'接続待ち'}</span>}
      {mode==='browser' && bill?.mode!=='sign' && bill?.mode!=='zeroSign' && <FullscreenButton/>}
      </div>
    </header>}
    {welcome ? <div className="relative grid size-full place-items-center">
      <p className="text-center text-[10.5vw] leading-tight font-bold whitespace-nowrap">いらっしゃいませ</p>
      {mode === 'browser' && <FullscreenButton welcome/>}
    </div> : !bill ? <div className="m-auto max-w-2xl space-y-6 px-10 text-center">
      {code && <p className="text-6xl font-bold tracking-widest">{code}</p>}
      <p className="text-xl font-medium leading-relaxed">{canScan && status===setup ? 'レジの「設定」で接続用QRを表示し、下のボタンで読み取ってください。' : status}</p>
      {canScan && <DisplayPairCamera/>}
      {!online && retryable && <Button className="h-12 px-8 text-base" onClick={() => {
        setRetryable(false)
        setStatus(waiting)
        channel.current?.retry()
      }}>再接続</Button>}
    </div> : (bill.mode==='sign' || bill.mode==='zeroSign') && bill.request ?
      <SignPanel key={bill.request} bill={bill} onSubmit={sign}/> : <BillPanel bill={bill}/>}
  </main>
}

function Lines({bill}:{bill:DisplayBill}) {
  return <ul className="divide-y divide-black/10">
    {bill.lines.map((line,i)=><li key={i} className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0 break-words font-medium">{line.name} {line.rank && <b className="rounded bg-stone-100 px-2 text-sm">{line.rank}</b>}
        <div className="mt-1 text-sm text-stone-600">{formatYen(line.price)} × {line.qty}点</div>
      </div>
      <strong className="shrink-0 tabular-nums">{formatYen(line.price*line.qty)}</strong>
    </li>)}
  </ul>
}

function BillPanel({bill}:{bill:DisplayBill}) {
  if (bill.mode === 'buy' || bill.mode === 'pay') {
    return <section className="m-auto px-6 text-center">
      <h1 className="text-3xl font-bold">{bill.total === 0 ? 'お引き取り合計' : '買取合計'}</h1>
      <p className="mt-5 text-[clamp(2rem,10vw,9rem)] font-black leading-tight tracking-tight text-[#ae3c17] tabular-nums">{formatYen(bill.total)}</p>
    </section>
  }
  const sale=bill.mode==='sale'
  const title=sale?'お会計（税込）':'販売価格（税込）'
  return <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-5 p-[4vw] lg:grid-cols-[1fr_1fr] lg:grid-rows-1">
    <div className="flex flex-col justify-center gap-4">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="break-words text-[clamp(2rem,7vw,7rem)] font-black leading-tight tracking-tight text-[#ae3c17] tabular-nums">{formatYen(bill.total)}</p>
      {sale && bill.tax != null && <p>うち消費税　{formatYen(bill.tax)}</p>}
      {bill.method && <p className="text-xl">お支払方法　{bill.method==='cash'?'現金':'銀行振込'}</p>}
      {sale && bill.tendered != null && <div className="space-y-2 border-t border-black/20 pt-4 text-xl">
        <p className="flex justify-between">お預かり <strong>{formatYen(bill.tendered)}</strong></p>
        {bill.tendered>=bill.total && <p className="flex justify-between text-2xl font-bold">おつり <span>{formatYen(bill.tendered-bill.total)}</span></p>}
      </div>}
    </div>
    <section className="flex min-h-0 flex-col rounded-2xl border border-black/5 bg-white px-6 py-4">
      <h2 className="border-b pb-3 text-lg font-semibold">商品明細　{bill.lines.reduce((n,l)=>n+l.qty,0)}点</h2>
      <div data-display-scroll className="min-h-0 overflow-auto overscroll-none text-lg"><Lines bill={bill}/></div>
    </section>
  </div>
}

function SignPanel({bill,onSubmit}:{bill:DisplayBill;onSubmit:(request:string,png:string)=>Promise<boolean|undefined>}) {
  const [png,setPng]=useState<string|null>(null)
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const transfer=bill.method==='bank_transfer'
  const zero=bill.total===0 && !transfer
  const terms=agreementText(transfer,true,zero)
  useEffect(()=>{
    if (!sending || bill.received) return
    const timer=setTimeout(()=>{ setSending(false); setError('レジへの送信を確認できません。もう一度送信してください。') },8000)
    return ()=>clearTimeout(timer)
  },[sending,bill.received])
  if (bill.received) return <div className="m-auto space-y-5 text-center">
    <CheckCircle2 className="mx-auto size-16 text-emerald-700"/>
    <h1 className="text-3xl font-bold">署名をレジに送りました</h1>
    <p>スタッフの確認をお待ちください。</p>
  </div>
  return <div data-display-scroll className="grid min-h-0 flex-1 gap-4 overscroll-none p-4 md:grid-cols-2 md:grid-rows-1 max-md:overflow-auto">
    <article className="flex min-h-0 flex-col rounded-2xl bg-white p-4 max-md:min-h-60">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h1 className="text-lg font-bold">{terms.title}</h1>
      </div>
      <div data-display-scroll className="overflow-auto overscroll-none text-sm leading-relaxed">
        <>
          {bill.invoice && <p className="text-xs">登録番号 {bill.invoice}</p>}
          <h2 className="mt-2 font-bold">ご確認事項</h2>
          <ol className="list-decimal space-y-1 pl-5">{terms.pledges.map(t=><li key={t}>{t}</li>)}</ol>
          <h2 className="mt-3 font-bold">個人情報の利用目的</h2>
          <p>{terms.privacy}</p>
        </>
      </div>
    </article>
    <section data-display-scroll className="flex min-w-0 flex-col justify-center-safe gap-3 overflow-visible overscroll-none rounded-2xl bg-white p-4 md:overflow-auto">
      <p className="font-bold">{zero ? '0円引取・お支払いなし' : transfer ? '買取合計・銀行振込' : '買取合計・現金'}</p>
      <strong className="text-4xl tabular-nums text-[#ae3c17]">{formatYen(bill.total)}</strong>
      <h2 className="flex items-center gap-2 text-lg font-bold"><PenLine className="size-5"/>お客様ご署名</h2>
      <SignaturePad compact onChange={setPng} disabled={sending}/>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <Button className="h-12 shrink-0 text-lg" disabled={!png || sending} onClick={async ()=>{
        if (!png || !bill.request) return
        setError(''); setSending(true)
        if (!await onSubmit(bill.request,png)) { setSending(false);setError('送信できませんでした。接続を確認してください。') }
      }}>{sending?'送信中…':'内容に同意して署名を送る'}</Button>
    </section>
  </div>
}
