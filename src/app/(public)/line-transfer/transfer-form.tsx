'use client'

import { useEffect, useRef, useState } from 'react'
import { requestTransfer } from '@/actions/line-transfer'
import { transferLiff, transferConsent } from '@/lib/square-line/transfer-config'
import { initLiff } from '@/lib/liff-client'

type Result=Awaited<ReturnType<typeof requestTransfer>>
const primary='block w-full rounded-xl bg-emerald-700 px-4 py-4 text-center font-bold text-white disabled:opacity-45'
const secondary='block w-full text-center text-sm font-medium underline underline-offset-4 py-3'
const explanation={
  register:'引き継げる申込や本人確認の記録が見つかりませんでした。以前の本人確認と同じLINEアカウントでお試しください。初めての方は申込時にお客様情報をご登録ください。',
  verify:'再利用できる本人確認の記録を確認できませんでした。申込画面で本人確認のご案内をご確認ください。',
  manual:'登録情報を自動で照合できませんでした。新しい公式LINEで「引き継ぎの相談」とお送りください。本人確認書類や口座番号はトークに送らないでください。',
  error:'現在、登録情報を確認できません。しばらくしてからもう一度お試しください。',
  stale:'登録内容が変わったか、確認の有効期限が切れました。もう一度照合してください。',
  login:'以前ご利用のLINEアプリから引き継ぎ画面を開き直してください。',
  friend:'買取スクエア（@880evcoq）を友だち追加するか、ブロックを解除してから再度確認してください。'
}

export function TransferForm(){
  const [consent,setConsent]=useState(false)
  const [result,setResult]=useState<Result|null>(null)
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const [started,setStarted]=useState(false)
  useEffect(()=>{
    let active=true
    initLiff(transferLiff).then(auth=>{
      if (!active) return
      if (!auth.inLiff || !auth.idToken) setResult({state:'login'})
      setStarted(true)
    })
    return ()=>{active=false}
  },[])
  async function run(){
    if(lock.current||!consent)return
    lock.current=true
    setBusy(true)
    try{
      const auth=await initLiff(transferLiff)
      const liff=(await import('@line/liff')).default
      const access=auth.inLiff && liff.getAccessToken()
      if(!auth.idToken || !access){setResult({state:'login'});return}
      setResult(await requestTransfer(auth.idToken,access,transferConsent,
        result?.state==='confirm'?result.confirmation:undefined))
    }catch{setResult({state:'error'})}
    finally{lock.current=false;setBusy(false)}
  }
  const done=result?.state==='done'
  const confirm=result?.state==='confirm'
  const kycOnly=(done || confirm) && result.kycOnly
  return <main className="min-h-screen bg-stone-50 px-4 py-8 text-zinc-900">
    <div className="mx-auto max-w-lg">
      <p className="mb-6 text-xl font-black">買取<span className="text-orange-600">スクエア</span></p>
      <section className="space-y-5 rounded-2xl border border-stone-200 bg-white p-6 leading-7 shadow-sm" aria-live="polite">
        <p className="text-xs font-bold text-emerald-800">新公式LINE　@880evcoq</p>
        <h1 className="text-2xl font-bold tracking-tight">{kycOnly
          ? (done?'本人確認を引き継ぎました':'本人確認の記録が見つかりました')
          : (done?'引き継ぎが完了しました':confirm?'登録情報を確認できました':'登録情報の引き継ぎ')}</h1>
        {!started?<p role="status">LINEの認証を確認しています…</p>:result?.state==='done'||result?.state==='confirm'?<>
          {result.reviewRequired?<p>{done
            ? '次回のお申し込みで住所や振込先をご確認ください。変更があれば、その場で修正できます。'
            : '本人確認済みのキャンセル分から、住所や振込先などを次回の申込画面に自動入力します。元のお申し込みはキャンセルのままです。'}</p>
            :kycOnly?<p>{done
            ? '次回のお申し込みで住所や振込先をご入力ください。本人確認の承認が有効であれば、再撮影は不要です。'
            : '本人確認の記録だけを引き継げます。住所や振込先は次回のお申し込み時にご入力ください。'}</p>
            :<p>{done?'次回のお申し込みで、本人確認の状態を再確認して登録情報を自動入力します。':'以前の本人確認記録と照合できました。住所や振込先を次回の申し込みに利用します。'}</p>}
          {result.partial&&!kycOnly&&<p className="rounded-lg bg-orange-50 p-3 text-sm">不足している項目は申込画面でご入力ください。</p>}
          <p className="text-sm text-zinc-600">進行中のお取引は、これまでの公式LINEでご案内します。ここでは新しい買取申込は行いません。</p>
          {done?<a className={primary} href="https://kaitorisquare.com/prices">買取商品を見る</a>:<>
            <button className={primary} onClick={run} disabled={busy}>{busy?'確認中…':kycOnly?'本人確認を引き継ぐ':'登録情報を引き継ぐ'}</button>
            <button className={secondary} disabled={busy} onClick={()=>{setConsent(false);setResult(null)}}>今は引き継がない</button>
          </>}
        </>:result?<>
          <p>{explanation[result.state]}</p>
          {result.state==='friend'&&<a className={primary} href="https://line.me/R/ti/p/%40880evcoq" target="_blank" rel="noopener noreferrer">友だち追加・ブロック解除</a>}
          {result.state==='manual'&&<a className={primary} href="https://line.me/R/oaMessage/%40880evcoq/">公式LINEを開く</a>}
          {result.state==='login'?<a className={primary} href={'https://liff.line.me/'+transferLiff}>LINEで開く</a>:
           <button className={secondary} disabled={busy} onClick={()=>setResult(null)}>確認画面に戻る</button>}
          <a className={secondary} href="https://kaitorisquare.com/prices">商品一覧へ</a>
        </>:<>
          <p>以前の買取申込と同じLINEで、本人確認の記録・住所・振込先を照合します。個人のお客様が対象です。</p>
          <div className="space-y-2 rounded-lg bg-stone-50 p-4 text-sm">
            <p>引き継ぎに必要な氏名・LINEの識別情報・本人確認結果・住所・振込先などを共有し、次回のお申し込みに利用します。本人確認書類の画像は転送しません。</p>
            <details>
              <summary className="cursor-pointer underline underline-offset-4">情報の共有先を確認する</summary>
              <p className="mt-2">買取スクエア（東京・山口）と千葉の運営会社（別法人）です。</p>
            </details>
          </div>
          <label className="flex items-start gap-3 text-sm font-medium">
            <input type="checkbox" className="mt-1 size-5 shrink-0 accent-emerald-700" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/>
            上記の情報共有と登録情報の利用に同意します
          </label>
          <button className={primary} disabled={!consent||busy} onClick={run}>{busy?'照合しています…':'以前の登録情報を確認する'}</button>
          <a className={secondary} href="https://kaitorisquare.com/prices">引き継がずに商品一覧へ</a>
        </>}
      </section>
    </div>
  </main>
}
