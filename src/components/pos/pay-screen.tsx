'use client'

import { buyDisplay } from '@/lib/pos-display'
import { DisplayStatus, useDisplay } from './display-bridge'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Banknote, MessageCircle, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BuySteps } from '@/components/pos/buy-steps'
import { SummaryPane } from '@/components/pos/summary-pane'
import { queueReceipt } from '@/lib/pos-print'
import { useWaitingTickets } from '@/components/pos/waiting-tickets'
import { showTransferAccount, type TransferAccount } from '@/actions/pos-transfer'
import { completeZeroIntake, recordStoreTransfer, recordStoreCashPayment, requestHighValueApproval } from '@/actions/pos-checkout'
import { todayJst, formatYen, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'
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
  transfer,
  zero = false,
}: {
  zero?: boolean
  order: Order
  items: OrderItem[]
  approvalThreshold: number | null
  adminLineLinked: boolean
  transfer?: { agreement: string; registered: boolean; failed: boolean; manager: boolean; name: string }
}) {
  const router = useRouter()
  const printer = useWaitingTickets()
  const [account, setAccount] = useState<TransferAccount>()
  const [paidOn, setPaidOn] = useState(() => todayJst())
  const [confirmed, setConfirmed] = useState(false)
  const waiting = transfer && !transfer.registered
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => router.refresh(), 10000)
    return () => clearInterval(timer)
  }, [waiting, router])
  function reveal() {
    if (!transfer) return
    startTransition(async () => {
      const result = await showTransferAccount(order.id, transfer.agreement)
      if (!result.account) { toast.error(result.error); router.refresh(); return }
      setAccount(result.account)
    })
  }
  const [pending, startTransition] = useTransition()
  const [requesting, setRequesting] = useState(false)
  const { count, total } = sumAppraisal(items)
  const amount = (order.inspected_total_amount ?? total) - (order.inspection_discount ?? 0)
  // 後日振込のため再度開いた受付は、次のお客様に見せない。
  const display = useDisplay(transfer ? null : { ...buyDisplay(order.order_number,items,amount), mode:'pay',method:'cash' })
  // 同じ内容での再送は同じ ID を使い、二重登録を防ぐ（record_order_payment は同じ ID なら重複登録しない）
  const request = useRef<{ key: string; id: string } | null>(null)
  const highValue = !zero && approvalThreshold !== null && amount >= approvalThreshold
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
    if (transfer && !(account && confirmed && paidOn && transfer.manager && transfer.registered)) return
    const key = `${order.id}:${amount}:${order.updated_at}`
    if (!request.current || request.current.key !== key) request.current = { key, id: crypto.randomUUID() }
    const requestId = request.current.id
    startTransition(async () => {
      const res = zero ? await completeZeroIntake(order.id, order.updated_at, requestId) : transfer
        ? await recordStoreTransfer(order.id, order.updated_at, requestId, { agreementId:transfer.agreement, paidOn, confirmed:true })
        : await recordStoreCashPayment(order.id, order.updated_at, requestId)
      if (res.error) {
        toast.error(res.error)
        if (res.amount !== undefined) router.push(`/pos/buy/${order.id}/done`)
        return
      }
      if (!transfer && printer && res.amount !== undefined) queueReceipt(order.id, res.amount)
      toast.success(zero ? '0円で引き取り、在庫に登録しました' : `${formatYen(res.amount ?? amount)} の支払いを記録しました`)
      router.push(`/pos/buy/${order.id}/done`)
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="支払い" orderNumber={order.order_number} />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_minmax(300px,34%)]">
        <div className="flex flex-col gap-4">
          <section className="rounded-2xl border bg-card px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">{zero ? 'お引き取り合計' : transfer ? '銀行振込額' : 'お渡しする現金'}（{count} 点）</p>
            <p className="mt-2 text-6xl font-bold tabular-nums">{formatYen(amount)}</p>
            <p className="mt-4 text-sm text-muted-foreground">{zero ? '現金のお渡しはありません。商品をお預かりしたことを確認してください。' : transfer ? 'POSでは送金されません。銀行側の履歴で二重振込がないことをご確認ください。' : '金庫から数えてお渡しください。キャッシュドロワーは使いません。'}</p>
            {!transfer && <DisplayStatus status={display}/>}
          </section>

          {transfer && <section className="space-y-3 rounded-2xl border bg-card p-4">
            <h2 className="text-lg font-bold">{transfer.name} 様 ・ {transfer.failed ? '確認できません' : waiting ? '口座入力待ち' : '振込待ち'}</h2>
            {waiting ? <>
              <p>お客様のLINEで店頭QRの受付画面を開き、「振込先の入力・買取履歴・明細発行」から口座を登録してください。新規チェックインは不要です。</p>
              <Button variant="outline" onClick={() => router.refresh()}>登録状況を更新</Button>
            </> : !transfer.manager ? <p>責任者が振込先を確認し、振込完了を記録してください。</p> :
              !account ? <Button onClick={reveal} disabled={pending || (highValue && !approved)}>振込先を確認する</Button> :
                <>
                  <p className="break-all rounded-xl bg-muted p-3 text-lg">{account.bank}　{account.branch}<br/>{account.kind}　{account.account_no}<br/>{account.holder}</p>
                  <Button variant="outline" onClick={() => { setAccount(undefined); setConfirmed(false) }}>口座情報を隠す</Button>
                  <label className="block">振込日 <input type="date" className="rounded-lg border p-2" value={paidOn}
                    min={todayJst(new Date(account.created_at))} max={todayJst()}
                    onChange={e => { setPaidOn(e.target.value); setConfirmed(false) }} /></label>
                  <label className="flex items-center gap-3 font-semibold">
                    <input type="checkbox" className="size-6" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
                    本人名義と金額を照合し、銀行で送金完了を確認しました
                  </label>
                </>}
            <Button asChild variant="outline"><Link href="/pos/transfers">振込待ち一覧へ</Link></Button>
            <p className="text-sm">完了を記録すると、お客様がLINEから買取明細書を発行できます。</p>
          </section>}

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

        </div>
        <div className="min-h-[280px]">
          <SummaryPane items={items} customerLabel={`受付 ${intakeNumberFromOrderNumber(order.order_number)} ・ ${order.customer_name} 様`} />
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button asChild variant="ghost">
          <Link href={transfer ? '/pos/buy' : `/pos/buy/${order.id}/sign`}>
            <ArrowLeft className="h-4 w-4" />
            {transfer ? '後で振込・受付一覧へ' : '署名に戻る'}
          </Link>
        </Button>
        <Button type="button" onClick={submit} disabled={pending || (highValue && !approved) || (!!transfer && (!account || !confirmed || !paidOn || !transfer.registered))} className="h-12 px-6 text-base">
          <Banknote className="h-4 w-4" />
          {zero ? '0円で引き取り・在庫に入れて完了' : transfer ? '振込完了を記録' : '支払いを記録して完了'}
        </Button>
      </div>
    </div>
  )
}
