'use client'
import {useEffect,useState,useCallback,useRef} from 'react'
import {getEstimates,decideEstimate} from '@/actions/line-estimates'
import {amount,branches,reference,rejectionText,yen,type EstimateDecision,type Branch} from '@/lib/square-line/estimate'
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog'
import {toast} from 'sonner'

export function LineEstimates(){
  const [rows,setRows]=useState<Awaited<ReturnType<typeof getEstimates>>>(null)
  const [busy,setBusy]=useState(false)
  const [failed,setFailed]=useState(false)
  const [pending,setPending]=useState<{id:string;place:Branch;left:number}|null>(null)
  const [rejectId,setRejectId]=useState<string|null>(null)
  const rejecting=rows?.find(r=>r.id===rejectId&&!r.retry)
  const lock=useRef(false)
  const refresh=useCallback(async()=>{
    try{setRows(await getEstimates());setFailed(false)}
    catch{setFailed(true)}
  },[])
  useEffect(()=>{
    void refresh()
    const timer=setInterval(()=>{if(!document.hidden&&!lock.current)void refresh()},60000)
    return ()=>clearInterval(timer)
  },[refresh])
  const submit=useCallback(async(id:string,place:EstimateDecision)=>{
    if(lock.current)return
    lock.current=true
    setBusy(true)
    try{
      const result=await decideEstimate(id,place)
      if(result.error)toast.error(result.error)
      else if(place==='reject'||place==='reject_silent')toast.success(place==='reject'?'非承認にし、LINEに通知しました。':'通知せず非承認にしました。')
      else toast.success(place==='close'?'個別対応に変更しました。':branches[place].name+'の案内をLINEに送信しました。')
    }catch{toast.error('処理結果をご確認ください。')}
    finally{await refresh();setBusy(false);lock.current=false}
  },[refresh])
  useEffect(()=>{
    if(!pending)return
    const timer=setTimeout(()=>{
      if(pending.left>1)setPending({...pending,left:pending.left-1})
      else {setPending(null);void submit(pending.id,pending.place)}
    },1000)
    return ()=>clearTimeout(timer)
  },[pending,submit])
  if(!rows&&!failed)return null
  return <section className="mb-4 rounded-xl border bg-white p-4 text-zinc-900" id="line-estimates">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold">LINE査定　{failed?'取得エラー':'承認待ち '+rows?.length+'件'}</h2>
      <div className="flex items-center gap-4 text-sm">
        <a className="underline" href="/line-estimate" target="_blank" rel="noopener">お客様用の見積ページ</a>
        <button className="rounded-lg border px-3 py-2" disabled={busy||!!pending} onClick={refresh}>一覧を更新</button>
      </div>
    </div>
    {rows && !failed && <p className="mt-2 text-sm text-zinc-600">専用の見積ページからLINEで届いた依頼を23時間表示します。通常のトークは従来どおり個別にご対応ください。</p>}
    {failed&&<p role="alert">受付を取得できません。一覧を更新してください。</p>}
    {!failed&&rows?.map(r=><div key={r.id} className="mt-3 space-y-2 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-1 text-emerald-900">
            <span className="shrink-0 text-xs font-medium">LINE名</span>
            <bdi className="min-w-0 font-bold wrap-anywhere">{r.lineName??'未取得'}</bdi>
          </span>
          <b>受付 {reference(r.id)}</b>
          <span className="text-xs">{r.submitted?'申込済み・承認後に発送先を通知':'旧受付・承認後に申込リンクを通知'}</span>
          <span className="text-xs text-zinc-600">{new Date(r.time).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})}</span>
        </div>
        <b className="tabular-nums">{yen(amount(r.items))}</b>
      </div>
      <ul className="max-h-56 overflow-auto">{r.items.map(i=><li key={i.id}>{i.sub}　{i.name} {i.set} {i.model}　{yen(i.price)} × {i.qty}点 ＝ {yen(i.price*i.qty)}</li>)}</ul>
      {pending?.id===r.id?<div role="status">{branches[pending.place].name}で承認　{pending.left}秒後にLINE送信
        <button className="ml-2 rounded-lg border p-3 font-bold" onClick={()=>setPending(null)}>取り消す</button></div>:
        <>{r.retry&&<p>送信結果をトークでご確認ください。</p>}
        <div className="flex flex-wrap gap-2">
          {!r.retryReject&&(Object.keys(branches) as Branch[]).filter(p=>(p!=='chiba'||r.canChiba)&&(!r.retry||r.retry===p)).map(place=>
            <button key={place} disabled={busy||!!pending} className="rounded-lg bg-zinc-900 px-4 py-3 font-bold text-white disabled:opacity-50" onClick={()=>setPending({id:r.id,place,left:3})}>{branches[place].name}で{r.retry?'再試行':'承認'}</button>)}
          {!r.retry&&!r.retryReject&&<button className="rounded-lg border px-3 py-2" disabled={busy||!!pending} onClick={()=>{
            if(confirm('受付 '+reference(r.id)+' を一覧から外して個別対応にしますか？ LINEは送信されません。'))void submit(r.id,'close')
          }}>個別対応にする</button>}
          {!r.retry&&<button type="button" disabled={busy||!!pending} onClick={()=>setRejectId(r.id)}
            className="rounded-lg border border-red-300 bg-white px-4 py-2 font-bold text-red-700 hover:bg-red-50 disabled:opacity-50">
            {r.retryReject?'非承認通知を再試行':'非承認'}
          </button>}
        </div></>}
    </div>)}
    <Dialog open={!!rejecting&&!failed} onOpenChange={open=>{if(!open)setRejectId(null)}}>
      {rejecting&&<DialogContent className="max-h-[90dvh] overflow-y-auto text-zinc-900">
        <DialogTitle>{rejecting.retryReject?'非承認通知を再試行しますか？':'この査定を非承認にしますか？'}</DialogTitle>
        <DialogDescription>
          {rejecting.retryReject?'送信結果が不明です。先にLINEのトークをご確認ください。':'承認待ち一覧から外れます。申込リンクや発送先は送信しません。'}
        </DialogDescription>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-100 p-3 text-sm">
          <div className="min-w-0"><div>受付 {reference(rejecting.id)}</div>
            <bdi className="font-bold wrap-anywhere">{rejecting.lineName??'LINE名未取得'}</bdi></div>
          <b>{yen(amount(rejecting.items))}</b>
        </div>
        <div className="text-sm">
          <p className="mb-2 font-bold">LINEでお知らせする場合の文面</p>
          <p className="whitespace-pre-line rounded-lg border p-3 leading-relaxed">{rejectionText(rejecting.id)}</p>
        </div>
        <div className="grid gap-2">
          <button type="button" className="rounded-lg border p-3 font-bold" onClick={()=>setRejectId(null)}>キャンセル</button>
          <button type="button" className="rounded-lg bg-red-700 p-3 font-bold text-white" disabled={busy||!!pending}
            onClick={()=>{setRejectId(null);void submit(rejecting.id,'reject')}}>
            {rejecting.retryReject?'非承認通知を再試行':'LINEでお知らせして非承認'}
          </button>
          {!rejecting.retryReject&&<button type="button" className="rounded-lg border border-red-300 p-3 font-bold text-red-700" disabled={busy||!!pending}
            onClick={()=>{setRejectId(null);void submit(rejecting.id,'reject_silent')}}>通知せず非承認</button>}
        </div>
      </DialogContent>}
    </Dialog>
  </section>
}
