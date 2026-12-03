'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'
import { checkPriorEkyc, checkinFromLine, lookupAddressByZipcode, lookupStoreCustomerByLiff, reuseEkycForOrder } from '@/actions/pos-line-checkin'
import { KycFlow } from '@/app/(public)/kyc/kyc-flow'
import { OCCUPATIONS } from '@/lib/constants'

const OCCUPATION_PRESETS = OCCUPATIONS.slice(0, -1)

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

// 'quick': 本人確認済みのリピーターは、前回の内容を見せて1タップでチェックインできる（2026-12-03 追加）
type Stage = 'loading' | 'ready' | 'quick' | 'kyc' | 'done' | 'error'

/**
 * 店舗専用 LINE の LIFF チェックイン画面（docs/pos/design.md 6.3 節、2026-12-03 本人確認の事前eKYC追加）。
 * QR から開くと LINE ログイン → 氏名・電話番号・職業・住所・生年月日を入れて送信 → そのまま
 * 本人確認（eKYC。通販と同じ画面・仕組みを店舗専用チャンネルで流用）まで一続きで済ませる。
 * 住所・生年月日はOCRに頼らず、ここで直接入力してもらう（2026-12-03 決定。eKYCは書類との照合だけに使う）。
 * 同じLINEアカウント・同じ氏名で過去に承認済みのeKYCがあれば、書類の再撮影なしで引き継ぐ。
 * 持込商品は受付でスタッフが入力するので、ここでは聞かない（2026-12-03 決定）。
 * 受付番号の控え（紙）はスタッフ側のPOSで印刷するので、ここでは番号の案内だけ出す。
 */
const currentYear = new Date().getFullYear()
// 18歳未満はLINE事前チェックイン不可なので、選べる年もそこに合わせて絞る（入力ミスも防げる）
const BIRTH_YEARS = Array.from({ length: 83 }, (_, i) => currentYear - 18 - i)
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate()
}

export function CheckinLiff({ liffId, storeName }: { liffId: string; storeName: string }) {
  const [stage, setStage] = useState<Stage>('loading')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [occupation, setOccupation] = useState('')
  // 住所は「郵便番号→自動補完される都道府県〜町域」と「番地・建物名」の2段に分ける（住所入力を楽にする。2026-12-03 追加）
  const [zipcode, setZipcode] = useState('')
  const [addressPrefix, setAddressPrefix] = useState('')
  const [addressDetail, setAddressDetail] = useState('')
  const [zipLookup, setZipLookup] = useState<'idle' | 'loading' | 'done' | 'notfound'>('idle')
  // 生年月日はLINEアプリ内の日付ホイール（今日の日付からの大量スクロールが必要）を避け、年/月/日の選択式にする
  const [birthYear, setBirthYear] = useState('')
  const [birthMonth, setBirthMonth] = useState('')
  const [birthDay, setBirthDay] = useState('')
  const [idToken, setIdToken] = useState<string | null>(null)
  const [orderNumber, setOrderNumber] = useState<string | null>(null)
  const [intakeNumber, setIntakeNumber] = useState<string | null>(null)
  const [sdkLoaded, setSdkLoaded] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const occupationSelectValue = occupation
    ? (OCCUPATION_PRESETS.includes(occupation as typeof OCCUPATION_PRESETS[number]) ? occupation : 'その他')
    : ''

  const address = `${addressPrefix}${addressDetail}`.trim()
  const birthDate = birthYear && birthMonth && birthDay
    ? `${birthYear}-${birthMonth.padStart(2, '0')}-${birthDay.padStart(2, '0')}`
    : ''
  const dayOptions = birthYear && birthMonth
    ? Array.from({ length: daysInMonth(Number(birthYear), Number(birthMonth)) }, (_, i) => i + 1)
    : Array.from({ length: 31 }, (_, i) => i + 1)

  useEffect(() => {
    // 郵便番号が7桁になったら自動で住所を引く
    const digits = zipcode.replace(/[^\d]/g, '')
    if (digits.length !== 7) {
      setZipLookup('idle')
      return
    }
    let cancelled = false
    setZipLookup('loading')
    ;(async () => {
      const result = await lookupAddressByZipcode(digits)
      if (cancelled) return
      if (result) {
        setAddressPrefix(result.address)
        setZipLookup('done')
      } else {
        setZipLookup('notfound')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [zipcode])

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
        let priorComplete = false
        if (token) {
          const prior = await lookupStoreCustomerByLiff(token)
          if (!cancelled && prior) {
            if (prior.name) setName(prior.name)
            if (prior.phone) setPhone(prior.phone)
            if (prior.occupation) setOccupation(prior.occupation)
            // 前回の住所は郵便番号と番地が分かれていないので、そのまま番地欄に入れておく（本人が確認・修正できる）
            if (prior.address) setAddressDetail(prior.address)
            if (prior.birthDate) {
              const [y, m, d] = prior.birthDate.split('-')
              if (y && m && d) {
                setBirthYear(y)
                setBirthMonth(String(Number(m)))
                setBirthDay(String(Number(d)))
              }
            }
            priorComplete = !!(prior.name && prior.occupation && prior.address && prior.birthDate)
          }
          // 本人確認とチェックインは別の処理（2026-12-03 決定）。必要項目が前回の内容で揃っていて、かつ
          // 過去に承認済みのeKYCがあるリピーターは、入力フォームを出さず1タップでチェックインできるようにする
          if (!cancelled && priorComplete && prior?.name) {
            const ekyc = await checkPriorEkyc(token, prior.name)
            if (!cancelled && ekyc.verified) {
              setStage('quick')
              return
            }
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
    setSubmitting(true)
    const res = await checkinFromLine({ idToken: token, name, phone, occupation, address, birthDate })
    if (res.error || !res.intakeNumber || !res.orderNumber) {
      setSubmitting(false)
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
        setSubmitting(false)
        setStage('done')
        return
      }
    }
    setSubmitting(false)
    setStage('kyc')
  }

  return (
    <>
      <Script src="https://static.line-scdn.net/liff/edge/2/sdk.js" strategy="afterInteractive" onLoad={() => setSdkLoaded(true)} />
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center gap-6 p-6 text-center">
        <h1 className="mt-6 text-xl font-bold">{storeName}</h1>

        {stage === 'loading' ? <p className="text-sm text-muted-foreground">読み込み中…</p> : null}

        {stage === 'quick' ? (
          <div className="w-full space-y-4 rounded-2xl border bg-card p-5 text-left">
            <h2 className="text-center font-bold">買取のチェックイン</h2>
            <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
              本人確認済みです。前回の内容でチェックインできます。
            </div>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">お名前</dt>
                <dd className="font-medium">{name}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">職業</dt>
                <dd className="font-medium">{occupation}</dd>
              </div>
              <div className="flex justify-between gap-3 text-right">
                <dt className="text-muted-foreground shrink-0">住所</dt>
                <dd className="font-medium">{address}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">生年月日</dt>
                <dd className="font-medium">{birthDate}</dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={submit}
              disabled={submitting}
              className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground disabled:opacity-60"
            >
              {submitting ? '送信中…' : 'この内容でチェックインする'}
            </button>
            <button
              type="button"
              onClick={() => setStage('ready')}
              disabled={submitting}
              className="w-full text-center text-sm text-muted-foreground underline disabled:opacity-60"
            >
              情報を変更する
            </button>
          </div>
        ) : null}

        {stage === 'ready' ? (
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
              <select
                value={occupationSelectValue}
                onChange={(e) => setOccupation(e.target.value === 'その他' ? '' : e.target.value)}
                className="mt-1 h-11 w-full rounded-lg border px-3"
              >
                <option value="">選択してください</option>
                {OCCUPATIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
              {occupationSelectValue === 'その他' ? (
                <input
                  value={occupation}
                  onChange={(e) => setOccupation(e.target.value)}
                  className="mt-2 h-11 w-full rounded-lg border px-3"
                  placeholder="職業を入力してください"
                />
              ) : null}
            </label>
            <div className="space-y-2 text-sm">
              <span className="text-muted-foreground">住所</span>
              <label className="block">
                <span className="text-xs text-muted-foreground">郵便番号（半角数字7桁）</span>
                <input
                  value={zipcode}
                  onChange={(e) => setZipcode(e.target.value)}
                  inputMode="numeric"
                  maxLength={8}
                  className="mt-1 h-11 w-full rounded-lg border px-3"
                  placeholder="7540000"
                />
                {zipLookup === 'loading' ? <p className="mt-1 text-xs text-muted-foreground">住所を検索中…</p> : null}
                {zipLookup === 'notfound' ? (
                  <p className="mt-1 text-xs text-muted-foreground">郵便番号から住所が見つかりませんでした。下に直接入力してください</p>
                ) : null}
              </label>
              <label className="block">
                <span className="text-xs text-muted-foreground">都道府県・市区町村</span>
                <input
                  value={addressPrefix}
                  onChange={(e) => setAddressPrefix(e.target.value)}
                  className="mt-1 h-11 w-full rounded-lg border px-3"
                  placeholder="山口県山口市〇〇"
                />
              </label>
              <label className="block">
                <span className="text-xs text-muted-foreground">番地・建物名</span>
                <input
                  value={addressDetail}
                  onChange={(e) => setAddressDetail(e.target.value)}
                  className="mt-1 h-11 w-full rounded-lg border px-3"
                  placeholder="1-2-3 〇〇マンション101"
                />
              </label>
            </div>
            <label className="block text-sm">
              <span className="text-muted-foreground">生年月日</span>
              <div className="mt-1 grid grid-cols-3 gap-2">
                <select
                  value={birthYear}
                  onChange={(e) => setBirthYear(e.target.value)}
                  className="h-11 w-full rounded-lg border px-2"
                >
                  <option value="">年</option>
                  {BIRTH_YEARS.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
                <select
                  value={birthMonth}
                  onChange={(e) => setBirthMonth(e.target.value)}
                  className="h-11 w-full rounded-lg border px-2"
                >
                  <option value="">月</option>
                  {MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  value={birthDay}
                  onChange={(e) => setBirthDay(e.target.value)}
                  className="h-11 w-full rounded-lg border px-2"
                >
                  <option value="">日</option>
                  {dayOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            </label>
            <p className="text-xs text-muted-foreground">古物営業法に基づく本人確認のため、住所・職業・生年月日の入力をお願いしています。</p>
            <button
              type="button"
              onClick={submit}
              disabled={submitting}
              className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground disabled:opacity-60"
            >
              {submitting ? '送信中…' : 'チェックインして本人確認へ進む'}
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
