'use client'

import {useEffect,useState} from 'react'
import {Minus, Plus, Trash2, Search, CheckCircle} from 'lucide-react'
import {initLiff} from '@/lib/liff-client'
import {amount, yen, type Item} from '@/lib/square-line/estimate'
import {differences, quantities, revise, signature} from '@/lib/square-line/revisions'
import {loadRevision,submitRevision} from '@/actions/line-revision'

type Data=Exclude<Awaited<ReturnType<typeof loadRevision>>,{error:string}>
const title=(i:Item)=>[i.name,i.set,i.model].filter(Boolean).join(' ')
const clean=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s　]+/g,'')
export function ItemEditor({before,catalog,approved=false,save,cancel,busy,error,label}:{
  before:Item[];catalog:Item[];approved?:boolean;save:(items:Item[])=>void;cancel:()=>void;busy:boolean;error?:string;label:string
}){
  const [rows,setRows]=useState(()=>quantities(before))
  const [search,setSearch]=useState('')
  const [confirm,setConfirm]=useState(false)
  const [limit,setLimit]=useState(10)
  const source=new Map(before.map(i=>[i.id,i]))
  const live=new Map(catalog.map(i=>[i.id,i]))
  const update=(id:string,n:number)=>{
    const next=new Map(rows)
    if(n)next.set(id,n)
    else next.delete(id)
    setRows(next)
    setConfirm(false)
  }
  const items=revise(before,catalog,Array.from(rows),approved)
  const changes=items?differences(before,items):[]
  const choices=catalog.filter(i=>!rows.has(i.id)&&clean(title(i)+i.sub).includes(clean(search)))
  return <section className="space-y-4 rounded-xl border bg-white p-4 text-sm text-zinc-900">
    <h2 className="text-lg font-bold">{confirm?'変更内容の確認':'商品・数量を変更'}</h2>
    <p className="text-zinc-600">{approved?'承認済みの分は元の単価を維持し、追加分には現在の単価を適用します。再承認までは発送をお待ちください。':'変更時は現在の受付状況と単価で再計算します。'}</p>
    {!confirm&&<div className="space-y-2">
      <label className="flex items-center gap-2 rounded-lg border px-3"><Search size={18}/><input className="min-w-0 flex-1 py-3 text-base" type="search" placeholder="追加したい商品名・型番" aria-label="追加したい商品名・型番" value={search} onChange={e=>{setSearch(e.target.value);setLimit(10)}}/></label>
      <details open={!!search}><summary className="cursor-pointer py-2 font-bold">追加できる商品（{choices.length}件）</summary>
        <div className="max-h-64 overflow-auto">
          {choices.slice(0,limit).map(i=><button className="flex w-full items-center justify-between gap-3 border-b py-3 text-left" disabled={rows.size>=500} key={i.id} onClick={()=>{update(i.id,1);setSearch('')}}>
            <span><small>{i.sub}</small><br/>{title(i)}　{yen(i.price)}</span><b className="shrink-0 text-orange-800">＋ 追加</b></button>)}
          {choices.length>limit&&<button className="w-full p-2 underline" onClick={()=>setLimit(limit+20)}>さらに表示</button>}
        </div>
      </details>
    </div>}
    {!rows.size&&<p role="alert">商品を1点以上選択してください。すべて取り消す場合は公式LINEにご相談ください。</p>}
    {confirm&&<div className="rounded-lg bg-orange-50 p-3 text-orange-950">{changes.map((s,n)=><p key={n} className="py-1">{s}</p>)}</div>}
    <div className="divide-y">{Array.from(rows).map(([id,qty])=>{
      const i=source.get(id)??live.get(id)!
      const max=i.sub==='PSA10'?1:live.has(id)?9999:quantities(before).get(id)??1
      const prices=revise(before,catalog,[[id,qty]],approved)
      return <div key={id} className="space-y-1 py-3">
        <div className="text-xs text-zinc-600">{i.sub}</div><b>{title(i)}</b>
        {prices?prices.map(l=><p key={l.price} className="tabular-nums">{yen(l.price)} × {l.qty}点 ＝ {yen(l.price*l.qty)}</p>):<p className="text-red-700">受付状況が変わりました。削除して再度お選びください。</p>}
        {!confirm&&<div className="flex items-center gap-2 pt-1">
          <button className="rounded-lg border p-2.5 disabled:opacity-30" disabled={qty<=1} aria-label={i.name+'を減らす'} onClick={()=>update(id,qty-1)}><Minus size={17}/></button>
          <input key={qty} className="w-20 rounded-lg border p-2 text-center text-base" inputMode="numeric" aria-label={i.name+'の点数'} defaultValue={qty} onFocus={e=>e.target.select()} onBlur={e=>{
            const n=Number(e.currentTarget.value.normalize('NFKC'))
            if(Number.isInteger(n)&&n>=1&&n<=max)update(id,n)
            else e.currentTarget.value=String(qty)
          }}/>
          <button className="rounded-lg border p-2.5 disabled:opacity-30" disabled={qty>=max} aria-label={i.name+'を増やす'} onClick={()=>update(id,qty+1)}><Plus size={17}/></button>
          <button className="ml-auto flex items-center gap-1 p-2 text-red-800" onClick={()=>update(id,0)}><Trash2 size={16}/>削除</button>
        </div>}
      </div>
    })}</div>
    {items&&<div className="flex flex-wrap justify-between gap-2 border-t pt-4 font-bold"><span>買取予定額（計{items.reduce((s,i)=>s+i.qty,0)}点）</span><span>{yen(amount(before))} → <strong className="text-lg text-orange-800">{yen(amount(items))}</strong></span></div>}
    {error&&<p className="text-red-800" role="alert">{error}</p>}
    <button className="w-full rounded-lg bg-emerald-700 p-3 font-bold text-white disabled:opacity-40" disabled={busy||!items||!changes.length} onClick={()=>{if(confirm&&items)save(items);else {setConfirm(true);window.scrollTo(0,0)}}}>{busy?'送信中…':confirm?label:'変更内容を確認する'}</button>
    <button className="w-full py-2 underline" disabled={busy} onClick={()=>confirm?setConfirm(false):cancel()}>{confirm?'修正する':'変更をやめる'}</button>
  </section>
}
export function RevisionPage({token}:{token:string}){
  const [data,setData]=useState<Data>()
  const [auth,setAuth]=useState('')
  const [error,setError]=useState('')
  const [done,setDone]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    let live=true
    void initLiff().then(async l=>{
      if(!l.idToken)throw Error()
      const result=await loadRevision(token,l.idToken)
      if(!live)return
      if('error' in result)setError(result.error)
      else {setData(result);setAuth(l.idToken)}
    }).catch(()=>{if(live)setError('公式LINEからご本人のスマートフォンで開き直してください。')})
    return ()=>{live=false}
  },[token])
  async function save(items:Item[]){
    if(!data||busy)return
    setBusy(true);setError('')
    try{
      const res=await submitRevision(token,auth,data.version,Array.from(quantities(items)),signature(items))
      if('error' in res)setError(res.error)
      else {setDone(res.notice);window.scrollTo(0,0)}
    }catch{setError('通信結果を確認できません。再送前にLINEの案内をご確認ください。')}
    finally{setBusy(false)}
  }
  return <main className="mx-auto max-w-xl space-y-4 px-4 py-6">
    <h1 className="text-xl font-bold">買取スクエア　申込内容の変更</h1>
    {data&&<p>受付番号 {data.ref}　{data.order}</p>}
    {done?<div role="status" className="space-y-4 rounded-xl bg-emerald-50 p-5"><CheckCircle/>{done}</div>:data?
      <ItemEditor {...data} busy={busy} save={save} error={error} label={data.approved?'変更を申請する':'申込内容を変更する'} cancel={()=>setDone('変更せずに終了しました。LINEのトークにお戻りください。')}/>:
      <p role="status">{error||'申込内容を確認しています…'}</p>}
    <a href="https://line.me/R/oaMessage/%40215txiig/" className="block py-3 text-center underline">公式LINEでスタッフに相談する</a>
  </main>
}
