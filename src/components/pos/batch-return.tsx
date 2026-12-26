'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { returnAppraisalItems } from '@/actions/pos-buyback'
import { formatYen, needsItemRank, sumAppraisal } from '@/lib/pos-buyback'
import type { Order, OrderItem } from '@/types/database'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { printAppraisal } from './zero-appraisal-button'

type Props = { stage: 'grading' | 'present'; order: Order; items: OrderItem[]; disabled: boolean }

export function BatchReturn({ stage, order, items, disabled }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Button type="button" variant="outline" className="h-11 border-red-300 text-red-800" disabled={disabled} onClick={() => setOpen(true)}>
      <Undo2 />まとめて返却
    </Button>
    {open && <ReturnDialog stage={stage} order={order} items={items} disabled={disabled} close={() => setOpen(false)} />}
  </>
}

function ReturnDialog({ stage, order, items, disabled, close }: Props & { close: () => void }) {
  const router = useRouter()
  const lock = useRef(false)
  const [saving, startSave] = useTransition()
  const [snapshot] = useState(() => ({ id: order.id, updatedAt: order.updated_at, rows: items }))
  const [values, setValues] = useState<Record<string, string>>({})
  const [selectedOnly, setSelectedOnly] = useState(false)
  const grading = stage === 'grading'
  const { count, total } = sumAppraisal(snapshot.rows)
  const candidates = grading ? snapshot.rows.filter(i => !i.price_band_id) : snapshot.rows
  const current = new Map(items.map(i => [i.id, i]))
  const stale = order.id !== snapshot.id || order.updated_at !== snapshot.updatedAt || items.length !== snapshot.rows.length ||
    snapshot.rows.some(i => {
      const row = current.get(i.id)
      return !row || row.quantity !== i.quantity || row.unit_price !== i.unit_price ||
        row.condition_rank !== i.condition_rank || row.product_name !== i.product_name || row.price_band_id !== i.price_band_id
    })
  const rows = candidates.map((item, index) => {
    const raw = values[item.id] ?? '0'
    const valid = /^\d+$/.test(raw) && Number(raw) <= item.quantity
    const qty = valid ? Number(raw) : 0
    return { item, index, raw, valid, qty }
  })
  const invalid = rows.some(row => !row.valid)
  const selected = rows.filter(r => r.qty > 0)
  const qty = selected.reduce((n, r) => n + r.qty, 0)
  const amount = selected.reduce((n, r) => n + r.qty * r.item.unit_price, 0)
  const estimate = grading && rows.some(r => r.qty < r.item.quantity && needsItemRank(r.item))
  const busy = disabled || saving
  const finish = grading && qty === count
  const canSave = !busy && !stale && !invalid && qty > 0 && (finish || qty < count)
  function set(id: string, value: string) {
    setValues(prev => ({ ...prev, [id]: value.normalize('NFKC') }))
  }

  function save() {
    if (!canSave || lock.current) return
    lock.current = true
    startSave(async () => {
      try {
        const result = await returnAppraisalItems({
          stage, finish, orderId: snapshot.id, updatedAt: snapshot.updatedAt, total, count,
          lines: selected.map(({ item, qty }) => ({
            itemId: item.id, original: item.quantity, quantity: qty, rank: item.condition_rank ?? null, unitPrice: item.unit_price,
          })),
        })
        if (result.error) {
          toast.error(result.error, { duration: 15000 })
          return
        }
        if (finish) {
          toast.success('全品返却で受付を終了しました')
          router.replace('/pos/buy')
          return
        }
        toast.success(qty + '点を返却分に分けました。残り ' + (count - qty) + '点　' + (estimate ? '仮合計 ' : '') + formatYen(total - amount))
        if (!grading && result.printRevision) {
          try {
            await printAppraisal(snapshot.id, result.printRevision)
          } catch {
            toast.error('返却は保存済みです。紙が出ていない場合は査定明細を再印刷してください。', { duration: 15000 })
          }
        }
      } catch {
        toast.error('保存結果を確認できません。再操作の前に査定明細の残りの点数をご確認ください', { duration: 15000 })
      } finally {
        close()
        router.refresh()
      }
    })
  }

  return <AlertDialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <AlertDialogContent className="max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto_auto] gap-3 p-4 data-[size=default]:sm:max-w-3xl">
      <AlertDialogHeader className="flex flex-col items-start text-left">
        <AlertDialogTitle>まとめて返却</AlertDialogTitle>
        <AlertDialogDescription>商品名を押すとその行を全て選択します。一部だけ返すときは点数を調整してください。</AlertDialogDescription>
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={busy} aria-pressed={selectedOnly}
            onClick={() => setSelectedOnly(!selectedOnly)}>{selectedOnly ? '全て表示' : '選択分のみ表示'}（{selected.length}行）</Button>
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={() => { setValues({}); setSelectedOnly(false) }}>選択解除</Button>
        </div>
      </AlertDialogHeader>
      <div className="min-h-0 space-y-2 overflow-y-auto overscroll-contain">
        {selectedOnly && !selected.length && !invalid && <p className="p-4 text-sm">選択中の商品はありません。「全て表示」で商品を選べます。</p>}
        {rows.map(({ item, index, raw, valid, qty }) => {
          if (selectedOnly && valid && !qty) return null
          const name = (index + 1) + '. ' + item.product_name
          return <div key={item.id} className={'flex flex-wrap items-center gap-2 rounded-xl border p-2 ' +
            (!valid ? 'border-red-600' : qty ? 'border-orange-400 bg-orange-50' : '')}>
            <label className="flex min-h-12 min-w-0 flex-[1_1_14rem] cursor-pointer items-center gap-3 px-1">
              <input type="checkbox" checked={qty > 0} className="size-5 shrink-0 accent-orange-700" disabled={busy}
                onChange={e => set(item.id, e.target.checked ? String(item.quantity) : '0')} />
              <span className="min-w-0 break-words text-sm">
                <strong>{name}</strong>
                <span className="block text-muted-foreground">{item.condition_rank || (item.price_band_id ? 'まとめ' : 'ランク未設定')}　{formatYen(item.unit_price)} × {item.quantity}点</span>
              </span>
            </label>
            <div className="ml-auto flex items-center gap-1">
              <Button type="button" variant="outline" className="size-11" disabled={busy || qty === 0} aria-label={name + 'の返却を減らす'} onClick={() => set(item.id, String(qty - 1))}>−</Button>
              <Input aria-label={name + 'の返却点数'} inputMode="numeric" value={raw} disabled={busy} aria-invalid={!valid}
                className="h-11 w-20 bg-background text-center text-base md:text-base" onFocus={e => e.target.select()} onChange={e => set(item.id, e.target.value)} />
              <Button type="button" variant="outline" className="size-11" disabled={busy || qty >= item.quantity} aria-label={name + 'の返却を増やす'} onClick={() => set(item.id, String(qty + 1))}>＋</Button>
              <span className="w-24 text-center text-sm">{!valid ? '0〜' + item.quantity + '点' : qty === item.quantity ? '全て返却' : '残り ' + (item.quantity - qty) + '点'}</span>
            </div>
          </div>
        })}
      </div>
      <div aria-live="polite" className="rounded-xl bg-muted p-3 text-sm tabular-nums">
        {stale ? <p className="text-destructive">明細が変更されました。一度閉じて選び直してください。</p> :
          invalid ? <p className="text-destructive">返却点数を明細の範囲内で入力してください。</p> :
          qty === count ? <p className="text-destructive">{grading ? '全品をお返しして受付を終了します。支払い・在庫登録はありません。' : '全品返却は「持ち帰る」を選んでください。'}</p> :
          <>
            <p>返却 {qty}点　−{formatYen(amount)}{!grading && '　変更後の明細を1枚印刷します。'}</p>
            <p className="text-lg font-bold">買取 {count - qty}点　{estimate ? '仮合計' : '合計'} {formatYen(total - amount)}</p>
          </>}
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy} className="h-12">戻る</AlertDialogCancel>
        <Button type="button" className="h-12" variant="destructive" disabled={!canSave} onClick={save}>
          {busy ? '保存中…' : finish ? '全品返却して受付を終了' : qty + (grading ? '点を返却にする' : '点を返却して再提示')}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
