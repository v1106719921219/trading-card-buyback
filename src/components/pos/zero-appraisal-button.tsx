'use client'

import { useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { appraisalReceipt, zeroAppraisalReceipt } from '@/actions/pos-zero-appraisal'
import { sendPaidReceipt } from '@/lib/pos-print'

// Only the staff tab that won the status transition receives a revision.
// Never resend after a timeout or on a refresh of the presentation page.
export async function printAppraisal(id: string, revision: string, reprint = false, zeroOnly = false) {
  const job = await (zeroOnly ? zeroAppraisalReceipt(id, revision) : appraisalReceipt(id, revision))
  if (!job.receipt) throw new Error(job.error)
  const result = await sendPaidReceipt(job.address, { ...job.receipt, reprint: reprint || job.receipt.reprint })
  if (!result.ok) throw new Error(result.error)
}

export function ZeroAppraisalButton({ id, updatedAt, disabled, onBusy, presentation = false }: {
  presentation?: boolean
  id: string; updatedAt: string; disabled?: boolean; onBusy?: (busy: boolean) => void
}) {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  async function print() {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    onBusy?.(true)
    setError('')
    try {
      await printAppraisal(id, updatedAt, presentation || sent, !presentation)
      setSent(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '印刷できませんでした。用紙と接続をご確認ください。')
    } finally {
      lock.current = false
      setBusy(false)
      onBusy?.(false)
    }
  }
  return <div className="space-y-2">
    <Button type="button" className="h-12 text-base" onClick={print} disabled={busy || disabled}>
      <Printer/>{busy ? '印刷中…' : presentation ? '査定明細を再印刷（1枚）' : sent ? '0円の査定明細を再印刷' : '0円の査定明細を印刷'}
    </Button>
    {error ? <p role="alert" className="text-destructive">{error}</p> :
      sent && <p role="status" className="text-emerald-800">査定明細を印刷しました。</p>}
  </div>
}
