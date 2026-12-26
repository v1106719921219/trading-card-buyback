'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { TicketScanner } from '@/components/pos/ticket-scanner'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Search, UserPlus, ArrowRight, Plus, Minus, X, Printer, MessageCircle, ScanLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { UnitPriceDialog, PriceChange } from '@/components/pos/unit-price'
import { ModelInput } from '@/components/pos/model-input'
import { Input } from '@/components/ui/input'
import { ticketStatus, useWaitingTickets } from '@/components/pos/waiting-tickets'
import { BuySteps } from '@/components/pos/buy-steps'
import {
  addAppraisalItem,
  handOffAppraisal,
  createStoreIntake,
  markTicketPrinted,
  searchStoreCustomers,
  searchStoreProducts,
  type OpenIntake,
  type StoreCustomerHit,
  type StoreProductHit,
} from '@/actions/pos-buyback'
import { INTAKE_KINDS, POS_STATUS_LABELS, formatIntakeDateTime, formatYen, intakeNumberFromOrderNumber, type IntakeKind } from '@/lib/pos-buyback'
import { sendIntakeTicket } from '@/lib/pos-print'
import type { OrderStatus } from '@/types/database'

type DraftItem = {
  key: string
  kind: 'catalog' | 'store' | 'free'
  refId: string | null
  name: string
  listPrice: number | null
  base?: number
  reason?: string | null
  quantity: number
}

/**
 * 買取受付（docs/pos/design.md 4 章 #3）。
 * 顧客を電話番号か氏名で探す → なければ新規 → 持込点数と区分 → 受付番号を発行して査定へ。
 */
export function IntakeScreen({
  intakes,
  queue,
  printerAddress,
  storeName,
  numericFirst = false,
}: {
  numericFirst?: boolean
  intakes: OpenIntake[]
  queue?: { at: number; waiting: number | null }
  printerAddress: string | null
  storeName: string
}) {
  const router = useRouter()
  const tickets = useWaitingTickets()
  const waitingEnabled = !!tickets
  const printStatus = tickets && ticketStatus(tickets, printerAddress)
  const [pending, startTransition] = useTransition()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<StoreCustomerHit[] | null>(null)
  const [selected, setSelected] = useState<StoreCustomerHit | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [kind, setKind] = useState<IntakeKind>('singles')

  // 商品名の入力（価格表から探す。無ければメモとして自由入力で足せる）
  const [itemQuery, setItemQuery] = useState('')
  const [itemResults, setItemResults] = useState<StoreProductHit[]>([])
  const [itemSearching, setItemSearching] = useState(false)
  const itemSearchSeq = useRef(0)
  const [priceKey, setPriceKey] = useState<string | null>(null)
  const [draftItems, setDraftItems] = useState<DraftItem[]>([])
  const editingPrice = draftItems.find(d => d.key === priceKey)
  useEffect(() => {
    const q = itemQuery.trim()
    if (q.length < 1) return
    const seq = ++itemSearchSeq.current
    const t = setTimeout(async () => {
      setItemSearching(true)
      const res = await searchStoreProducts(q)
      if (seq !== itemSearchSeq.current) return
      setItemSearching(false)
      if (!res.error) setItemResults(res.products ?? [])
    }, 250)
    return () => clearTimeout(t)
  }, [itemQuery])

  function addDraftFromHit(hit: StoreProductHit) {
    const key = `${hit.kind}:${hit.id}`
    setDraftItems((prev) => {
      const idx = prev.findIndex((d) => d.key === key)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 }
        return next
      }
      return [...prev, { key, kind: hit.kind, refId: hit.id, name: hit.name, listPrice: hit.price, quantity: 1 }]
    })
    setItemQuery('')
    setItemResults([])
  }

  function addDraftFreeText() {
    const name = itemQuery.trim()
    if (!name) return
    const key = `free:${name}`
    setDraftItems((prev) => {
      const idx = prev.findIndex((d) => d.key === key)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 }
        return next
      }
      return [...prev, { key, kind: 'free', refId: null, name, listPrice: null, quantity: 1 }]
    })
    setItemQuery('')
    setItemResults([])
  }

  function changeDraftQty(key: string, delta: number) {
    setDraftItems((prev) =>
      prev.map((d) => (d.key === key ? { ...d, quantity: d.quantity + delta } : d)).filter((d) => d.quantity > 0)
    )
  }

  function removeDraft(key: string) {
    setDraftItems((prev) => prev.filter((d) => d.key !== key))
  }

  const [printingId, setPrintingId] = useState<string | null>(null)
  async function printTicket(o: OpenIntake) {
    if (!printerAddress) return
    setPrintingId(o.id)
    const res = await sendIntakeTicket(printerAddress, {
      storeName,
      orderNumber: o.order_number,
      intakeNumber: intakeNumberFromOrderNumber(o.order_number),
      customerName: o.customer_name,
      itemNames: [],
      createdAt: new Date(o.created_at),
    })
    setPrintingId(null)
    if (!res.ok) {
      toast.error(`受付票を印刷できませんでした: ${res.error}`)
      return
    }
    toast.success('受付票を印刷しました')
    await markTicketPrinted(o.id)
    router.refresh()
  }

  // LINEチェックインの受付は、お客様に入力させず受付票を自動で印刷する（本人確認とチェックインを分離した方針。2026-12-03 決定）。
  // このiPadが受付画面を開いている間、新しいLINEチェックインを見つけ次第プリンタへ送る。送信中に同じものを二重送信しないよう、
  // 一度送った受付idはこの画面を開いている間ずっと覚えておく（印刷に失敗した時だけ再送できるよう外す）
  const autoPrintedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!printerAddress) return
    for (const o of intakes) {
      // 山口のLINE受付は共通の番号札処理だけで発行する。
      if (waitingEnabled && o.line_checkin) continue
      if (!(o.line_checkin || o.kiosk_checkin) || o.ticket_printed_at || autoPrintedRef.current.has(o.id)) continue
      autoPrintedRef.current.add(o.id)
      void (async () => {
        const res = await sendIntakeTicket(printerAddress, {
          storeName,
          orderNumber: o.order_number,
          intakeNumber: intakeNumberFromOrderNumber(o.order_number),
          customerName: o.customer_name,
          itemNames: [],
          createdAt: new Date(o.created_at),
        })
        if (!res.ok) {
          toast.error(`${o.customer_name}様の受付票を自動印刷できませんでした: ${res.error}`)
          autoPrintedRef.current.delete(o.id)
          return
        }
        toast.success(`${o.customer_name}様の受付票を自動で印刷しました`)
        await markTicketPrinted(o.id)
        router.refresh()
      })()
    }
  }, [intakes, printerAddress, storeName, router, waitingEnabled])

  // 受付画面を開いたままのiPadで、他の端末から届くLINEチェックインにも気づけるよう、一覧を定期的に読み直す
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 10000)
    return () => clearInterval(t)
  }, [router])

  function search() {
    const q = query.trim()
    if (!q) return
    startTransition(async () => {
      const res = await searchStoreCustomers(q)
      if (res.error) {
        toast.error(res.error)
        return
      }
      setResults(res.customers ?? [])
      setIsNew(false)
      if ((res.customers ?? []).length === 0) toast.info('見つかりませんでした。新規のお客様として進められます')
    })
  }

  function chooseNew() {
    setSelected(null)
    setIsNew(true)
    // 検索語が電話番号なら電話に、そうでなければ名前に入れておく
    if (/^[\d\-ー－\s]+$/.test(query.normalize('NFKC').trim())) setNewPhone(query.trim())
    else setNewName(query.trim())
  }

  function submit(handoff = false) {
    if (pending) return
    if (handoff && (!draftItems.length || itemQuery.trim())) {
      toast.error('入力中の型番を候補から選ぶか、自由入力で明細に追加してください')
      return
    }
    const intakeCount = draftItems.length > 0 ? draftItems.reduce((s, d) => s + d.quantity, 0) : null
    startTransition(async () => {
      const res = await createStoreIntake({
        customer_id: selected?.id ?? null,
        name: isNew ? newName : '',
        phone: isNew ? newPhone : '',
        intake_count: intakeCount,
        intake_kind: kind,
      })
      if (res.error || !res.orderId) {
        toast.error(res.error ?? '受付を作れませんでした')
        return
      }
      const saved: { id: string; quantity: number }[] = []
      for (const d of draftItems) {
        const addRes = await addAppraisalItem(res.orderId, {
          product_id: d.kind === 'catalog' ? d.refId : null,
          store_product_id: d.kind === 'store' ? d.refId : null,
          product_name: d.name,
          model_number: null,
          list_price: d.listPrice,
          unit_price: d.base ?? d.listPrice ?? 0,
          intake_price: d.base,
          quantity: d.quantity,
          condition_rank: null,
          price_band_id: null,
          deduction_reason: d.reason ?? null,
          request_catalog: false,
        }).catch(() => ({ itemId: undefined, error: '通信エラー。保存状況を確認してください' }))
        if (addRes.itemId) saved.push({ id: addRes.itemId, quantity: d.quantity })
        else toast.error(`「${d.name}」を明細に追加できませんでした: ${addRes.error}`)
      }
      const intakeNumber = intakeNumberFromOrderNumber(res.orderNumber ?? '')
      if (!handoff) toast.success(`受付 ${intakeNumber} を発行しました`)
      if (printerAddress) {
        const printing = sendIntakeTicket(printerAddress, {
          storeName,
          orderNumber: res.orderNumber ?? '',
          intakeNumber,
          customerName: isNew ? newName || 'お客様' : selected?.name || 'お客様',
          itemNames: draftItems.map((d) => d.name),
          createdAt: new Date(),
        })
        const notify = printing.then(result => {
          if (!result.ok) toast.error(`受付票を印刷できませんでした: ${result.error}`)
        })
        if (!handoff) await notify
      }
      if (handoff && saved.length === draftItems.length) {
        const result = await handOffAppraisal(res.orderId, saved).catch(() => ({ error: '通信エラー。保存された明細を確認してください' }))
        if (!result.error) {
          setSelected(null)
          setIsNew(false)
          setQuery('')
          setNewName('')
          setNewPhone('')
          setResults(null)
          setKind('singles')
          setDraftItems([])
          setItemQuery('')
          setItemResults([])
          setPriceKey(null)
          toast.success('受付 ' + intakeNumber + ' を査定待ちにしました')
          router.refresh()
          window.scrollTo(0, 0)
          return
        }
        toast.error(result.error)
      } else if (handoff) {
        toast.error('査定待ちにせず受付を開きます。追加できなかった明細を確認してください')
      }
      router.push(`/pos/buy/${res.orderId}/appraise`)
    })
  }

  const customerLabel = selected
    ? `${selected.name || '（名前未登録）'} 様を選択中`
    : isNew
      ? '新規のお客様として進めます'
      : '顧客を選ぶか、新規で進めます'

  const scanner = useRef<HTMLDivElement>(null)
  const customerInput = useRef<HTMLInputElement>(null)
  const dirty = !!(selected || isNew || query || newName || newPhone || itemQuery || draftItems.length || kind !== 'singles')
  const openList = intakes.length > 0 && (
    <section aria-label="進行中の受付" className={numericFirst ? undefined : 'rounded-2xl border bg-card p-4'}>
      {!numericFirst && <h2 className="mb-3 font-bold">進行中の受付</h2>}
      <ul className={numericFirst
        ? `grid grid-cols-1 gap-3 sm:grid-cols-2 ${intakes.length >= 3 ? 'xl:grid-cols-3' : ''}`
        : 'divide-y'}>
        {intakes.map(o => {
          const confirmed = o.status === '検品完了'
          const href = o.transferPending ? 'pay' : confirmed ? 'present' : 'appraise'
          const label = o.transferPending ? '振込手続きへ' : confirmed ? (numericFirst ? '査定結果を提示' : '提示へ') : o.appraisalWaiting ? '査定を始める' : o.gradingStarted ? '査定を再開' : '続ける'
          const actions = <>
            {printerAddress && tickets && o.line_checkin ? (
              <Dialog>
                <DialogTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className={numericFirst ? "h-11 px-3" : undefined} disabled={!!tickets.printing}>
                    <Printer className="h-4 w-4" />{o.ticket_printed_at ? '再発行' : '番号札を印刷'}
                  </Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-sm">
                  <DialogHeader>
                    <DialogTitle>買取お待ち番号 {intakeNumberFromOrderNumber(o.order_number)} の印刷</DialogTitle>
                    <DialogDescription>
                      {formatIntakeDateTime(o.created_at)} 受付 ・ {o.customer_name} 様
                      <br />店舗保管用には氏名が入ります。お客様にはお客様用のみお渡しください。
                    </DialogDescription>
                  </DialogHeader>
                  <DialogClose asChild>
                    <Button className="h-12" disabled={!!tickets.printing} onClick={() => tickets.issue(o.id, 'both')}>お客様用と店舗保管用（2枚）</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button className="h-12" variant="outline" disabled={!!tickets.printing} onClick={() => tickets.issue(o.id, 'customer')}>お客様用のみ（1枚）</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button className="h-12" variant="outline" disabled={!!tickets.printing} onClick={() => tickets.issue(o.id, 'store')}>店舗保管用のみ（1枚・氏名入り）</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button variant="ghost">キャンセル</Button>
                  </DialogClose>
                </DialogContent>
              </Dialog>
            ) : printerAddress ? (
              <Button type="button" variant="ghost" size="icon" className={numericFirst ? "size-11" : "size-9"} disabled={printingId === o.id} onClick={() => printTicket(o)} title="受付票を印刷">
                <Printer className="h-4 w-4" />
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm" className={numericFirst ? 'h-11 flex-1 border-primary/40 bg-primary/5 px-3 text-base font-bold text-orange-900 hover:bg-orange-100' : undefined}>
              <Link href={`/pos/buy/${o.id}/${href}`} onClick={e => {
                if (numericFirst && dirty && !window.confirm('入力中の受付内容を破棄して、この受付を開きますか？')) e.preventDefault()
              }}>
                {label}
                {numericFirst && <ArrowRight aria-hidden />}
              </Link>
            </Button>
          </>
          if (!numericFirst) return (
            <li key={o.id} className="flex items-center gap-3 py-2">
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                {o.transferPending ? '振込待ち' : POS_STATUS_LABELS[o.status as OrderStatus] ?? o.status}
              </span>
              {o.line_checkin ? (
                <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">
                  <MessageCircle className="h-3 w-3" />
                  LINE
                </span>
              ) : null}
              {o.kiosk_checkin ? (
                <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-800">受付端末</span>
              ) : null}
              {(o.line_checkin || o.kiosk_checkin) && printerAddress ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {tickets && o.line_checkin
                    ? (tickets.printing === o.id ? '番号札 発行中…' : o.ticket_printed_at ? '番号札 発行済み' : '番号札 未確認')
                    : (o.ticket_printed_at ? '受付票 印刷済み' : '受付票 印刷中…')}
                </span>
              ) : null}
              <div className="flex-1 text-sm">
                <div className="font-medium">
                  {tickets && o.line_checkin ? '買取お待ち番号' : '受付'} {intakeNumberFromOrderNumber(o.order_number)} ・ {o.customer_name} 様
                </div>
                <div className="text-xs text-muted-foreground">
                  {o.intake_count != null ? `持込 ${o.intake_count} 点 ・ ` : ''}
                  {formatIntakeDateTime(o.created_at)} 受付
                  {queue && <span className="ml-2 font-semibold tabular-nums text-foreground">受付から{elapsed(queue.at, o.created_at)}</span>}
                  {o.item_count > 0 ? ` ・ 明細 ${o.item_count} 点 ${formatYen(o.total_amount)}` : ''}
                </div>
              </div>
              {actions}
            </li>
          )
          const status = o.transferPending ? '振込待ち' : confirmed ? '査定確定' : o.appraisalWaiting ? '査定待ち' : o.gradingStarted ? '査定中' : '受付'
          const tone = o.transferPending ? 'bg-violet-100 text-violet-900' : confirmed
            ? 'bg-emerald-100 text-emerald-900' : o.appraisalWaiting ? 'bg-blue-700 text-white' : 'bg-amber-100 text-amber-950'
          return (
            <li key={o.id} className="flex min-w-0 flex-col gap-2 rounded-2xl border border-stone-300 bg-card p-4 shadow-sm">
              <div className="flex items-center gap-3">
                <strong className="shrink-0 text-4xl font-extrabold tabular-nums xl:text-[2.75rem]">
                  <span className="sr-only">{o.line_checkin ? '買取お待ち番号' : '受付番号'}</span>
                  {intakeNumberFromOrderNumber(o.order_number)}
                </strong>
                <h2 className="min-w-0 flex-1 break-all text-xl leading-snug font-bold xl:text-2xl">
                  {o.customer_name || 'お名前未登録'}{o.customer_name && <span className="ml-1 text-base font-medium">様</span>}
                </h2>
                <span className={`shrink-0 rounded-lg px-2 py-1.5 text-base font-bold ${tone}`}>{status}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3 text-sm tabular-nums">
                <time dateTime={o.created_at}>{formatIntakeDateTime(o.created_at)} 受付</time>
                {queue && <strong className="text-base">{elapsed(queue.at, o.created_at)}経過</strong>}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                {o.line_checkin && <span className="font-bold text-emerald-800">LINE</span>}
                {o.kiosk_checkin && <span>受付端末</span>}
                {(o.line_checkin || o.kiosk_checkin) && printerAddress && (
                  tickets && o.line_checkin
                    ? <span className={o.ticket_printed_at ? '' : 'font-bold text-amber-800'}>
                        {tickets.printing === o.id ? '番号札 発行中…' : o.ticket_printed_at ? '番号札 発行済み' : '番号札 未確認'}
                      </span>
                    : <span>{o.ticket_printed_at ? '受付票 印刷済み' : '受付票 印刷中…'}</span>
                )}
                {o.intake_count != null && <span>持込 {o.intake_count}点</span>}
                {o.item_count > 0 && <span className="font-semibold text-foreground">明細 {o.item_count}点　{o.appraisalWaiting ? 'ランク入力へ' : formatYen(o.total_amount)}</span>}
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">{actions}</div>
            </li>
          )
        })}
      </ul>
    </section>
  )

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="受付" />
      <div className={`mx-auto flex w-full flex-1 flex-col gap-4 p-4 ${numericFirst ? 'max-w-[1600px] lg:px-6' : 'max-w-5xl'}`}>
        {numericFirst && <>
          <header className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <h1 className="flex items-baseline gap-3 text-2xl font-bold">
              進行中の受付
              {queue && <span className="text-primary tabular-nums">{intakes.length}{intakes.length === 200 ? '件以上' : '件'}</span>}
            </h1>
            {queue && <p className="flex items-center gap-2">
              <span className="font-semibold">本日の査定待ち</span>
              <strong className="text-2xl tabular-nums">{queue.waiting == null ? '集計中' : queue.waiting + '人'}</strong>
              <span className="text-sm text-muted-foreground">査定中を含む</span>
            </p>}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {printStatus && (
                <Link
                  href="/pos/settings#ticket-printing"
                  title="番号札の自動印刷設定を開く"
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-semibold hover:underline ${printStatus.tone}`}
                  onClick={e => {
                    if (dirty && !window.confirm('入力中の受付内容を破棄して、印刷設定を開きますか？')) e.preventDefault()
                  }}
                >
                  <Printer className="size-4" aria-hidden />
                  <span aria-live="polite">{printStatus.label}</span>
                </Link>
              )}
              <Button type="button" variant="outline" disabled={pending} className="h-12 text-base" onClick={() => {
                const field = scanner.current?.querySelector('input')
                field?.focus({ preventScroll: true })
                field?.scrollIntoView({ block: 'center' })
              }}>
                <ScanLine />スキャン
              </Button>
              <Button type="button" className="h-12 text-base" onClick={() => {
                customerInput.current?.focus({ preventScroll: true })
                customerInput.current?.scrollIntoView({ block: 'center' })
              }}>
                <Plus />新規受付へ
              </Button>
            </div>
          </header>
          {tickets?.warning && <p role="alert" className="font-semibold text-amber-800">{tickets.warning}</p>}
          {!queue ? <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4">進行中の受付を取得できません。再読み込みしてください。</p>
            : openList || <p className="rounded-xl border bg-muted/30 p-4 text-center text-muted-foreground">進行中の受付はありません</p>}
          <div ref={scanner}><TicketScanner disabled={pending} dirty={dirty} /></div>
        </>}
        <section className="rounded-2xl border bg-card p-4">
          <h2 className="mb-3 font-bold">お客様</h2>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              ref={customerInput}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') search()
              }}
              placeholder="電話番号 または 氏名"
              inputMode="search"
              className="h-12 text-base"
              autoFocus={!numericFirst}
            />
            <Button type="button" onClick={search} disabled={pending || !query.trim()} className="h-12 px-5">
              <Search className="h-4 w-4" />
              検索
            </Button>
            <Button type="button" variant={isNew ? 'default' : 'outline'} onClick={chooseNew} disabled={pending} className="h-12 px-5">
              <UserPlus className="h-4 w-4" />
              新規のお客様
            </Button>
          </div>

          {results && results.length > 0 ? (
            <ul className="mt-3 divide-y rounded-xl border">
              {results.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(c)
                      setIsNew(false)
                    }}
                    className={[
                      'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50',
                      selected?.id === c.id ? 'bg-amber-50' : '',
                    ].join(' ')}
                  >
                    <div className="flex-1">
                      <div className="font-medium">{c.name || '（名前未登録）'}</div>
                      <div className="text-xs text-muted-foreground">
                        {c.phone ?? '電話番号なし'} ・ 来店 {c.visit_count} 回
                        {c.last_visit_at ? ` ・ 前回 ${new Date(c.last_visit_at).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}` : ''}
                        {c.last_document_type ? `（${c.last_document_type}で確認済み）` : ''}
                      </div>
                    </div>
                    {c.last_verified_at ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">本人確認 記録あり</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {isNew ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <label className="text-sm">
                <span className="text-muted-foreground">お名前（任意。本人確認で確定します）</span>
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} className="mt-1 h-11" placeholder="山本 拓也" />
              </label>
              <label className="text-sm">
                <span className="text-muted-foreground">電話番号（任意）</span>
                <Input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} className="mt-1 h-11" inputMode="tel" placeholder="090-1234-5678" />
              </label>
            </div>
          ) : null}
        </section>

        <section className="rounded-2xl border bg-card p-4">
          <h2 className="mb-3 font-bold">持込内容</h2>
          <div className="text-sm">
            <span className="text-muted-foreground">区分</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {INTAKE_KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  onClick={() => setKind(k.value)}
                  className={[
                    'rounded-full border px-4 py-2 text-sm',
                    kind === k.value ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
                  ].join(' ')}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4">
            <span className="text-sm text-muted-foreground">商品名（分かるものだけでよい）</span>
            <div className="mt-1 flex gap-2">
              <ModelInput numericFirst={numericFirst}
                value={itemQuery}
                onChange={(e) => setItemQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && itemResults.length === 0) addDraftFreeText()
                }}
                placeholder="型番 または 名前 例: SV4a 349 / リザードン"
                className="h-11 text-base"
              />
            </div>
            {itemQuery.trim() !== '' ? (
              <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border">
                {itemSearching && itemResults.length === 0 ? (
                  <p className="p-3 text-sm text-muted-foreground">検索中…</p>
                ) : itemResults.length === 0 ? (
                  <button type="button" onClick={addDraftFreeText} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
                    <Plus className="h-4 w-4" />「{itemQuery.trim()}」をメモとしてリストに追加（価格表にない商品）
                  </button>
                ) : (
                  <ul className="divide-y">
                    {itemResults.map((p) => (
                      <li key={`${p.kind}:${p.id}`}>
                        <button type="button" onClick={() => addDraftFromHit(p)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted/50">
                          <div className="flex-1">
                            <div className="font-medium leading-tight">
                              {p.name.includes('PSA10') ? (
                                <span className="mr-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800 align-middle">PSA10</span>
                              ) : null}
                              {p.name}
                            </div>
                            <div className="text-xs text-muted-foreground">{p.model_number ?? ''}</div>
                          </div>
                          <span className="tabular-nums text-sm">{formatYen(p.price)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}

            {numericFirst && editingPrice && <UnitPriceDialog
              item={{ product_name: editingPrice.name, quantity: editingPrice.quantity, list_price: editingPrice.listPrice,
                unit_price: editingPrice.base ?? editingPrice.listPrice ?? 0, deduction_reason: editingPrice.reason,
                pos_pricing: editingPrice.base == null ? null : { base: editingPrice.base, mode: 'yen', adjustment: 0 } }}
              ranks={[]} busy={pending} onClose={() => setPriceKey(null)}
              onSave={(base, reason) => {
                setDraftItems(rows => rows.map(d => d.key === priceKey ? { ...d, base, reason } : d))
                setPriceKey(null)
              }} />}
            {draftItems.length > 0 ? (
              <ul className="mt-3 divide-y rounded-xl border">
                {draftItems.map((d) => (
                  <li key={d.key} className="flex items-center gap-3 px-3 py-2">
                    <div className="flex-1 text-sm">
                      <div className="font-medium leading-tight">{d.name}</div>
                      {d.listPrice === null && d.base == null ? <div className="text-xs text-muted-foreground">価格未定（査定で入力）</div> : null}
                      {numericFirst && d.base != null && <PriceChange ranks={[]} item={{
                        list_price: d.listPrice, unit_price: d.base, pos_pricing: { base: d.base, mode: 'yen', adjustment: 0 }
                      }} />}
                    </div>
                    {numericFirst && <Button type="button" variant="outline" className="h-11" disabled={pending}
                      onClick={() => setPriceKey(d.key)}>
                      {d.base != null || d.listPrice != null ? formatYen(d.base ?? d.listPrice!) : '未入力'}　単価変更
                    </Button>}
                    <div className="flex items-center gap-1">
                      <Button type="button" variant="outline" size="icon" className="h-8 w-8" onClick={() => changeDraftQty(d.key, -1)}>
                        <Minus className="h-3 w-3" />
                      </Button>
                      <span className="w-6 text-center tabular-nums">{d.quantity}</span>
                      <Button type="button" variant="outline" size="icon" className="h-8 w-8" onClick={() => changeDraftQty(d.key, 1)}>
                        <Plus className="h-3 w-3" />
                      </Button>
                    </div>
                    <button type="button" onClick={() => removeDraft(d.key)} className="text-muted-foreground hover:text-foreground">
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">商品名を入れておくと、査定画面にそのまま明細の下書きとして入ります{numericFirst ? '。受付単価を変更してから査定でランクを選べます' : '（ランク・単価は査定で選びます）'}。空のままでも進められます。</p>
            )}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {numericFirst && <strong className="mb-1 block text-sm text-blue-900">型番と枚数を追加し「査定待ちで保存」を押すと、別のスタッフに引き継げます。</strong>}
            受付番号は自動で振られます。
            {printerAddress ? '新規受付の登録時に受付票を自動で印刷します。' : '受付票の印刷は設定タブでプリンタの接続先を登録すると使えます。'}
          </p>
        </section>

        {!numericFirst && openList}
      </div>

      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <span className="text-sm text-muted-foreground">{customerLabel}</span>
        <div className="flex gap-2">
          <Button asChild variant="ghost">
            <Link href="/pos/standby">待機画面へ</Link>
          </Button>
          {numericFirst && <Button type="button" variant="outline" onClick={() => submit(true)}
            className="h-12 border-blue-500 bg-blue-50 text-base font-bold text-blue-900" disabled={pending || !draftItems.length}>
            査定待ちで保存
          </Button>}
          <Button type="button" onClick={() => submit()} disabled={pending} className="h-12 px-6 text-base">
            査定へ
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}

function elapsed(at: number, created: string) {
  const minutes = Math.max(0, Math.floor((at - Date.parse(created)) / 60000))
  if (minutes >= 1440) return Math.floor(minutes / 1440) + '日' + Math.floor(minutes % 1440 / 60) + '時間'
  if (minutes >= 60) return Math.floor(minutes / 60) + '時間' + minutes % 60 + '分'
  return minutes + '分'
}
