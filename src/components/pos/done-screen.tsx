'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { CheckCircle2, FileDown, FileText, Home, Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BuySteps } from '@/components/pos/buy-steps'
import { sendPaidReceipt, takeReceipt } from '@/lib/pos-print'
import { getReceiptPdf, getStoreDocumentUrl } from '@/actions/pos-checkout'
import { formatDateTimeJst, formatYen, intakeNumberFromOrderNumber, sumAppraisal, type StoreHeader } from '@/lib/pos-buyback'
import type { Order, OrderItem } from '@/types/database'

const AUTO_RETURN_SECONDS = 30

/**
 * 完了（docs/pos/design.md 3.1 節 7）。買取明細書を 80mm 幅で画面表示し、PDF 保存・ブラウザ印刷ができる。
 * 山口店では支払った端末からレシートプリンタに送る。一定時間で待機画面に戻る。
 * 取引履歴からの「再印刷」もこの画面を使う（autoReturn を切る）。
 */
export function DoneScreen({
  order,
  items,
  store,
  paidAt,
  receipt,
  identityLabel,
  staffName, customerName,
  autoReturn = true,
}: {
  order: Order
  items: OrderItem[]
  store: StoreHeader
  paidAt: string
  receipt?: { address?: string | null; amount: number }
  identityLabel: string
  staffName: string
  customerName?: string
  autoReturn?: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [left, setLeft] = useState(AUTO_RETURN_SECONDS)
  const { count, total: subtotal } = sumAppraisal(items)
  const total = receipt?.amount ?? order.paid_amount ?? subtotal
  const zero = receipt?.amount === 0
  const transfer = order.payment_method === 'bank_transfer'
  const paidLabel = transfer && order.payment_date ? order.payment_date.replaceAll('-', '/') : formatDateTimeJst(paidAt)
  const busy = useRef(false)
  const [printState, setPrintState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [printError, setPrintError] = useState('')
  const address = receipt?.address
  const print = useCallback(async (reprint: boolean) => {
    if (!address || busy.current) return
    busy.current = true
    setPrintState('sending')
    try {
      const result = await sendPaidReceipt(address, {
        store, items, customerName, transfer, amount: total, paidAtJst: paidLabel, orderNumber: order.order_number,
        intakeNumber: intakeNumberFromOrderNumber(order.order_number), reprint,
      })
      if (!result.ok) throw new Error(result.error)
      setPrintState('sent')
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : '印刷結果を確認できません')
      setPrintState('error')
    } finally { busy.current = false }
  }, [address, order.order_number, paidLabel, customerName, transfer, items, total, store])

  useEffect(() => {
    if (!autoReturn || !address || transfer) return
    const timer = setTimeout(() => {
      if (takeReceipt(order.id, total)) void print(false)
    }, 0)
    return () => clearTimeout(timer)
  }, [address, autoReturn, order.id, total, print, transfer])
  const counting = autoReturn && printState !== 'sending'

  useEffect(() => {
    if (!counting) return
    const t = setInterval(() => setLeft((s) => s - 1), 1000)
    return () => clearInterval(t)
  }, [counting])
  useEffect(() => {
    if (counting && left <= 0) router.push('/pos/standby')
  }, [left, counting, router])

  function downloadPdf() {
    startTransition(async () => {
      const res = await getReceiptPdf(order.id)
      if (res.error || !res.base64) {
        toast.error(res.error ?? 'PDF を作れませんでした')
        return
      }
      const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
      const a = document.createElement('a')
      a.href = url
      a.download = res.filename ?? 'receipt.pdf'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    })
  }

  function openAgreement() {
    startTransition(async () => {
      const res = await getStoreDocumentUrl(order.id, 'agreement_pdf')
      if (res.error || !res.url) {
        toast.error(res.error ?? '申込書 PDF がありません')
        return
      }
      window.open(res.url, '_blank', 'noopener')
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <div className="print:hidden">
        <BuySteps current="完了" orderNumber={order.order_number} />
      </div>
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-4 lg:flex-row">
        <div className="flex-1 space-y-4 print:hidden">
          <section className="rounded-2xl border border-emerald-300 bg-emerald-50 p-5">
            <div className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="h-6 w-6" />
              <h1 className="text-lg font-bold">{zero ? '0円でのお引き取りが完了しました' : transfer ? '振込完了を記録しました' : '買取が完了しました'}</h1>
            </div>
            <p className="mt-1 text-sm text-emerald-900">
              受付 {intakeNumberFromOrderNumber(order.order_number)} ・ {formatYen(total)} ・ {count} 点。{zero ? '現金のお渡しはありません。' : transfer ? 'LINEの買取履歴から明細書を発行できます。' : '古物台帳に記録しました。'}
            </p>
          </section>
          <section className="rounded-2xl border bg-card p-4">
            <h2 className="mb-3 font-bold">買取明細書（お客様控え）</h2>
            <div className="flex flex-wrap gap-2">
              {address && <Button type="button" onClick={() => void print(true)} disabled={printState === 'sending'} className="h-11">
                <Printer className="h-4 w-4" />
                {printState === 'sending' ? '印刷中…' : 'レシート再発行'}
              </Button>}
              <Button type="button" variant="outline" onClick={() => window.print()} className="h-11">
                <Printer className="h-4 w-4" />
                ブラウザ印刷
              </Button>
              <Button type="button" variant="outline" onClick={downloadPdf} disabled={pending} className="h-11">
                <FileDown className="h-4 w-4" />
                PDF 保存
              </Button>
              <Button type="button" variant="outline" onClick={openAgreement} disabled={pending} className="h-11">
                <FileText className="h-4 w-4" />
                申込書 PDF（店控え）
              </Button>
            </div>
            {receipt && !address && <p className="mt-2 text-sm">自動印刷には「設定」でプリンタの接続先を登録してください。</p>}
            {printState === 'sent' && <p role="status" className="mt-2 text-sm text-emerald-800">明細書を印刷しました。</p>}
            {printState === 'error' && <p role="alert" className="mt-2 text-sm text-destructive">{printError}。取引は完了しています。紙が出ていない場合のみ「レシート再発行」を押してください。</p>}
          </section>
          <div className="flex items-center gap-3">
            <Button asChild className="h-12 px-6 text-base">
              <Link href="/pos/standby">
                <Home className="h-4 w-4" />
                待機画面へ
              </Link>
            </Button>
            {transfer && <Button asChild variant="outline" className="h-12">
              <Link href={`/pos/transfers?tab=paid&month=${(order.payment_date ?? '').slice(0,7)}`}>振込済み一覧へ</Link>
            </Button>}
            {counting ? <span className="text-sm text-muted-foreground">{left} 秒後に自動で戻ります</span> : null}
          </div>
        </div>

        {/* 80mm 幅の明細プレビュー。印刷時はこれだけを出す */}
        <div className="print:absolute print:inset-0 print:bg-white">
          <div lang="ja" style={{ fontFamily: '"Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif' }} className="mx-auto w-[80mm] break-words rounded border bg-white p-3 text-[12px] leading-snug text-black shadow-sm print:border-0 print:shadow-none">
            <div className="text-center">
              <div className="text-sm font-bold">{store.store_name}</div>
              {store.address ? <div>{store.address}</div> : null}
              {store.phone ? <div>TEL {store.phone}</div> : null}
              {store.license_number ? <div>古物商許可番号 {store.license_number}</div> : null}
              {store.invoice && <div>登録番号 {store.invoice}</div>}
              <div className="mt-2 text-sm font-bold">{zero ? 'お引き取り明細書' : '買取明細書'}</div>
            </div>
            <div className="mt-2">{transfer ? '振込日' : '日時'} {paidLabel}</div>
            {customerName && <div className="my-1 font-bold">{customerName} 様</div>}
            <div>
              取引番号 {order.order_number}（受付 {intakeNumberFromOrderNumber(order.order_number)}）
            </div>
            <div>担当 {staffName}</div>
            <hr className="my-2 border-dashed border-black" />
            {items.map((i) => (
              <div key={i.id} className="mb-1">
                <div>
                  {i.product_name}
                  {i.condition_rank ? `（${i.condition_rank}）` : ''}
                </div>
                <div className="flex justify-between pl-2">
                  <span>
                    {i.quantity} × {formatYen(i.unit_price)}
                  </span>
                  <span>{formatYen(i.quantity * i.unit_price)}</span>
                </div>
              </div>
            ))}
            <hr className="my-2 border-dashed border-black" />
            {total !== subtotal && <div>調整額 {formatYen(total - subtotal)}</div>}
            <div className="flex items-end justify-between">
              <span>合計 {count} 点</span>
              <span className="text-base font-bold">{formatYen(total)}</span>
            </div>
            <div className="mt-2">支払方法 {zero ? '0円引取・お支払いなし' : transfer ? '銀行振込' : '現金'}</div>
            <div>本人確認 済（{identityLabel}）</div>
            <p className="mt-3 text-[10px]">{store.notes}</p>
            <p className="text-[10px]">店頭買取はクーリングオフの対象外です。</p>
          </div>
        </div>
      </div>
      <style>{`
        @media print {
          @page { size: 80mm auto; margin: 2mm; }
          body * { visibility: hidden; }
          .print\\:absolute, .print\\:absolute * { visibility: visible; }
        }
      `}</style>
    </div>
  )
}
