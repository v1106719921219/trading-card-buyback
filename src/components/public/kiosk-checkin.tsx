'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { lookupAddressByZipcode } from '@/actions/pos-line-checkin'
import { checkinFromKiosk } from '@/actions/pos-kiosk-checkin'
import { validateKioskCheckin } from '@/lib/pos-kiosk-form'
import { OCCUPATIONS } from '@/lib/constants'

/**
 * 店頭の受付用の端末の画面（docs/pos/design.md 6.4 節）。
 * LINE を使わないお客様が、店頭のタブレットで氏名・電話番号（任意）・職業・住所・生年月日を入力して受付を作る。
 * 次のお客様に前の方の入力が見えないように、送信後と、しばらく操作がないときに入力を消す。
 * 前回の内容の呼び出しはしない（電話番号を入れるだけで他人の住所が出ないようにするため）。
 */

const OCCUPATION_PRESETS = OCCUPATIONS.slice(0, -1)
const currentYear = new Date().getFullYear()
const BIRTH_YEARS = Array.from({ length: 101 }, (_, i) => currentYear - i)
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
const daysInMonth = (year: number, month: number) => new Date(year, month, 0).getDate()

/** 操作がないまま放置されたら入力を消すまでの時間 */
const IDLE_CLEAR_MS = 3 * 60 * 1000
/** 受付番号の画面を出しておく時間 */
const DONE_RESET_MS = 30 * 1000

const fieldClass = 'mt-1 h-14 w-full rounded-xl border border-neutral-300 bg-white px-4 text-lg font-normal'

export function KioskCheckin({ storeName }: { storeName: string }) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [occupation, setOccupation] = useState('')
  const [occupationOther, setOccupationOther] = useState(false)
  const [zipcode, setZipcode] = useState('')
  const [addressPrefix, setAddressPrefix] = useState('')
  const [addressDetail, setAddressDetail] = useState('')
  const [zipLookup, setZipLookup] = useState<'idle' | 'loading' | 'done' | 'notfound'>('idle')
  const [birthYear, setBirthYear] = useState('')
  const [birthMonth, setBirthMonth] = useState('')
  const [birthDay, setBirthDay] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState<{ intakeNumber: string; minor: boolean } | null>(null)
  const [remaining, setRemaining] = useState(0)
  const zipRequest = useRef(0)

  const reset = useCallback(() => {
    zipRequest.current++
    setName(''); setPhone(''); setOccupation(''); setOccupationOther(false)
    setZipcode(''); setAddressPrefix(''); setAddressDetail(''); setZipLookup('idle')
    setBirthYear(''); setBirthMonth(''); setBirthDay('')
    setError(''); setDone(null); setSubmitting(false)
    window.scrollTo({ top: 0 })
  }, [])

  const dirty = !!(name || phone || occupation || zipcode || addressPrefix || addressDetail || birthYear || birthMonth || birthDay)

  // 入力の途中で離れたお客様の内容を、次の方に見せない
  useEffect(() => {
    if (!dirty || done) return
    const timer = window.setTimeout(reset, IDLE_CLEAR_MS)
    return () => window.clearTimeout(timer)
  }, [dirty, done, reset, name, phone, occupation, zipcode, addressPrefix, addressDetail, birthYear, birthMonth, birthDay])

  // 受付番号の画面は、しばらくしたら最初の画面に戻す
  useEffect(() => {
    if (!done) return
    setRemaining(Math.round(DONE_RESET_MS / 1000))
    const tick = window.setInterval(() => setRemaining((s) => Math.max(0, s - 1)), 1000)
    const timer = window.setTimeout(reset, DONE_RESET_MS)
    return () => { window.clearInterval(tick); window.clearTimeout(timer) }
  }, [done, reset])

  async function onZipcode(value: string) {
    setZipcode(value)
    const digits = value.normalize('NFKC').replace(/[^\d]/g, '')
    if (digits.length !== 7) { setZipLookup('idle'); return }
    const id = ++zipRequest.current
    setZipLookup('loading')
    const res = await lookupAddressByZipcode(digits).catch(() => null)
    if (id !== zipRequest.current) return
    if (res?.address) { setAddressPrefix(res.address); setZipLookup('done') } else setZipLookup('notfound')
  }

  const days = birthYear && birthMonth ? daysInMonth(Number(birthYear), Number(birthMonth)) : 31
  // 月を変えて日が存在しなくなったとき（31 日 → 2 月など）は、日を選び直してもらう
  const day = Number(birthDay) > days ? '' : birthDay
  const birthDate = birthYear && birthMonth && day
    ? `${birthYear}-${birthMonth.padStart(2, '0')}-${day.padStart(2, '0')}`
    : ''

  async function submit() {
    if (submitting) return
    const input = { name, phone, occupation, address: `${addressPrefix}${addressDetail}`, birthDate }
    const checked = validateKioskCheckin(input)
    if (!checked.ok) { setError(checked.error); return }
    setError('')
    setSubmitting(true)
    try {
      const res = await checkinFromKiosk(input)
      if (res.error !== undefined) { setError(res.error); return }
      setDone({ intakeNumber: res.intakeNumber, minor: res.minor })
      window.scrollTo({ top: 0 })
    } catch {
      setError('送信できませんでした。スタッフにお声がけください')
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[#f6f3f0] p-8 text-center text-[#303234]">
        <p className="text-xl font-bold">受付が完了しました</p>
        <div className="rounded-3xl border-4 border-[#e97829] bg-white px-14 py-8">
          <p className="text-base text-[#5c6064]">受付番号</p>
          <p className="text-7xl font-black tabular-nums">{done.intakeNumber}</p>
        </div>
        <p className="max-w-md text-lg leading-8">商品と身分証をご用意のうえ、スタッフにお声がけください。</p>
        {done.minor ? (
          <p className="max-w-md rounded-xl border border-amber-300 bg-amber-50 p-4 text-base leading-7">
            18 歳未満のお客様は、保護者の方の同席とご署名が必要です。スタッフがご案内します。
          </p>
        ) : null}
        <button type="button" onClick={reset} className="mt-2 h-14 rounded-xl bg-[#303234] px-10 text-lg font-bold text-white active:opacity-80">
          最初の画面に戻る
        </button>
        <p className="text-sm text-[#5c6064]">{remaining} 秒後に自動で戻ります</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#f6f3f0] text-[#303234]">
      <header className="border-b-4 border-[#e97829] bg-white px-6 py-5 text-center">
        <p className="text-sm font-bold text-[#5c6064]">{storeName}</p>
        <h1 className="mt-1 text-2xl font-black">買取の受付</h1>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 py-6">
        <p className="text-base leading-7">
          お客様の情報をご入力ください。入力が終わると受付番号が表示されます。
        </p>

        <label className="block text-base font-bold">
          お名前
          <input value={name} onChange={(e) => setName(e.target.value)} className={fieldClass} placeholder="山本 拓也" autoComplete="off" maxLength={100} />
        </label>

        <label className="block text-base font-bold">
          電話番号<span className="ml-2 text-sm font-normal text-[#5c6064]">入力しなくても受付できます</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} className={fieldClass} inputMode="tel" placeholder="090-1234-5678" autoComplete="off" maxLength={30} />
        </label>

        <label className="block text-base font-bold">
          ご職業
          <select
            value={occupationOther ? 'その他' : OCCUPATION_PRESETS.includes(occupation as (typeof OCCUPATION_PRESETS)[number]) ? occupation : ''}
            onChange={(e) => {
              const other = e.target.value === 'その他'
              setOccupationOther(other)
              setOccupation(other ? '' : e.target.value)
            }}
            className={fieldClass}
          >
            <option value="">選択してください</option>
            {OCCUPATIONS.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          {occupationOther ? (
            <input value={occupation} onChange={(e) => setOccupation(e.target.value)} className={fieldClass} placeholder="ご職業を入力してください" autoComplete="off" maxLength={100} />
          ) : null}
        </label>

        <fieldset className="flex flex-col gap-3">
          <legend className="text-base font-bold">ご住所</legend>
          <label className="block text-sm text-[#5c6064]">
            郵便番号（数字 7 桁。入れると住所の途中までが自動で入ります）
            <input value={zipcode} onChange={(e) => onZipcode(e.target.value)} className={`${fieldClass} max-w-xs`} inputMode="numeric" placeholder="7530000" autoComplete="off" maxLength={8} />
          </label>
          {zipLookup === 'loading' ? <p className="text-sm text-[#5c6064]">住所を検索中…</p> : null}
          {zipLookup === 'notfound' ? <p className="text-sm text-[#5c6064]">郵便番号から住所が見つかりませんでした。下に直接ご入力ください。</p> : null}
          <label className="block text-sm text-[#5c6064]">
            都道府県・市区町村
            <input value={addressPrefix} onChange={(e) => setAddressPrefix(e.target.value)} className={fieldClass} placeholder="山口県山口市〇〇" autoComplete="off" maxLength={200} />
          </label>
          <label className="block text-sm text-[#5c6064]">
            番地・建物名
            <input value={addressDetail} onChange={(e) => setAddressDetail(e.target.value)} className={fieldClass} placeholder="1-2-3 〇〇マンション101" autoComplete="off" maxLength={100} />
          </label>
        </fieldset>

        <fieldset>
          <legend className="text-base font-bold">生年月日</legend>
          <div className="mt-1 grid grid-cols-3 gap-3">
            <select aria-label="生まれた年" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} className="h-14 rounded-xl border border-neutral-300 bg-white px-3 text-lg">
              <option value="">年</option>
              {BIRTH_YEARS.map((y) => <option key={y} value={y}>{y}年</option>)}
            </select>
            <select aria-label="生まれた月" value={birthMonth} onChange={(e) => setBirthMonth(e.target.value)} className="h-14 rounded-xl border border-neutral-300 bg-white px-3 text-lg">
              <option value="">月</option>
              {MONTHS.map((m) => <option key={m} value={m}>{m}月</option>)}
            </select>
            <select aria-label="生まれた日" value={day} onChange={(e) => setBirthDay(e.target.value)} className="h-14 rounded-xl border border-neutral-300 bg-white px-3 text-lg">
              <option value="">日</option>
              {Array.from({ length: days }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}日</option>)}
            </select>
          </div>
        </fieldset>

        <p className="text-sm leading-6 text-[#5c6064]">
          古物営業法に基づく本人確認のため、ご住所・ご職業・生年月日の入力をお願いしています。入力後、スタッフが身分証の原本を確認します。
        </p>

        {error ? <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-base font-bold text-red-800">{error}</p> : null}

        <button type="button" onClick={submit} disabled={submitting} className="h-16 rounded-xl bg-[#e97829] text-xl font-black text-white active:opacity-80 disabled:opacity-60">
          {submitting ? '送信中…' : '受付する'}
        </button>
        {dirty ? (
          <button type="button" onClick={reset} disabled={submitting} className="h-12 rounded-xl border border-neutral-300 bg-white text-base text-[#5c6064]">
            入力を消して最初からやり直す
          </button>
        ) : null}
      </main>
    </div>
  )
}
