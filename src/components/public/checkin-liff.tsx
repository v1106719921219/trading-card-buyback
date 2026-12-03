'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'
import { checkinFromLine } from '@/actions/pos-line-checkin'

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

type Stage = 'loading' | 'ready' | 'submitting' | 'done' | 'error'

/**
 * 店舗専用 LINE の LIFF チェックイン画面（docs/pos/design.md 6.3 節）。
 * QR から開くと LINE ログイン → 氏名・電話番号（任意）を入れて送信するだけ。
 * 受付番号の控え（紙）はスタッフ側のPOSで印刷するので、ここでは番号の案内だけ出す。
 */
export function CheckinLiff({ liffId, storeName }: { liffId: string; storeName: string }) {
  const [stage, setStage] = useState<Stage>('loading')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [result, setResult] = useState<{ intakeNumber: string } | null>(null)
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
    const idToken = window.liff.getIDToken()
    if (!idToken) {
      setError('LINEのログイン状態を確認できませんでした')
      setStage('error')
      return
    }
    setStage('submitting')
    const res = await checkinFromLine({ idToken, name, phone })
    if (res.error || !res.intakeNumber) {
      setError(res.error ?? 'チェックインできませんでした')
      setStage('error')
      return
    }
    setResult({ intakeNumber: res.intakeNumber })
    setStage('done')
  }

  return (
    <>
      <Script src="https://static.line-scdn.net/liff/edge/2/sdk.js" strategy="afterInteractive" onLoad={() => setSdkLoaded(true)} />
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-6 p-6 text-center">
        <h1 className="text-xl font-bold">{storeName}</h1>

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
            <button
              type="button"
              onClick={submit}
              disabled={stage === 'submitting'}
              className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground disabled:opacity-60"
            >
              {stage === 'submitting' ? '送信中…' : 'チェックインする'}
            </button>
          </div>
        ) : null}

        {stage === 'done' && result ? (
          <div className="w-full rounded-2xl border bg-card p-6">
            <p className="text-sm text-muted-foreground">受付番号</p>
            <p className="mt-1 text-4xl font-bold tabular-nums">{result.intakeNumber}</p>
            <p className="mt-4 text-sm">商品とこの画面をスタッフにお見せください。順番にご案内します。</p>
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
