'use client'

import { useState } from 'react'
import { Minus, Plus, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type {ProductItem as QuoteProduct} from './use-public-catalog'
import { OFFICIAL_LINE_BASIC_ID } from '@/lib/constants'


export type Estimate = Record<string, { name: string; qty: number; price: number }>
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
  const entries = Object.entries(selected)
  if (!entries.length) return null
  const available = new Map(products.map(p => [p.id, p]))
  const items = entries.flatMap(([id, row]) => {
    const product = available.get(id)
    return product && row.qty <= product.max_quantity ? [{ product, quantity: row.qty }] : []
  })
  const total = items.reduce((sum, {product, quantity}) => sum + product.price * quantity, 0)
  const blocked = unavailable || items.length !== entries.length
  async function prepare(){
    if(busy||blocked)return
    setBusy(true)
    setError('')
    try{
      const response=await fetch('/api/public/line-estimate',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(items.map(({product:p,quantity})=>[p.id,quantity,p.price]))})
      if(!response.ok){
        setError(response.status===409?'価格か受付状況が変わりました。価格表を更新してください。':'見積番号を発行できませんでした。少し待ってからお試しください。')
        return
      }
      const {text}=await response.json()
      window.location.assign('https://line.me/R/oaMessage/'+encodeURIComponent(OFFICIAL_LINE_BASIC_ID)+'/?'+encodeURIComponent(text))
    }catch{setError('LINEを開けませんでした。接続をご確認ください。')}
    finally{setBusy(false)}
  }
  return <>
    <div className="fixed inset-x-3 bottom-[calc(4.6rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-md sm:bottom-6">
      <button className="flex w-full items-center justify-between gap-2 rounded-xl bg-zinc-900 px-5 py-4 font-bold text-white shadow-lg" onClick={()=>setOpen(true)}>
        <span>査定内容を確認（{entries.length}種）</span>
        <span aria-live="polite" className="text-orange-300">{blocked ? '要確認' : yen(total)}</span>
      </button>
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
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
                  <button className="rounded-lg border p-2" aria-label={row.name+'を削除'} onClick={()=>{update(id,0);if(entries.length===1)setOpen(false)}}><Trash2 size={17} /></button>
                  {p && (row.qty > p.max_quantity ? <button className="underline" onClick={()=>update(id,p.max_quantity)}>上限の{p.max_quantity}点に変更</button> : <>
                    <Quantity name={row.name} qty={row.qty} max={p.max_quantity} update={qty=>update(id,qty)} />
                    <b className="ml-auto">{yen(row.qty*p.price)}</b>
                  </>)}
                </div>
              </li>
            })}
          </ul>
          {blocked ? <p role="alert">受付状況と数量をご確認ください。</p> : <>
            <p className="flex justify-between border-t pt-4 font-bold">概算合計<span className="text-xl">{yen(total)}</span></p>
            <p className="text-sm leading-relaxed">公式LINEに見積番号・種類数・概算合計が入ります。内容を変えずに1時間以内に「送信」を押してください。</p>
            <p className="text-sm">まだ買取は確定しません。スタッフからご案内する申込手続きが完了するまで、発送はお待ちください。</p>
            {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
            <button disabled={busy} className="rounded-lg bg-emerald-700 p-3 text-center font-bold text-white disabled:opacity-50" onClick={prepare}>{busy?'見積番号を発行中…':'LINEで査定を申し込む'}</button>
          </>}
        </>}
        <button className="py-1 text-sm underline" onClick={()=>setOpen(false)}>商品選択に戻る</button>
      </DialogContent>
    </Dialog>
  </>
}
