'use client'

import { OrderPartyName } from '@/components/admin/order-party-name'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { ShieldCheck, Eye, Landmark, RefreshCw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import type { Order } from '@/types/database'
import { bankTransferAmount, paidAmount } from '@/lib/payment-display'
import {
  getMfConnectionStatus,
  reconcileMfForOrders,
  type MatchResult,
  type DuplicateSuspect,
  type MfStatus,
} from '@/actions/mf-reconciliation'
import type { MFTransaction } from '@/lib/mf'

const MF_MATCH_LABELS = {
  matched: { label: '一致', className: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200' },
  name_mismatch: { label: '名義不一致', className: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200' },
  unmatched: { label: '未一致', className: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200' },
} as const

export default function PaymentVerificationPage() {
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [processing, setProcessing] = useState(false)
  const [confirmedIds, setConfirmedIds] = useState<Set<string>>(new Set())
  const [mfStatus, setMfStatus] = useState<MfStatus | null>(null)
  const [mfLoading, setMfLoading] = useState(false)
  const [mfResults, setMfResults] = useState<Map<string, MatchResult> | null>(null)
  const [unmatchedMfTxns, setUnmatchedMfTxns] = useState<MFTransaction[]>([])
  const [duplicateSuspects, setDuplicateSuspects] = useState<DuplicateSuspect[]>([])
  const [showMfRequiredDialog, setShowMfRequiredDialog] = useState(false)
  // 振込が 2 回以上の注文: 注文 ID → 振込 1 回ごとの日付と金額（古い順）
  const [splitPayments, setSplitPayments] = useState<Map<string, { paid_on: string; amount: number }[]>>(new Map())

  const supabase = createClient()

  async function fetchOrders() {
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('status', '振込済')
      // 現金併用（mixed）も出す。金額は振込した分だけ。振込が 2 回以上の注文は、振込 1 回ごとの内訳も出す
      .or('payment_method.is.null,payment_method.in.(bank_transfer,mixed)')
      .order('updated_at', { ascending: true })

    if (error) {
      toast.error('データの取得に失敗しました')
      return
    }
    // 振込が 2 回以上の注文は、内訳（日付・金額）を支払履歴から読む。読めなくても一覧は出す（回数だけ表示）
    const splitIds = (data || []).filter((o) => Number(o.bank_payment_count) > 1).map((o) => o.id)
    const split = new Map<string, { paid_on: string; amount: number }[]>()
    if (splitIds.length > 0) {
      const { data: payments } = await supabase
        .from('order_payments')
        .select('order_id, paid_on, amount, created_at')
        .eq('method', 'bank_transfer')
        .is('voided_at', null)
        .in('order_id', splitIds)
        .order('paid_on', { ascending: true })
        .order('created_at', { ascending: true })
      for (const p of payments ?? []) {
        split.set(p.order_id, [...(split.get(p.order_id) ?? []), { paid_on: p.paid_on, amount: Number(p.amount) }])
      }
    }
    setSplitPayments(split)
    setOrders(data || [])
    setConfirmedIds(new Set())
    setLoading(false)
  }

  useEffect(() => {
    fetchOrders()
    getMfConnectionStatus().then(setMfStatus).catch(() => setMfStatus('disconnected'))

    const params = new URLSearchParams(window.location.search)
    const mfError = params.get('mf_error')
    if (mfError) toast.error(mfError)
    if (params.get('mf_connected')) toast.success('マネーフォワードと連携しました')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function runMfReconciliation() {
    if (orders.length === 0) {
      toast.info('照合対象の注文がありません')
      return
    }
    setMfLoading(true)
    try {
      const res = await reconcileMfForOrders(orders.map((o) => o.id))
      if ('error' in res) {
        toast.error(res.error)
        return
      }
      setMfResults(new Map(res.matches.map((m) => [m.order.id, m])))
      setUnmatchedMfTxns(res.unmatchedMfTransactions)
      setDuplicateSuspects(res.duplicateSuspects)
      if (res.summary.duplicateSuspects > 0) {
        toast.error(`二重振込疑いが${res.summary.duplicateSuspects}件あります！`)
      } else if (res.summary.nameMismatch === 0 && res.summary.unmatched === 0) {
        toast.success(`全${res.summary.total}件がMF銀行明細と一致しました`)
      } else {
        toast.warning(`要確認: 名義不一致${res.summary.nameMismatch}件 / 未一致${res.summary.unmatched}件`)
      }
    } finally {
      setMfLoading(false)
    }
  }

  // MF未設定の環境（千葉など）ではMF照合を必須にしない
  const mfEnabled = mfStatus !== 'unconfigured'

  function toggleConfirmed(id: string) {
    if (mfEnabled && !mfResults) {
      setShowMfRequiredDialog(true)
      return
    }
    const next = new Set(confirmedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setConfirmedIds(next)
  }

  function toggleAll() {
    if (mfEnabled && !mfResults) {
      setShowMfRequiredDialog(true)
      return
    }
    if (confirmedIds.size === orders.length) {
      setConfirmedIds(new Set())
    } else {
      setConfirmedIds(new Set(orders.map((o) => o.id)))
    }
  }

  async function toggleInvoiceIssuer(id: string) {
    const order = orders.find((o) => o.id === id)
    if (!order) return
    const newValue = !order.customer_not_invoice_issuer
    const { error } = await supabase
      .from('orders')
      .update({ customer_not_invoice_issuer: newValue })
      .eq('id', id)
    if (error) {
      toast.error('適格事業者の更新に失敗しました')
      return
    }
    setOrders(orders.map((o) => o.id === id ? { ...o, customer_not_invoice_issuer: newValue } : o))
    toast.success(newValue ? '適格事業者を解除しました' : '適格事業者に設定しました')
  }

  // 照合する金額は振込した分だけ（現金で渡した分は含めない）
  function getAmount(order: Order): number {
    return bankTransferAmount(order)
  }

  const totalAmount = orders
    .filter((o) => confirmedIds.has(o.id))
    .reduce((sum, o) => sum + getAmount(o), 0)

  async function handleBulkVerify() {
    setProcessing(true)
    const ids = Array.from(confirmedIds)

    for (const id of ids) {
      const { error } = await supabase
        .from('orders')
        .update({ status: '振込確認済' })
        .eq('id', id)

      if (error) {
        toast.error(`確認処理に失敗しました: ${error.message}`)
        setProcessing(false)
        fetchOrders()
        return
      }
    }

    toast.success(`${ids.length}件の振込確認を完了しました`)
    setProcessing(false)
    fetchOrders()
  }

  return (
    <div className="space-y-6">
      <AdminHeader
        title="振込確認"
        description="銀行振込の確認用です。現金併用の注文は振込した分だけを照合します。振込が 2 回以上に分かれた注文は、振込 1 回ごとに銀行明細と照合します。全額現金の注文は注文詳細の支払履歴で確認してください。"
      />

      {/* MF照合（MF未設定の環境では非表示） */}
      {mfEnabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={runMfReconciliation}
            disabled={mfLoading || mfStatus === 'disconnected'}
          >
            <RefreshCw className={`mr-2 h-4 w-4 ${mfLoading ? 'animate-spin' : ''}`} />
            {mfLoading ? 'MF照合中...' : 'MF銀行明細と照合'}
          </Button>
          <a href="/api/mf/auth">
            <Button variant={mfStatus === 'connected' ? 'ghost' : 'default'} size="sm">
              <Landmark className="mr-2 h-4 w-4" />
              {mfStatus === null ? '...' : mfStatus === 'connected' ? 'MF再連携' : 'MF連携する'}
            </Button>
          </a>
          {mfStatus === 'disconnected' && (
            <span className="text-sm text-yellow-700 dark:text-yellow-400">
              マネーフォワード未連携です。「MF連携する」から認証してください
            </span>
          )}
          {mfStatus === 'connected' && !mfResults && (
            <span className="text-sm text-muted-foreground">
              MF照合を実行するまで確認チェックはできません
            </span>
          )}
        </div>
      )}

      {/* MF照合が未実行のときの警告ダイアログ */}
      <AlertDialog open={showMfRequiredDialog} onOpenChange={setShowMfRequiredDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-2xl text-red-600">
              ⚠ MF照合が未実行です
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              振込確認のチェックをする前に、必ず「MF銀行明細と照合」を実行してください。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>閉じる</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShowMfRequiredDialog(false)
                runMfReconciliation()
              }}
            >
              今すぐ照合する
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Summary */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">確認待ち</p>
            <p className="text-2xl font-bold">{orders.length}件</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">確認済チェック</p>
            <p className="text-2xl font-bold">{confirmedIds.size}件</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">確認済合計</p>
            <p className="text-2xl font-bold">{totalAmount.toLocaleString()}円</p>
          </CardContent>
        </Card>
      </div>

      {/* Actions */}
      {confirmedIds.size > 0 && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button disabled={processing}>
              <ShieldCheck className="mr-2 h-4 w-4" />
              {confirmedIds.size}件を振込確認済にする
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>振込確認を完了しますか？</AlertDialogTitle>
              <AlertDialogDescription>
                {confirmedIds.size}件（合計 {totalAmount.toLocaleString()}円）を「振込確認済」に変更します。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>キャンセル</AlertDialogCancel>
              <AlertDialogAction onClick={handleBulkVerify}>
                確認済にする
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* Table */}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">
                <Checkbox
                  checked={orders.length > 0 && confirmedIds.size === orders.length}
                  onCheckedChange={toggleAll}
                />
              </TableHead>
              <TableHead>注文番号</TableHead>
              <TableHead>お客様名</TableHead>
              <TableHead>振込先</TableHead>
              <TableHead className="text-right">振込金額</TableHead>
              <TableHead>振込日</TableHead>
              {mfResults && <TableHead>MF照合</TableHead>}
              <TableHead className="w-12"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={mfResults ? 8 : 7} className="text-center py-8 text-muted-foreground">
                  読み込み中...
                </TableCell>
              </TableRow>
            ) : orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={mfResults ? 8 : 7} className="text-center py-8 text-muted-foreground">
                  確認待ちの注文はありません
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order) => (
                <TableRow key={order.id}>
                  <TableCell>
                    <Checkbox
                      checked={confirmedIds.has(order.id)}
                      onCheckedChange={() => toggleConfirmed(order.id)}
                    />
                  </TableCell>
                  <TableCell className="font-mono text-sm">
                    <Link href={`/admin/orders/${order.id}`} className="text-primary hover:underline">
                      {order.order_number}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      <OrderPartyName order={order} />
                      <Badge
                        variant="secondary"
                        className={`cursor-pointer text-[10px] px-1.5 py-0 ${
                          !order.customer_not_invoice_issuer
                            ? 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
                            : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                        }`}
                        onClick={() => toggleInvoiceIssuer(order.id)}
                        title="クリックで適格事業者の状態を切り替え"
                      >
                        {!order.customer_not_invoice_issuer ? '適格' : '非適格'}
                      </Badge>
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">
                    {order.bank_name} {order.bank_branch}
                    <br />
                    <span className="text-muted-foreground">
                      {order.bank_account_type} {order.bank_account_number}
                    <br />
                    <span className="text-muted-foreground">{order.bank_account_holder}</span>
                    </span>
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    {getAmount(order).toLocaleString()}円
                    {Number(order.bank_payment_count) > 1 && (
                      <div className="text-xs font-normal text-muted-foreground">
                        振込 {order.bank_payment_count} 回の合計
                        {(splitPayments.get(order.id) ?? []).map((p, i) => (
                          <div key={i}>{p.amount.toLocaleString()}円</div>
                        ))}
                      </div>
                    )}
                    {order.payment_method === 'mixed' && <div className="text-xs font-normal text-muted-foreground">現金併用（現金 {(paidAmount(order) - getAmount(order)).toLocaleString()}円は別途受領済み）</div>}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {(splitPayments.get(order.id)?.length ?? 0) > 1
                      ? splitPayments.get(order.id)!.map((p, i) => <div key={i}>{new Date(p.paid_on + 'T00:00:00').toLocaleDateString('ja-JP')}</div>)
                      : new Date(order.updated_at).toLocaleDateString('ja-JP')}
                  </TableCell>
                  {mfResults && (
                    <TableCell className="text-sm">
                      {(() => {
                        const m = mfResults.get(order.id)
                        if (!m) return <span className="text-muted-foreground">-</span>
                        const badge = MF_MATCH_LABELS[m.matchType]
                        return (
                          <div className="space-y-1">
                            <Badge variant="secondary" className={badge.className}>
                              {badge.label}
                            </Badge>
                            {m.parts ? (
                              // 振込が 2 回以上の注文は、振込 1 回ごとの結果を出す
                              m.parts.map((part, i) => (
                                <p key={i} className={`text-xs ${part.mfTransaction ? 'text-muted-foreground' : 'text-red-600'}`}>
                                  {i + 1} 回目 {part.amount.toLocaleString()}円：{MF_MATCH_LABELS[part.matchType].label}
                                  <br />
                                  {part.mfTransaction
                                    ? `${part.mfTransaction.date.slice(0, 10)} ${part.mfTransaction.description || part.mfTransaction.memo}`
                                    : 'MFに該当明細なし'}
                                </p>
                              ))
                            ) : m.mfTransaction ? (
                              <p className="text-xs text-muted-foreground">
                                {m.mfTransaction.date.slice(0, 10)}{' '}
                                {m.mfTransaction.description || m.mfTransaction.memo}
                                <br />
                                {m.mfTransaction.amount.toLocaleString()}円
                              </p>
                            ) : (
                              <p className="text-xs text-red-600">MFに該当明細なし</p>
                            )}
                          </div>
                        )
                      })()}
                    </TableCell>
                  )}
                  <TableCell>
                    <Link href={`/admin/orders/${order.id}`}>
                      <Button variant="ghost" size="icon">
                        <Eye className="h-4 w-4" />
                      </Button>
                    </Link>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {/* 二重振込疑い */}
      {mfResults && duplicateSuspects.length > 0 && (
        <div className="space-y-2 rounded-md border border-red-300 bg-red-50 p-4">
          <h3 className="font-semibold text-red-700">
            ⚠ 二重振込疑い（{duplicateSuspects.length}件）
          </h3>
          <p className="text-sm text-red-700">
            照合済みの注文と同じ名義・同じ金額のMF出金が他にも見つかりました。二重に振り込んでいないか確認してください
          </p>
          <div className="rounded-md border bg-white">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>注文番号</TableHead>
                  <TableHead>名義</TableHead>
                  <TableHead className="text-right">金額</TableHead>
                  <TableHead>重複出金の日付</TableHead>
                  <TableHead>重複出金の摘要</TableHead>
                  <TableHead>口座</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {duplicateSuspects.map((d) => (
                  <TableRow key={d.mfTransaction.id}>
                    <TableCell className="text-sm font-medium">
                      <Link href={`/admin/orders/${d.order.id}`} className="underline">
                        {d.order.orderNumber}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{d.order.bankAccountHolder}</TableCell>
                    <TableCell className="text-right font-medium text-red-700">
                      {d.order.amount.toLocaleString()}円
                    </TableCell>
                    <TableCell className="text-sm">{d.mfTransaction.date.slice(0, 10)}</TableCell>
                    <TableCell className="text-sm">{d.mfTransaction.description || d.mfTransaction.memo}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{d.mfTransaction.accountName}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* 注文と紐付かないMF振込出金 */}
      {mfResults && unmatchedMfTxns.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">
            注文と紐付かないMF振込出金（{unmatchedMfTxns.length}件）
          </h3>
          <p className="text-sm text-muted-foreground">
            買取以外の振込の可能性もありますが、金額間違い・二重振込がないか確認してください
          </p>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>日付</TableHead>
                  <TableHead>摘要</TableHead>
                  <TableHead>口座</TableHead>
                  <TableHead className="text-right">金額</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unmatchedMfTxns.map((tx) => (
                  <TableRow key={tx.id}>
                    <TableCell className="text-sm">{tx.date.slice(0, 10)}</TableCell>
                    <TableCell className="text-sm">{tx.description || tx.memo}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{tx.accountName}</TableCell>
                    <TableCell className="text-right font-medium">{tx.amount.toLocaleString()}円</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  )
}
