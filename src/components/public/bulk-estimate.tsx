'use client'

import { useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { combineRows, itemLabel, parseRows, type BulkRow } from '@/lib/square-line/bulk'
import { suggestEstimateProducts } from '@/actions/estimate-suggestions'
import type { ProductItem } from './use-public-catalog'
import type { Estimate } from './line-estimate'

const example = '蒼空ストリーム 2箱\nイーブイヒーローズ 2箱\nフェアリーライズ 1箱'
const yen = (n:number) => n.toLocaleString('ja-JP')+'円'
const primary = 'rounded-lg bg-zinc-900 px-4 py-3 text-sm font-bold text-white disabled:bg-zinc-400'

export function BulkEstimate({products,selected,add,disabled}:{
  products:ProductItem[]; selected:Estimate; add:(next:Estimate)=>void; disabled:boolean
}) {
  const [open,setOpen]=useState(false)
  const [input,setInput]=useState('')
  const [rows,setRows]=useState<BulkRow[]>([])
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [ai,setAi]=useState(true)
  const generation=useRef(0)
  const catalog = new Map(products.map(p=>[p.id,p]))
  const {next,count,total,error}=combineRows(rows,products,selected)
  const already = new Set(rows.filter(r=>selected[r.id]).map(r=>r.id)).size

  function reset() {
    generation.current++
    setBusy(false)
    setMessage('')
    setRows([])
  }
  async function read() {
    if(busy||disabled||!input.trim())return
    reset()
    const current=generation.current
    const parsed=parseRows(input,products)
    if(!parsed.length || parsed.length>500) {
      setMessage('商品名と数量を1〜500行で入力してください。')
      return
    }
    const missing=parsed.filter(r=>!r.ids.length && r.qty>0 && r.qty<=9999 &&
      r.name.length<=100 && !/\d+\s*\/|PSA\s*\d|シュリ(?:ンク)?(?:無|なし|無し)|[〒@]|住所|氏名|電話|https?:/i.test(r.name))
    if(ai && missing.length) {
      setBusy(true)
      const ids=await suggestEstimateProducts(missing.slice(0,30).map(r=>r.name)).catch(()=>[])
      if(current!==generation.current)return
      setBusy(false)
      if(!ids.length)setMessage('AIの候補を取得できませんでした。商品名を修正するか、一覧からお選びください。')
      else if(missing.length>30)setMessage('AIでの略称検索は先頭の30件までです。残りは商品名をご確認ください。')
      ids.forEach((id,i)=>{
        const product=id ? catalog.get(id) : null
        const asksBox=/(箱|box)$/i.test(missing[i].source)
        const asksCard=/枚$/.test(missing[i].source)
        const isBox=/BOX|ボックス/i.test(product?.subcategory?.name || '')
        if(id && product && !(asksBox && !isBox) && !(asksCard && isBox)) {
          missing[i].ids=[id]
          missing[i].ai=id
        }
      })
    }
    setRows(parsed)
  }
  function change(index:number,id:string) {
    setRows(prev=>prev.map((r,i)=>i===index?{...r,id}:r))
  }
  return <>
    <button type="button" disabled={disabled} onClick={()=>setOpen(true)}
      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-orange-300 bg-orange-50 px-4 text-sm font-bold text-orange-900 hover:bg-orange-100 disabled:opacity-50">
      <Sparkles size={16} aria-hidden />AI一括査定
    </button>
    <Dialog open={open} onOpenChange={v=>{if(!v)reset();setOpen(v)}}>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>AI一括査定</DialogTitle>
          <DialogDescription>{rows.length?'商品・区分・数量をご確認ください。単価は現在の買取価格です。':'商品名と数量を1行ずつ入力してください。表からの貼り付けもできます。'}</DialogDescription>
        </DialogHeader>
        {!rows.length ? <>
          <div className="flex items-center justify-between gap-3 text-sm">
            <label htmlFor="bulk-products" className="font-bold">商品名・数量</label>
            <button className="underline underline-offset-4" disabled={busy} onClick={()=>{reset();setInput(input?'':example)}}>{input?'入力をクリア':'入力例を試す'}</button>
          </div>
          <textarea id="bulk-products" rows={6} maxLength={16000} className="w-full resize-y rounded-lg border p-3 text-base leading-7 outline-orange-500"
            value={input} disabled={busy} placeholder={example} onChange={e=>{setInput(e.target.value);setMessage('')}} />
          <p className="text-xs leading-5 text-zinc-600">カードは型番やPSAの有無もご記入ください。氏名・住所・電話番号などは入力しないでください。</p>
          <label className="flex items-start gap-2 text-xs leading-5">
            <input className="mt-0.5 size-4 shrink-0 accent-orange-600" type="checkbox" checked={ai} disabled={busy} onChange={e=>setAi(e.target.checked)} />
            一致しない商品名を外部AI（Claude）に送って候補を探す（最大30件）
          </label>
          {message&&<p role="alert" className="text-sm text-red-700">{message}</p>}
          <button className={primary} disabled={disabled||busy||!input.trim()} onClick={read}>{busy?'商品を照合中…':'まとめて査定する'}</button>
        </> : <>
          {message&&<p role="status" className="text-sm text-amber-800">{message}</p>}
          <div className="max-h-[43dvh] min-w-0 divide-y overflow-y-auto border-y">
            {rows.map((r,i)=>{
              const p=catalog.get(r.id)
              const valid=Number.isSafeInteger(r.qty)&&r.qty>=1&&r.qty<=9999
              return <div key={i} className="min-w-0 space-y-1.5 py-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="break-all text-xs text-zinc-600">{i+1}. {r.source}</span>
                  <button className="shrink-0 text-xs underline" aria-label={r.source+'を除外'} onClick={()=>{if(rows.length===1)reset();else setRows(rows.filter((_,n)=>n!==i))}}>除外</button>
                </div>
                {!valid ? <p className="text-orange-800">数量を1〜9,999で入力してください。</p> :
                  !r.ids.length ? <p className="text-orange-800">商品を特定できません。入力を修正するか、この行を除外してください。</p> :
                  (r.ids.length>1||r.ai||!p) ? <select aria-label={r.source+'の商品候補'} value={r.id}
                    className="w-full min-w-0 rounded-md border p-2 text-sm" onChange={e=>change(i,e.target.value)}>
                    <option value="">{r.ai?'AIの候補を確認して選択':'商品・区分を選択してください'}</option>
                    {r.ids.map(id=>{const c=catalog.get(id);return c?<option key={id} value={id}>{itemLabel(c)}　{yen(c.price)}</option>:null})}
                  </select> : null}
                {p&&valid&&<>
                  <p className="font-bold wrap-anywhere">{itemLabel(p)}</p>
                  <div className="flex flex-wrap justify-between gap-2"><span>{yen(p.price)} × {r.qty.toLocaleString('ja-JP')}点</span><b>{yen(p.price*r.qty)}</b></div>
                </>}
              </div>
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
            <span className="text-sm">{error?'確認済みの小計':'買取予定額'}（今回 {count}点）</span>
            <span className="text-xl text-orange-800">{yen(total)}</span>
          </div>
          {already>0&&<p className="text-sm">選択済みの{already}種類は、既存の数量に今回の分を加算します。</p>}
          {(disabled||error)&&<p role="alert" className="text-sm text-red-700">{disabled?'価格を確認できません。再読み込みしてください。':error}</p>}
          <button className={primary} disabled={disabled||!!error||!count} onClick={()=>{
            if(error||disabled||!count)return
            reset();setInput('');setOpen(false);add(next)
          }}>見積に追加して確認する</button>
          <button className="text-sm underline" onClick={reset}>入力を修正する</button>
        </>}
      </DialogContent>
    </Dialog>
  </>
}
