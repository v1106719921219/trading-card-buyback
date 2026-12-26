'use client'

import { useEffect, useOptimistic, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, ArrowRight, Check, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { splitGradingItem, returnGradingItem, updateAppraisalItem } from '@/actions/pos-buyback'
import { BatchReturn } from './batch-return'
import { BuySteps } from '@/components/pos/buy-steps'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { PriceChange, UnitPriceDialog } from '@/components/pos/unit-price'
import { calculatePricing, missingBase, pricingFor, formatYen, needsItemRank, planRankChange, sumAppraisal } from '@/lib/pos-buyback'
import type { ConditionRank, Order, OrderItem, PosPricing } from '@/types/database'


export function ItemGrading({ initialId, order, items: savedItems, ranks, customerLabel, confirming, onBack, onConfirm, onWait }: {
  initialId: string
  order: Order
  items: OrderItem[]
  ranks: ConditionRank[]
  customerLabel: string
  confirming: boolean
  onBack: () => void
  onConfirm: () => void
  onWait: () => void
}) {
  const router = useRouter()
  useEffect(() => {
    const target = initialId && document.getElementById('grade-' + initialId)
    if (target) target.scrollIntoView({ block: 'center' })
    else window.scrollTo(0, 0)
  }, [initialId])
  const [saving, startSave] = useTransition()
  // 選択と合計を即時表示。サーバーが返した明細を基準に、保存中の行だけ重ねる。
  const [items, preview] = useOptimistic(savedItems, (rows, change: Pick<OrderItem, 'id' | 'condition_rank' | 'unit_price' | 'deduction_reason' | 'pos_pricing'>) =>
    rows.map(row => row.id === change.id ? { ...row, ...change } : row)
  )
  const [draft, setDraft] = useState<OrderItem | null>(null)
  const [returning, setReturning] = useState<{ item: OrderItem; updatedAt: string; quantity: string } | null>(null)
  const [split, setSplit] = useState<{item: OrderItem; updatedAt: string; value: string} | null>(null)
  const splitCount = Number(split?.value)
  const validSplit = split && /^\d+$/.test(split.value) && splitCount >= 1 && splitCount < split.item.quantity
  const busy = saving || confirming
  const originals = new Map(savedItems.map(row => [row.id, row]))
  const singles = items.filter(i => !i.price_band_id)
  const bulk = items.filter(i => i.price_band_id)
  const missing = singles.filter(needsItemRank)
  const { count, total } = sumAppraisal(items)
  const qty = Number(returning?.quantity)
  const valid = !!returning && /^\d+$/.test(returning.quantity) && Number.isSafeInteger(qty) && qty > 0 && qty <= returning.item.quantity
  const finish = valid && qty === count

  function divide(quantity: number | 'each') {
    if (!split || busy) return
    const {item, updatedAt} = split
    startSave(async () => {
      try {
        const result = await splitGradingItem({
          orderId: order.id, itemId: item.id, updatedAt, original: item.quantity,
          unitPrice: item.unit_price, rank: item.condition_rank ?? null, quantity,
        })
        if (result.error) toast.error(result.error)
        else toast.success('明細を分けました。各行で状態ランクを選んでください')
      } catch {
        toast.error('保存結果を確認できません。再操作の前に枚数をご確認ください')
      } finally {
        setSplit(null)
        router.refresh()
      }
    })
  }

  function submitReturn() {
    if (!returning || !valid || busy) return
    const { item, updatedAt } = returning
    startSave(async () => {
      try {
        const result = await returnGradingItem({
          orderId: order.id, itemId: item.id, updatedAt, total, original: item.quantity,
          quantity: qty, unitPrice: item.unit_price, rank: item.condition_rank ?? null, finish,
        })
        if (result.error) {
          toast.error(result.error, { duration: 10000 })
          router.refresh()
        } else if (finish) {
          toast.success('全品返却で受付を終了しました')
          router.replace('/pos/buy')
        } else {
          toast.success(item.product_name + ' ' + qty + '枚を返却分に分けました')
        }
      } catch {
        toast.error('保存結果を確認できません。再操作の前に返却枚数をご確認ください')
        router.refresh()
      } finally {
        setReturning(null)
      }
    })
  }

  function save(item: OrderItem, code: string | null, price: number, reason: string | null | undefined, pricing: PosPricing) {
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
      preview({ id: item.id, condition_rank: code, unit_price: price, deduction_reason: reason ?? null, pos_pricing: pricing })
      try {
        const result = await updateAppraisalItem(order.id, item.id, {
          quantity: item.quantity, condition_rank: code, unit_price: price, deduction_reason: reason ?? null, pricing,
          expected: { pricing: item.pos_pricing ?? null, reason: item.deduction_reason ?? null, quantity: item.quantity, unit_price: item.unit_price, condition_rank: item.condition_rank ?? null },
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
    const plan = planRankChange(item, rank, ranks)
    if (plan.action === 'unchanged') return
    if (plan.action === 'error') return toast.error(plan.message)
    save(item, rank.code, plan.price, item.deduction_reason, plan.pricing)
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">同じ行のカードには同じランクが付きます。状態が違う場合は「ランクを分ける」、一部を返す場合は「返却」を押してください。</p>
          {singles.length > 1 && <BatchReturn stage="grading" order={order} items={items} disabled={busy} />}
        </div>
        {!ranks.length && <p role="alert" className="text-destructive">状態ランクを読み込めません。「設定」で有効なランクをご確認ください。</p>}
        {singles.map((item, index) => {
          const pending = originals.get(item.id) !== item
          const ungraded = needsItemRank(item)
          const pricing = pricingFor(item, ranks)
          return (
            <section key={item.id} id={'grade-' + item.id} className={'scroll-mt-20 rounded-2xl border p-4 ' + (item.id === initialId ? 'ring-2 ring-primary ' : '') + (ungraded ? 'border-amber-300 bg-amber-50/40' : 'bg-card')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="break-words font-semibold">{index + 1}. {item.product_name}　<span className="whitespace-nowrap text-primary">{item.quantity} 枚</span></h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {missingBase(item) ? '買取する場合は「商品・枚数に戻る」で受付単価を入力してください' : '受付単価 ' + formatYen(pricing.base)}
                    {item.deduction_reason && ' ・ ' + item.deduction_reason}
                  </p>
                </div>
                {item.quantity > 1 && <Button type="button" className="h-11 border-blue-400 text-blue-900" variant="outline" disabled={busy}
                  onClick={() => setSplit({item, updatedAt: order.updated_at, value: '1'})}>ランクを分ける</Button>}
                {!ungraded && <Button type="button" className="h-11" variant="outline" disabled={pending || confirming}
                  onClick={() => setDraft(item)}>状態以外の調整</Button>}
                {ungraded ? <span className="rounded-md bg-amber-100 px-3 py-1 text-sm text-amber-900">未設定</span> :
                  <div className="text-right tabular-nums">
                    <div className="text-xs">{item.condition_rank}　{formatYen(item.unit_price)} × {item.quantity}</div>
                    <strong className="text-lg">{formatYen(item.quantity * item.unit_price)}</strong>
                  </div>}
              </div>
              <PriceChange item={item} ranks={ranks} />
              <div role="group" aria-label={item.product_name + 'の状態ランク'} className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {ranks.map(rank => {
                  const active = item.condition_rank === rank.code
                  const next = calculatePricing(pricing, rank.rate)
                  return (
                    <button type="button" key={rank.code} aria-pressed={active} title={rank.description ?? rank.label}
                      disabled={confirming || pending || missingBase(item)} onClick={() => choose(item, rank)}
                      className={'touch-manipulation rounded-xl border px-2 py-2 text-sm ' + (active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary')}>
                      <span className="block">{active && <Check className="mr-1 inline h-4 w-4" />}<b>{rank.code}</b> {rank.label}</span>
                      <span className="text-xs tabular-nums">
                        {missingBase(item) ? '単価未定' : !next.valid ? '調整を見直す' :
                          (rank.rate == null ? '個別' : Math.round(rank.rate * 100) + '%') + ' ・ ' + formatYen(next.price)}
                      </span>
                    </button>
                  )
                })}
                <button type="button" disabled={busy} aria-label={item.product_name + 'を返却'}
                  className="min-h-14 touch-manipulation rounded-xl border border-red-300 bg-red-50 px-2 py-2 text-sm text-red-800 hover:border-red-600 disabled:opacity-50"
                  onClick={() => setReturning({ item, updatedAt: order.updated_at, quantity: '1' })}>
                  <span className="block font-bold"><Undo2 className="mr-1 inline h-4 w-4" />返却</span>
                  <span className="text-xs">買取対象外</span>
                </button>
              </div>
            </section>
          )
        })}
        {!!bulk.length && <section className="space-y-1 rounded-xl bg-muted p-3 text-sm">
          <h3 className="font-semibold">まとめ買取（ランク不要）</h3>
          {bulk.map(item => (
            <div key={item.id} className="flex flex-wrap items-center gap-2">
              <span>{item.product_name}　{formatYen(item.unit_price)} × {item.quantity} 枚　{formatYen(item.quantity * item.unit_price)}</span>
              <PriceChange item={item} ranks={ranks} />
              <Button type="button" className="ml-auto h-11" variant="outline" disabled={confirming || originals.get(item.id) !== item}
                onClick={() => setDraft(item)}>状態以外の調整</Button>
            </div>
          ))}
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
        ) : <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-12" disabled={busy || !items.length} onClick={onWait}>
            {order.line_push_user_id ? '査定完了・LINEで呼び出して受付へ' : '査定完了・受付に戻る'}
          </Button>
          <Button type="button" className="h-12 px-5 text-base" disabled={busy || !items.length} onClick={onConfirm}>査定結果を提示<ArrowRight /></Button>
        </div>}
      </div>
      {split && <AlertDialog open onOpenChange={open => { if (!open && !busy) setSplit(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>ランクを分ける</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{split.item.product_name}　計{split.item.quantity}枚。分けた後、行ごとにランクを選べます。{split.item.condition_rank && '変更するまでは現在のランクと調整額を引き継ぎます。'}</AlertDialogDescription>
          </AlertDialogHeader>
          {split.item.quantity <= 50 && <Button type="button" disabled={busy} className="h-12 text-base" onClick={() => divide('each')}>
            1枚ずつに分ける（{split.item.quantity}行）
          </Button>}
          {split.item.quantity > 2 && <div className="space-y-3 border-t pt-4">
            <label className="flex items-center gap-3">別のランクにする枚数
              <Input className="h-12 w-24 text-center text-lg" inputMode="numeric" value={split.value} disabled={busy}
                onFocus={e => e.target.select()} onChange={e => setSplit({...split, value: e.target.value})} />枚
            </label>
            <Button type="button" className="h-12 w-full" variant={split.item.quantity > 50 ? 'default' : 'outline'}
              disabled={busy || !validSplit} onClick={() => divide(splitCount)}>
              {validSplit ? splitCount + '枚と' + (split.item.quantity - splitCount) + '枚に分ける' : '1〜' + (split.item.quantity - 1) + '枚で入力してください'}
            </Button>
          </div>}
          <AlertDialogFooter><AlertDialogCancel disabled={busy}>キャンセル</AlertDialogCancel></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
      {returning && <AlertDialog open onOpenChange={open => { if (!open && !busy) setReturning(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>返却する枚数を確認</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{returning.item.product_name}（{returning.item.quantity}枚）</AlertDialogDescription>
          </AlertDialogHeader>
          {returning.item.quantity > 1 && <div className="flex items-center gap-3">
            <label htmlFor="return-qty" className="text-sm">返却枚数</label>
            <Input id="return-qty" className="h-12 w-24 text-center text-lg" inputMode="numeric"
              value={returning.quantity} onFocus={e => e.target.select()}
              onChange={e => setReturning({ ...returning, quantity: e.target.value.normalize('NFKC') })} disabled={busy} />
            <Button type="button" className="h-12" variant="outline" disabled={busy}
              onClick={() => setReturning({ ...returning, quantity: String(returning.item.quantity) })}>この商品を全て返却</Button>
          </div>}
          <div className="rounded-xl bg-muted p-3 text-sm" aria-live="polite">
            {!valid ? <p className="text-destructive">1〜{returning.item.quantity}枚で入力してください。</p> : <>
              <p className="font-semibold">返却 {qty}枚　この商品の残り {returning.item.quantity - qty}枚</p>
              {finish ? <p className="mt-1 text-destructive">買取商品が残らないため、全品をお渡しして「持ち帰り」で受付を終了します。支払い・在庫登録はありません。</p> :
                <p className="mt-1">返却分は買取金額と在庫から除きます。残り {count - qty}点の{missing.length ? '仮合計' : '合計'} {formatYen(total - qty * returning.item.unit_price)}</p>}
            </>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>戻る</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={busy || !valid} onClick={submitReturn}>
              {busy ? '保存中…' : finish ? '全品返却して受付を終了' : valid ? qty + '枚を返却にする' : '返却にする'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
      {draft && <UnitPriceDialog item={draft} extra ranks={ranks} busy={busy}
        onClose={() => setDraft(null)} onSave={(price, reason, pricing) => save(draft, draft.condition_rank ?? null, price, reason, pricing)} />}
    </div>
  )
}
