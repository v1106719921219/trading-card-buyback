'use client'

import { useEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { importCards, type readCard, undoScannedCard } from '@/actions/pos-card-scan'
import { searchStoreProducts, type StoreProductHit } from '@/actions/pos-buyback'
import { formatYen } from '@/lib/pos-buyback'
import { liveMatch } from '@/lib/pos-card-scan'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FixedCamera } from './fixed-camera'

type Shot = { hash: string; jpeg: string; products: StoreProductHit[] }
type Saved = Pick<StoreProductHit, 'id' | 'kind' | 'price' | 'name'> & { hash: string }

type Job = { shot: Shot; result: Promise<{ response: Awaited<ReturnType<typeof readCard>>; seconds: string }> }

async function recognize(orderId: string, jpeg: string): ReturnType<typeof readCard> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 40000)
  try {
    const bytes = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0))
    const response = await fetch('/api/pos/card-scan', {
      method: 'POST', body: bytes, signal: controller.signal, mode: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'image/jpeg', 'X-Pos-Order': orderId },
    })
    if (!response.ok) throw Error()
    return await response.json()
  } catch {
    return { error: '認識に失敗しました。商品を検索するか、この1枚をスキップしてください' }
  } finally {
    window.clearTimeout(timeout)
  }
}

export function LiveCardScan({ orderId, number, onClose }: { orderId: string; number: string; onClose: () => void }) {
  const [shot, setShot] = useState<Shot | null>(null)
  const [saved, setSaved] = useState<Saved[]>([])
  const [busy, setBusy] = useState('')
  const [elapsed, setElapsed] = useState('')
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [checkDetail, setCheckDetail] = useState(false)
  const last = saved.at(-1)
  const working = useRef(false)
  const accepting = useRef(false)
  const next = useRef<Job | null>(null)
  const [canAdvance, setCanAdvance] = useState(false)
  const [queued, setQueued] = useState(false)

  function allowNext(allow: boolean) {
    accepting.current = allow
    setCanAdvance(allow)
  }
  const interrupted = useRef(false)
  useEffect(() => {
    const pause = () => { if (document.hidden) interrupted.current = true }
    document.addEventListener('visibilitychange', pause)
    return () => {
      interrupted.current = true
      document.removeEventListener('visibilitychange', pause)
    }
  }, [])

  // Lock synchronously as the frame timer and taps can precede the next render.
  async function run(label: string, action: () => Promise<void>) {
    if (working.current || checkDetail || document.hidden) return
    working.current = true
    setBusy(label)
    setMessage('')
    try { await action() } finally {
      allowNext(false)
      working.current = false
      setBusy('')
    }
  }

  function uncertain() {
    setCheckDetail(true)
    setMessage('登録状況を確認できません。再撮影する前に明細を確認してください。')
  }

  async function add(current: Shot, p: StoreProductHit) {
    const entry = { hash: current.hash, id: p.id, price: p.price, kind: p.kind }
    setBusy(p.name + '　' + formatYen(p.price) + ' を追加中…')
    try {
      const result = await importCards(orderId, [entry])
      if (result.error) {
        setMessage(result.error)
        setShot({ ...current, products: [] })
        if (!result.reselect) setCheckDetail(true)
        return
      }
      setSaved(list => [...list, { ...entry, name: p.name }])
      setShot(null)
      setQuery('')
      return true
    } catch { uncertain() }
  }

  // Read up to two shots concurrently. Only the front of the queue can
  // change the order, and a manual decision blocks all later additions.
  async function processShots(first?: Job) {
    let job = first ?? next.current
    while (job) {
      next.current = null
      setQueued(false)
      allowNext(!interrupted.current)
      const current = job.shot
      setBusy('カードを認識中…')
      setShot(current)
      setQuery('')
      setMessage('')
      const { response: result, seconds } = await job.result
      if (!('error' in result)) setElapsed(seconds)
      if ('error' in result) return setMessage(result.error)
      const { products, reading } = result
      setQuery(reading.number)
      const product = liveMatch(reading, products)
      if (!product || interrupted.current || document.hidden) {
        setShot({ ...current, products })
        setMessage([reading.name, reading.set, reading.number, reading.rarity,
          products.length ? '商品を選んで追加してください' : '候補なし。商品名でも検索できます'].filter(Boolean).join(' '))
        return
      }
      if (!await add(current, product)) return
      job = next.current
    }
  }

  function capture(jpeg: string, auto: boolean) {
    if (document.hidden || checkDetail || next.current || ((working.current || shot) && (!auto || !accepting.current))) return
    const hash = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
    const start = performance.now()
    const result = recognize(orderId, jpeg).then(response => ({
      response, seconds: ((performance.now() - start) / 1000).toFixed(1),
    }))
    const job = { shot: { hash, jpeg, products: [] }, result }
    if (working.current) {
      next.current = job
      setQueued(true)
      allowNext(false)
      return
    }
    interrupted.current = false
    void run('カードを認識中…', () => processShots(job))
  }

  function resolveShot(current: Shot, product?: StoreProductHit) {
    void run(product ? '追加中…' : '次のカードを確認中…', async () => {
      if (product && !await add(current, product)) return
      setShot(null)
      setQuery('')
      await processShots()
    })
  }

  function search(current: Shot) {
    if (!query.trim()) return
    void run('検索中…', async () => {
      try {
        const result = await searchStoreProducts(query.trim())
        const products = result.products ?? []
        setShot({ ...current, products })
        setMessage(result.error || (products.length ? '商品を選んで追加してください' : '候補がありません'))
      } catch { setMessage('検索できませんでした') }
    })
  }

  function undo(item: Saved) {
    void run('取り消し中…', async () => {
      try {
        const result = await undoScannedCard(orderId, item)
        if (result.error) {
          setCheckDetail(true)
          return setMessage(result.error)
        }
        setSaved(list => list.slice(0, -1))
        setMessage(item.name + ' を1枚取り消しました')
      } catch { uncertain() }
    })
  }

  return <Dialog open onOpenChange={open => { if (!open && !working.current && (!shot || checkDetail)) onClose() }}>
    <DialogContent className="flex max-h-[94dvh] flex-col gap-3 p-4 sm:max-w-4xl" showCloseButton={!busy && !shot}
      onOpenAutoFocus={e => e.preventDefault()}>
      <DialogHeader>
        <DialogTitle>連続スキャン　受付 {number}</DialogTitle>
        <DialogDescription>黒いマットに1枚ずつ置きます。撮影後にマットだけを映し、「次のカードを置けます」と出たら次の1枚を置いてください。商品が特定できたら撮影順に追加します。</DialogDescription>
      </DialogHeader>
      <FixedCamera live processing={!!shot || !!busy} paused={checkDetail || (!canAdvance && (!!shot || !!busy))} count={saved.length} onCapture={capture} onFinish={onClose}>
        {elapsed && <p className="text-xs text-muted-foreground tabular-nums">直前の画像認識・商品検索　{elapsed}秒</p>}
        {(busy || message) && <div className="flex items-center gap-3 rounded-lg bg-muted p-3 text-sm" role="status">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shot && <img src={'data:image/jpeg;base64,' + shot.jpeg} alt="認識中のカード" className="h-20 w-14 object-contain" />}
          <div><p className="break-words font-medium">{busy || message}</p>
            {queued && <p className="font-semibold">{checkDetail ? '次の1枚は未登録です。明細確認後に撮り直してください。' : '次の1枚も撮影済みです。撮影順に処理します。'}</p>}
          </div>
        </div>}
        {checkDetail ? <Button onClick={onClose}>スキャンを終了して明細を確認</Button> : shot && !busy ? <>
          <div className="flex gap-2">
            <Input aria-label="型番または商品名" value={query} placeholder="型番・商品名" maxLength={100}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); search(shot) } }}
              onChange={e => { setQuery(e.target.value); setShot({ ...shot, products: [] }); setMessage('') }} />
            <Button type="button" variant="outline" disabled={!query.trim()} onClick={() => search(shot)}>検索</Button>
          </div>
          {!!shot.products.length && <div className="max-h-[28dvh] space-y-2 overflow-y-auto">
            {shot.products.map(p => <Button key={p.kind + p.id} variant="outline"
              className="h-auto min-h-14 w-full justify-between whitespace-normal text-left"
              onClick={() => resolveShot(shot, p)}>
              <span className="min-w-0 break-words">{p.name}<br/>{p.model_number} {p.set_number}　{formatYen(p.price)}</span>
              <span className="shrink-0 text-primary">＋1枚</span>
            </Button>)}
          </div>}
          <Button variant="outline" onClick={() => resolveShot(shot)}>この1枚をスキップ</Button>
          <Button variant="ghost" onClick={onClose}>{queued ? '未登録の2枚を追加せず終了' : 'この1枚を追加せず終了'}</Button>
        </> : !busy && last && <div className="space-y-2 rounded-lg bg-emerald-50 p-3 text-emerald-950" role="status">
          <p className="text-sm">直前の追加　1枚・ランク未設定</p>
          <p className="break-words font-bold">{last.name}　{formatYen(last.price)}</p>
          <Button variant="outline" className="min-h-10 w-full" onClick={() => undo(last)}><Undo2/>直前の1枚を取り消す</Button>
        </div>}
      </FixedCamera>
    </DialogContent>
  </Dialog>
}
