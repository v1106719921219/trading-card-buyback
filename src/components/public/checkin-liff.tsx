'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'
import { checkPriorEkyc, checkinFromLine, lookupStoreCustomerByLiff, reuseEkycForOrder } from '@/actions/pos-line-checkin'
import { KycFlow } from '@/app/(public)/kyc/kyc-flow'

declare global {
  interface Window {
    liff?: {
      init: (config: { liffId: string }) => Promise<void>
      isLoggedIn: () => boolean
      login: (config?: { redirectUri?: string }) => void
      getIDToken: () => string | null
      getProfile: () => Promise<{ displayName: string }>
    }
  }
}

type Stage = 'loading' | 'ready' | 'submitting' | 'kyc' | 'done' | 'error'

/**
 * 店舗専用 LINE の LIFF チェックイン画面（docs/pos/design.md 6.3 節、2026-12-03 本人確認の事前eKYC追加）。
 * QR から開くと LINE ログイン → 氏名・電話番号・職業・住所・生年月日を入れて送信 → そのまま
 * 本人確認（eKYC。通販と同じ画面・仕組みを店舗専用チャンネルで流用）まで一続きで済ませる。
 * 住所・生年月日はOCRに頼らず、ここで直接入力してもらう（2026-12-03 決定。eKYCは書類との照合だけに使う）。
 * 同じLINEアカウント・同じ氏名で過去に承認済みのeKYCがあれば、書類の再撮影なしで引き継ぐ。
 * 持込商品は受付でスタッフが入力するので、ここでは聞かない（2026-12-03 決定）。
 * 受付番号の控え（紙）はスタッフ側のPOSで印刷するので、ここでは番号の案内だけ出す。
 */
export function CheckinLiff({ liffId, storeName }: { liffId: string; storeName: string }) {
  const [stage, setStage] = useState<Stage>('loading')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [occupation, setOccupation] = useState('')
  const [address, setAddress] = useState('')
  const [birthDate, setBirthDate] = useState('')
  const [idToken, setIdToken] = useState<string | null>(null)
  const [orderNumber, setOrderNumber] = useState<string | null>(null)
  const [intakeNumber, setIntakeNumber] = useState<string | null>(null)
  const [sdkLoaded, setSdkLoaded] = useState(false)

  useEffect(() => {
    if (!sdkLoaded) return
    let cancelled = false
    ;(async () => {
      try {
        if (!window.liff) throw new Error('liff-missing')
        await window.liff.init({ liffId })
        if (cancelled) return
        if (!window.liff.isLoggedIn()) {
          window.liff.login()
          return
        }
        try {
          const profile = await window.liff.getProfile()
          if (!cancelled) setName((n) => n || profile.displayName || '')
        } catch {
          // プロフィールの scope が無ければ名前は空のまま（画面で入力してもらう）
        }
        // 前回チェックインした客なら、電話番号・職業（と、分かれば名前）を呼び出してあらかじめ入れておく
        const token = window.liff.getIDToken()
        if (token) {
          const prior = await lookupStoreCustomerByLiff(token)
          if (!cancelled && prior) {
            if (prior.name) setName(prior.name)
            if (prior.phone) setPhone(prior.phone)
            if (prior.occupation) setOccupation(prior.occupation)
            if (prior.address) setAddress(prior.address)
            if (prior.birthDate) setBirthDate(prior.birthDate)
          }
        }
        if (!cancelled) setStage('ready')
      } catch {
        if (!cancelled) {
          setError('LINEの初期化に失敗しました。LINEアプリ内のQR読み込みからやり直してください')
          setStage('error')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [sdkLoaded, liffId])

  async function submit() {
    if (!window.liff) return
    const token = window.liff.getIDToken()
    if (!token || !name.trim() || !address.trim() || !occupation.trim() || !birthDate) {
      setError(!token ? 'LINEのログイン状態を確認できませんでした' : 'お名前・住所・職業・生年月日を入力してください')
      setStage('error')
      return
    }
    setStage('submitting')
    const res = await checkinFromLine({ idToken: token, name, phone, occupation, address, birthDate })
    if (res.error || !res.intakeNumber || !res.orderNumber) {
      setError(res.error ?? 'チェックインできませんでした')
      setStage('error')
      return
    }
    setIdToken(token)
    setOrderNumber(res.orderNumber)
    setIntakeNumber(res.intakeNumber)

    // 過去に承認済みのeKYCがあれば、書類の再撮影なしでそのまま引き継ぐ
    const prior = await checkPriorEkyc(token, name)
    if (prior.verified) {
      const reused = await reuseEkycForOrder(res.orderNumber, token, name)
      if (reused.reused) {
        setStage('done')
        return
      }
    }
    setStage('kyc')
  }

  return (
    <>
      <Script src="https://static.line-scdn.net/liff/edge/2/sdk.js" strategy="afterInteractive" onLoad={() => setSdkLoaded(true)} />
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center gap-6 p-6 text-center">
        <h1 className="mt-6 text-xl font-bold">{storeName}</h1>

        {stage === 'loading' ? <p className="text-sm text-muted-foreground">読み込み中…</p> : null}

        {stage === 'ready' || stage === 'submitting' ? (
          <div className="w-full space-y-4 rounded-2xl border bg-card p-5 text-left">
            <h2 className="text-center font-bold">買取のチェックイン</h2>
            <label className="block text-sm">
              <span className="text-muted-foreground">お名前</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-3"
                placeholder="山本 拓也"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">電話番号（任意）</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                inputMode="tel"
                className="mt-1 h-11 w-full rounded-lg border px-3"
                placeholder="090-1234-5678"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">職業</span>
              <input
                value={occupation}
                onChange={(e) => setOccupation(e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-3"
                placeholder="会社員 / 学生 / 自営業 など"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">住所</span>
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-3"
                placeholder="山口県山口市〇〇1-2-3"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">生年月日</span>
              <input
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-3"
              />
            </label>
            <p className="text-xs text-muted-foreground">古物営業法に基づく本人確認のため、住所・職業・生年月日の入力をお願いしています。</p>
            <button
              type="button"
              onClick={submit}
              disabled={stage === 'submitting'}
              className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground disabled:opacity-60"
            >
              {stage === 'submitting' ? '送信中…' : 'チェックインして本人確認へ進む'}
            </button>
          </div>
        ) : null}

        {stage === 'kyc' && orderNumber && idToken ? (
          <div className="w-full">
            <div className="mb-4 rounded-xl border bg-muted/30 p-3 text-sm">
              受付番号 <span className="font-bold tabular-nums">{intakeNumber}</span> を発行しました。続けて本人確認をお願いします。
            </div>
            <KycFlow orderNumber={orderNumber} initialName={name} lineIdToken={idToken} onComplete={() => setStage('done')} />
          </div>
        ) : null}

        {stage === 'done' ? (
          <div className="w-full rounded-2xl border bg-card p-6">
            <p className="text-sm text-muted-foreground">受付番号</p>
            <p className="mt-1 text-4xl font-bold tabular-nums">{intakeNumber}</p>
            <p className="mt-4 text-sm">本人確認を受け付けました。商品とこの画面をスタッフにお見せください。順番にご案内します。</p>
          </div>
        ) : null}

        {stage === 'error' ? (
          <div className="w-full rounded-2xl border border-destructive/40 bg-destructive/5 p-5">
            <p className="text-sm">{error}</p>
          </div>
        ) : null}
      </div>
    </>
  )
}
