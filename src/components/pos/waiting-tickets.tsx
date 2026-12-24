'use client'

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { markTicketPrinted } from '@/actions/pos-buyback'
import { pendingWaitingTickets, reserveWaitingTicket } from '@/actions/pos-waiting-ticket'
import { sendWaitingTicket, type TicketCopies } from '@/lib/pos-print'

const storageKey = 'pos:waiting-tickets:all-screens'
function readMode() {
  try { return localStorage.getItem(storageKey) === '1' } catch { return false }
}
function subscribe(notify: () => void) {
  window.addEventListener(storageKey, notify)
  window.addEventListener('storage', notify)
  return () => {
    window.removeEventListener(storageKey, notify)
    window.removeEventListener('storage', notify)
  }
}

type PrinterState = {
  allScreens: boolean
  toggle: (enabled: boolean) => void
  printing: string | null
  issue: (id: string, copies: TicketCopies) => void
  warning: string
}
const Printer = createContext<PrinterState | null>(null)
export const useWaitingTickets = () => useContext(Printer)

const copyLabels = { both: 'お客様用・店舗保管用の2枚', customer: 'お客様用のみ', store: '店舗保管用のみ' }

async function print(id: string, manual: boolean, copies: TicketCopies) {
  const reservation = await reserveWaitingTicket(id, manual)
  if ('skip' in reservation) return manual ? '受付情報を更新してからお試しください' : ''
  if ('error' in reservation) return reservation.error
  const { address, ticket } = reservation
  const result = await sendWaitingTicket(address, ticket, copies)
  const label = '番号札 ' + ticket.intakeNumber + '（' + copyLabels[copies] + '）'
  if (!result.ok) return label + '：' + result.error + '。出力を確認し、不足した分だけ手動で印刷してください。'
  try {
    const record = await markTicketPrinted(id)
    if (!record.error) {
      toast.success(label + ' を発行しました')
      return ''
    }
  } catch { /* 印刷後の記録失敗は再送しない */ }
  return label + ' は印刷済みですが、記録できませんでした。再発行の前に用紙をご確認ください'
}

export function WaitingTickets({ children, address }: { children: React.ReactNode; address: string | null }) {
  const path = usePathname()
  const router = useRouter()
  const allScreens = useSyncExternalStore(subscribe, readMode, () => false)
  const [printing, setPrinting] = useState<string | null>(null)
  const [warning, setWarning] = useState('')
  const busy = useRef(false)
  const attempted = useRef(new Set<string>())
  function toggle(enabled: boolean) {
    try {
      localStorage.setItem(storageKey, enabled ? '1' : '0')
      window.dispatchEvent(new Event(storageKey))
    } catch { toast.error('この端末では設定を保存できません') }
  }

  const onIntake = path === '/pos/buy'
  useEffect(() => {
    if (!address || (!onIntake && !allScreens)) return
    let stopped = false
    async function poll() {
      if (busy.current || document.visibilityState !== 'visible') return
      busy.current = true
      try {
        const { ids, error } = await pendingWaitingTickets()
        if (stopped) return
        if (error) { setWarning(error); return }
        if (ids.length === 0) setWarning('')
        const seen = attempted.current
        for (const id of seen) if (!ids.includes(id)) seen.delete(id)
        let changed = false
        for (const id of ids) {
          if (stopped || document.visibilityState !== 'visible') break
          if (seen.has(id)) continue
          seen.add(id)
          setPrinting(id)
          const message = await print(id, false, 'both').catch(() => '番号札の印刷結果が不明です。用紙を確認し、必要な場合は手動で発行してください')
          if (message) {
            setWarning(message)
            toast.error(message, { duration: 10000 })
          }
          changed = true
        }
        if (!stopped && onIntake && changed) router.refresh()
      } catch {
        setWarning('番号札の自動発行を確認できません。通信と印刷結果をご確認ください')
      } finally {
        busy.current = false
        setPrinting(null)
      }
    }
    void poll()
    const timer = window.setInterval(poll, 4000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [address, onIntake, allScreens, router])

  async function issue(id: string, copies: TicketCopies) {
    if (busy.current) { toast.info('受付を確認中です。少し待ってお試しください'); return }
    busy.current = true
    setPrinting(id)
    try {
      const message = await print(id, true, copies)
      setWarning(message)
      if (message) toast.error(message)
      router.refresh()
    } catch {
      toast.error('番号札の発行結果を確認できません。用紙をご確認ください')
    } finally {
      busy.current = false
      setPrinting(null)
    }
  }
  return <Printer.Provider value={{ allScreens, toggle, printing, issue, warning }}>{children}</Printer.Provider>
}

export function WaitingTicketPanel({ address, storeName }: { address: string | null; storeName: string }) {
  const printer = useWaitingTickets()
  const [testing, setTesting] = useState(false)
  if (!printer) return null
  if (!address) return (
    <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      QR受付の番号札はプリンタ未設定です。「設定」でレシートプリンタの接続先を登録してください。
    </p>
  )
  async function test() {
    if (!address) return
    setTesting(true)
    try {
      const result = await sendWaitingTicket(address, {
        storeName: storeName + '\n【テスト印刷・無効】', intakeNumber: '000', createdAt: new Date().toISOString(),
        customerName: 'テスト 太郎',
      }, 'both')
      if (result.ok) toast.success('テスト印刷に成功しました。番号 000 の2枚をご確認ください')
      else toast.error(result.error, { duration: 10000 })
    } finally { setTesting(false) }
  }
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3 text-sm">
      <div>
        <h2 className="font-bold">QR受付の番号札 · 2枚自動発行</h2>
        <p className="mt-1">1枚目はお客様へ。2枚目は氏名入りの店舗控えです。商品と一緒に保管してください。</p>
        <p className="my-1 text-xs text-muted-foreground">この画面を開くと直近15分の新しい受付を印刷します。店内の端末1台でお使いください。</p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={printer.allScreens} onChange={e => printer.toggle(e.target.checked)} />
          この端末では他のPOS画面でも自動発行する
        </label>
      </div>
      <button type="button" className="rounded-lg border px-4 py-3 font-medium" disabled={testing || !!printer.printing} onClick={test}>
        {testing ? 'テスト中…' : '番号札をテスト印刷（2枚）'}
      </button>
      {printer.warning && <p role="alert" className="w-full text-amber-800">{printer.warning}</p>}
    </section>
  )
}
