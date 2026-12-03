'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Banknote, MessageCircle, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { BuySteps } from '@/components/pos/buy-steps'
import { SummaryPane } from '@/components/pos/summary-pane'
import { recordStoreCashPayment, requestHighValueApproval } from '@/actions/pos-checkout'
import { formatYen, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'
import type { Order, OrderItem } from '@/types/database'

/**
 * 現金支払い（docs/pos/design.md 4 章 #7、3.1 節 6）。
 * 支払額を大きく出し、スタッフが金庫から数えて渡し、スタッフが記録する（店舗は staff で運用）。
 * 一定額以上は管理者のLINEに承認を依頼し、返信（ボタン）で承認されるまで記録できない（2026-12-03 決定）。
 */
export function PayScreen({
  order,
  items,
  approvalThreshold,
  adminLineLinked,
}: {
  order: Order
  items: OrderItem[]
  approvalThreshold: number | null
  adminLineLinked: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [requesting, setRequesting] = useState(false)
  const [counted, setCounted] = useState(false)
  const { count, total } = sumAppraisal(items)
  const amount = (order.inspected_total_amount ?? total) - (order.inspection_discount ?? 0)
  // 同じ内容での再送は同じ ID を使い、二重登録を防ぐ（record_order_payment は同じ ID なら重複登録しない）
  const request = useRef<{ key: string; id: string } | null>(null)
  const highValue = approvalThreshold !== null && amount >= approvalThreshold
  const approvalStatus = order.high_value_approval_status ?? null
  const approved = approvalStatus === 'approved'

  // 管理者がLINEで承認するまで待つ画面なので、軽く定期更新して気づけるようにする（高額待ちの間だけ。頻度を上げすぎるとサーバー負荷になるため30秒間隔）
  useEffect(() => {
    if (!highValue || approved) return
    const t = setInterval(() => router.refresh(), 30000)
    return () => clearInterval(t)
  }, [highValue, approved, router])

  function requestApproval() {
    setRequesting(true)
    startTransition(async () => {
      const res = await requestHighValueApproval(order.id)
      setRequesting(false)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('管理者のLINEに承認を依頼しました')
      router.refresh()
    })
  }

  function submit() {
    const key = `${order.id}:${amount}:${order.updated_at}`
    if (!request.current || request.current.key !== key) request.current = { key, id: crypto.randomUUID() }
    const requestId = request.current.id
    startTransition(async () => {
      const res = await recordStoreCashPayment(order.id, order.updated_at, requestId)
      if (res.error) {
        toast.error(res.error)
        if (res.amount) router.push(`/pos/buy/${order.id}/done`)
        return
      }
      toast.success(`${formatYen(res.amount ?? amount)} の支払いを記録しました`)
      router.push(`/pos/buy/${order.id}/done`)
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="支払い" orderNumber={order.order_number} />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_minmax(300px,34%)]">
        <div className="flex flex-col gap-4">
          <section className="rounded-2xl border bg-card px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">お渡しする現金（{count} 点）</p>
            <p className="mt-2 text-6xl font-bold tabular-nums">{formatYen(amount)}</p>
            <p className="mt-4 text-sm text-muted-foreground">金庫から数えてお渡しください。キャッシュドロワーは使いません。</p>
          </section>

          {highValue ? (
            <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm">
              <div className="flex items-center gap-1">
                <ShieldCheck className="h-4 w-4 text-amber-700" />
                高額取引（{formatYen(approvalThreshold!)} 以上）です。管理者の承認を受けてから記録してください。
              </div>
              {approved ? (
                <p className="mt-2 font-medium text-emerald-700">承認済みです。支払いを記録できます。</p>
              ) : approvalStatus === 'pending' ? (
                <p className="mt-2 flex items-center gap-2">
                  <MessageCircle className="h-4 w-4" />
                  管理者のLINEに承認を依頼中です。返信があるとこの画面が自動で更新されます。
                  <Button type="button" variant="outline" size="sm" onClick={requestApproval} disabled={requesting || !adminLineLinked}>
                    もう一度送る
                  </Button>
                </p>
              ) : (
                <div className="mt-2">
                  {adminLineLinked ? (
                    <Button type="button" size="sm" onClick={requestApproval} disabled={requesting}>
                      <MessageCircle className="h-4 w-4" />
                      管理者のLINEに承認を依頼する
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">管理者のLINE連携が未設定です。設定タブで登録してください。</p>
                  )}
                </div>
              )}
            </section>
          ) : null}

          <section className="rounded-2xl border bg-card p-4">
            <label className="flex items-start gap-3 text-sm">
              <Checkbox checked={counted} onCheckedChange={(v) => setCounted(v === true)} className="mt-0.5" />
              <span>
                現金 {formatYen(amount)} を数えてお客様にお渡しし、受け取りを確認しました。
                <span className="block text-xs text-muted-foreground">受領の署名は申込書の署名を兼ねます。</span>
              </span>
            </label>
          </section>
        </div>
        <div className="min-h-[280px]">
          <SummaryPane items={items} customerLabel={`受付 ${intakeNumberFromOrderNumber(order.order_number)} ・ ${order.customer_name} 様`} />
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button asChild variant="ghost">
          <Link href={`/pos/buy/${order.id}/sign`}>
            <ArrowLeft className="h-4 w-4" />
            署名に戻る
          </Link>
        </Button>
        <Button type="button" onClick={submit} disabled={pending || !counted || (highValue && !approved)} className="h-12 px-6 text-base">
          <Banknote className="h-4 w-4" />
          支払いを記録して完了
        </Button>
      </div>
    </div>
  )
}
