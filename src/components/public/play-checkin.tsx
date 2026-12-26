'use client'

import { useEffect, useRef, useState } from 'react'
import { initLiff } from '@/lib/liff-client'
import { checkInForPlay, playProfile } from '@/actions/pos-play-checkin'

const green = 'block w-full rounded-xl bg-emerald-700 p-4 text-center font-bold text-white disabled:opacity-50'
const loginError = 'LINEのQRコードリーダーで、スタッフが表示したQRを読み取ってください。'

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
