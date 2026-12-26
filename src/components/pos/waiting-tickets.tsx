'use client'

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { markTicketPrinted } from '@/actions/pos-buyback'
import { pendingWaitingTickets, reserveWaitingTicket } from '@/actions/pos-waiting-ticket'
import { checkWaitingPrinter, defaultTicketDevice, sendWaitingTicket, type TicketCopies } from '@/lib/pos-print'

const storageKey = 'pos:waiting-tickets:all-screens'
const enabledKey = 'pos:waiting-tickets:enabled-v2'
function readEnabled() {
  const tablet = defaultTicketDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
  try {
    const value = localStorage.getItem(enabledKey)
    return value === null ? tablet : value === '1'
  } catch { return tablet }
}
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
  enabled: boolean
  enable: (enabled: boolean) => void
  allScreens: boolean
  toggle: (enabled: boolean) => void
  printing: string | null
  issue: (id: string, copies: TicketCopies) => void
  warning: string
}
const Printer = createContext<PrinterState | null>(null)
export const useWaitingTickets = () => useContext(Printer)

const connectionNotice = '印刷データは未送信です。プリンタへの接続を自動で再確認します。'

// 自動印刷の設定と、実際に確認した接続エラーを区別する。表示用の通信は行わない。
export function ticketStatus(printer: PrinterState, address: string | null) {
  if (!address) return { label: 'プリンター未設定', tone: 'bg-amber-100 text-amber-900' }
  if (printer.printing) return { label: '番号札を印刷中', tone: 'bg-sky-100 text-sky-900' }
  if (!printer.enabled) return { label: '自動印刷オフ', tone: 'bg-muted text-muted-foreground' }
  if (printer.warning) {
    const label = printer.warning.startsWith(connectionNotice) ? 'プリンター接続エラー' : '番号札の発行を確認'
    return { label, tone: 'bg-red-100 text-red-900' }
  }
  return { label: '自動印刷中', tone: 'bg-emerald-100 text-emerald-900' }
}

const copyLabels = { both: 'お客様用・店舗保管用の2枚', customer: 'お客様用のみ', store: '店舗保管用のみ' }

// Treat an unanswered request as unknown. Never repeat a print based on a timeout.
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms) })])
  } finally { clearTimeout(timer) }
}

async function probePrinter(address: string) {
  try {
    const result = await within(checkWaitingPrinter(address), 18000)
    if (result) return result
  } catch { /* show the same recovery guidance */ }
  return { ok: false as const, error: 'プリンタの接続確認がタイムアウトしました' }
}

async function print(id: string, manual: boolean, copies: TicketCopies, checkedAddress?: string) {
  const reservation = await within(reserveWaitingTicket(id, manual, checkedAddress), 25000)
  if (!reservation) return '受付情報の取得がタイムアウトしました。この端末からは未送信です。用紙を確認し、買取画面を再読み込みしてください。'
  if ('skip' in reservation) return manual ? '受付情報を更新してからお試しください' : ''
  if ('error' in reservation) return reservation.error
  const { address, ticket } = reservation
  const label = '番号札 ' + ticket.intakeNumber + '（' + copyLabels[copies] + '）'
  const result = await within(sendWaitingTicket(address, ticket, copies), 20000)
  if (!result) return label + 'の印刷結果が不明です。自動再送はしません。用紙を確認し、不足分のみ手動で印刷してください。'
  if (!result.ok) return label + '：' + result.error + '。出力を確認し、不足した分だけ手動で印刷してください。'
  try {
    const record = await within(markTicketPrinted(id), 20000)
    if (record && !record.error) {
      toast.success(label + ' を発行しました')
      return ''
    }
  } catch { /* 印刷後の記録失敗は再送しない */ }
  return label + ' は印刷済みですが、記録できませんでした。再発行の前に用紙をご確認ください'
}

export function WaitingTickets({ children, address }: { children: React.ReactNode; address: string | null }) {
  const path = usePathname()
  const router = useRouter()
  const enabled = useSyncExternalStore(subscribe, readEnabled, () => false)
  const allScreens = useSyncExternalStore(subscribe, readMode, () => false)
  const [printing, setPrinting] = useState<string | null>(null)
  const [warning, setWarning] = useState('')
  // A manual request can supersede a read or a paperless probe, never a live print.
  const polling = useRef<symbol | null>(null)
  const issuing = useRef(false)
  const attempted = useRef(new Set<string>())
  function enable(value: boolean) {
    try {
      localStorage.setItem(enabledKey, value ? '1' : '0')
      window.dispatchEvent(new Event(storageKey))
    } catch { toast.error('この端末では設定を保存できません') }
  }
  function toggle(enabled: boolean) {
    try {
      localStorage.setItem(storageKey, enabled ? '1' : '0')
      window.dispatchEvent(new Event(storageKey))
    } catch { toast.error('この端末では設定を保存できません') }
  }

  const onIntake = path === '/pos/buy'
  useEffect(() => {
    if (!enabled || !address || (!onIntake && !allScreens)) return
    const checkedAddress = address
    let stopped = false
    let retryAfter = 0
    async function poll() {
      if (polling.current || issuing.current || document.visibilityState !== 'visible' || Date.now() < retryAfter) return
      const token = Symbol()
      polling.current = token
      const stale = () => stopped || polling.current !== token
      try {
        const pending = await within(pendingWaitingTickets(), 20000)
        if (stale()) return
        if (!pending) {
          setWarning('受付の取得がタイムアウトしました。通信状況を確認し、買取画面を再読み込みしてください。')
          return
        }
        const { ids, error } = pending
        if (error) { setWarning(error); return }
        if (ids.length === 0) setWarning('')
        const seen = attempted.current
        for (const id of seen) if (!ids.includes(id)) seen.delete(id)
        let changed = false
        for (const id of ids) {
          if (stale() || document.visibilityState !== 'visible') break
          if (seen.has(id)) continue
          const probe = await probePrinter(checkedAddress)
          if (stale() || document.visibilityState !== 'visible' || !readEnabled()) break
          if (!probe.ok) {
            retryAfter = Date.now() + 10000
            setWarning(connectionNotice + probe.error)
            break
          }
          issuing.current = true
          setWarning('')
          setPrinting(id)
          seen.add(id)
          try {
            const message = await print(id, false, 'both', checkedAddress).catch(() => '番号札の印刷結果が不明です。用紙を確認し、必要な場合は手動で発行してください')
            if (message) {
              setWarning(message)
              toast.error(message, { duration: 10000 })
            }
            changed = true
          } finally {
            issuing.current = false
            setPrinting(null)
          }
        }
        if (!stopped && onIntake && changed) router.refresh()
      } catch {
        if (!stale()) setWarning('番号札の自動発行を確認できません。通信と印刷結果をご確認ください')
      } finally {
        if (polling.current === token) polling.current = null
      }
    }
    void poll()
    const timer = window.setInterval(poll, 4000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      stopped = true
      polling.current = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [address, enabled, onIntake, allScreens, router])

  async function issue(id: string, copies: TicketCopies) {
    if (issuing.current) { toast.info('番号札の印刷中です。用紙をご確認ください'); return }
    polling.current = null
    issuing.current = true
    setWarning('')
    setPrinting(id)
    try {
      const message = await print(id, true, copies)
      setWarning(message)
      if (message) toast.error(message)
      router.refresh()
    } catch {
      const message = '番号札の発行結果を確認できません。用紙をご確認ください'
      setWarning(message)
      toast.error(message)
    } finally {
      issuing.current = false
      setPrinting(null)
    }
  }
  // 自動印刷を切った場合は再接続の案内だけを隠し、印刷結果の警告は残す。
  const visibleWarning = !enabled && warning.startsWith(connectionNotice) ? '' : warning
  return <Printer.Provider value={{ enabled, enable, allScreens, toggle, printing, issue, warning: visibleWarning }}>{children}</Printer.Provider>
}

export function WaitingTicketPanel({ address, storeName }: { address: string | null; storeName: string }) {
  const printer = useWaitingTickets()
  const [testing, setTesting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [diagnosis, setDiagnosis] = useState('')
  if (!printer) return null
  if (!address) return (
    <p id="ticket-printing" className="scroll-mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      QR受付の番号札を自動印刷するには、管理者が下の「店舗情報・レシート文面」でプリンタの接続先を保存してください。
    </p>
  )
  async function check() {
    if (!address) return
    setChecking(true)
    setDiagnosis('')
    try {
      const result = await probePrinter(address)
      setDiagnosis(result.ok ? '接続確認に成功しました（紙は出ません）' :
        result.error + '。この端末のWi-Fi・証明書信頼設定・ローカルネットワークの許可をご確認ください。')
    } finally { setChecking(false) }
  }
  async function test() {
    if (!address) return
    setTesting(true)
    try {
      const result = await within(sendWaitingTicket(address, {
        storeName: storeName + '\n【テスト印刷・無効】', intakeNumber: '000', createdAt: new Date().toISOString(),
        customerName: 'テスト 太郎',
      }, 'both'), 20000)
      if (!result) { setDiagnosis('テスト印刷の応答がありません。番号000の用紙をご確認ください。'); return }
      setDiagnosis(result.ok ? '番号 000 を送信しました。2枚ご確認ください。' : result.error)
      if (result.ok) toast.success('テスト印刷に成功しました。番号 000 の2枚をご確認ください')
      else toast.error(result.error, { duration: 10000 })
    } catch {
      setDiagnosis('テスト印刷の結果が不明です。用紙をご確認ください。')
    } finally { setTesting(false) }
  }
  return (
    <section id="ticket-printing" className="flex scroll-mt-4 flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-4 text-sm">
      <div>
        <h2 className="text-base font-bold">QR受付の番号札・自動印刷</h2>
        <p className="mt-1">1枚目はお客様へ。2枚目は氏名入りの店舗控えです。商品と一緒に保管してください。</p>
        <p className="my-1 text-xs text-muted-foreground">店頭のiPad 1台で有効にしてください。直近15分の新しい受付が対象です。</p>
        <label className="flex min-h-10 items-center gap-2 font-bold">
          <input type="checkbox" className="h-5 w-5" checked={printer.enabled} onChange={e => printer.enable(e.target.checked)} />
          この端末で自動発行する（{printer.enabled ? 'オン' : 'オフ'}）
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" disabled={!printer.enabled} checked={printer.enabled && printer.allScreens} onChange={e => printer.toggle(e.target.checked)} />
          この端末では他のPOS画面でも自動発行する
        </label>
        <p className="mt-2 text-xs text-muted-foreground">
          この端末に自動保存されます。{printer.enabled && !printer.allScreens && '自動印刷するには「買取」の受付画面を開いてください。'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded-lg border px-3 py-3 font-medium" disabled={checking || testing || !!printer.printing} onClick={check}>
          {checking ? '確認中…' : '接続確認（紙なし）'}
        </button>
        <button type="button" className="rounded-lg border px-3 py-3 font-medium" disabled={checking || testing || !!printer.printing} onClick={test}>
          {testing ? 'テスト中…' : '番号札をテスト印刷（2枚）'}
        </button>
      </div>
      {printer.printing && <p role="status" className="w-full font-bold">番号札を発行中です。続けて押さずにお待ちください。</p>}
      {diagnosis && <p role="status" className="w-full">{address}　{diagnosis}</p>}
      {printer.warning && <p role="alert" className="w-full text-amber-800">{printer.warning}</p>}
    </section>
  )
}
