'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { initLiff } from '@/lib/liff-client'
import { assignedDesks, capacity, desks, seatLabel, ticket, type PlayView } from '@/lib/pos-play'
import { checkInForPlay, playProfile, selfPlay } from '@/actions/pos-play-checkin'

const green = 'block w-full rounded-xl bg-emerald-700 p-4 text-center font-bold text-white disabled:opacity-50'
const loginError = 'LINEのQRコードリーダーで、プレイ席のQRを読み取ってください。'

async function credentials(id: string, liffId: string) {
  const auth = await initLiff(liffId)
  if (!auth.inLiff || !auth.idToken) return null
  const liff = (await import('@line/liff')).default
  const accessToken = liff.getAccessToken()
  return accessToken ? { id, idToken: auth.idToken, accessToken } : null
}

export function PlayCheckin({ id, liffId, storeName, friendUrl }: {
  id: string; liffId: string; storeName: string; friendUrl: string
}) {
  const [stage, setStage] = useState<'loading' | 'friend' | 'form' | 'error' | 'done'>('loading')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [size, setSize] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let active = true
    async function load() {
      const auth = await credentials(id, liffId)
      const result = auth ? await playProfile(auth) : null
      if (!active) return
      if (!result?.size) {
        setError(result?.error || loginError)
        setStage(result?.friend === 'missing' ? 'friend' : 'error')
        return
      }
      setName(result.name)
      setAddress(result.address)
      setSize(result.size)
      setStage('form')
    }
    load().catch(() => {
      if (active) { setError('通信できません。もう一度お試しください。'); setStage('error') }
    })
    return () => { active = false }
  }, [id, liffId])

  async function submit() {
    if (lock.current || stage !== 'form' || !name.trim() || !address.trim()) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const auth = await credentials(id, liffId)
      if (!auth) { setError(loginError); return }
      const result = await checkInForPlay({ ...auth, name, address })
      if (!result.ok) {
        if (result.friend === 'missing') setStage('friend')
        setError(result.error ?? 'スタッフにお声がけください。')
        return
      }
      setAddress('')
      setStage('done')
    } catch {
      setError('通信が途切れました。もう一度送信する前にスタッフに受付状況をご確認ください。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <main className="mx-auto max-w-md space-y-5 px-5 py-10">
    <header className="space-y-2 text-center">
      <p className="text-sm font-bold text-muted-foreground">{storeName}</p>
      <h1 className="text-2xl font-bold">プレイ席チェックイン</h1>
      {size > 0 && <p>{size}名様・代表者1名</p>}
    </header>
    {stage === 'loading' && <p role="status">LINEの登録を確認しています…</p>}
    {stage === 'done' && <section role="status" className="space-y-3 rounded-xl bg-emerald-50 p-6 text-center text-emerald-950">
      <h2 className="text-xl font-bold">チェックイン完了</h2>
      <p className="break-words">{name} 様</p>
      <p>スタッフにこの画面をお見せください。席をご案内します。</p>
    </section>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {stage === 'friend' && <a href={friendUrl} target="_blank" rel="noopener noreferrer" className={green}>トレカLOBBYを友だち追加</a>}
    {(stage === 'friend' || stage === 'error') &&
      <button className="w-full rounded-xl border p-4 font-bold" onClick={() => window.location.reload()}>再確認する</button>}
    {stage === 'form' && <form className="space-y-5" onSubmit={e => { e.preventDefault(); void submit() }}>
      <label className="grid gap-2">代表者の氏名（必須）
        <input className="rounded-lg border p-3" autoComplete="name" value={name} disabled={busy} maxLength={100}
          required onChange={e => setName(e.target.value)} />
      </label>
      <label className="grid gap-2">住所（必須）
        <textarea className="rounded-lg border p-3" autoComplete="street-address" placeholder="都道府県から番地・建物名まで"
          value={address} required disabled={busy} maxLength={300} rows={3} onChange={e => setAddress(e.target.value)} />
      </label>
      <p className="text-sm leading-relaxed text-muted-foreground">プレイ席の受付と利用者の確認のため、氏名・住所をLINEアカウントに紐づけて店舗の顧客情報に保存します。登録済みの方は入力内容で更新されます。</p>
      <button className={green} disabled={busy || !name.trim() || !address.trim()}>{busy ? '登録中…' : '内容を確認してチェックイン'}</button>
    </form>}
  </main>
}

type Action = Parameters<typeof selfPlay>[0]['action']
export function SelfPlayCheckin({ id, liffId, storeName, friendUrl }: {
  id: string; liffId: string; storeName: string; friendUrl: string
}) {
  const [view, setView] = useState<PlayView>()
  const [profile, setProfile] = useState({ name: '', address: '' })
  const [editing, setEditing] = useState(false)
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const [addFriend, setAddFriend] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ended, setEnded] = useState(false)
  const lock = useRef(false)
  const own = view?.own
  const run = useCallback(async (action: Action) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      const auth = await credentials(id, liffId)
      if (!auth) { setError(loginError); return }
      const response = await selfPlay({ ...auth, action })
      if ('error' in response) {
        setError(response.error)
        setAddFriend(response.friend === 'missing')
        return
      }
      setAddFriend(false)
      setError('')
      setView(response.view)
      if (response.profile) {
        setProfile(response.profile)
        setEditing(!response.profile.name.trim() || !response.profile.address.trim())
      } else if (response.view.own) {
        setProfile({ name: '', address: '' })
      }
      setEnded(!response.view.own && action.kind !== 'open')
    } catch {
      setError('受付状況を確認できません。再確認してください。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }, [id, liffId])

  useEffect(() => {
    void run({ kind: 'open' })
  }, [run])
  useEffect(() => {
    if (own?.kind !== 'waiting') return
    const refresh = () => { if (!document.hidden) void run({ kind: 'status' }) }
    const timer = window.setInterval(refresh, 12000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [own?.kind, run])

  return <main className="mx-auto max-w-md space-y-5 px-5 py-7">
    <header className="space-y-1 text-center">
      <p className="text-sm font-semibold text-muted-foreground">{storeName}</p>
      <h1 className="text-2xl font-bold">プレイ席受付</h1>
    </header>
    {error && <section className="space-y-3" role="alert">
      <p className="text-red-700">{error}</p>
      {addFriend && <a className={green} href={friendUrl} target="_blank" rel="noopener noreferrer">公式LINEを友だち追加</a>}
      <button className="min-h-12 w-full rounded-xl border font-bold" disabled={busy} onClick={() => void run({ kind: 'open' })}>受付状況を再確認</button>
    </section>}
    {!view && !error && <p role="status">LINEの登録と空席を確認しています…</p>}
    {ended && <p role="status" className="text-center">この受付は終了しました。</p>}
    {view && !ended && !own && !error && <>
      {editing ? <section className="space-y-3 rounded-2xl border p-4">
        <h2 className="font-bold">代表者1名の情報</h2>
        <label className="grid gap-1">氏名（必須）
          <input required autoComplete="name" maxLength={100} disabled={busy} className="min-w-0 rounded-lg border p-3"
            value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} />
        </label>
        <label className="grid gap-1">住所（必須）
          <textarea required autoComplete="street-address" maxLength={300} rows={2} disabled={busy} className="min-w-0 rounded-lg border p-3"
            placeholder="都道府県から番地・建物名まで" value={profile.address} onChange={e => setProfile({ ...profile, address: e.target.value })} />
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">人数を押すと、利用者の確認のため氏名・住所をLINEに紐づけて店舗の顧客情報に保存します。登録済みの内容は更新されます。</p>
      </section> : <div className="flex items-center justify-between gap-3 rounded-xl bg-muted px-4 py-2 text-sm">
        <strong className="break-all">代表者　{profile.name} 様</strong>
        <button className="min-h-10 shrink-0 underline" disabled={busy} onClick={() => setEditing(true)}>登録情報を確認</button>
      </div>}
      <section className="space-y-3">
        <h2 className="text-lg font-bold">何名で利用しますか？</h2>
        <p className="text-sm leading-relaxed">代表者を含む人数を押すと利用開始です。人数分の席がそろわない場合や先にお待ちの組がある場合は、順番待ちになります。</p>
        <p role="status" className="font-bold text-emerald-800">{busy ? '受付中…' : '自動案内できる空席 ' + view.available + '席　待ち ' + view.ahead + '組'}</p>
        <div className="grid grid-cols-2 gap-3">
          {Array.from({ length: more ? capacity : 4 }, (_, i) => i + 1).map(size => (
            <button key={size} className={green + ' text-xl'} disabled={busy || !profile.name.trim() || !profile.address.trim()}
              onClick={() => void run({ kind: 'join', size, ...(editing ? { profile } : {}) })}>{size}人</button>
          ))}
        </div>
        {!more && <button className="min-h-12 w-full rounded-xl border" onClick={() => setMore(true)}>5人以上</button>}
      </section>
    </>}
    {own?.kind === 'waiting' && view && <section className="space-y-4 text-center">
      <div role="status" className="space-y-2 rounded-2xl bg-orange-50 p-5 text-orange-950">
        <p className="font-bold">順番待ち　{own.size}名様</p>
        <p className="text-4xl font-bold">{ticket(own.no)}</p>
        <p>{view.ahead ? '前に ' + view.ahead + '組 お待ちです' : '次にご案内します'}</p>
      </div>
      <p>空き次第、自動で席が決まります。この画面を開いて店内でお待ちください。閉じた場合は同じQRを読み直してください。</p>
      <button className={green} disabled={busy} onClick={() => void run({ kind: 'status' })}>{busy ? '確認中…' : '空席を再確認'}</button>
      <button className="min-h-12 underline" disabled={busy} onClick={() => {
        if (confirm('順番待ちを取り消しますか？')) void run({ kind: 'cancel', no: own.no })
      }}>順番待ちを取り消す</button>
    </section>}
    {own?.kind === 'active' && <section className="space-y-4 text-center">
      <div role="status" className="space-y-2 rounded-2xl bg-emerald-50 p-4 text-emerald-950">
        <p className="font-bold">受付 {ticket(own.no)}　{own.seats.length}名様</p>
        <h2 className="text-xl font-bold">こちらの席をご利用ください</h2>
        {assignedDesks(own.seats).map(d => <div key={d.label} className="border-t border-emerald-200 pt-2">
          <p className="text-2xl font-bold text-emerald-800">{d.label}の卓</p>
          <p className="flex flex-wrap justify-center gap-x-3 text-3xl font-bold">{d.seats.map(n => <span key={n}>{seatLabel(n)}</span>)}</p>
        </div>)}
      </div>
      <div className="grid grid-cols-[1.5rem_1fr_1.5rem] items-center gap-2 text-sm">
        <span>壁側</span>
        <div className="space-y-3">
          {[...desks].reverse().map(({ label, pairs }) => <div key={label} className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-2">
            {[1, 0].map(side => <div key={side} className="contents">
              {!side && <p className="col-span-2 text-sm font-bold">{label}の卓</p>}
              {pairs.map(pair => pair[side]).map(n => <span key={n} className={'rounded-lg py-2 ' + (own.seats.includes(n) ? 'bg-emerald-700 font-bold text-white' : 'bg-white text-stone-500')}>
                {seatLabel(n)}{own.seats.includes(n) && ' ✓'}
              </span>)}
            </div>)}
          </div>)}
        </div>
        <span>通路</span>
        <p className="col-span-3 font-bold">↑ 入口から見た配置</p>
      </div>
      <p>退席時はレジで受付番号をお伝えください。</p>
    </section>}
  </main>
}
