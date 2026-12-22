'use client'

import { useEffect, useRef, useState } from 'react'
import { CircleCheck, ArrowRight, MessageCircle, LoaderCircle } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { requestTransfer } from '@/actions/line-transfer'
import { transferLiff, transferConsent } from '@/lib/square-line/transfer-config'
import { OFFICIAL_LINE_BASIC_ID } from '@/lib/constants'
import { initLiff } from '@/lib/liff-client'

type Result = Awaited<ReturnType<typeof requestTransfer>>
type Screen = Result | {state:'loading'|'ready'}
const entry = 'https://liff.line.me/'+transferLiff
const primary = 'flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 py-4 text-center font-bold text-white hover:bg-emerald-800 disabled:opacity-65'
const secondary = 'block w-full py-3 text-center text-sm font-medium underline underline-offset-4'
const help = {
  register:'以前の申込が見つかりません。以前と同じLINEアカウントかご確認ください。初めての方はそのまま商品一覧に進めます。',
  verify:'本人確認の更新が必要です。次回のお申し込み時に画面の案内に沿ってお手続きください。',
  manual:'登録情報を自動で照合できませんでした。スタッフが確認しますので、下のボタンからご相談ください。',
  error:'登録情報を確認できませんでした。少し待ってからもう一度お試しください。',
  stale:'登録情報が変わったか、確認の有効期限が切れました。もう一度お試しください。'
}

// During the developer pilot only the original chat has staffed support.
// Never forward identity, order details or credentials in the URL.
function Support({state}:{state:Screen['state']}) {
  const reason = {
    register:'以前の申込が見つかりません。', verify:'本人確認について教えてください。',
    manual:'登録情報を照合できませんでした。', friend:'友だち追加で困っています。',
    login:'LINEで開けません。', error:'確認中にエラーが出ました。', stale:'もう一度試しても進めません。'
  }
  const message = '【引き継ぎの相談】'+(state in reason ? reason[state as keyof typeof reason] : '新しい公式LINEへの引き継ぎについて教えてください。')
  const url = 'https://line.me/R/oaMessage/'+encodeURIComponent(OFFICIAL_LINE_BASIC_ID)+'/?'+encodeURIComponent(message)
  return <div className="border-t border-stone-200 pt-4 text-sm">
    <a href={url} className="flex items-center justify-center gap-2 rounded-xl border border-zinc-300 px-3 py-3 font-bold">
      <MessageCircle size={18} aria-hidden />スタッフに相談する
    </a>
    <p className="mt-2 text-xs leading-5 text-zinc-600">これまでの公式LINEで相談文が開きます。「送信」を押してください。本人確認書類や口座番号は送らないでください。</p>
  </div>
}

export function TransferForm(){
  const [screen,setScreen]=useState<Screen>({state:'loading'})
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const mounted=useRef(false)
  useEffect(()=>{
    let active=true
    mounted.current=true
    async function start(){
      try {
        const auth=await initLiff(transferLiff)
        if (!active) return
        if (!auth.inLiff || !auth.idToken) {setScreen({state:'login'});return}
        const liff=(await import('@line/liff')).default
        // This is only a UI hint. The server verifies friendship again on each request.
        const friend=await Promise.race([
          liff.getFriendship().catch(()=>null),
          new Promise<null>(resolve=>setTimeout(()=>resolve(null),2500))
        ])
        if (active) setScreen({state:friend?.friendFlag===false?'friend':'ready'})
      } catch { if(active) setScreen({state:'error'}) }
    }
    void start()
    return ()=>{active=false;mounted.current=false}
  },[])

  useEffect(()=>{
    if(screen.state!=='friend') return
    let active=true
    async function refresh(){
      if(document.hidden || lock.current)return
      try{
        const liff=(await import('@line/liff')).default
        const friend=await liff.getFriendship()
        if(active && !lock.current && friend.friendFlag)setScreen({state:'ready'})
      }catch{ /* Keep the explicit continue button available. */ }
    }
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('focus',refresh)
    return ()=>{
      active=false
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('focus',refresh)
    }
  },[screen.state])

  async function run(){
    if(lock.current)return
    lock.current=true
    setBusy(true)
    try{
      const auth=await initLiff(transferLiff)
      const liff=(await import('@line/liff')).default
      const access=auth.inLiff && liff.getAccessToken()
      if(!auth.idToken || !access){setScreen({state:'login'});return}
      // A single explicit consent covers lookup and transfer. No personal data
      // lookup on mount, focus, friend addition or QR scan. Keep both server checks.
      const first=await requestTransfer(auth.idToken,access,transferConsent)
      if (!mounted.current) return
      const result=first.state==='confirm'
        ? await requestTransfer(auth.idToken,access,transferConsent,first.confirmation)
        : first
      setScreen(result.state==='confirm'?{state:'stale'}:result)
    }catch{setScreen({state:'error'})}
    finally{lock.current=false;setBusy(false)}
  }

  const state=screen.state
  const retry=state==='error'||state==='stale'
  const showConsent=state==='ready'||state==='friend'||retry
  const done=screen.state==='done'
  return <main className="min-h-screen bg-stone-50 px-4 py-6 text-zinc-900">
    <div className="mx-auto max-w-md">
      <p className="mb-5 text-xl font-black">買取<span className="text-orange-600">スクエア</span></p>
      <section aria-live="polite" aria-busy={busy} className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 leading-7 shadow-sm sm:p-6">
        <p className="text-xs font-bold text-emerald-800">新公式LINE　@880evcoq</p>
        {done && <CircleCheck size={44} className="text-emerald-700" aria-hidden />}
        <h1 className="text-2xl font-bold leading-snug tracking-tight">{done
          ? (screen.kycOnly?'本人確認を引き継ぎました':'引き継ぎが完了しました')
          : state==='friend'?'新しい公式LINEを友だち追加':state==='login'?'スマホのLINEで引き継ぐ':'登録情報の引き継ぎ'}</h1>
        {state==='loading' && <p role="status">LINEを確認しています…</p>}
        {state==='login' && <>
          <p>以前のお申し込みと同じLINEアカウントで開いてください。</p>
          <div className="hidden text-center sm:block">
            <QRCodeSVG value={entry} size={224} level="M" marginSize={4} role="img" aria-label="登録情報の引き継ぎ用QRコード" className="mx-auto" />
            <p className="text-sm">スマホでQRコードを読み取ってください。</p>
          </div>
          <a className={primary} href={entry}>LINEで開く <ArrowRight size={18} aria-hidden /></a>
        </>}
        {state==='friend' && <>
          <p>友だち追加またはブロック解除の後、この画面に戻ってください。</p>
          <a className={primary} href="https://line.me/R/ti/p/%40880evcoq" target="_blank" rel="noopener noreferrer">友だち追加・ブロック解除</a>
        </>}
        {state in help && <p className="rounded-lg bg-orange-50 p-3 text-sm leading-6">{help[state as keyof typeof help]}</p>}
        {showConsent && <>
          <p>以前の本人確認や住所・振込先を、次回の買取申込に使えます。ここでの入力は不要です。</p>
          <div className="space-y-2 rounded-xl bg-stone-50 p-4 text-sm leading-6">
            <p>次回の買取申込のため、登録情報を照合し、運営会社間で共有します。</p>
            <details>
              <summary className="cursor-pointer font-medium underline underline-offset-4">共有する情報と共有先</summary>
              <p className="mt-2">買取スクエア（東京・山口）と千葉の運営会社（別法人）が、個人のお客様の氏名・LINEの識別情報・本人確認結果・住所・振込先などを共有します。本人確認書類の画像は転送しません。</p>
              <p className="mt-2">通常の申込履歴がない場合は、本人確認と一致したキャンセル済みの申込情報を次回の確認用に使います。キャンセルは取り消されません。</p>
            </details>
          </div>
          <button className={primary} onClick={run} disabled={busy}>
            {busy?<><LoaderCircle className="animate-spin" size={18} aria-hidden />引き継いでいます…</>:<>同意して引き継ぐ <ArrowRight size={18} aria-hidden /></>}
          </button>
        </>}
        {done && <>
          <p>{screen.kycOnly?'次回のお申し込みで住所や振込先をご入力ください。本人確認の承認が有効であれば、再撮影は不要です。'
            :screen.reviewRequired?'次回のお申し込みで、住所と振込先をご確認ください。変更があればその場で修正できます。以前の申込はキャンセルのままです。'
            :'次回のお申し込みで、本人確認の状態を確認し、登録情報を自動入力します。'}</p>
          {screen.partial&&!screen.kycOnly&&<p className="text-sm">空欄の項目は次回のお申し込みでご入力ください。</p>}
          <a className={primary} href="https://kaitorisquare.com/prices">買取商品を見る <ArrowRight size={18} aria-hidden /></a>
        </>}
        {(showConsent||done)&&<p className="text-sm leading-6 text-zinc-600">進行中のお取引は、これまでの公式LINEでご案内します。再申込は不要です。</p>}
        {state!=='loading'&&!busy&&<>
          {state!=='login'&&!done&&<a className={secondary} href="https://kaitorisquare.com/prices">{showConsent?'引き継がずに商品一覧へ':'商品一覧へ'}</a>}
          {state==='ready'||done?<details className="text-sm">
            <summary className="cursor-pointer py-1 font-medium">引き継ぎでお困りの方</summary>
            <div className="mt-2"><Support state={state}/></div>
          </details>:<Support state={state}/>}
        </>}
      </section>
    </div>
  </main>
}
