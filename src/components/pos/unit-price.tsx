'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { calculatePricing, formatYen, missingBase, pricingFor, pricingNeedsReason, type PricingRow } from '@/lib/pos-buyback'
import type { ConditionRank, PosPricing } from '@/types/database'

function adjustmentText({ adjustment, mode }: PosPricing) {
  return (adjustment > 0 ? '＋' : '−') + Math.abs(adjustment).toLocaleString('ja-JP') + (mode === 'yen' ? '円' : '％')
}

export function PriceChange({ item, ranks }: { item: PricingRow; ranks: ConditionRank[] }) {
  const pricing = pricingFor(item, ranks)
  const difference = pricing.base - (item.list_price ?? pricing.base)
  if (!difference && !pricing.adjustment) return null
  return (
    <span className="inline-flex flex-wrap gap-x-2 rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold tabular-nums text-amber-950">
      {!!difference && <span>単価変更　価格表 {formatYen(item.list_price!)} → 受付 {formatYen(pricing.base)}
        （{difference > 0 ? '＋' : '−'}{formatYen(Math.abs(difference))}）</span>}
      {!!pricing.adjustment && <span>状態以外 {adjustmentText(pricing)}／枚</span>}
    </span>
  )
}

export function UnitPriceDialog({ item, ranks, extra = false, busy, onClose, onSave }: {
  item: PricingRow & { product_name: string; quantity: number }
  ranks: ConditionRank[]
  extra?: boolean
  busy: boolean
  onClose: () => void
  onSave: (price: number, reason: string | null, pricing: PosPricing) => void
}) {
  const original = pricingFor(item, ranks)
  const [amount, setAmount] = useState(extra ? String(Math.abs(original.adjustment)) : missingBase(item) ? '' : String(original.base))
  const [mode, setMode] = useState(original.mode)
  const [sign, setSign] = useState(original.adjustment > 0 ? 1 : -1)
  const [reason, setReason] = useState(item.deduction_reason ?? '')
  const rank = ranks.find(r => r.code === item.condition_rank)
  const pricing = extra ? { ...original, mode, adjustment: sign * Number(amount) } : { ...original, base: Number(amount) }
  const { price, graded, valid } = calculatePricing(pricing, rank?.rate)
  const ok = valid && /^[0-9]+$/.test(amount)
  const needsReason = ok && pricingNeedsReason(pricing, item.list_price)
  const reset = extra ? 0 : item.list_price
  const unit = extra && mode === 'percent' ? '％' : '円'

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[90dvh] gap-3 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{extra ? '状態以外の調整' : '受付単価の変更'}</DialogTitle>
          <DialogDescription>{item.product_name}　{item.quantity} 枚すべてに適用</DialogDescription>
        </DialogHeader>
        {extra && (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex" role="group" aria-label="増減">
              {[-1, 1].map(n => <Button key={n} type="button" className="h-11 flex-1" aria-pressed={sign === n}
                variant={sign === n ? 'default' : 'outline'} onClick={() => setSign(n)}>{n < 0 ? '減額' : '増額'}</Button>)}
            </div>
            <div className="flex" role="group" aria-label="調整方法">
              {(['yen', 'percent'] as const).map(m => <Button key={m} type="button" className="h-11 flex-1" aria-pressed={mode === m}
                variant={mode === m ? 'default' : 'outline'} onClick={() => { if (m !== mode) { setMode(m); setAmount('') } }}>
                {m === 'yen' ? '円' : '％'}</Button>)}
            </div>
          </div>
        )}
        <div className="flex items-end gap-3">
          <label className="grid min-w-0 flex-1 gap-1 text-sm">{extra ? '1枚あたりの調整' : '受付単価'}（{unit}）
            <Input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="done"
              value={amount} onFocus={e => e.target.select()} onChange={e => setAmount(e.target.value.normalize('NFKC'))}
              className="h-12 tabular-nums md:text-lg" />
          </label>
          {reset != null && <Button type="button" variant="outline" className="h-12"
            onClick={() => setAmount(String(reset))}>{extra ? '調整なし' : '価格表 ' + formatYen(reset) + ' に戻す'}</Button>}
        </div>
        <div aria-live="polite" className="space-y-1 rounded-xl bg-muted p-3 text-sm tabular-nums">
          {ok ? <>
            <p>受付 {formatYen(pricing.base)}{rank && ' → ランク ' + rank.code + ' ' + formatYen(graded)}
              {!!pricing.adjustment && ' → 状態以外 ' + adjustmentText(pricing)}</p>
            <strong>単価 {formatYen(price)} × {item.quantity} 枚 ＝ {formatYen(price * item.quantity)}</strong>
          </> : <span className="text-destructive">{unit === '％' ? '0〜100 の整数で、' : '整数で、'}単価が0〜100,000,000円に収まるよう入力してください</span>}
        </div>
        <label className="grid gap-1 text-sm">変更理由{needsReason ? '（減額時は必須）' : '（任意）'}
          <Input maxLength={200} value={reason} onChange={e => setReason(e.target.value)} placeholder="例　相場の変更、キャンペーン" className="h-11 md:text-base" />
        </label>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>戻る</Button>
          <Button type="button" className="h-11" disabled={busy || !ok || (needsReason && !reason.trim())}
            onClick={() => onSave(price, reason.trim() || null, pricing)}>この商品に保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
