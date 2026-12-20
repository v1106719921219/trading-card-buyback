'use client'

import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Minus, Plus, QrCode, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type {ProductItem as QuoteProduct} from './use-public-catalog'
import { OFFICIAL_LINE_BASIC_ID } from '@/lib/constants'


export type Estimate = Record<string, { name: string; qty: number; price: number }>
const sendGuide = 'LINEが開いたら、内容を変えずに「送信」を押してください。'
const yen = (n: number) => n.toLocaleString('ja-JP') + '円'

function Quantity({ qty, max, name, update }: {qty:number; max:number; name:string; update:(n:number)=>void}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <div className="flex items-center gap-1">
    <button className="rounded-lg border p-2 disabled:opacity-30" disabled={qty <= 1} aria-label={name + 'を減らす'} onClick={() => update(Math.max(1,qty - 1))}><Minus size={17} /></button>
    <input className="h-9 w-14 rounded-lg border text-center text-base" aria-label={name + 'の数量'} inputMode="numeric"
      disabled={max === 1} value={draft ?? qty} onFocus={e=>e.currentTarget.select()}
      onBlur={()=>setDraft(null)} onChange={e=>{
        const value = e.target.value.normalize('NFKC')
        if (value === '') setDraft('')
        else if (/^\d+$/.test(value)) {
          setDraft(null)
          update(Math.max(1,Math.min(max,Number(value))))
        }
      }} />
    <button className="rounded-lg border p-2 disabled:opacity-30" disabled={qty >= max} aria-label={name + 'を増やす'} onClick={() => update(qty + 1)}><Plus size={17} /></button>
  </div>
}

type Draft = { url: string; expires: number; cart: string; review: boolean }

function SubmitButtons({ busy, prepare }: {busy:boolean; prepare:(qr:boolean)=>void}) {
  // Mounted only when the dialog opens. Keep phones in landscape on the direct LINE path.
  const [mobile] = useState(() => typeof navigator !== 'undefined' && /Android|iPhone|iPod|iPad/i.test(navigator.userAgent))
  const primary = 'flex items-center justify-center gap-2 rounded-lg bg-emerald-700 p-3 font-bold text-white hover:bg-emerald-800 disabled:opacity-50'
  const secondary = 'justify-self-center text-sm underline underline-offset-4 disabled:opacity-50'
  if (busy) return <p role="status" className="text-center text-sm">見積番号を発行中…</p>
  return <>
    <button className={primary} onClick={()=>prepare(!mobile)}>
      {mobile ? 'LINEで査定を申し込む' : <><QrCode size={20} aria-hidden />スマホで申し込む（QRコード表示）</>}
    </button>
    <button className={secondary} onClick={()=>prepare(mobile)}>
      {mobile ? '別の端末で読み取るQRコードを表示' : 'この端末でLINEを開く'}
    </button>
  </>
}

function PhoneHandoff({ draft, count, total, back }: {draft:Draft; count:number; total:number; back:()=>void}) {
  const [expired,setExpired] = useState(()=>Date.now() >= draft.expires)
  useEffect(()=>{
    const check = () => { if (Date.now() >= draft.expires) setExpired(true) }
    const timer = window.setTimeout(check, Math.max(0,draft.expires-Date.now())+100)
    document.addEventListener('visibilitychange',check)
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',check)}
  },[draft.expires])
  const until = new Date(draft.expires).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit',hour12:false})
  return <>
    <DialogHeader className="sm:text-center">
      <DialogTitle>スマホのLINEで査定を申し込む</DialogTitle>
      <DialogDescription>{count}種類　買取予定額 {yen(total)}</DialogDescription>
    </DialogHeader>
    {expired ? <p role="alert" className="text-center text-sm">QRコードの有効期限が切れました。見積に戻り、再度QRコードを表示してください。</p> : <>
      <div className="mx-auto rounded-xl border bg-white p-1">
        <QRCodeSVG value={draft.url} size={276} level="M" marginSize={4} role="img"
          aria-label="買取スクエア公式LINEにこの見積を引き継ぐQRコード" className="h-auto max-w-[68vw]" />
      </div>
      <div className="space-y-1 text-center text-sm">
        <p className="font-bold text-emerald-800">有効期限　{until}まで</p>
        <p className="text-xs text-zinc-600">このQRコードは他の方に共有しないでください。</p>
      </div>
      <p className="text-center text-sm leading-relaxed">スマホでQRコードを読み取ってください。<br />{sendGuide}</p>
      {!draft.review && <p className="text-center text-xs text-zinc-600">登録済みの方は前回の情報で受け付けます。</p>}
    </>}
    <button className="rounded-lg border p-2 text-sm font-bold" onClick={back}>見積に戻る</button>
  </>
}

export function LineEstimate({ selected, products, update, open, setOpen, unavailable }: {
  selected: Estimate
  products: QuoteProduct[]
  update: (id: string, qty: number) => void
  open: boolean
  setOpen: (open: boolean) => void

  unavailable: boolean
}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [review,setReview] = useState(false)
  const [chiba,setChiba] = useState(false)
  const [qr,setQr] = useState<Draft|null>(null)
  const request = useRef<AbortController|null>(null)
  const entries = Object.entries(selected)
  const available = new Map(products.map(p => [p.id, p]))
  const items = entries.flatMap(([id, row]) => {
    const product = available.get(id)
    return product && row.qty <= product.max_quantity ? [{ product, quantity: row.qty }] : []
  })
  const total = items.reduce((sum, {product, quantity}) => sum + product.price * quantity, 0)
  const blocked = unavailable || items.length !== entries.length
  const cart = JSON.stringify(items.map(({product:p,quantity})=>[p.id,quantity,p.price]))
  useEffect(()=>{
    return ()=>{request.current?.abort()}
  },[cart,blocked,open])
  if (!entries.length) return null
  const visibleQr = qr && qr.cart===cart && !blocked ? qr : null
  function toggle(next:boolean){
    setQr(null)
    setChiba(false)
    setReview(false)
    setError('')
    setOpen(next)
  }
  async function prepare(showQr:boolean){
    if(request.current||blocked)return
    const controller=new AbortController()
    request.current=controller
    const expires=Date.now()+3600000
    setBusy(true)
    setError('')
    try{
      const response=await fetch('/api/public/line-estimate',{method:'POST',headers:{
          'Content-Type':'application/json',
          'X-Square-Intake':review?'review':chiba?'repeat-chiba':'repeat',
        },
        body:cart,signal:controller.signal})
      if(!response.ok){
        setError(response.status===409?'価格か受付状況が変わりました。価格表を更新してください。':'見積番号を発行できませんでした。少し待ってからお試しください。')
        return
      }
      const {text}=await response.json()
      if(controller.signal.aborted)return
      const url='https://line.me/R/oaMessage/'+encodeURIComponent(OFFICIAL_LINE_BASIC_ID)+'/?'+encodeURIComponent(text)
      if(showQr)setQr({cart,url,expires,review})
      else window.location.assign(url)
    }catch{
      if(!controller.signal.aborted)setError('見積を準備できませんでした。接続をご確認ください。')
    }finally{request.current=null;setBusy(false)}
  }
  return <>
    <div className="fixed inset-x-3 bottom-[calc(4.6rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-md sm:bottom-6">
      <button className="flex w-full items-center justify-between gap-2 rounded-xl bg-zinc-900 px-5 py-4 font-bold text-white shadow-lg" onClick={()=>toggle(true)}>
        <span>査定内容を確認（{entries.length}種）</span>
        <span aria-live="polite" className="text-orange-300">{blocked ? '要確認' : yen(total)}</span>
      </button>
    </div>
    <Dialog open={open} onOpenChange={toggle}>
      <DialogContent key={visibleQr?'qr':'cart'} className="max-h-[90dvh] overflow-y-auto">
        {visibleQr ? <PhoneHandoff draft={visibleQr} count={items.length} total={total} back={()=>setQr(null)} /> : <>
        <DialogHeader>
          <DialogTitle>査定のお申し込み</DialogTitle>
          <DialogDescription>数量は数字をタップして変更できます。</DialogDescription>
        </DialogHeader>
        {unavailable ? <p role="alert">価格の確認が必要です。見積もりを閉じて価格表を再読み込みしてください。</p> : <>
          <ul className="divide-y">
            {entries.map(([id,row])=>{
              const p=available.get(id)
              return <li key={id} className="space-y-2 py-3 text-sm">
                <p className="font-bold wrap-anywhere">{p?.name ?? row.name}</p>
                {!p ? <p className="text-red-700">受付が終了しました。リストから外してください。</p>
                  : <p>{p.subcategory?.name}　{yen(p.price)}
                    {p.price !== row.price && <span className="ml-1 text-amber-800">選択時は{yen(row.price)}</span>}
                    {p.max_quantity === 1 && <span>（1枚まで）</span>}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <button className="rounded-lg border p-2" aria-label={row.name+'を削除'} onClick={()=>{update(id,0);if(entries.length===1)toggle(false)}}><Trash2 size={17} /></button>
                  {p && (row.qty > p.max_quantity ? <button className="underline" onClick={()=>update(id,p.max_quantity)}>上限の{p.max_quantity}点に変更</button> : <>
                    <Quantity name={row.name} qty={row.qty} max={p.max_quantity} update={qty=>update(id,qty)} />
                    <b className="ml-auto">{yen(row.qty*p.price)}</b>
                  </>)}
                </div>
              </li>
            })}
          </ul>
          {blocked ? <p role="alert">受付状況と数量をご確認ください。</p> : <>
            <p className="flex justify-between border-t pt-4 font-bold">買取予定額<span className="text-xl">{yen(total)}</span></p>
            <p className="text-sm leading-relaxed">
              {review ? '送信後に申込画面が開けます。' : '登録済みの方は、前回のお客様情報・振込先で受け付けます。'}
            </p>
            <details className="rounded-lg border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">{review ? '登録情報を確認・変更／法人申込' : chiba ? '千葉への発送も可能（同意済み）' : '登録情報の変更・法人申込・千葉への発送'}</summary>
              <div className="mt-3 space-y-3">
                <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-emerald-700" disabled={busy} checked={review}
                    onChange={e=>{setReview(e.target.checked);setChiba(false)}} />
                  登録情報を確認・変更する、または法人で申し込む
                </label>
                {!review && <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-emerald-700" disabled={busy} checked={chiba}
                    onChange={e=>setChiba(e.target.checked)} />
                  <span>千葉への発送も可能（任意・ヤマト運輸限定）
                    <span className="mt-1 block text-xs leading-relaxed text-zinc-600">千葉に決まった場合は、別法人の千葉が買取・振込を担当し、申込情報・振込先・本人確認結果を共有することに同意します。</span>
                  </span>
                </label>}
              </div>
            </details>
            <p className="text-center text-xs text-zinc-600">{sendGuide}</p>
            {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
            <SubmitButtons busy={busy} prepare={prepare} />
          </>}
        </>}
        <button className="py-1 text-sm underline" onClick={()=>toggle(false)}>商品選択に戻る</button>
        </>}
      </DialogContent>
    </Dialog>
  </>
}
