'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ScanLine, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { importCards, readCard } from '@/actions/pos-card-scan'
import { searchStoreProducts, type StoreProductHit } from '@/actions/pos-buyback'
import { batchSize, suggestCard } from '@/lib/pos-card-scan'
import { formatYen } from '@/lib/pos-buyback'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

type Scan = {
  hash: string; jpeg: string; query: string; message: string; checked: boolean
  products: StoreProductHit[]; selected: StoreProductHit | null
}

async function prepare(file: File): Promise<Scan> {
  if (file.size > 15000000 || !['image/jpeg', 'image/png'].includes(file.type)) throw Error()
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1500 / Math.max(bitmap.height, bitmap.width))
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')
  try {
    if (!ctx || !canvas.width || !canvas.height) throw Error()
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const jpeg = canvas.toDataURL('image/jpeg', 0.9).split(',')[1]
  if (!jpeg || jpeg.length > 1800000) throw Error()
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  return { hash, jpeg, query: '', message: '送信前', checked: false, products: [], selected: null }
}

export function CardScan({ orderId, number, disabled }: { orderId: string; number: string; disabled: boolean }) {
  const router = useRouter()
  const [refreshing, refresh] = useTransition()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Scan[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [approved, setApproved] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const ready = rows.filter(row => row.selected)
  const unsent = rows.filter(row => !row.checked && !row.selected)
  const blocked = !!busy || confirmClose
  function patch(hash: string, change: Partial<Scan>) {
    setRows(list => list.map(row => row.hash === hash ? { ...row, ...change } : row))
  }
  function close() {
    setOpen(false)
    setRows([])
    setApproved(false)
    setError('')
    setConfirmClose(false)
  }
  async function pick(el: HTMLInputElement) {
    const files = Array.from(el.files ?? []).filter(f => !f.name.startsWith('.') && (f.webkitRelativePath || '').split('/').length <= 2)
    el.value = ''
    if (!files.length) return
    if (files.length + rows.length > batchSize) return setError('合計20枚まで選べます。今回の受付分だけを選択してください')
    setError('')
    setApproved(false)
    setBusy('画像を準備中')
    const next = [...rows]
    let skipped = 0
    for (const file of files) {
      try {
        const row = await prepare(file)
        if (next.some(r => r.hash === row.hash)) skipped++
        else next.push(row)
      } catch { skipped++ }
    }
    setRows(next)
    if (skipped) setError('重複または非対応の画像を' + skipped + '件除外しました。15MB以内のJPEG・PNGに対応しています')
    setBusy('')
  }
  async function recognize() {
    if (busy || !approved) return
    setApproved(false)
    setError('')
    try {
      for (const [index, row] of unsent.entries()) {
        setBusy('認識中 ' + (index + 1) + ' / ' + unsent.length)
        patch(row.hash, { checked: true, message: '送信中…' })
        const result = await readCard(orderId, row.jpeg).catch(() => ({ error: '通信が中断しました。手動で検索してください' }))
        if ('error' in result) {
          patch(row.hash, { message: result.error, checked: true })
          if (!result.error.startsWith('カード名')) break
          continue
        }
        const { reading, products } = result
        const selected = suggestCard(reading, products)
        patch(row.hash, { checked: true, products, selected, query: reading.number,
          message: [reading.name, reading.set, reading.number, reading.rarity, selected ? '候補を確認' : '商品を選択'].filter(Boolean).join(' ') })
      }
    } catch {
      setError('通信が中断しました。送信済みの画像も再認識すると追加料金がかかります')
    } finally { setBusy('') }
  }
  async function search(row: Scan) {
    setError('')
    setApproved(false)
    setBusy('検索中')
    try {
      const result = await searchStoreProducts(row.query.trim())
      const products = result.products ?? []
      patch(row.hash, { products, selected: null, checked: true, message: result.error || (products.length ? '商品を選択' : '候補なし。別の型番か商品名を入力してください') })
    } catch { setError('検索できませんでした') } finally { setBusy('') }
  }
  async function save() {
    if (!rows.length || ready.length !== rows.length || busy) return
    setError('')
    setBusy('登録中')
    try {
      const result = await importCards(orderId, ready.map(({ hash, selected: p }) => ({ hash, id: p!.id, price: p!.price, kind: p!.kind })))
      if (result.error) return setError(result.error)
      toast.success(ready.length + '枚を追加しました。状態ランクを入力してください')
      close()
    } catch { setError('登録結果を確認できません。明細を更新してください') } finally { setBusy('') }
  }

  return <div className="mb-3 flex flex-wrap gap-2">
    <Button type="button" variant="outline" disabled={disabled || refreshing} onClick={() => setOpen(true)}><ScanLine />カードスキャン</Button>
    <Button type="button" variant="ghost" disabled={disabled || refreshing} onClick={() => refresh(() => router.refresh())}>
      <RefreshCw />{refreshing ? '更新中' : '明細を更新'}
    </Button>
    <Dialog open={open} onOpenChange={value => {
      if (!value && !busy) {
        if (rows.length) setConfirmClose(true)
        else close()
      }
    }}>
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>カードスキャン　受付 {number}</DialogTitle>
          <DialogDescription>スキャナーで表面だけを1枚ずつJPEGまたはPNGで保存し、この受付分を選びます。最大20枚。裏面・本人確認書類・人が写る画像は除いてください。</DialogDescription>
        </DialogHeader>
        <input hidden ref={input} type="file" multiple accept="image/jpeg,image/png" onChange={e => void pick(e.currentTarget)} />
        <input hidden ref={folder} type="file" multiple {...{ webkitdirectory: '' }} onChange={e => void pick(e.currentTarget)} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={blocked} onClick={() => input.current?.click()}>画像を選択</Button>
          <Button variant="outline" className="hidden md:inline-flex" disabled={blocked} onClick={() => folder.current?.click()}>受付別フォルダを選択</Button>
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto">
          {rows.map((row, i) => <section key={row.hash} className="flex items-start gap-3 rounded-xl border p-3">
            <div className="w-20 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={'data:image/jpeg;base64,' + row.jpeg} alt={'カード ' + (i + 1)} className="max-h-32 w-full object-contain" />
              <Button size="sm" variant="ghost" disabled={blocked} onClick={() => { setApproved(false); setRows(rows.filter(r => r !== row)) }}>除外</Button>
            </div>
            <div className="min-w-0 flex-1 space-y-2 text-sm">
              <p className="break-words">{i + 1}．{row.message}</p>
              {row.selected && <p className="font-bold text-primary">{row.selected.name}　{formatYen(row.selected.price)} × 1枚</p>}
              <div className="flex gap-1">
                <Input aria-label={(i + 1) + '枚目の型番または商品名'} disabled={blocked} value={row.query} maxLength={100} placeholder="型番・商品名" onChange={e => patch(row.hash, { query: e.target.value, selected: null, products: [] })} />
                <Button variant="outline" disabled={blocked || !row.query.trim()} onClick={() => search(row)}>検索</Button>
              </div>
              {!!row.products.length && <select aria-label={(i + 1) + '枚目の商品'} className="h-10 w-full rounded border bg-background" disabled={blocked}
                value={row.selected ? row.selected.kind + row.selected.id : ''}
                onChange={e => patch(row.hash, { selected: row.products.find(p => p.kind + p.id === e.target.value) ?? null, checked: true })}>
                <option value="">商品を選択</option>
                {row.products.map(p => <option key={p.kind + p.id} value={p.kind + p.id}>{p.name} {p.model_number} {p.set_number}　{formatYen(p.price)}</option>)}
              </select>}
            </div>
          </section>)}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {confirmClose ? <div className="flex flex-wrap items-center gap-2 text-sm">
          未登録の画像を破棄しますか？
          <Button onClick={() => setConfirmClose(false)}>戻る</Button><Button variant="outline" onClick={close}>破棄して閉じる</Button>
        </div> : <>
          <p className="text-xs text-muted-foreground">「認識」を押すと、未送信のカード画像だけをAnthropicに送信します（有料）。商品と枚数を確認してから追加してください。1枚ずつランクを設定できます。</p>
          {!!unsent.length && <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={approved} disabled={blocked}
              onChange={e => setApproved(e.target.checked)} />
            送信する{unsent.length}枚はカード表面のみで、個人情報は写っていません
          </label>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-sm" role="status">{busy || '選択済み ' + ready.length + ' / ' + rows.length + '枚'}</span>
            {!!unsent.length && <Button disabled={blocked || !approved} onClick={recognize}>{unsent.length}枚を認識</Button>}
            <Button disabled={blocked || !ready.length || ready.length !== rows.length} onClick={save}>確認して{ready.length}枚追加</Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </div>
}
