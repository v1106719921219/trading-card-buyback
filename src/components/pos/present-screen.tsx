'use client'

import { printAppraisal, ZeroAppraisalButton } from './zero-appraisal-button'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, DoorOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BuySteps } from '@/components/pos/buy-steps'
import { SummaryPane } from '@/components/pos/summary-pane'
import { useWaitingTickets } from '@/components/pos/waiting-tickets'
import { cancelPresentedItem, reopenAppraisal, walkAwayAppraisal } from '@/actions/pos-buyback'
import { formatYen, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'
import type { Order, OrderItem } from '@/types/database'

/**
 * 査定結果の提示（docs/pos/design.md 3.1 節 3）。
 * お客様に画面を向けて合計を見せる。「持ち帰る」は査定のみで終了（記録は残す）。
 */
export function PresentScreen({ order, items }: { order: Order; items: OrderItem[] }) {
  const router = useRouter()
  const [saving, startTransition] = useTransition()
  const [printing, setPrinting] = useState(false)
  const pending = saving || printing
  const [walkOpen, setWalkOpen] = useState(false)
  const [walkNote, setWalkNote] = useState('')
  const { count, total } = sumAppraisal(items)

  const yamaguchi = !!useWaitingTickets()
  const zero = yamaguchi && total === 0 && count > 0
  const [returnId, setReturnId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const target = items.find(item => item.id === returnId)
  const qty = Number(quantity)
  const valid = !!target && Number.isSafeInteger(qty) && qty > 0 && qty <= target.quantity
  const next = total - (valid ? target.unit_price * qty : 0)
  const canReturn = valid && qty < count && next >= 0

  function partialCancel() {
    if (!target || !canReturn || pending) return
    startTransition(async () => {
      try {
        const result = await cancelPresentedItem({
          orderId: order.id, updatedAt: order.updated_at, itemId: target.id, quantity: qty,
          original: target.quantity, unitPrice: target.unit_price, total,
        })
        if (result.error) toast.error(result.error, { duration: 10000 })
        else {
          toast.success(target.product_name + ' ' + qty + '点を返却してください。残り ' + formatYen(next))
          if (result.printRevision) {
            try {
              await printAppraisal(order.id, result.printRevision)
              toast.success('変更後の査定明細をお渡しください。')
            } catch {
              toast.error('変更は保存済みです。紙が出ていない場合は査定明細を再印刷してください。', { duration: 15000 })
            }
          }
        }
      } catch {
        toast.error('更新結果を確認できません。再操作の前に明細をご確認ください')
      } finally {
        setReturnId('')
        router.refresh()
      }
    })
  }

  function back() {
    startTransition(async () => {
      const res = await reopenAppraisal(order.id)
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.push(`/pos/buy/${order.id}/appraise`)
    })
  }

  function walkAway() {
    startTransition(async () => {
      const res = await walkAwayAppraisal(order.id, walkNote)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('査定のみで終了しました（記録は残ります）')
      router.push('/pos/standby')
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="提示" orderNumber={order.order_number} />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_minmax(320px,38%)]">
        <div className="flex flex-col gap-4">
          <section className="rounded-2xl border bg-card px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">買取合計（{count} 点）</p>
            <p className="mt-2 text-6xl font-bold tabular-nums">{formatYen(total)}</p>
            <p className="mt-4 text-sm text-muted-foreground">{yamaguchi ? '受付番号を確認し、最新の査定明細をお客様にお渡しください。' : 'お客様にこの画面を向けて金額を確認してもらいます'}</p>
            {yamaguchi && <div className="mt-3"><ZeroAppraisalButton key={order.updated_at} presentation id={order.id} updatedAt={order.updated_at} disabled={saving} onBusy={setPrinting}/></div>}
          </section>
          {yamaguchi && <Button variant="outline" className="h-12 text-base" disabled={pending}
            onClick={() => router.replace('/pos/buy')}>お客様待ち・受付一覧に戻る</Button>}
          {zero ? <section className="space-y-2 rounded-2xl border bg-card p-4 text-sm">
            <h2 className="font-bold">0円でお引き取りする場合</h2>
            <p>同意を確認し、本人確認・署名のあと「支払い」で在庫に入れます。返却する場合は「持ち帰る」を選んでください。</p>
          </section> : <section className="rounded-2xl border bg-card p-4 text-sm">
            <h2 className="mb-1 font-bold">この金額で進める場合</h2>
            <p className="text-muted-foreground">
              本人確認 → 申込書への署名 → お支払いの順で進めます。
            </p>
          </section>}
        </div>
        <div className="min-h-[320px]">
          <SummaryPane items={items} customerLabel={`受付 ${intakeNumberFromOrderNumber(order.order_number)} ・ ${order.customer_name} 様`} />
        </div>
      </div>

      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" onClick={back} disabled={pending}>
            <ArrowLeft className="h-4 w-4" />
            査定に戻る
          </Button>
          {yamaguchi && count > 1 && <Button type="button" variant="outline" disabled={pending}
            onClick={() => { setReturnId(items[0].id); setQuantity('1') }}>
            一部キャンセル
          </Button>}
          <Button type="button" variant="outline" onClick={() => setWalkOpen(true)} disabled={pending} className="text-destructive">
            <DoorOpen className="h-4 w-4" />
            持ち帰る（査定のみで終了）
          </Button>
        </div>
        <Button type="button" onClick={() => router.push(`/pos/buy/${order.id}/identity`)} disabled={pending} className="h-12 px-6 text-base">
          {zero ? '0円引取に同意・本人確認へ' : '同意して本人確認へ'}
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>

      <AlertDialog open={!!target} onOpenChange={open => { if (!open && !pending) setReturnId('') }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>一部キャンセル</AlertDialogTitle>
            <AlertDialogDescription>返す商品を1種類ずつ選んでください。確定後、残りの金額を再提示します。</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="grid gap-2 text-sm">返却する商品
            <select className="h-12 w-full min-w-0 max-w-full rounded-md border bg-background px-2" value={returnId}
              disabled={pending} onChange={e => { setReturnId(e.target.value); setQuantity('1') }}>
              {items.map((i, index) => <option key={i.id} value={i.id}>{index + 1}. {i.product_name} {i.condition_rank} ／ {formatYen(i.unit_price)} × {i.quantity}点</option>)}
            </select>
          </label>
          <label className="grid gap-2 text-sm">返却点数（最大 {target?.quantity} 点）
            <Input type="number" inputMode="numeric" min={1} max={target?.quantity} value={quantity}
              disabled={pending} onChange={e => setQuantity(e.target.value)} />
          </label>
          <div aria-live="polite" className="rounded-lg bg-muted p-3 text-sm">
            {canReturn ? <>
              <p>返却分　−{formatYen(total - next)}</p>
              <p className="mt-1 text-lg font-bold">変更後　{count - qty} 点　{formatYen(next)}</p>
            </> : valid ? '全て返す場合は「持ち帰る」を選んでください。' : '返却する点数を確認してください。'}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>戻る</AlertDialogCancel>
            <Button disabled={pending || !canReturn} onClick={partialCancel}>{pending ? '更新中…' : '返却分を除いて再提示'}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={walkOpen} onOpenChange={setWalkOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>査定のみで終了しますか？</AlertDialogTitle>
            <AlertDialogDescription>
              査定の記録は残りますが、支払い・在庫・台帳には進みません。再来店時に取引履歴から呼び出せます。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input value={walkNote} onChange={(e) => setWalkNote(e.target.value)} placeholder="メモ（任意。例: 他店と比較したい）" />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>戻る</AlertDialogCancel>
            <AlertDialogAction onClick={walkAway} disabled={pending}>
              終了する
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
