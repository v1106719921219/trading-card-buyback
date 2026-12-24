'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Friendship } from '@/lib/pos-line-friendship'
import { LinePurchases } from './line-purchases'
import Script from 'next/script'
import { checkinFromLine, checkStoreFriendship, lookupAddressByZipcode, lookupStoreCustomerByLiff } from '@/actions/pos-line-checkin'
import { OCCUPATIONS } from '@/lib/constants'

const OCCUPATION_PRESETS = OCCUPATIONS.slice(0, -1)

declare global {
  interface Window {
    liff?: {
      init: (config: { liffId: string }) => Promise<void>
      isLoggedIn: () => boolean
      login: (config?: { redirectUri?: string }) => void
      getAccessToken: () => string | null
      getIDToken: () => string | null
      getProfile: () => Promise<{ displayName: string }>
    }
  }
}

// 'quick': 前回の内容が揃っているリピーターは、入力させず1タップでチェックインできる（2026-12-03 追加）
type Stage = 'loading' | 'ready' | 'quick' | 'done' | 'error'

/**
 * 店舗専用 LINE の LIFF チェックイン画面（docs/pos/design.md 6.3 節）。
 * QR から開くと LINE ログイン → 氏名・電話番号・職業・住所・生年月日を入れて送信するとチェックインが完了する。
 * 本人確認は来店時にスタッフが実物の書類を目視確認する（対面取引のため）。LINEでの事前eKYCは行わない
 * （2026-12-04 決定。対面取引の本人確認としての役割は無いため、撮影・審査の仕組みごと廃止した）。
 * 同じLINEアカウントで前回の内容が揃っていれば、次回以降は入力させず1タップでチェックインできる。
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

export function CheckinLiff({ liffId, storeName, waitingTicket = false, historyEnabled = false, friendUrl }: { friendUrl?: string; historyEnabled?: boolean; liffId: string; storeName: string; waitingTicket?: boolean }) {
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
  const [intakeNumber, setIntakeNumber] = useState<string | null>(null)
  const [sdkLoaded, setSdkLoaded] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const [friendship, setFriendship] = useState<Friendship | 'checking'>(friendUrl ? 'checking' : 'friend')
  const request = useRef(0)
  const verifyFriend = useCallback(async () => {
    if (!friendUrl) return
    const seq = ++request.current
    setFriendship('checking')
    let result: Friendship = 'unavailable'
    try {
      const token = window.liff?.getIDToken()
      const access = window.liff?.getAccessToken()
      if (token && access) result = await checkStoreFriendship(token, access)
    } catch {
      // Remain on the verification step. A retry never creates an order.
    }
    if (seq === request.current) setFriendship(result)
  }, [friendUrl])

  useEffect(() => {
    if (friendship !== 'missing' && friendship !== 'unavailable') return
    const onReturn = () => {
      if (!document.hidden) void verifyFriend()
    }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [friendship, verifyFriend])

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
        void verifyFriend()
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
          // 必要項目が前回の内容で揃っているリピーターは、入力フォームを出さず1タップでチェックインできるようにする
          // （本人確認は来店時にスタッフが対面で行うので、ここでの確認は不要。2026-12-04 決定）
          if (!cancelled && priorComplete) {
            setStage('quick')
            return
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
  }, [sdkLoaded, liffId, verifyFriend])

  async function submit() {
    if (!window.liff || submitting || friendship !== 'friend') return
    const token = window.liff.getIDToken()
    if (!token || !name.trim() || !address.trim() || !occupation.trim() || !birthDate) {
      setError(!token ? 'LINEのログイン状態を確認できませんでした' : 'お名前・住所・職業・生年月日を入力してください')
      setStage('error')
      return
    }
    setSubmitting(true)
    const accessToken = friendUrl ? window.liff.getAccessToken() ?? undefined : undefined
    const res = await checkinFromLine({ idToken: token, accessToken, name, phone, occupation, address, birthDate })
    if (res.friendship && res.friendship !== 'friend') {
      setSubmitting(false)
      setFriendship(res.friendship)
      window.scrollTo(0, 0)
      return
    }
    if (res.error || !res.intakeNumber || !res.orderNumber) {
      setSubmitting(false)
      setError(res.error ?? 'チェックインできませんでした')
      setStage('error')
      return
    }
    setIntakeNumber(res.intakeNumber)
    setSubmitting(false)
    setStage('done')
  }

  return (
    <>
      <Script src="https://static.line-scdn.net/liff/edge/2/sdk.js" strategy="afterInteractive" onLoad={() => setSdkLoaded(true)} />
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center gap-6 p-6 text-center">
        <h1 className="mt-6 text-xl font-bold">{storeName}</h1>

        {stage === 'loading' ? <p className="text-sm text-muted-foreground">読み込み中…</p> : null}

        {friendUrl && (stage === 'quick' || stage === 'ready') && friendship !== 'friend' && (
          <section className="w-full space-y-4 rounded-2xl border bg-card p-5" aria-live="polite">
            {friendship === 'checking' ? <p role="status">公式LINEの友だち追加を確認中…</p> : (
              <>
                <h2 className="text-lg font-bold">買取受付には友だち追加が必要です</h2>
                <p className="text-left text-sm leading-relaxed">
                  査定が終わると、トレカLOBBYの公式LINEからお知らせします。友だち追加またはブロック解除をして、この画面にお戻りください。
                </p>
                {friendship === 'unavailable' && (
                  <p className="text-left text-sm text-destructive">LINEに確認できませんでした。再確認しても進めない場合は、スタッフにお声がけください。</p>
                )}
                <a href={friendUrl} target="_blank" rel="noopener noreferrer"
                  className="block rounded-xl bg-green-700 px-3 py-3 font-bold text-white">トレカLOBBYを友だち追加</a>
                <button type="button" onClick={() => void verifyFriend()}
                  className="w-full rounded-xl border px-3 py-3 font-bold">友だち追加を再確認する</button>
              </>
            )}
          </section>
        )}

        {historyEnabled && (stage === 'quick' || stage === 'ready' || stage === 'done') && <LinePurchases key={stage} />}

        {stage === 'quick' && friendship === 'friend' ? (
          <div className="w-full space-y-4 rounded-2xl border bg-card p-5 text-left">
            <h2 className="text-center font-bold">買取のチェックイン</h2>
            <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
              前回の内容でチェックインできます。住所や職業が変わった場合は下の「情報を修正する」からご変更ください。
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
              住所・職業・生年月日などを修正する
            </button>
          </div>
        ) : null}

        {stage === 'ready' && friendship === 'friend' ? (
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
              {submitting ? '送信中…' : 'チェックインする'}
            </button>
          </div>
        ) : null}

        {stage === 'done' ? (
          <div className="w-full rounded-2xl border bg-card p-6">
            <p className="text-sm text-muted-foreground">{waitingTicket ? '買取お待ち番号' : '受付番号'}</p>
            <p className="mt-1 text-4xl font-bold tabular-nums">{intakeNumber}</p>
            <p className="mt-4 text-sm">チェックインが完了しました。商品とこの画面をスタッフにお見せください。</p>
            <p className="mt-2 text-sm">{waitingTicket ? '同じ番号の番号札をスタッフから受け取り、お呼びするまでお持ちください。' : '順番にご案内します。'}</p>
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
