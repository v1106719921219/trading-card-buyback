'use client'

import { corporateUnverified } from '@/lib/corporate-display'
import { useEffect, useRef, useState } from 'react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getOrderPaperKyc } from '@/actions/paper-kyc'
import { getOrderPayments, getPaymentSignatureUrl, recordCashPaymentWithSignature, recordPayment, voidPayment } from '@/actions/payments'
import { PaymentRouteControl } from '@/components/admin/payment-route-control'
import { SignaturePad } from '@/components/admin/signature-pad'
import { jstToday, paymentStatusLabel, paymentMethodLabel, paymentTotal, paidAmount, remainingPayment, isCashPaymentOrder, isUndecidedPaymentOrder, plannedPaymentLabel } from '@/lib/payment-display'
import type { Order, OrderPayment, PlannedPaymentMethod, UserRole } from '@/types/database'

// 現金を一部だけ記録するときに選ぶ「残りの支払い」。初期値は置かず、必ず選ばせる（振込に載せる判断を意識的に行わせる）。
const REMAINING_PLANS: { value: PlannedPaymentMethod; label: string; note: string }[] = [
  { value: 'bank_transfer', label: '銀行振込で受け取る', note: '残額だけが振込待ちに載ります。現金で渡した分は差し引かれます。' },
  { value: 'cash', label: '後日また現金で受け取る', note: '振込対象外のままです。' },
  { value: 'undecided', label: '未定', note: '決まるまで振込対象外です。注文詳細の「支払予定」で後から決めます。' },
]
import { toast } from 'sonner'

export function CashPaymentCard({ order, role, onSaved }: { order: Order; role: UserRole | null; onSaved: () => void }) {
  const remaining = remainingPayment(order)
  const [date, setDate] = useState(jstToday())
  const [method, setMethod] = useState<'cash' | 'bank_transfer'>('cash')
  const [amount, setAmount] = useState('')
  const [plan, setPlan] = useState<PlannedPaymentMethod | null>(null)
  const [bankOnly, setBankOnly] = useState(false)
  const cashRoute = isCashPaymentOrder(order)
  const undecidedRoute = isUndecidedPaymentOrder(order)
  // 銀行振込を記録できないのは、支払予定が「現金手渡し」のときだけ。「未定」は現金も振込も記録できる（DB 側のトリガーと同じ条件）
  const cashOnly = cashRoute && !undecidedRoute
  const effectiveMethod = cashOnly ? 'cash' : bankOnly ? 'bank_transfer' : method
  const [saving, setSaving] = useState(false)
  const [history, setHistory] = useState<OrderPayment[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(true)
  const request = useRef<{ fingerprint: string; id: string } | null>(null)
  const [sigOpen, setSigOpen] = useState(false)
  const [signature, setSignature] = useState<string | null>(null)
  const paid = ['振込済', '振込確認済'].includes(order.status)
  const kycWaiting = !!order.kyc_deferred && !order.identity_verified_at
  // 法人申込は、登記簿を確認済みにするまで支払えない（DB 側でも止めている）
  const corporateWaiting = corporateUnverified(order)
  const canRecord = !kycWaiting && !corporateWaiting && ['admin', 'manager'].includes(role || '') && ['申込', '発送済', '検品完了'].includes(order.status) && remaining > 0
  const numericAmount = Number(amount)
  const partialCash = effectiveMethod === 'cash' && Number.isSafeInteger(numericAmount) && numericAmount > 0 && numericAmount < remaining
  const valid = !(cashOnly && bankOnly) && /^\d+$/.test(amount) && Number.isSafeInteger(numericAmount) && numericAmount > 0 && numericAmount <= remaining && !!date && (!partialCash || plan !== null)
  useEffect(() => {
    let active = true
    setHistoryLoading(true)
    Promise.all([getOrderPayments(order.id), getOrderPaperKyc(order.id)]).then(([r, paper]) => {
      if (!active) return
      setHistoryError(!!r.error || !!paper.error)
      setBankOnly(!!paper.data?.some(p => !p.revoked_at))
      if (r.data) setHistory(r.data as OrderPayment[])
    }).catch(() => { if (active) setHistoryError(true) }).finally(() => { if (active) setHistoryLoading(false) })
    return () => { active = false }
  }, [order.id, order.updated_at])
  async function save() {
    if (saving || !valid) return
    if (effectiveMethod === 'cash' && !signature) { toast.error('受領サインが必要です'); return }
    setSaving(true)
    const fingerprint = JSON.stringify([order.id, effectiveMethod, numericAmount, date, order.updated_at])
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() }
    try {
      const result = effectiveMethod === 'cash'
        ? await recordCashPaymentWithSignature(order.id, numericAmount, date, order.updated_at, request.current.id, signature!, partialCash ? plan : null)
        : await recordPayment(order.id, effectiveMethod, numericAmount, date, order.updated_at, request.current.id)
      if (result.error) toast.error(result.error)
      else {
        if ('warning' in result && result.warning) toast.warning('支払いを記録しました。' + result.warning)
        else toast.success('支払いを記録しました')
        setAmount(''); setPlan(null); setSignature(null); setSigOpen(false); onSaved()
      }
    } catch { toast.error('結果を確認できませんでした。再読み込みして支払履歴を確認してください') }
    finally { setSaving(false) }
  }
  if (order.status === '精算済') return <Card className="border-teal-400 bg-teal-50">
    <CardHeader><CardTitle>精算済み（別注文へ振り分け）</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="font-semibold">この申込みへの追加の支払いは不要です。</p>
      <p className="text-sm">元の商品明細・金額を参照用に残しています。現金分を含む合算精算で、銀行振込の記録は下記の注文にあります。この注文を振込待ち・振込CSV・未払い集計には含めません。</p>
      <p className="text-sm font-medium">銀行振込の記録先：{(order.settlement_order_numbers ?? []).join('・')}</p>
      <p className="text-sm">元明細の金額：{paymentTotal(order).toLocaleString()}円 ／ 追加支払額：0円</p>
      <p className="text-xs text-muted-foreground">元明細の金額を、銀行振込の記録先の支払額へ重複加算していません。現金分の経緯は内部メモを参照してください。</p>
    </CardContent>
  </Card>
  return <Card className={paidAmount(order) > 0 ? 'border-emerald-400 bg-emerald-50' : ''}>
    <CardHeader><CardTitle>支払状況</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {!paid && order.status !== 'キャンセル' && ['admin', 'manager'].includes(role || '') && <PaymentRouteControl key={`${order.id}:${order.updated_at}`} order={order} onSaved={onSaved} />}
      {cashRoute && <p className="rounded border border-orange-300 bg-orange-50 p-3 text-sm font-semibold">支払予定が「{plannedPaymentLabel(order.planned_payment_method)}」の注文です。振込一覧・振込CSV・一括振込の対象には入りません。{undecidedRoute ? '振り込んだ分は、下の「支払いを追加」で銀行振込として記録できます。残りの受け取り方法が決まったら、上の支払予定で選んでください。' : '残りを振込にする場合は、上の支払予定を銀行振込にしてください。'}</p>}
      {corporateWaiting && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">法人申込の登記簿が未確認です。「法人情報」で確認済みにするまで、振込・現金払いは登録できません。</p>}
      {kycWaiting && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">本人確認待ちの仮受付です。承認完了まで、一部払いを含む振込・現金払いは登録できません。</p>}
      {bankOnly && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">紙の本人確認承認済みです。確認した本人名義口座への銀行振込に限ります（現金不可）。</p>}
      <p className="font-semibold">{paidAmount(order) > 0 ? paymentStatusLabel(order) : '未払い'}</p>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt>買取合計</dt><dd className="text-right">{paymentTotal(order).toLocaleString()}円</dd>
        <dt>支払済額</dt><dd className="text-right text-emerald-800">{paidAmount(order).toLocaleString()}円</dd>
        <dt className="font-bold">残りの支払額</dt><dd className="text-right font-bold text-lg">{remaining.toLocaleString()}円</dd>
      </dl>
      {paid && <p className="text-sm">支払方法：{paymentMethodLabel(order.payment_method)}<br />最終支払日：{order.payment_date || (order.paid_at ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' }).format(new Date(order.paid_at)) : '未登録')}<br />追加のお支払いは不要です。</p>}
      <div className="space-y-2 border-t pt-3">
        <p className="text-sm font-semibold">支払履歴</p>
        {historyLoading ? <p className="text-sm">読み込み中...</p> : historyError ? <p className="text-sm text-red-600">履歴を取得できません。再読み込みしてください。</p> : history.length === 0 ? <p className="text-sm text-muted-foreground">{paid ? '従来の全額支払い記録です。' : '支払記録はありません。'}</p> : history.map(p => <div key={p.id} className={`rounded border bg-white p-2 text-sm ${p.voided_at ? 'text-muted-foreground' : ''}`}>
          <p className={p.voided_at ? 'line-through' : ''}>{p.paid_on}　{paymentMethodLabel(p.method)}　{Number(p.amount).toLocaleString()}円</p>
          {p.signature_path && <ViewSignature orderId={order.id} paymentId={p.id} />}
          {p.voided_at ? <p>取消済：{p.void_reason}</p> : role === 'admin' && order.status !== '振込確認済' && <CancelPayment order={order} payment={p} onSaved={onSaved} />}
        </div>)}
      </div>
      {canRecord && <div className="space-y-3 border-t pt-3">
        <p className="text-sm font-semibold">支払いを追加</p>
        <label className="block text-sm" htmlFor="payment-method">支払方法</label>
        <select id="payment-method" className="w-full rounded-md border bg-white p-2" value={effectiveMethod} onChange={e => setMethod(e.target.value as 'cash' | 'bank_transfer')} disabled={saving}>{(!bankOnly || cashOnly) && <option value="cash">現金手渡し</option>}{!cashOnly && <option value="bank_transfer">銀行振込</option>}</select>
        <label className="block text-sm" htmlFor="payment-date">支払日</label>
        <Input id="payment-date" type="date" max={jstToday()} value={date} onChange={e => setDate(e.target.value)} disabled={saving} />
        <label className="block text-sm" htmlFor="payment-amount">今回支払った金額（円）</label>
        <Input id="payment-amount" inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} placeholder="例：1000000" disabled={saving} />
        <Button variant="outline" size="sm" disabled={saving} onClick={() => setAmount(String(remaining))}>残額すべて（{remaining.toLocaleString()}円）を入力</Button>
        {numericAmount > remaining && <p className="text-sm text-red-600">残額を超えています。</p>}
        {partialCash && <fieldset className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3">
          <legend className="px-1 text-sm font-semibold">残り {(remaining - numericAmount).toLocaleString()}円の支払い（必須）</legend>
          {REMAINING_PLANS.map(p => <label key={p.value} className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="radio" name="remaining-plan" className="mt-1" value={p.value} checked={plan === p.value} onChange={() => setPlan(p.value)} disabled={saving} />
            <span><span className="font-medium">{p.label}</span><br /><span className="text-xs text-muted-foreground">{p.note}</span></span>
          </label>)}
          {plan === null && <p className="text-xs text-red-700">残りの支払い方法を選ぶまで記録できません。わからないときは「未定」を選んでください。</p>}
        </fieldset>}
        {undecidedRoute && effectiveMethod === 'bank_transfer' && Number.isSafeInteger(numericAmount) && numericAmount > 0 && numericAmount < remaining && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">残り {(remaining - numericAmount).toLocaleString()}円は、支払予定「未定」のままです。振込待ちには載りません。受け取り方法が決まったら、上の支払予定で選んでください。</p>}
        <p className="text-xs text-muted-foreground">実際に渡した金額を記録してください。送金を実行する機能ではありません。</p>
        {effectiveMethod === 'cash' ? <>
          <Button className="w-full bg-emerald-700 hover:bg-emerald-800" disabled={saving || !valid || historyLoading || historyError} onClick={() => { setSignature(null); setSigOpen(true) }}>受領サインをもらって記録</Button>
          <Dialog open={sigOpen} onOpenChange={o => { if (!saving) { setSigOpen(o); if (!o) setSignature(null) } }}>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>現金受領書</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div className="rounded-md border bg-gray-50 p-3 text-sm leading-6">
                  <p>注文番号：{order.order_number}</p>
                  <p>お名前：{order.customer_name} 様</p>
                  <p>受領日：{date}</p>
                  <p className="text-lg font-bold">受領金額：{numericAmount.toLocaleString()}円</p>
                  {partialCash && <p>残り {(remaining - numericAmount).toLocaleString()}円：{REMAINING_PLANS.find(p => p.value === plan)?.label ?? '未選択'}</p>}
                  <p className="mt-1">私は、上記金額を現金にて確かに受領いたしました。</p>
                </div>
                <p className="text-sm font-semibold">お客様ご署名</p>
                <SignaturePad onChange={setSignature} disabled={saving} />
                <Button className="w-full bg-emerald-700 hover:bg-emerald-800" disabled={saving || !signature} onClick={save}>{saving ? '登録中...' : '署名を保存して支払いを記録'}</Button>
                <p className="text-xs text-muted-foreground">署名がないと現金支払いは記録できません。署名画像は注文の支払履歴に保存されます。</p>
              </div>
            </DialogContent>
          </Dialog>
        </> : <AlertDialog><AlertDialogTrigger asChild><Button className="w-full bg-emerald-700 hover:bg-emerald-800" disabled={saving || !valid || historyLoading || historyError}>支払いを記録</Button></AlertDialogTrigger>
          <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>支払いを記録しますか？</AlertDialogTitle><AlertDialogDescription>{order.order_number}：{date}に{paymentMethodLabel(effectiveMethod)}で{numericAmount.toLocaleString()}円を支払った記録を追加します。登録後の残額は{Math.max(0, remaining - numericAmount).toLocaleString()}円です。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>戻る</AlertDialogCancel><AlertDialogAction disabled={saving} onClick={save}>記録する</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
        </AlertDialog>}
      </div>}
    </CardContent>
  </Card>
}

function ViewSignature({ orderId, paymentId }: { orderId: string; paymentId: string }) {
  const [loading, setLoading] = useState(false)
  async function open() {
    if (loading) return
    setLoading(true)
    try {
      const result = await getPaymentSignatureUrl(orderId, paymentId)
      if (result.error || !result.url) toast.error(result.error || '署名を表示できませんでした')
      else window.open(result.url, '_blank', 'noopener')
    } catch { toast.error('署名を表示できませんでした') }
    finally { setLoading(false) }
  }
  return <Button variant="ghost" size="sm" onClick={open} disabled={loading}>{loading ? '取得中...' : '受領サインを表示'}</Button>
}

function CancelPayment({ order, payment, onSaved }: { order: Order; payment: OrderPayment; onSaved: () => void }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  async function cancel() {
    if (!reason.trim() || saving) return
    setSaving(true)
    try {
      const result = await voidPayment(order.id, payment.id, reason, order.updated_at)
      if (result.error) toast.error(result.error)
      else { toast.success('支払記録を取り消しました'); onSaved() }
    } catch { toast.error('取消結果を確認できませんでした。再読み込みしてください') }
    finally { setSaving(false) }
  }
  return <AlertDialog><AlertDialogTrigger asChild><Button variant="ghost" size="sm" disabled={saving}>記録を取り消す</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>支払記録の取消</AlertDialogTitle><AlertDialogDescription>{payment.paid_on}の{Number(payment.amount).toLocaleString()}円を取り消し、残額に戻します。実際の返金は行いません。入力間違いや返金済みの場合のみ、理由を入力してください。</AlertDialogDescription></AlertDialogHeader><Input aria-label="取消理由" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /><AlertDialogFooter><AlertDialogCancel>戻る</AlertDialogCancel><AlertDialogAction disabled={saving || !reason.trim()} onClick={cancel}>記録を取り消す</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
}
