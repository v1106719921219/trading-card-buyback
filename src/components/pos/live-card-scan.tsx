'use client'

import { useEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { importCards, readCard, undoScannedCard } from '@/actions/pos-card-scan'
import { searchStoreProducts, type StoreProductHit } from '@/actions/pos-buyback'
import { formatYen } from '@/lib/pos-buyback'
import { liveMatch } from '@/lib/pos-card-scan'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FixedCamera } from './fixed-camera'

type Shot = { hash: string; jpeg: string; products: StoreProductHit[] }
type Saved = Pick<StoreProductHit, 'id' | 'kind' | 'price' | 'name'> & { hash: string }

export function LiveCardScan({ orderId, number, onClose }: { orderId: string; number: string; onClose: () => void }) {
  const [shot, setShot] = useState<Shot | null>(null)
  const [saved, setSaved] = useState<Saved[]>([])
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')
  const [checkDetail, setCheckDetail] = useState(false)
  const last = saved.at(-1)
  const working = useRef(false)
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
    } catch { uncertain() }
  }

  function capture(jpeg: string) {
    if (shot) return
    void run('カードを認識中…', async () => {
      interrupted.current = false
      const hash = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
      const current = { hash, jpeg, products: [] }
      setShot(current)
      setQuery('')
      const result = await readCard(orderId, jpeg).catch(() => ({ error: '認識に失敗しました。商品を検索してください' }))
      if ('error' in result) return setMessage(result.error)
      const { products, reading } = result
      setQuery(reading.number)
      const product = liveMatch(reading, products)
      if (product && !interrupted.current && !document.hidden) return add(current, product)
      setShot({ ...current, products })
      setMessage([reading.name, reading.set, reading.number, reading.rarity,
        products.length ? '商品を選んで追加してください' : '候補なし。商品名でも検索できます'].filter(Boolean).join(' '))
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
        <DialogDescription>黒いマットに1枚ずつ置き、撮影後にいったん外します。商品を特定できたら自動で1枚追加します。ランクは後で選べます。</DialogDescription>
      </DialogHeader>
      <FixedCamera live paused={!!shot || !!busy || checkDetail} count={saved.length} onCapture={capture} onFinish={onClose}>
        {(busy || message) && <div className="flex items-center gap-3 rounded-lg bg-muted p-3 text-sm" role="status">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shot && <img src={'data:image/jpeg;base64,' + shot.jpeg} alt="認識中のカード" className="h-20 w-14 object-contain" />}
          <p className="break-words font-medium">{busy || message}</p>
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
              onClick={() => run('追加中…', () => add(shot, p))}>
              <span className="min-w-0 break-words">{p.name}<br/>{p.model_number} {p.set_number}　{formatYen(p.price)}</span>
              <span className="shrink-0 text-primary">＋1枚</span>
            </Button>)}
          </div>}
          <Button variant="outline" onClick={() => { setShot(null); setMessage(''); setQuery('') }}>この1枚をスキップ</Button>
          <Button variant="ghost" onClick={onClose}>この1枚を追加せず終了</Button>
        </> : !busy && last && <div className="space-y-2 rounded-lg bg-emerald-50 p-3 text-emerald-950" role="status">
          <p className="text-sm">直前の追加　1枚・ランク未設定</p>
          <p className="break-words font-bold">{last.name}　{formatYen(last.price)}</p>
          <Button variant="outline" className="min-h-10 w-full" onClick={() => undo(last)}><Undo2/>直前の1枚を取り消す</Button>
        </div>}
      </FixedCamera>
    </DialogContent>
  </Dialog>
}
