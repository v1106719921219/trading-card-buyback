'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ScanLine } from 'lucide-react'
import { scannedTicket } from '@/lib/pos-ticket-scan'
import { checkAppraisalTicket } from '@/actions/pos-ticket-scan'

export function TicketScanner({ dirty = false, disabled = false }: { dirty?: boolean; disabled?: boolean }) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    const field = input.current
    if (!field || disabled || pending) return
    let buffer = ''
    let timer: ReturnType<typeof setTimeout>
    let active = true
    let locked = false
    const reset = () => {
      clearTimeout(timer)
      buffer = ''
      field.value = ''
    }
    async function finish() {
      const raw = buffer
      reset()
      if (!active || !raw || locked || document.hidden) return
      const ticket = scannedTicket(raw)
      if (ticket === 'test') {
        setMessage('テスト票の読み取りに成功しました。実際の店舗控えで査定を開始できます。')
        return
      }
      if (!ticket) {
        setMessage('店舗保管用のQRまたはバーコードを読み取ってください。')
        return
      }
      locked = true
      setMessage('受付を確認しています…')
      try {
        const result = await checkAppraisalTicket(ticket)
        if (!active || document.hidden) return
        if (result.error !== undefined) { setMessage(result.error); return }
        if (dirty && !window.confirm('入力中の受付内容を破棄して、読み取った受付の査定を開きますか？')) {
          setMessage('')
          return
        }
        setMessage('')
        startTransition(() => router.push(result.path))
      } catch {
        if (active) setMessage('受付の確認ができませんでした。通信状態をご確認ください。')
      } finally {
        locked = false
      }
    }
    function collect(text: string) {
      clearTimeout(timer)
      if (locked) return
      buffer = text.slice(0, 160)
      // Enter / Tab の送出がないリーダーにも対応。
      timer = setTimeout(() => {
        if (buffer.length >= 8 || document.activeElement === field) void finish()
        else reset()
      }, 350)
    }
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || document.hidden) return
      if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return
      const target = e.target
      if (target !== field && target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
      if (e.key === 'Escape') { reset(); return }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length >= 8 || (target === field && buffer)) {
          e.preventDefault()
          e.stopPropagation()
          void finish()
        }
        return
      }
      // 専用欄は貼り付け・一括入力も受け付ける。それ以外ではキーボード型の連続入力を受ける。
      if (target !== field && e.key.length === 1) {
        if (buffer || /^[hyｈＨｙＹ]$/i.test(e.key)) {
          e.preventDefault()
          collect(buffer + e.key)
        }
      }
    }
    const onInput = () => collect(field.value)
    field.addEventListener('input', onInput)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', reset)
    field.addEventListener('blur', reset)
    return () => {
      active = false
      reset()
      field.removeEventListener('input', onInput)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', reset)
      field.removeEventListener('blur', reset)
    }
  }, [dirty, disabled, pending, router])

  return <section className="w-full max-w-3xl rounded-xl border border-amber-700/30 bg-amber-50 px-4 py-3 text-amber-950">
    <label className="flex flex-wrap items-center gap-3">
      <ScanLine className="size-6" aria-hidden/>
      <span className="font-bold">店舗控えをスキャンして査定開始・再開</span>
      <input ref={input} type="text" inputMode="none" autoComplete="off" spellCheck={false} maxLength={160}
        aria-label="店舗控えのQR・バーコードスキャン欄" placeholder="QR・バーコードをスキャン（ここをタップ）"
        disabled={disabled || pending} className="h-11 min-w-0 flex-1 basis-80 rounded-lg border bg-white px-3 text-base placeholder:text-sm focus:ring-2 focus:ring-amber-600"/>
    </label>
    <p role="status" className="text-sm font-medium mt-2 empty:hidden">{pending ? '受付を開いています…' : message}</p>
  </section>
}
