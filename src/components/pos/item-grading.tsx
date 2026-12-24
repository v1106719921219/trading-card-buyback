'use client'

import { useEffect, useOptimistic, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, ArrowRight, Check } from 'lucide-react'
import { toast } from 'sonner'
import { updateAppraisalItem } from '@/actions/pos-buyback'
import { BuySteps } from '@/components/pos/buy-steps'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { applyConditionRate, formatYen, needsItemRank, sumAppraisal } from '@/lib/pos-buyback'
import type { ConditionRank, Order, OrderItem } from '@/types/database'

type Adjustment = { item: OrderItem; code: string; price: string; reason: string }

export function ItemGrading({ initialId, order, items: savedItems, ranks, customerLabel, confirming, onBack, onConfirm }: {
  initialId: string
  order: Order
  items: OrderItem[]
  ranks: ConditionRank[]
  customerLabel: string
  confirming: boolean
  onBack: () => void
  onConfirm: () => void
}) {
  const router = useRouter()
  useEffect(() => {
    const target = initialId && document.getElementById('grade-' + initialId)
    if (target) target.scrollIntoView({ block: 'center' })
    else window.scrollTo(0, 0)
  }, [initialId])
  const [saving, startSave] = useTransition()
  // 選択と合計を即時表示。サーバーが返した明細を基準に、保存中の行だけ重ねる。
  const [items, preview] = useOptimistic(savedItems, (rows, change: Pick<OrderItem, 'id' | 'condition_rank' | 'unit_price' | 'deduction_reason'>) =>
    rows.map(row => row.id === change.id ? { ...row, ...change } : row)
  )
  const [draft, setDraft] = useState<Adjustment | null>(null)
  const busy = saving || confirming
  const originals = new Map(savedItems.map(row => [row.id, row]))
  const singles = items.filter(i => !i.price_band_id)
  const bulk = items.filter(i => i.price_band_id)
  const missing = singles.filter(needsItemRank)
  const { count, total } = sumAppraisal(items)
  const selectedRank = ranks.find(r => r.code === draft?.code)
  const reference = draft?.item.list_price
  const minimum = reference == null ? 0 : applyConditionRate(reference, selectedRank?.rate)
  const needsReason = !!draft && Number(draft.price) < minimum

  function save(item: OrderItem, code: string, price: number, reason: string) {
    if (confirming) return
    const original = originals.get(item.id)
    if (!original || original.quantity !== item.quantity || original.unit_price !== item.unit_price ||
        original.condition_rank !== item.condition_rank || original.deduction_reason !== item.deduction_reason) {
      setDraft(null)
      toast.error('明細が更新されました。もう一度ランクを選んでください')
      return
    }
    setDraft(null)
    startSave(async () => {
      preview({ id: item.id, condition_rank: code, unit_price: price, deduction_reason: reason.trim() || null })
      try {
        const result = await updateAppraisalItem(order.id, item.id, {
          quantity: item.quantity, condition_rank: code, unit_price: price, deduction_reason: reason.trim() || null,
          expected: { quantity: item.quantity, unit_price: item.unit_price, condition_rank: item.condition_rank ?? null },
        })
        if (result.error) {
          toast.error(item.product_name + '　' + result.error)
          router.refresh()
          return
        }
      } catch {
        toast.error('保存結果を確認できません。明細を再読み込みしてください')
        router.refresh()
      }
    })
  }

  function choose(item: OrderItem, rank: ConditionRank) {
    const previous = ranks.find(r => r.code === item.condition_rank)
    const manual = item.list_price == null || item.unit_price !== applyConditionRate(item.list_price, previous?.rate)
    if (rank.rate === null || manual || item.deduction_reason || item.condition_rank === rank.code) {
      // 個別単価と手入力の理由を、ランク変更だけで消さない。
      setDraft({ item, code: rank.code, price: item.list_price == null && !item.unit_price && !item.condition_rank ? '' : String(item.unit_price), reason: item.deduction_reason ?? '' })
      return
    }
    save(item, rank.code, applyConditionRate(item.list_price!, rank.rate), '')
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="査定" orderNumber={order.order_number} />
      <div className="mx-auto w-full max-w-5xl flex-1 space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">② 商品ごとに状態ランクを選ぶ</h2>
            <p className="text-sm text-muted-foreground">{customerLabel}</p>
          </div>
          <span className="rounded-xl bg-muted px-3 py-2 text-sm tabular-nums" role="status">
            {saving && '保存中…　'}設定済み {singles.length - missing.length} / {singles.length} 行
          </span>
        </div>
        <p className="text-xs text-muted-foreground">選んだランクは商品ごとに保存されます。同じ行の全枚数に適用されます。選択中のランクをもう一度押すと単価や理由を調整できます。</p>
        {!ranks.length && <p role="alert" className="text-destructive">状態ランクを読み込めません。「設定」で有効なランクをご確認ください。</p>}
        {singles.map((item, index) => {
          const pending = originals.get(item.id) !== item
          const ungraded = needsItemRank(item)
          return (
            <section key={item.id} id={'grade-' + item.id} className={'scroll-mt-20 rounded-2xl border p-4 ' + (item.id === initialId ? 'ring-2 ring-primary ' : '') + (ungraded ? 'border-amber-300 bg-amber-50/40' : 'bg-card')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="break-words font-semibold">{index + 1}. {item.product_name}　<span className="whitespace-nowrap text-primary">{item.quantity} 枚</span></h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.list_price == null ? '自由入力' : '価格表 ' + formatYen(item.list_price)}
                    {item.deduction_reason && ' ・ ' + item.deduction_reason}
                  </p>
                </div>
                {ungraded ? <span className="rounded-md bg-amber-100 px-3 py-1 text-sm text-amber-900">未設定</span> :
                  <div className="text-right tabular-nums">
                    <div className="text-xs">{item.condition_rank}　{formatYen(item.unit_price)} × {item.quantity}</div>
                    <strong className="text-lg">{formatYen(item.quantity * item.unit_price)}</strong>
                  </div>}
              </div>
              <div role="group" aria-label={item.product_name + 'の状態ランク'} className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {ranks.map(rank => {
                  const active = item.condition_rank === rank.code
                  return (
                    <button type="button" key={rank.code} aria-pressed={active} title={rank.description ?? rank.label}
                      disabled={confirming || pending} onClick={() => choose(item, rank)}
                      className={'touch-manipulation rounded-xl border px-2 py-2 text-sm ' + (active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary')}>
                      <span className="block">{active && <Check className="mr-1 inline h-4 w-4" />}<b>{rank.code}</b> {rank.label}</span>
                      <span className="text-xs tabular-nums">{rank.rate == null || item.list_price == null ? '単価を入力' :
                        Math.round(rank.rate * 100) + '% ・ ' + formatYen(applyConditionRate(item.list_price, rank.rate))}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
        {!!bulk.length && <section className="space-y-1 rounded-xl bg-muted p-3 text-sm">
          <h3 className="font-semibold">まとめ買取（ランク不要）</h3>
          {bulk.map(item => <p key={item.id}>{item.product_name}　{item.quantity} 枚　{formatYen(item.quantity * item.unit_price)}</p>)}
        </section>}
      </div>
      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button type="button" variant="outline" disabled={busy} onClick={onBack} className="h-12"><ArrowLeft />商品・枚数に戻る</Button>
        <span className="text-sm">{missing.length ? '仮合計' : '合計'} {count} 点　<strong className="text-xl tabular-nums">{formatYen(total)}</strong></span>
        {missing.length ? (
          <Button type="button" className="h-12 px-5" variant="secondary" disabled={confirming}
            onClick={() => document.getElementById('grade-' + missing[0].id)?.scrollIntoView({ block: 'center' })}>
            未設定の行へ（残り {missing.length} 行）
          </Button>
        ) : <Button type="button" className="h-12 px-6 text-base" disabled={busy || !items.length} onClick={onConfirm}>査定結果を提示<ArrowRight /></Button>}
      </div>
      <Dialog open={!!draft} onOpenChange={open => { if (!open && !confirming) setDraft(null) }}>
        {draft && <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>ランク {draft.code}　単価と理由</DialogTitle>
            <DialogDescription>{draft.item.product_name}　{draft.item.quantity} 枚</DialogDescription>
          </DialogHeader>
          <label className="grid gap-2 text-sm">買取単価（円）
            <Input inputMode="numeric" value={draft.price} disabled={confirming} onFocus={e => e.target.select()} onChange={e => setDraft({ ...draft, price: e.target.value })} className="h-12 text-lg" />
          </label>
          {reference != null && selectedRank?.rate != null &&
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft({ ...draft, price: String(minimum) })}>ランク単価 {formatYen(minimum)} にする</Button>}
          <label className="grid gap-2 text-sm">減額理由{needsReason ? '（必須）' : '（任意）'}
            <Input maxLength={200} disabled={confirming} value={draft.reason} onChange={e => setDraft({ ...draft, reason: e.target.value })} placeholder="例　角に凹み" />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={confirming} onClick={() => setDraft(null)}>戻る</Button>
            <Button type="button" disabled={confirming || !/^\d+$/.test(draft.price) || Number(draft.price) > 100000000 || (needsReason && !draft.reason.trim())}
              onClick={() => save(draft.item, draft.code, Number(draft.price), draft.reason)}>この商品に保存</Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
    </div>
  )
}
