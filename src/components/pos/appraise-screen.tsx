'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, Layers, PencilLine, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ModelInput } from '@/components/pos/model-input'
import { Input } from '@/components/ui/input'
import { printAppraisal } from './zero-appraisal-button'
import { BuySteps } from '@/components/pos/buy-steps'
import { UnitPriceDialog } from '@/components/pos/unit-price'
import { CardScan } from '@/components/pos/card-scan'
import { ItemGrading } from '@/components/pos/item-grading'
import { SummaryPane } from '@/components/pos/summary-pane'
import {
  addAppraisalItem,
  handOffAppraisal,
  confirmAppraisal,
  removeAppraisalItem,
  reopenAppraisal,
  searchStoreProducts,
  updateAppraisalItem,
  type StoreProductHit,
} from '@/actions/pos-buyback'
import { needsItemRank, applyConditionRate, formatYen, intakeNumberFromOrderNumber } from '@/lib/pos-buyback'
import { splitProductCode } from '@/lib/product-display'
import type { ConditionRank, Order, OrderItem, PriceBand, PosPricing } from '@/types/database'

type Mode = 'search' | 'bulk' | 'free'

/**
 * 査定（docs/pos/design.md 4 章 #4、7 章）。
 * 左: 商品を探す（型番優先）／まとめ買取／自由入力、状態ランク。右: 査定明細と合計。
 * 明細は 1 行ずつサーバーに保存するので、途中で画面を閉じても受付から続きができる。
 */
export function AppraiseScreen({
  order,
  items: initialItems,
  perItem = false,
  startGrading = false,
  ranks,
  bands,
}: {
  order: Order
  perItem?: boolean
  startGrading?: boolean
  items: OrderItem[]
  ranks: ConditionRank[]
  bands: PriceBand[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  // 明細はサーバーが正。追加・削除のたびに router.refresh() で読み直す
  const items = initialItems
  const locked = order.status !== '申込'

  const [mode, setMode] = useState<Mode>('search')
  const [priceItem, setPriceItem] = useState<OrderItem | null>(null)
  const [editingExtra, setEditingExtra] = useState(false)
  const [grading, setGrading] = useState<string | null>(startGrading ? '' : null)
  const [unaddedQuery, setUnaddedQuery] = useState(false)
  function openGrading(id = '') {
    if (pending) return
    setGrading(id)
  }
  const [rankCode, setRankCode] = useState<string | null>(perItem ? null : ranks[0]?.code ?? null)
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const searchField = useRef<HTMLInputElement>(null)
  const rank = ranks.find((r) => r.code === rankCode) ?? null

  // 商品検索
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<StoreProductHit[]>([])
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    const q = query.trim()
    if (mode !== 'search' || q.length < 1) return
    let cancelled = false
    const t = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await searchStoreProducts(q)
        if (cancelled) return
        if (res.error) toast.error(res.error)
        else setResults(res.products ?? [])
      } catch {
        if (!cancelled) toast.error('検索できません。もう一度お試しください')
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 250)
    return () => {
      clearTimeout(t)
      cancelled = true
    }
  }, [query, mode])

  // 追加フォーム（商品を選んだ後・自由入力）
  const [draft, setDraft] = useState<{
    product: StoreProductHit | null
    name: string
    listPrice: number | null
    unitPrice: string
    quantity: string
    reason: string
    /** 自由入力のときの型番 */
    model: string
    /** 自由入力の商品を価格表への追加申請にする */
    request: boolean
  } | null>(null)

  // 山口店ではランクを引き継がず、同一商品も別の行として保存する。
  function quickAddProduct(p: StoreProductHit) {
    if (locked || pending) return
    const quantity = Number(quantities[p.id] ?? 1)
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) return toast.error('枚数は1〜100,000の整数で入力してください')
    startTransition(async () => {
      const res = await addAppraisalItem(order.id, {
        product_id: p.kind === 'catalog' ? p.id : null,
        store_product_id: p.kind === 'store' ? p.id : null,
        request_catalog: false,
        model_number: null,
        product_name: p.name,
        list_price: p.price,
        unit_price: applyConditionRate(p.price, rank?.rate ?? null),
        quantity,
        condition_rank: rankCode,
        price_band_id: null,
        deduction_reason: null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      if (perItem) {
        toast.success(p.name + '　' + quantity + '枚を追加しました')
        setUnaddedQuery(false)
        setQuantities(current => ({ ...current, [p.id]: '1' }))
        if (searchField.current?.value === query) searchField.current.select()
      } else {
        setQuery('')
        setResults([])
      }
      router.refresh()
    })
  }

  // ランクを変えたら、選択中の商品の単価を計算し直す（手で直した単価は上書きしない: 計算値と同じときだけ）
  function changeRank(code: string) {
    const next = ranks.find((r) => r.code === code) ?? null
    setRankCode(code)
    setDraft((d) => {
      if (!d || d.listPrice === null) return d
      const prev = applyConditionRate(d.listPrice, rank?.rate ?? null)
      if (String(prev) !== d.unitPrice) return d
      return { ...d, unitPrice: String(applyConditionRate(d.listPrice, next?.rate ?? null)) }
    })
  }

  const draftUnit = draft ? Number(draft.unitPrice) : 0
  const draftExpected = draft && draft.listPrice !== null ? applyConditionRate(draft.listPrice, rank?.rate ?? null) : null
  const draftNeedsReason =
    draft !== null &&
    draft.listPrice !== null &&
    Number.isFinite(draftUnit) &&
    (draftUnit < (draftExpected ?? 0) || (rank?.rate === null && draftUnit < draft.listPrice))

  function submitDraft() {
    if (!draft) return
    const quantity = Number(draft.quantity)
    if (perItem && !/^[0-9]+$/.test(draft.unitPrice)) return toast.error('受付単価を入力してください')
    const unitPrice = Number(draft.unitPrice)
    if (!Number.isInteger(quantity) || quantity < 1) return toast.error('数量は 1 以上で入力してください')
    if (!Number.isInteger(unitPrice) || unitPrice < 0) return toast.error('単価は 0 円以上の整数で入力してください')
    if (draftNeedsReason && !draft.reason.trim()) return toast.error('ランク外の減額には理由を入力してください')
    startTransition(async () => {
      const res = await addAppraisalItem(order.id, {
        product_id: draft.product?.kind === 'catalog' ? draft.product.id : null,
        store_product_id: draft.product?.kind === 'store' ? draft.product.id : null,
        request_catalog: !draft.product && draft.request,
        model_number: !draft.product ? draft.model.trim() || null : null,
        product_name: draft.name,
        list_price: draft.listPrice,
        unit_price: unitPrice,
        intake_price: perItem ? unitPrice : undefined,
        quantity,
        condition_rank: rankCode,
        price_band_id: null,
        deduction_reason: draft.reason.trim() || null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      if (!draft.product && draft.request) toast.success('価格表への追加を申請しました。買取はこのまま進められます')
      setDraft(null)
      if (perItem) setMode('search')
      setQuery('')
      router.refresh()
    })
  }

  // まとめ買取
  const [bandId, setBandId] = useState<string | null>(bands[0]?.id ?? null)
  const [bandQty, setBandQty] = useState('')
  function submitBulk() {
    const quantity = Number(bandQty)
    if (!bandId) {
        toast.error('価格帯を選んでください')
        return
      }
    if (!Number.isInteger(quantity) || quantity < 1) return toast.error('枚数を入力してください')
    startTransition(async () => {
      const res = await addAppraisalItem(order.id, {
        product_id: null,
        product_name: '',
        list_price: null,
        unit_price: 0,
        quantity,
        condition_rank: null,
        price_band_id: bandId,
        deduction_reason: null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      setBandQty('')
      router.refresh()
    })
  }

  // 明細の編集・削除。数量・単価は査定明細（右側の表）でそのまま直せるので、ここでは状態ランクと減額理由だけを扱う
  // (2026-12-03 変更: 表の中で直接直せるようにしたため、ここで古い数量・単価を保持し続けて上書きしてしまわないようにする)
  const [editing, setEditing] = useState<OrderItem | null>(null)
  const [editReason, setEditReason] = useState('')
  // 選択中の明細は、表の中編集で変わった最新の内容を常に items から拾う（editing は「どれを選んでいるか」の印のみ）
  const editingLive = editing ? items.find((i) => i.id === editing.id) ?? editing : null
  function openEdit(id: string) {
    if (locked) return
    const it = items.find((i) => i.id === id)
    if (!it) return
    setEditing(it)
    setEditReason(it.deduction_reason ?? '')
  }
  // ランクを選び直したらその場で保存する（現在の単価が前のランクの計算値と同じときだけ新しいランクの単価に置き換え、手で直した単価は守る）
  function changeEditRank(code: string | null) {
    if (!editingLive) return
    const prevRank = ranks.find((r) => r.code === editingLive.condition_rank) ?? null
    const prevExpected = editingLive.list_price != null ? applyConditionRate(editingLive.list_price, prevRank?.rate ?? null) : null
    const nextRank = code ? ranks.find((r) => r.code === code) ?? null : null
    const nextUnitPrice =
      editingLive.list_price != null && prevExpected === editingLive.unit_price
        ? applyConditionRate(editingLive.list_price, nextRank?.rate ?? null)
        : editingLive.unit_price
    startTransition(async () => {
      const res = await updateAppraisalItem(order.id, editingLive.id, {
        quantity: editingLive.quantity,
        unit_price: nextUnitPrice,
        condition_rank: code,
        deduction_reason: editingLive.deduction_reason ?? null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.refresh()
    })
  }
  function saveEdit() {
    if (!editingLive) return
    startTransition(async () => {
      const res = await updateAppraisalItem(order.id, editingLive.id, {
        quantity: editingLive.quantity,
        unit_price: editingLive.unit_price,
        condition_rank: editingLive.price_band_id ? null : editingLive.condition_rank,
        deduction_reason: editReason.trim() || null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      setEditing(null)
      router.refresh()
    })
  }
  // 査定明細の表の中で数量・単価を直接直す（2026-12-03 追加: 毎回「明細を直す」を開かなくても済むように）
  function updateItemInline(id: string, patch: { quantity?: number; unit_price?: number; deduction_reason?: string | null; pricing?: PosPricing }, snapshot?: OrderItem) {
    const it = snapshot ?? items.find((i) => i.id === id)
    if (!it) return
    startTransition(async () => {
      const res = await updateAppraisalItem(order.id, id, {
        quantity: patch.quantity ?? it.quantity,
        unit_price: patch.unit_price ?? it.unit_price,
        condition_rank: it.price_band_id ? null : it.condition_rank,
        deduction_reason: patch.deduction_reason === undefined ? it.deduction_reason ?? null : patch.deduction_reason,
        pricing: patch.pricing,
        expected: perItem ? { pricing: it.pos_pricing ?? null, reason: it.deduction_reason ?? null, quantity: it.quantity, unit_price: it.unit_price, condition_rank: it.condition_rank ?? null } : undefined,
      })
      if (res.error) toast.error(res.error)
      router.refresh()
    })
  }

  function remove(id: string) {
    startTransition(async () => {
      const res = await removeAppraisalItem(order.id, id)
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.refresh()
    })
  }

  function handoff() {
    if (pending || locked) return
    if ((unaddedQuery && query.trim()) || draft?.name.trim() || draft?.model.trim() || bandQty.trim()) {
      toast.error('追加前の商品があります。明細に追加するか入力欄を空にしてください')
      return
    }
    startTransition(async () => {
      try {
        const result = await handOffAppraisal(order.id, items.map(({id, quantity}) => ({id, quantity})))
        if (result.error) {
          toast.error(result.error)
          router.refresh()
          return
        }
        toast.success('受付 ' + intakeNumberFromOrderNumber(order.order_number) + ' を査定待ちにしました')
        router.replace('/pos/buy')
      } catch {
        toast.error('保存結果を確認できません。受付一覧をご確認ください')
        router.refresh()
      }
    })
  }

  function next(wait = false) {
    startTransition(async () => {
      const res = await confirmAppraisal(order.id)
      if (res.error) {
        toast.error(res.error)
        return
      }
      if (res.printRevision) {
        try {
          await printAppraisal(order.id, res.printRevision)
          toast.success('受付 ' + intakeNumberFromOrderNumber(order.order_number) + ' の査定明細を1枚印刷しました。')
        } catch {
          toast.error('査定は保存済みです。用紙が出ていない場合は「提示」で査定明細を再印刷してください。', { duration: 15000 })
        }
      }
      if (res.notified === false) toast.error('査定は保存しました。LINEの送信を確認できません。店頭でお呼び出しください。', { duration: 12000 })
      if (wait) {
        if (res.notified !== false) toast.success('受付 ' + intakeNumberFromOrderNumber(order.order_number) +
          (res.notified ? ' の査定完了をLINEでお知らせしました。' : ' の査定を保存しました。') + '店舗控えのスキャンで再開できます。')
        router.replace('/pos/buy')
        return
      }
      router.push(`/pos/buy/${order.id}/present`)
    })
  }
  function reopen() {
    startTransition(async () => {
      const res = await reopenAppraisal(order.id)
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.refresh()
    })
  }

  const customerLabel = `受付 ${intakeNumberFromOrderNumber(order.order_number)} ・ ${order.customer_name} 様`

  const hasSingles = items.some(i => !i.price_band_id)
  const needsGradingStep = perItem && !locked && hasSingles
  if (grading !== null && needsGradingStep) {
    return <ItemGrading order={order} items={items} ranks={ranks} customerLabel={customerLabel}
      initialId={grading} confirming={pending} onBack={() => setGrading(null)} onConfirm={() => next()} onWait={() => next(true)} />
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="査定" orderNumber={order.order_number} />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_minmax(320px,38%)]">
        <div className="flex min-w-0 flex-col gap-4">
          {needsGradingStep && <Button type="button" className="h-12 w-full text-base lg:hidden" disabled={pending} onClick={() => openGrading()}>
            ② 状態ランクを入力 <ArrowRight />
          </Button>}
          {locked ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm">
              <span>この受付は査定確定済みです。明細を直すには査定をやり直してください。</span>
              <Button type="button" variant="outline" size="sm" onClick={reopen} disabled={pending}>
                査定をやり直す
              </Button>
            </div>
          ) : null}

          {!perItem && <section className="rounded-2xl border bg-card p-4">
            <h2 className="mb-2 font-bold">① 状態ランクを選ぶ</h2>
            <div className="flex flex-wrap gap-2">
              {ranks.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  disabled={locked}
                  onClick={() => changeRank(r.code)}
                  className={[
                    'rounded-full border px-4 py-2 text-sm',
                    rankCode === r.code ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
                  ].join(' ')}
                >
                  {r.code} {r.label}
                  {r.rate !== null ? ` ・ ${Math.round(Number(r.rate) * 100)}%` : ''}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {rank
                ? rank.rate !== null
                  ? `価格表 × ${Math.round(Number(rank.rate) * 100)}% で単価を計算します。ランク外の減額は理由の入力が必要です。`
                  : `${rank.code} は個別に金額と理由を入れます。`
                : '状態ランクが未設定です。'}
              {rank?.description ? ` ${rank.description}` : ''}
            </p>
          </section>}

          <section className="min-w-0 rounded-2xl border bg-card p-4">
            {perItem && !locked && <p className="mb-2 text-sm text-blue-900">別のスタッフが査定するときは、商品と枚数を追加して「査定待ちで保存」。査定完了のLINEは送りません。</p>}
            <h2 className="mb-2 font-bold">{perItem ? '① 商品と枚数を登録' : '② 商品を探して明細に追加'}</h2>
            {perItem && !locked && <CardScan key={order.id} orderId={order.id} number={intakeNumberFromOrderNumber(order.order_number)} disabled={pending}/>}
            {perItem && <p className="mb-3 text-sm text-muted-foreground">追加後「単価変更」で受付単価を変更できます。次の画面でランクを選ぶと自動計算します。同じ商品で状態が違う場合は、枚数を分けて追加してください。</p>}
            <div className="mb-3 flex flex-wrap gap-2">
              <ModeButton active={mode === 'search'} onClick={() => setMode('search')} icon={<Search className="h-4 w-4" />} label="価格表から探す" />
              <ModeButton active={mode === 'bulk'} onClick={() => setMode('bulk')} icon={<Layers className="h-4 w-4" />} label="まとめ買取" />
              <ModeButton
                active={mode === 'free'}
                onClick={() => {
                  setMode('free')
                  setDraft({ product: null, name: '', listPrice: null, unitPrice: '', quantity: '1', reason: '', model: '', request: true })
                }}
                icon={<PencilLine className="h-4 w-4" />}
                label="自由入力"
              />
            </div>

            {mode === 'search' ? (
              <>
                <ModelInput numericFirst={perItem}
                  ref={searchField}
                  value={query}
                  onChange={(e) => {
                    setUnaddedQuery(!!e.target.value.trim())
                    setQuery(e.target.value)
                    setSearching(!!e.target.value.trim())
                    setResults([])
                    setQuantities({})
                  }}
                  placeholder="型番 または 名前（型番が最優先）例: SV4a 349 / リザードン"
                  className="h-12 text-base"
                  disabled={locked}
                  autoFocus={!perItem || !items.length}
                />
                <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border">
                  {query.trim() === '' ? (
                    <p className="p-3 text-sm text-muted-foreground">型番か名前を入力すると候補が出ます。見つからないときは「自由入力」で追加できます。</p>
                  ) : searching && results.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">検索中…</p>
                  ) : results.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">見つかりません。「自由入力」で追加できます。</p>
                  ) : (
                    <ul className="divide-y">
                      {results.map((p) => {
                        const { name, code } = splitProductCode(p)
                        // シングルカードとPSA10が同じ名前で紛らわしいので、見た目で一瞬で区別できるようにする（2026-12-04 追加）
                        const isPsa10 = p.name.includes('PSA10')
                        return (
                          <li key={p.kind + p.id} className="flex flex-wrap items-center gap-2 py-1">
                            <button
                              type="button"
                              disabled={locked || pending}
                              onClick={() => quickAddProduct(p)}
                              className="flex min-w-[min(100%,240px)] flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-muted/50"
                            >
                              <div className="flex-1">
                                <div className="font-medium leading-tight">
                                  {isPsa10 ? (
                                    <span className="mr-1.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800 align-middle">PSA10</span>
                                  ) : null}
                                  {name}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {code}
                                  {p.kind === 'store' ? ' ・ 店舗で追加した商品' : ` ・ 通販 ${formatYen(p.online_price)}`}
                                  {p.adjusted ? ' ・ 調整済み' : ''}
                                  {p.market_price ? ` ・ 相場 ${formatYen(p.market_price)}` : ''}
                                </div>
                              </div>
                              <span className="tabular-nums">{formatYen(p.price)}</span>
                              {rank ? <span className="rounded bg-muted px-1.5 text-xs">{rank.code}</span> : null}
                            </button>
                            {perItem && <div className="ml-auto flex items-center gap-2 pr-2">
                              <label className="flex items-center gap-1 text-sm">
                                <Input type="text" inputMode="numeric" aria-label={p.name + 'の枚数'} disabled={locked || pending}
                                  value={quantities[p.id] ?? '1'} onFocus={e => e.target.select()}
                                  onChange={e => setQuantities({ ...quantities, [p.id]: e.target.value })}
                                  onKeyDown={e => { if (e.key === 'Enter') quickAddProduct(p) }}
                                  className="h-11 w-[4.5rem] text-right text-base" />
                                枚
                              </label>
                              <Button type="button" className="h-11" disabled={locked || pending} onClick={() => quickAddProduct(p)}>追加</Button>
                            </div>}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              </>
            ) : null}

            {mode === 'bulk' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {bands.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      disabled={locked}
                      onClick={() => setBandId(b.id)}
                      className={[
                        'rounded-full border px-4 py-2 text-sm',
                        bandId === b.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
                      ].join(' ')}
                    >
                      {b.label}
                      {b.sleeve_color ? <span className="ml-1 text-xs opacity-80">（{b.sleeve_color}）</span> : null}
                    </button>
                  ))}
                  {bands.length === 0 ? <p className="text-sm text-muted-foreground">価格帯が未設定です。設定タブで登録してください。</p> : null}
                </div>
                <div className="flex items-end gap-2">
                  <label className="text-sm">
                    <span className="text-muted-foreground">枚数</span>
                    <Input value={bandQty} onChange={(e) => setBandQty(e.target.value)} inputMode="numeric" className="mt-1 h-11 w-32" placeholder="120" disabled={locked} />
                  </label>
                  <Button type="button" onClick={submitBulk} disabled={pending || locked} className="h-11">
                    明細に追加
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">1 枚ずつは登録しません。枚数は手で数えるのが基本（はかりで概算する場合は 1 枚およそ 1.7 g）。</p>
              </div>
            ) : null}

            {draft && mode === 'free' ? (
              <div className="mt-3 rounded-xl border bg-muted/30 p-3">
                <div className="grid gap-2 sm:grid-cols-[1fr_120px_120px]">
                  <label className="text-sm sm:col-span-3">
                    <span className="text-muted-foreground">商品名</span>
                    <Input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      readOnly={!!draft.product}
                      className="mt-1 h-11"
                      placeholder="商品名（価格表にない商品）"
                    />
                  </label>
                  {!draft.product ? (
                    <>
                      <div className="text-sm sm:col-span-3">
                        <span className="text-muted-foreground">型番（分かれば）</span>
                        <ModelInput numericFirst={perItem} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} className="mt-1 h-11" aria-label="型番" placeholder="例: 201/165" />
                      </div>
                      <label className="flex items-start gap-2 text-sm sm:col-span-3">
                        <input type="checkbox" checked={draft.request} onChange={(e) => setDraft({ ...draft, request: e.target.checked })} className="mt-1 h-5 w-5" />
                        <span>
                          価格表への追加を申請する
                          <span className="block text-xs text-muted-foreground">
                            買取はこのまま進められます。管理者が名前と型番を確かめるまで、この在庫は振分待ちで「名前確認待ち」になります。その場かぎりの物は外してください。
                          </span>
                        </span>
                      </label>
                    </>
                  ) : null}
                  <div className="text-sm">
                    <span className="text-muted-foreground">価格表の単価</span>
                    <div className="mt-1 flex h-11 items-center tabular-nums">{draft.listPrice !== null ? formatYen(draft.listPrice) : '—（自由入力）'}</div>
                  </div>
                  <label className="text-sm">
                    <span className="text-muted-foreground">{perItem ? '受付単価（ランク適用前）' : '買取単価'}</span>
                    <Input type="text" pattern="[0-9]*" value={draft.unitPrice} onChange={(e) => setDraft({ ...draft, unitPrice: e.target.value })} inputMode="numeric" className="mt-1 h-11" />
                  </label>
                  <label className="text-sm">
                    <span className="text-muted-foreground">数量</span>
                    <Input value={draft.quantity} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} inputMode="numeric" className="mt-1 h-11" />
                  </label>
                  {draftNeedsReason ? (
                    <label className="text-sm sm:col-span-3">
                      <span className="text-muted-foreground">
                        減額理由（必須。ランク {rank?.code ?? '-'} の計算値 {formatYen(draftExpected ?? 0)} より低い）
                      </span>
                      <Input value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} className="mt-1 h-11" placeholder="例: 角に凹み" />
                    </label>
                  ) : null}
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setDraft(null)} disabled={pending}>
                    取消
                  </Button>
                  <Button type="button" onClick={submitDraft} disabled={pending || locked} className="h-11">
                    明細に追加
                  </Button>
                </div>
              </div>
            ) : null}
          </section>

          {editingLive ? (
            <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4">
              <h2 className="mb-2 font-bold">明細を直す: {editingLive.product_name}</h2>
              <p className="mb-3 text-xs text-muted-foreground">数量・単価は右側の査定明細の中でそのまま書き換えられます。ここではランクと減額理由だけ直します。</p>
              {!editingLive.price_band_id ? (
                <div className="mb-3">
                  <span className="text-sm text-muted-foreground">状態ランク</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {ranks.map((r) => (
                      <button
                        key={r.code}
                        type="button"
                        disabled={pending}
                        onClick={() => changeEditRank(r.code)}
                        className={[
                          'rounded-full border px-4 py-2 text-sm',
                          editingLive.condition_rank === r.code ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
                        ].join(' ')}
                      >
                        {r.code} {r.label}
                        {r.rate !== null ? ` ・ ${Math.round(Number(r.rate) * 100)}%` : ''}
                      </button>
                    ))}
                    {editingLive.condition_rank !== null ? (
                      <button type="button" disabled={pending} onClick={() => changeEditRank(null)} className="rounded-full border px-4 py-2 text-sm bg-background hover:bg-muted">
                        未選択に戻す
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <label className="block text-sm">
                <span className="text-muted-foreground">減額理由</span>
                <Input value={editReason} onChange={(e) => setEditReason(e.target.value)} className="mt-1 h-11 bg-background" placeholder="例: 角に凹み" />
              </label>
              <div className="mt-3 flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setEditing(null)} disabled={pending}>
                  閉じる
                </Button>
                <Button type="button" onClick={saveEdit} disabled={pending}>
                  理由を保存
                </Button>
              </div>
            </section>
          ) : null}
        </div>

        <div className="min-h-[320px] lg:sticky lg:top-14 lg:h-[calc(100vh-7.5rem)]">
          {priceItem && perItem && !locked && (
            <UnitPriceDialog item={priceItem} extra={editingExtra} ranks={ranks} busy={pending}
              onClose={() => setPriceItem(null)} onSave={(unit_price, deduction_reason, pricing) => {
                updateItemInline(priceItem.id, { unit_price, deduction_reason, pricing }, priceItem)
                setPriceItem(null)
              }} />
          )}
          <SummaryPane
            items={items}
            customerLabel={customerLabel}
            onRemove={locked ? undefined : remove}
            ranks={perItem ? ranks : undefined}
            onEditPrice={perItem && !locked ? (row, extra = false) => {
              setEditingExtra(extra)
              setPriceItem(row)
            } : undefined}
            collecting={perItem && !locked}
            onGrade={needsGradingStep ? openGrading : undefined}
            onSelect={locked || perItem ? undefined : openEdit}
            onUpdateItem={locked ? undefined : updateItemInline}
            selectedId={editing?.id ?? null}
            busy={pending}
          />
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button asChild variant="ghost">
          <Link href="/pos/buy">
            <ArrowLeft className="h-4 w-4" />
            受付に戻る
          </Link>
        </Button>
        {needsGradingStep && items.some(needsItemRank) && <Button type="button" variant="outline" disabled={pending}
          className="ml-auto h-12 border-blue-500 bg-blue-50 text-base font-bold text-blue-900" onClick={handoff}>
          査定待ちで保存
        </Button>}
        {perItem && !locked && !needsGradingStep && items.length > 0 && (
          <Button type="button" variant="outline" className="ml-auto h-12" disabled={pending} onClick={() => next(true)}>
            {order.line_push_user_id ? '査定完了・LINEで呼び出して受付へ' : '査定完了・受付に戻る'}
          </Button>
        )}
        <Button type="button" onClick={needsGradingStep ? () => openGrading() : () => next()}
          disabled={pending || items.length === 0} className="h-12 px-6 text-base">
          {needsGradingStep || (perItem && !items.length) ? '② 状態ランクを入力' : '査定結果を提示'}
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

function ModeButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm',
        active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted',
      ].join(' ')}
    >
      {icon}
      {label}
    </button>
  )
}
