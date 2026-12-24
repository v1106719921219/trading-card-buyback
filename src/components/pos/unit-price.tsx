'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { appraisalReference, formatYen } from '@/lib/pos-buyback'
import type { ConditionRank, OrderItem } from '@/types/database'

export function PriceChange({ reference, price }: { reference: number | null; price: number }) {
  if (reference == null || price === reference) return null
  const diff = price - reference
  return (
    <span className="inline-block rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold tabular-nums text-amber-950">
      単価変更　設定 {formatYen(reference)} → {formatYen(price)}（{diff > 0 ? '+' : '−'}{formatYen(Math.abs(diff))}）
    </span>
  )
}

export function UnitPriceDialog({ item, code, ranks, busy, onClose, onSave }: {
  item: OrderItem
  code: string | null
  ranks: ConditionRank[]
  busy: boolean
  onClose: () => void
  onSave: (price: number, reason: string | null) => void
}) {
  const [price, setPrice] = useState(item.list_price == null && !item.unit_price && !item.condition_rank ? '' : String(item.unit_price))
  const [reason, setReason] = useState(item.deduction_reason ?? '')
  const reference = appraisalReference({ ...item, condition_rank: code }, ranks)
  const amount = Number(price)
  const valid = /^[0-9]+$/.test(price) && amount <= 100_000_000
  const needsReason = valid && reference != null && amount < reference

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[90dvh] gap-3 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{code ? 'ランク ' + code : 'まとめ買取'}　単価変更</DialogTitle>
          <DialogDescription>{item.product_name}　{item.quantity} 枚すべてに適用</DialogDescription>
        </DialogHeader>
        <div className="flex items-end gap-3">
          <label className="grid min-w-0 flex-1 gap-1 text-sm">買取単価（円）
            <Input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="done"
              value={price} onFocus={e => e.target.select()} onChange={e => setPrice(e.target.value.normalize('NFKC'))}
              className="h-12 tabular-nums md:text-lg" />
          </label>
          {reference != null && <Button type="button" variant="outline" className="h-12"
            onClick={() => setPrice(String(reference))}>設定単価 {formatYen(reference)} に戻す</Button>}
        </div>
        <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-1 text-sm">
          {valid ? <>
            <PriceChange reference={reference} price={amount} />
            <strong>小計 {formatYen(amount * item.quantity)}</strong>
          </> : <span className="text-destructive">0 〜 100,000,000 円の整数を入力してください</span>}
        </div>
        <label className="grid gap-1 text-sm">減額理由{needsReason ? '（必須）' : '（任意）'}
          <Input maxLength={200} value={reason} onChange={e => setReason(e.target.value)} placeholder="例　角に凹み" className="h-11 md:text-base" />
        </label>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>戻る</Button>
          <Button type="button" className="h-11" disabled={busy || !valid || (needsReason && !reason.trim())}
            onClick={() => onSave(amount, reason.trim() || null)}>この商品に保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
