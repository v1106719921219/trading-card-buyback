'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'
import { SignaturePad } from '@/components/admin/signature-pad'
import { getLineSigningInfo, signAgreementFromLine } from '@/actions/pos-checkout'
import { AGREEMENT_TEMPLATE, formatYen } from '@/lib/pos-buyback'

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

/** IDトークンの有効期限が切れていないか見る（査定確定から時間が経って開かれた場合、LIFFが古いトークンを返すことがある） */
function isExpired(idToken: string): boolean {
  try {
    const payload = JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()
  } catch {
    return true
  }
}

type Stage = 'loading' | 'ready' | 'submitting' | 'done' | 'error'

interface SigningInfo {
  storeName: string
  intakeNumber: string
  customerName: string
  items: { product_name: string; quantity: number; unit_price: number }[]
  total: number
  alreadySigned: boolean
}

/** 査定確定後にLINEで届くリンク先。明細・合計を確認し、その場で署名する（docs/pos/design.md 3.1 節 5） */
export function SignLiff({ liffId, orderNumber }: { liffId: string; orderNumber: string }) {
  const [stage, setStage] = useState<Stage>('loading')
  const [error, setError] = useState('')
  const [info, setInfo] = useState<SigningInfo | null>(null)
  const [idToken, setIdToken] = useState<string | null>(null)
  const [signature, setSignature] = useState<string | null>(null)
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
        const token = window.liff.getIDToken()
        if (!token) throw new Error('no-token')
        // 査定確定から時間が経ってから開かれた場合、LIFFが保持している古いIDトークンが期限切れのことがある。
        // 1回だけ画面を再読み込みしてliff.initをやり直し、新しいトークンを取り直す（2026-12-04 追加）
        if (isExpired(token)) {
          const key = `sign-liff-reloaded-${orderNumber}`
          if (!sessionStorage.getItem(key)) {
            sessionStorage.setItem(key, '1')
            window.location.reload()
            return
          }
          throw new Error('token-expired')
        }
        const res = await getLineSigningInfo(orderNumber, token)
        if (cancelled) return
        if (res.error || !res.storeName) {
          setError(res.error ?? '内容を確認できませんでした')
          setStage('error')
          return
        }
        setIdToken(token)
        setInfo(res as SigningInfo)
        setStage(res.alreadySigned ? 'done' : 'ready')
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error && e.message === 'token-expired'
              ? 'LINEのトーク画面に戻り、署名リンクをもう一度タップし直してください'
              : 'LINEの初期化に失敗しました。もう一度リンクを開き直してください'
          )
          setStage('error')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [sdkLoaded, liffId, orderNumber])

  async function submit() {
    if (!idToken || !signature) return
    setStage('submitting')
    const res = await signAgreementFromLine(orderNumber, idToken, signature)
    if (res.error) {
      setError(res.error)
      setStage('error')
      return
    }
    setStage('done')
  }

  return (
    <>
      <Script src="https://static.line-scdn.net/liff/edge/2/sdk.js" strategy="afterInteractive" onLoad={() => setSdkLoaded(true)} />
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center gap-6 p-6 text-center">
        {info ? <h1 className="mt-6 text-xl font-bold">{info.storeName}</h1> : null}

        {stage === 'loading' ? <p className="mt-10 text-sm text-muted-foreground">読み込み中…</p> : null}

        {(stage === 'ready' || stage === 'submitting') && info ? (
          <div className="w-full space-y-4 rounded-2xl border bg-card p-5 text-left">
            <h2 className="text-center font-bold">買取内容のご確認</h2>
            <p className="text-sm text-muted-foreground">受付番号 {info.intakeNumber} ・ {info.customerName} 様</p>
            <ul className="divide-y rounded-lg border text-sm">
              {info.items.map((it, i) => (
                <li key={i} className="flex items-center justify-between px-3 py-2">
                  <span>
                    {it.product_name} × {it.quantity}
                  </span>
                  <span className="tabular-nums">{formatYen(it.unit_price * it.quantity)}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between text-lg font-bold">
              <span>合計</span>
              <span className="tabular-nums">{formatYen(info.total)}</span>
            </div>
            <div className="rounded-lg bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
              {AGREEMENT_TEMPLATE.pledges.map((p, i) => (
                <p key={i}>・{p}</p>
              ))}
            </div>
            <div>
              <p className="mb-1 text-sm text-muted-foreground">署名（指で記入してください）</p>
              <div className="rounded-lg border bg-white">
                <SignaturePad onChange={setSignature} disabled={stage === 'submitting'} />
              </div>
            </div>
            <button
              type="button"
              onClick={submit}
              disabled={stage === 'submitting' || !signature}
              className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground disabled:opacity-60"
            >
              {stage === 'submitting' ? '送信中…' : '上記の内容に同意して署名する'}
            </button>
          </div>
        ) : null}

        {stage === 'done' ? (
          <div className="mt-10 w-full rounded-2xl border bg-card p-6">
            <p className="text-base font-bold">署名を受け付けました</p>
            <p className="mt-2 text-sm text-muted-foreground">スタッフが確認後、お支払いをご案内します。</p>
          </div>
        ) : null}

        {stage === 'error' ? (
          <div className="mt-10 w-full rounded-2xl border border-destructive/40 bg-destructive/5 p-5">
            <p className="text-sm">{error}</p>
          </div>
        ) : null}
      </div>
    </>
  )
}
