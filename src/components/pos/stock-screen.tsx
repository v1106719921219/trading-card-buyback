'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ClipboardList, Plus, Printer, Search, Truck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { addManualInventory, addTransferInInventory, adjustInventory, allocateInventory, allocateReceipt, quoteTransferIn, setInventorySalePrice, type TransferInQuote } from '@/actions/pos-sales'
import { searchStoreProducts, type StoreProductHit } from '@/actions/pos-buyback'
import { receiptDigits, receiptGroups, MAX_RECEIPT_BATCH, MAX_RECEIPT_LINES, type ReceiptGroup, type StockItem } from '@/lib/pos-receipt-stock'
import { formatYen } from '@/lib/pos-buyback'
import { INVENTORY_SOURCE_LABELS, daysSince } from '@/lib/pos-sales'
import { saleRoundingLabel, enteredSale, storeSalePrice, type StorePricing } from '@/lib/pos-prices'
import { reviewStoreProduct } from '@/actions/pos-product-requests'
import { validateStoreProduct } from '@/lib/pos-product-requests'
import type { HeldRequest } from '@/lib/pos-catalog'
import type { ConditionRank, InventoryItem, PriceBand } from '@/types/database'

export type StockTab = 'pending' | 'store' | 'bands'

const TABS: { value: StockTab; label: string }[] = [
  { value: 'pending', label: '振分待ち' },
  { value: 'store', label: '店頭在庫' },
  { value: 'bands', label: '価格帯' },
]

/** 一度に選んで印刷できるラベルの件数（ラベル印刷画面の上限と同じ） */
const MAX_PICKED_LABELS = 200

function toInt(v: string): number {
  const n = Number(v)
  return v.trim() !== '' && Number.isInteger(n) ? n : NaN
}

/**
 * 在庫（docs/pos/design.md 4 章 #9、6.7 節）。
 * 振分待ち: 買い取った物を「店頭販売（売価を付ける）／価格帯／本部へ移動」に回す。
 * 店頭在庫: 売価の変更、数量の調整、手入力での入庫。
 * 価格帯: 帯ごとの枚数（理論値）を実数に合わせる。
 */
function SaleNote({ value, pricing, retail, unchanged = false }: {
  value: string; pricing: StorePricing; retail?: number | null; unchanged?: boolean
}) {
  if (!pricing.enforceSaleUnit) return null
  const price = toInt(value.normalize('NFKC'))
  const final = enteredSale(price, pricing, retail)
  const changed = !unchanged && Number.isFinite(price) && final !== price
  if (!retail && !changed) return null
  return <div className="text-xs text-muted-foreground">
    {retail ? <span>今回のAR通販上限 {formatYen(retail)}</span> : null}
    {changed && <strong className="block text-foreground">登録額 {formatYen(final)}</strong>}
  </div>
}

export function StockScreen({
  arEnabled,
  tab, receipt, page, more,
  q,
  items,
  bands,
  ranks,
  counts,
  pricing,
  heldRequests,
  canReview,
}: {
  arEnabled?: boolean
  tab: StockTab
  receipt: string
  page: number
  more: boolean
  q: string
  items: StockItem[]
  bands: PriceBand[]
  ranks: ConditionRank[]
  counts: { pending: number; store: number; storeUnpriced: number }
  /** 売価の初期値の決め方（仕入単価 × 上乗せ率を切り上げ） */
  pricing: StorePricing
  /** 名前確認待ち（追加申請の確認がまだ）の在庫と、その申請。振り分けできない */
  heldRequests: Record<string, HeldRequest>
  /** 追加申請を承認・却下できるか（admin / manager） */
  canReview: boolean
}) {
  const router = useRouter()
  const [ticket, setTicket] = useState(receipt)
  const [query, setQuery] = useState(q)
  const [adding, setAdding] = useState<null | 'manual' | 'transfer'>(null)
  // ラベルを印刷する在庫の選択（店頭在庫タブ）。検索し直しても残るので、いま一覧に出ているものだけを数える
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const pickedIds = useMemo(() => (tab === 'store' ? items.filter((i) => picked.has(i.id)).map((i) => i.id) : []), [tab, items, picked])
  const pickFull = pickedIds.length >= MAX_PICKED_LABELS
  function togglePicked(id: string) {
    if (!picked.has(id) && pickFull) {
      toast.error(`一度に印刷できるのは ${MAX_PICKED_LABELS} 件までです`)
      return
    }
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function go(next: { tab?: StockTab; q?: string; page?: number }) {
    const p = new URLSearchParams()
    p.set('tab', next.tab ?? tab)
    if (next.tab) { setTicket(''); setQuery('') }
    if (!next.tab && tab === 'pending' && ticket) p.set('receipt', next.page ? receipt : ticket)
    if (next.page) p.set('page', String(next.page))
    const nq = (next.q ?? (next.page ? q : query)).trim()
    if (nq) p.set('q', nq)
    router.push(`/pos/stock?${p.toString()}`)
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-lg font-bold">在庫</h1>
        {arEnabled && (
          <Button asChild variant="outline" className="h-10">
            <Link href="/pos/stock/ar">AR状態入力</Link>
          </Button>
        )}
        {tab !== 'bands' ? (
          <>
            {tab === 'pending' && <Input aria-label="受付番号" inputMode="numeric" value={ticket} onChange={e => setTicket(receiptDigits(e.target.value))} onKeyDown={e => e.key === 'Enter' && go({})} placeholder="受付番号" className="h-10 w-28" />}
            <Input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go({})} placeholder="商品名・型番・バーコード" className="h-10 w-56" />
            <Button type="button" variant="outline" onClick={() => go({})} className="h-10">
              <Search className="h-4 w-4" />
              検索
            </Button>
          </>
        ) : null}
        {tab === 'store' ? (
          <Button asChild variant="outline" className="h-10">
            <Link href={q ? `/pos/stock/labels?q=${encodeURIComponent(q)}` : '/pos/stock/labels'}>
              <Printer className="h-4 w-4" />
              ラベル印刷
            </Link>
          </Button>
        ) : null}
        <Button asChild variant="outline" className="h-10">
          <Link href="/pos/stock/stocktake">
            <ClipboardList className="h-4 w-4" />
            棚卸し
          </Link>
        </Button>
        <Button type="button" variant={adding === 'transfer' ? 'default' : 'outline'} onClick={() => setAdding((v) => (v === 'transfer' ? null : 'transfer'))} className="h-10">
          <Truck className="h-4 w-4" />
          本部から入庫
        </Button>
        <Button type="button" onClick={() => setAdding((v) => (v === 'manual' ? null : 'manual'))} className="h-10">
          <Plus className="h-4 w-4" />
          手入力で入庫
        </Button>
      </div>

      {pricing.enforceSaleUnit && tab !== 'bands' && <p className="text-sm text-muted-foreground">
        税込売価の端数は、{saleRoundingLabel}ます。
      </p>}
      {adding === 'manual' ? <ManualForm pricing={pricing} ranks={ranks} onDone={() => { setAdding(null); router.refresh() }} /> : null}
      {adding === 'transfer' ? <TransferInForm ranks={ranks} pricing={pricing} onDone={() => router.refresh()} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            onClick={() => go({ tab: t.value, q: '' })}
            className={['rounded-full border px-4 py-1.5 text-sm', tab === t.value ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'].join(' ')}
          >
            {t.label}
            {t.value === 'pending' && counts.pending > 0 ? ` ${counts.pending}` : ''}
            {t.value === 'store' ? ` ${counts.store}` : ''}
          </button>
        ))}
        {counts.storeUnpriced > 0 ? <span className="text-sm text-amber-700">売価未設定 {counts.storeUnpriced} 件</span> : null}
      </div>

      {tab === 'bands' ? (
        <BandList bands={bands} />
      ) : items.length === 0 ? (
        <div className="rounded-2xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          {q || receipt || page > 1 ? '該当する在庫がありません' : tab === 'pending' ? '振分待ちの在庫はありません。買取の支払いが終わると、ここに入ります。' : '店頭在庫はありません。振分待ちから「店頭販売」に回すか、手入力で入庫してください。'}
        </div>
      ) : tab === 'pending' ? (
        receiptGroups(items).map(group => (
          <PendingGroup key={group.key + ':' + group.rows.map(i => i.id + '/' + i.quantity).join(',')}
            group={group} bands={bands} pricing={pricing} heldRequests={heldRequests} canReview={canReview} />
        ))
      ) : (
        <>
        {tab === 'store' ? (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card px-4 py-2 text-sm">
            <span className="text-muted-foreground">ラベルを印刷する在庫にチェックを付けます。</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set(items.slice(0, MAX_PICKED_LABELS).map((i) => i.id)))}>
              {items.length > MAX_PICKED_LABELS ? `先頭 ${MAX_PICKED_LABELS} 件を選ぶ` : 'すべて選ぶ'}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set())} disabled={pickedIds.length === 0}>
              選択を外す
            </Button>
            {pickedIds.length > 0 ? (
              <Button asChild className="ml-auto h-10">
                <Link href={`/pos/stock/labels?ids=${pickedIds.join(',')}`}>
                  <Printer className="h-4 w-4" />
                  選んだ {pickedIds.length} 件のラベルを印刷
                </Link>
              </Button>
            ) : (
              <Button type="button" disabled className="ml-auto h-10">
                <Printer className="h-4 w-4" />
                選んだラベルを印刷
              </Button>
            )}
          </div>
        ) : null}
        <ul className="space-y-2">
          {/* 数量・売価が変わったら入力欄を作り直す */}
          {items.map((item) => {
            const key = `${item.id}:${item.quantity}:${item.sale_price ?? ''}`
            return <StoreRow pricing={pricing} key={key} item={item} picked={picked.has(item.id)} pickDisabled={pickFull && !picked.has(item.id)} onTogglePicked={() => togglePicked(item.id)} />
          })}
        </ul>
        </>
      )}
      {tab === 'pending' && (more || page > 1) && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button variant="outline" disabled={page <= 1} onClick={() => go({ page: page - 1 })}>前へ</Button>
          {page}ページ目（300件ずつ表示・集計と全選択は表示分のみ）
          <Button variant="outline" disabled={!more} onClick={() => go({ page: page + 1 })}>次へ</Button>
        </div>
      )}
      {tab === 'store' && more && <p className="text-xs text-muted-foreground">新しい順に300件まで表示しています。検索で絞り込めます。</p>}
    </div>
  )
}

function ItemHead({ item }: { item: InventoryItem }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="truncate font-medium">{item.name}</div>
      <div className="truncate text-xs text-muted-foreground">
        {[
          item.model_number,
          item.condition_rank ? `ランク ${item.condition_rank}` : null,
          item.psa_cert_number ? `PSA ${item.psa_cert_number}` : null,
          item.barcode,
          INVENTORY_SOURCE_LABELS[item.source] ?? item.source,
          `入庫から ${daysSince(item.created_at)} 日`,
        ]
          .filter(Boolean)
          .join(' ・ ')}
      </div>
    </div>
  )
}

type Draft = { qty: string; price: string; selected: boolean }
type GroupProps = {
  group: ReceiptGroup
  bands: PriceBand[]
  pricing: StorePricing
  heldRequests: Record<string, HeldRequest>
  canReview: boolean
}

function PendingGroup({ group, bands, pricing, heldRequests, canReview }: GroupProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [mode, setMode] = useState<'rate' | 'fixed'>('rate')
  const [amount, setAmount] = useState(String(Math.round((pricing.saleMarkupRate - 1) * 10000) / 100))
  const [progress, setProgress] = useState('')
  const available = group.rows.filter(i => !heldRequests[i.id])
  function draft(i: InventoryItem): Draft {
    return drafts[i.id] ?? { selected: false, qty: String(i.quantity), price: String(storeSalePrice(i.cost, pricing) ?? '') }
  }
  const selected = available.filter(i => draft(i).selected)
  function change(rows: InventoryItem[], patch: (i: InventoryItem) => Partial<Draft>) {
    const next = { ...drafts }
    for (const i of rows) next[i.id] = { ...draft(i), ...patch(i) }
    setDrafts(next)
  }
  function applyPrice() {
    const n = Number(amount)
    if (!amount.trim() || !Number.isFinite(n) || n < 0 || (mode === 'rate' ? n > 400 : !Number.isInteger(n) || n > 100000000)) {
      return toast.error(mode === 'rate' ? '上乗せ率は0〜400%で入力してください' : '売価は0〜1億円の整数で入力してください')
    }
    change(selected, i => ({ price: mode === 'fixed' ? String(enteredSale(n, pricing)) : String(storeSalePrice(i.cost, { ...pricing, saleMarkupRate: 1 + n / 100 }) ?? '') }))
  }
  function submit(target: 'store' | 'transfer', print = false) {
    if (!selected.length || pending) return
    const lines = selected.map(i => ({
      itemId: i.id, cost: i.cost, available: i.quantity,
      quantity: toInt(draft(i).qty),
      salePrice: target === 'store' ? enteredSale(toInt(draft(i).price), pricing) : null,
    }))
    const bad = lines.findIndex(l => !(l.quantity >= 1 && l.quantity <= l.available) ||
      (l.salePrice !== null && !(l.salePrice >= 0 && l.salePrice <= 100000000)))
    if (bad >= 0) return toast.error(selected[bad].name + ' の数量・売価を確認してください')
    if (print && lines.some(l => l.quantity > 100)) return toast.error('数量分の印刷は1明細100枚までです。「回す枚数」を分けてください')
    const qty = lines.reduce((sum, l) => sum + l.quantity, 0)
    const below = lines.filter(l => l.salePrice !== null && l.salePrice < l.cost).length
    const total = lines.reduce((sum, l) => sum + l.quantity * (l.salePrice ?? 0), 0)
    const action = target === 'transfer' ? '本部へ移動' : '店頭販売へ登録（売価計 ' + formatYen(total) + '）'
    if (!window.confirm(group.time + ' ' + group.title + '\n' + lines.length + '件・' + qty + '点を' + action + 'します。' +
      (below ? '\n注意：仕入単価を下回る商品が' + below + '件あります。' : '') +
      (print ? '\n登録後に印刷画面を開きます。印刷を中止しても登録は残ります。' : '') + '\nよろしいですか？')) return
    startTransition(async () => {
      const ids: string[] = []
      let failure = ''
      try {
        for (let offset = 0; offset < lines.length; offset += MAX_RECEIPT_BATCH) {
          setProgress(ids.length + ' / ' + lines.length + ' 件 処理中')
          const result = await allocateReceipt({ orderId: selected[0].source_order_id, target, lines: lines.slice(offset, offset + MAX_RECEIPT_BATCH) })
          ids.push(...result.ids)
          if (result.error) { failure = result.error; break }
        }
      } catch {
        failure = '通信が途切れました。再操作の前に最新の在庫を確認してください'
      }
      setProgress('')
      if (failure) toast.error(lines.length + '件中' + ids.length + '件の登録を確認。' + failure, { duration: 12000 })
      else toast.success(ids.length + '件を' + action + 'しました')
      if (print && ids.length) {
        router.push('/pos/stock/labels?from=pending&ids=' + ids.join(','))
      } else router.refresh()
    })
  }

  return (
    <fieldset disabled={pending} className="min-w-0 overflow-hidden rounded-2xl border bg-card">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-muted/60 px-4 py-3">
        <h2 className="text-lg font-bold tabular-nums">{group.title}</h2>
        <span className="text-sm">{group.time}</span>
        <span className="ml-auto text-sm tabular-nums">未振分（表示分） <b>{group.quantity}点</b> ・ 買取額 <b>{formatYen(group.cost)}</b></span>
      </div>
      {available.length > 0 && (
        <div className="space-y-2 border-b px-4 py-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button variant="outline" onClick={() => change(available.slice(0, MAX_RECEIPT_LINES), () => ({ selected: true }))}>
              {available.length > MAX_RECEIPT_LINES ? '先頭200件を選択' : '全選択'}
            </Button>
            <Button variant="ghost" disabled={!selected.length} onClick={() => change(selected, () => ({ selected: false }))}>選択解除</Button>
            <span>{progress || selected.length + ' / ' + available.length + ' 件選択'}</span>
            {group.rows.length > available.length && <span className="text-amber-700">名前確認待ちを除く</span>}
          </div>
          {selected.length > 0 && <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <select aria-label="売価の一括設定方法" className="h-10 rounded-md border bg-background px-2" value={mode}
                onChange={e => { setMode(e.target.value === 'fixed' ? 'fixed' : 'rate'); setAmount('') }}>
                <option value="rate">仕入単価に上乗せ</option><option value="fixed">同じ売価に設定</option>
              </select>
              <Input aria-label="一括設定の値" className="h-10 w-24 text-right" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.normalize('NFKC'))} />
              {mode === 'rate' ? '%（' + pricing.saleRoundUnit + '円単位で切上げ）' : '円（税込）'}
              <Button variant="outline" onClick={applyPrice}>選択分に反映</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => submit('store', true)} className="h-11"><Printer className="size-4" />店頭販売＋シール印刷</Button>
              <Button variant="outline" onClick={() => submit('store')} className="h-11">選択分を店頭販売へ</Button>
              <Button variant="outline" onClick={() => submit('transfer')} className="h-11">選択分を本部へ移動</Button>
            </div>
          </>}
        </div>
      )}
      <ul className="divide-y">
        {group.rows.map(item => <PendingRow pricing={pricing} key={item.id} item={item} bands={bands} held={heldRequests[item.id]} canReview={canReview}
          draft={draft(item)} update={patch => {
            if (patch.selected && selected.length >= MAX_RECEIPT_LINES) return toast.error('一度に選べるのは200件までです')
            change([item], () => patch)
          }} />)}
      </ul>
    </fieldset>
  )
}

function PendingRow({ pricing, item, bands, held, canReview, draft, update }: {
  pricing: StorePricing; item: StockItem; bands: PriceBand[]; held?: HeldRequest; canReview: boolean
  draft: Draft; update: (patch: Partial<Draft>) => void
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const { qty, price, selected } = draft
  const [bandId, setBandId] = useState('')

  function run(target: 'store' | 'band' | 'transfer') {
    const quantity = toInt(qty)
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > item.quantity) return toast.error(`枚数は 1〜${item.quantity} で入力してください`)
    const salePrice = enteredSale(toInt(price), pricing, item.retailPrice)
    if (target === 'store' && (!Number.isFinite(salePrice) || salePrice < 0)) return toast.error('売価を入力してください')
    if (target === 'band' && !bandId) return toast.error('価格帯を選んでください')
    if (target === 'store' && salePrice < item.cost && !window.confirm(`売価 ${formatYen(salePrice)} は仕入単価 ${formatYen(item.cost)} を下回ります。このまま登録しますか？`)) return
    startTransition(async () => {
      const res = await allocateInventory({ itemId: item.id, target, quantity, salePrice: target === 'store' ? salePrice : null, bandId: target === 'band' ? bandId : null })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(target === 'store' ? '店頭販売に回しました' : target === 'band' ? '価格帯に回しました' : '本部へ移動にしました')
      router.refresh()
    })
  }

  return (
    <li className={selected ? "bg-primary/5 p-4" : "p-4"}>
      <div className="flex items-start gap-3">
        {!held && <label className="-m-2 flex items-center p-2">
          <input className="size-6" aria-label={item.name + ' を選択'} type="checkbox" checked={selected} onChange={e => update({ selected: e.target.checked })} />
        </label>}
        <ItemHead item={item} />
        <div className="whitespace-nowrap text-right text-sm">
          <div className="text-xs text-muted-foreground">仕入単価</div>
          <div className="font-bold tabular-nums">{formatYen(item.cost)}</div>
        </div>
        <div className="whitespace-nowrap text-right text-sm">
          <div className="text-xs text-muted-foreground">数量</div>
          <div className="font-bold tabular-nums">{item.quantity}</div>
        </div>
      </div>
      {held && canReview ? (
        <HeldReview held={held} />
      ) : held ? (
        <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          名前確認待ち: 価格表にない商品として追加申請中です。管理者が申請を確認すると、店頭販売・価格帯・本部への振り分けができます。
        </p>
      ) : (
      <div className="mt-3 flex flex-wrap items-end gap-2">
        {item.quantity > 1 ? (
          <label className="text-xs text-muted-foreground">
            回す枚数
            <Input value={qty} onChange={(e) => update({ qty: e.target.value.normalize('NFKC') })} inputMode="numeric" className="mt-1 h-10 w-20 text-right" />
          </label>
        ) : null}
        <label className="text-xs text-muted-foreground">
          売価（税込）
          <Input value={price} onChange={(e) => update({ price: e.target.value.normalize('NFKC').replace(/[^\d]/g, '') })} inputMode="numeric" placeholder="例: 1500" className="mt-1 h-10 w-28 text-right" />
        </label>
        <SaleNote value={price} pricing={pricing} retail={item.retailPrice} />
        <Button type="button" onClick={() => run('store')} disabled={pending} className="h-10">
          店頭販売へ
        </Button>
        <span className="mx-1 hidden h-8 w-px bg-border sm:block" />
        <select value={bandId} onChange={(e) => setBandId(e.target.value)} className="h-10 rounded-md border bg-background px-2 text-sm" aria-label="価格帯">
          <option value="">価格帯を選ぶ</option>
          {bands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
              {b.sell_price !== null ? `（売価 ${formatYen(b.sell_price)}）` : ''}
              {b.sleeve_color ? ` ${b.sleeve_color}` : ''}
            </option>
          ))}
        </select>
        <Button type="button" variant="outline" onClick={() => run('band')} disabled={pending} className="h-10">
          価格帯へ
        </Button>
        <Button type="button" variant="outline" onClick={() => run('transfer')} disabled={pending} className="ml-auto h-10">
          本部へ移動
        </Button>
      </div>
      )}
    </li>
  )
}

function StoreRow({ pricing, item, picked, pickDisabled, onTogglePicked }: { pricing: StorePricing; item: StockItem; picked: boolean; pickDisabled: boolean; onTogglePicked: () => void }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [price, setPrice] = useState(item.sale_price === null ? '' : String(item.sale_price))
  const [adjusting, setAdjusting] = useState(false)
  const [qty, setQty] = useState(String(item.quantity))
  const [reason, setReason] = useState('')
  const dirty = price !== (item.sale_price === null ? '' : String(item.sale_price))

  function savePrice() {
    const n = enteredSale(toInt(price), pricing, item.retailPrice)
    if (!Number.isFinite(n) || n < 0) return toast.error('売価を入力してください')
    startTransition(async () => {
      const res = await setInventorySalePrice(item.id, n)
      if (res.error) {
        toast.error(res.error)
        return
      }
      setPrice(String(n))
      if (res.belowCost) toast.warning(`売価を ${formatYen(n)} にしました（仕入単価 ${formatYen(item.cost)} を下回っています）`)
      else toast.success(`売価を ${formatYen(n)} にしました`)
      router.refresh()
    })
  }

  function saveAdjust() {
    const n = toInt(qty)
    if (!Number.isFinite(n) || n < 0) return toast.error('数量を 0 以上で入力してください')
    if (n === item.quantity) return toast.error('数量が変わっていません')
    if (!reason.trim()) return toast.error('理由を入力してください')
    startTransition(async () => {
      const res = await adjustInventory({ itemId: item.id, newQuantity: n, reason })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(n === 0 ? '在庫から外しました（除却）' : `数量を ${n} にしました`)
      setAdjusting(false)
      setReason('')
      router.refresh()
    })
  }

  return (
    <li className={`rounded-2xl border bg-card p-4 ${picked ? 'border-primary' : ''}`}>
      <div className="flex flex-wrap items-center gap-3">
        {/* 指で押しやすいよう、チェック欄のまわりも押せる範囲にする */}
        <label className="-m-2 flex cursor-pointer items-center p-2" title="ラベルを印刷する在庫として選ぶ">
          <input type="checkbox" checked={picked} disabled={pickDisabled} onChange={onTogglePicked} className="h-6 w-6" aria-label={`${item.name} のラベルを印刷する`} />
        </label>
        <ItemHead item={item} />
        <div className="whitespace-nowrap text-right text-sm">
          <div className="text-xs text-muted-foreground">仕入単価</div>
          <div className="tabular-nums">{formatYen(item.cost)}</div>
        </div>
        <div className="whitespace-nowrap text-right text-sm">
          <div className="text-xs text-muted-foreground">数量</div>
          <div className="font-bold tabular-nums">{item.quantity}</div>
        </div>
        <Link href={`/pos/stock/labels?ids=${item.id}`} className="flex h-10 items-center gap-1 self-end rounded-md border px-3 text-sm hover:bg-muted" title="この在庫のラベルを印刷">
          <Printer className="h-4 w-4" />
          ラベル
        </Link>
        <label className="text-xs text-muted-foreground">
          売価（税込）
          <div className="mt-1 flex gap-1">
            <Input
              value={price}
              onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && dirty && savePrice()}
              inputMode="numeric"
              placeholder="未設定"
              className={`h-10 w-28 text-right text-base font-bold ${item.sale_price === null ? 'border-amber-400' : ''}`}
            />
            <Button type="button" onClick={savePrice} disabled={pending || !dirty} className="h-10">
              保存
            </Button>
          </div>
        </label>
        <SaleNote value={price} pricing={pricing} retail={item.retailPrice} unchanged={!dirty} />
        <Button type="button" variant="ghost" size="sm" onClick={() => setAdjusting((v) => !v)} className="self-end">
          数量を直す
        </Button>
      </div>
      {adjusting ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl bg-muted/50 p-3">
          <label className="text-xs text-muted-foreground">
            実際の数量
            <Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" className="mt-1 h-10 w-24 bg-background text-right" />
          </label>
          <label className="flex-1 text-xs text-muted-foreground">
            理由
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="紛失、破損、数え直し など" className="mt-1 h-10 bg-background" />
          </label>
          <Button type="button" onClick={saveAdjust} disabled={pending} className="h-10">
            数量を確定
          </Button>
        </div>
      ) : null}
    </li>
  )
}

function BandList({ bands }: { bands: PriceBand[] }) {
  if (bands.length === 0) {
    return <div className="rounded-2xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">価格帯がありません。設定タブで登録してください。</div>
  }
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {bands.map((b) => (
          <BandRow key={`${b.id}:${b.stock_quantity ?? 0}`} band={b} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        価格帯は 1 枚ずつ記録せず、帯ごとの枚数だけを持ちます。売価・スリーブの色は <Link href="/pos/settings" className="underline">設定</Link> で変えます。枚数が実際と違うときは「枚数を直す」で合わせてください。
      </p>
    </div>
  )
}

function BandRow({ band }: { band: PriceBand }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const stock = band.stock_quantity ?? 0
  const [open, setOpen] = useState(false)
  const [qty, setQty] = useState(String(Math.max(0, stock)))
  const [reason, setReason] = useState('')

  function save() {
    const n = toInt(qty)
    if (!Number.isFinite(n) || n < 0) return toast.error('枚数を 0 以上で入力してください')
    if (n === stock) return toast.error('枚数が変わっていません')
    if (!reason.trim()) return toast.error('理由を入力してください')
    startTransition(async () => {
      const res = await adjustInventory({ bandId: band.id, newQuantity: n, reason })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(`「${band.label}」を ${n} 枚にしました`)
      setOpen(false)
      setReason('')
      router.refresh()
    })
  }

  return (
    <li className="rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{band.label}</div>
          <div className="text-xs text-muted-foreground">{band.sleeve_color ? `スリーブ: ${band.sleeve_color}` : 'スリーブの色 未設定'}</div>
        </div>
        <Cell label="買取" value={formatYen(band.buy_price)} />
        <Cell label="売価（税込）" value={band.sell_price === null ? '未設定' : formatYen(band.sell_price)} warn={band.sell_price === null} />
        <Cell label="枚数（理論値）" value={String(stock)} strong warn={stock < 0} />
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>
          枚数を直す
        </Button>
      </div>
      {stock < 0 ? <p className="mt-2 text-xs text-amber-700">記録より多く売れています。実際の枚数を数えて直してください。</p> : null}
      {open ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl bg-muted/50 p-3">
          <label className="text-xs text-muted-foreground">
            実際の枚数
            <Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" className="mt-1 h-10 w-24 bg-background text-right" />
          </label>
          <label className="flex-1 text-xs text-muted-foreground">
            理由
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="開店時の初期枚数、数え直し など" className="mt-1 h-10 bg-background" />
          </label>
          <Button type="button" onClick={save} disabled={pending} className="h-10">
            枚数を確定
          </Button>
        </div>
      ) : null}
    </li>
  )
}

function Cell({ label, value, strong, warn }: { label: string; value: string; strong?: boolean; warn?: boolean }) {
  return (
    <div className="whitespace-nowrap text-right text-sm">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`tabular-nums ${strong ? 'text-lg font-bold' : ''} ${warn ? 'text-amber-700' : ''}`}>{value}</div>
    </div>
  )
}

function ManualForm({ pricing, ranks, onDone }: { pricing: StorePricing; ranks: ConditionRank[]; onDone: () => void }) {
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [rank, setRank] = useState('')
  const [cost, setCost] = useState('')
  const [price, setPrice] = useState('')
  const [qty, setQty] = useState('1')
  const activeRanks = useMemo(() => ranks.filter((r) => r.is_active), [ranks])

  function submit() {
    if (!name.trim()) return toast.error('商品名を入力してください')
    const c = cost.trim() === '' ? 0 : toInt(cost)
    const q = toInt(qty)
    const p = price.trim() === '' ? null : enteredSale(toInt(price), pricing)
    if (!Number.isFinite(c) || c < 0) return toast.error('仕入単価を確認してください')
    if (!Number.isFinite(q) || q < 1) return toast.error('数量を 1 以上で入力してください')
    if (p !== null && (!Number.isFinite(p) || p < 0)) return toast.error('売価を確認してください')
    startTransition(async () => {
      const res = await addManualInventory({ name, modelNumber: model, conditionRank: rank, cost: c, salePrice: p, quantity: q })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(`入庫しました（${res.barcode}）${p === null ? '。売価が空なので振分待ちに入れました' : ''}`)
      onDone()
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="mb-1 font-bold">手入力で入庫</h2>
      <p className="mb-3 text-xs text-muted-foreground">買取以外で仕入れた物や、棚で見つかった物を在庫に入れます。買い取った物は支払いが終わると自動で入るので、ここでの入力は要りません。</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[200px] flex-1 text-xs text-muted-foreground">
          商品名
          <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-10" />
        </label>
        <label className="text-xs text-muted-foreground">
          型番
          <Input value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 h-10 w-28" />
        </label>
        <label className="text-xs text-muted-foreground">
          ランク
          <select value={rank} onChange={(e) => setRank(e.target.value)} className="mt-1 block h-10 rounded-md border bg-background px-2 text-sm">
            <option value="">なし</option>
            {activeRanks.map((r) => (
              <option key={r.id} value={r.code}>
                {r.code} {r.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          仕入単価
          <Input value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="0" className="mt-1 h-10 w-24 text-right" />
        </label>
        <label className="text-xs text-muted-foreground">
          売価（税込）
          <Input value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="後で" className="mt-1 h-10 w-24 text-right" />
        </label>
        <label className="text-xs text-muted-foreground">
          数量
          <Input value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" className="mt-1 h-10 w-20 text-right" />
        </label>
        <SaleNote value={price} pricing={pricing} />
        <Button type="button" onClick={submit} disabled={pending} className="h-10">
          入庫する
        </Button>
      </div>
    </section>
  )
}

const COST_BASIS_NOTES: Record<TransferInQuote['basis'], (date: string | null) => string> = {
  recent: (date) => `通販での直近の買取単価（${date ?? '日付不明'}）`,
  online_price: () => '通販での買取の記録が無いため、今の通販買取価格を入れています',
  none: () => '通販での買取の記録も価格もありません。仕入単価を入れてください',
}

/**
 * 本部（通販）から店舗へ入庫する（docs/pos/design.md 6.5 節）。
 * 価格表から商品を選ぶと、仕入単価に「通販での直近の買取単価」、売価にその上乗せが入る。どちらも直せる。
 * 続けて何点も入れられるよう、入庫しても閉じない。
 */
function TransferInForm({ ranks, pricing, onDone }: { ranks: ConditionRank[]; pricing: StorePricing; onDone: () => void }) {
  const [pending, startTransition] = useTransition()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<StoreProductHit[]>([])
  const [searching, setSearching] = useState(false)
  const [quote, setQuote] = useState<TransferInQuote | null>(null)
  const [rank, setRank] = useState('')
  const [cost, setCost] = useState('')
  const [price, setPrice] = useState('')
  const [qty, setQty] = useState('1')
  const activeRanks = useMemo(() => ranks.filter((r) => r.is_active), [ranks])
  const seq = useRef(0)

  useEffect(() => {
    const q = query.trim()
    if (quote || q.length < 1) return
    const mine = ++seq.current
    const t = setTimeout(async () => {
      setSearching(true)
      const res = await searchStoreProducts(q)
      if (mine !== seq.current) return
      setSearching(false)
      if (res.error) toast.error(res.error)
      else setResults(res.products ?? [])
    }, 250)
    return () => clearTimeout(t)
  }, [query, quote])

  function pick(p: StoreProductHit) {
    startTransition(async () => {
      const res = await quoteTransferIn(p.id)
      if (res.error || !res.quote) {
        toast.error(res.error ?? '商品を読めませんでした')
        return
      }
      setQuote(res.quote)
      setCost(res.quote.cost > 0 ? String(res.quote.cost) : '')
      setPrice(res.quote.salePrice === null ? '' : String(res.quote.salePrice))
      setQty('1')
      setRank('')
    })
  }

  // 仕入単価を直したら、売価が初期値のままのときだけ計算し直す（手で直した売価は残す）
  function changeCost(next: string) {
    const before = storeSalePrice(toInt(cost), pricing)
    const after = storeSalePrice(toInt(next), pricing)
    if (price === '' || price === String(before ?? '')) setPrice(after === null ? '' : String(after))
    setCost(next)
  }

  function reset() {
    setQuote(null)
    setQuery('')
    setResults([])
  }

  function submit() {
    if (!quote) return
    const c = cost.trim() === '' ? 0 : toInt(cost)
    const q = toInt(qty)
    const p = price.trim() === '' ? null : enteredSale(toInt(price), pricing)
    if (!Number.isFinite(c) || c < 0) return toast.error('仕入単価を確認してください')
    if (!Number.isFinite(q) || q < 1) return toast.error('数量を 1 以上で入力してください')
    if (p !== null && (!Number.isFinite(p) || p < 0)) return toast.error('売価を確認してください')
    if (p !== null && p < c && !window.confirm(`売価 ${formatYen(p)} は仕入単価 ${formatYen(c)} を下回ります。このまま入庫しますか？`)) return
    startTransition(async () => {
      const res = await addTransferInInventory({ productId: quote.productId, conditionRank: rank, cost: c, salePrice: p, quantity: q })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(`${quote.name} を入庫しました（${res.barcode}）${p === null ? '。売価が空なので振分待ちに入れました' : ''}`)
      reset()
      onDone()
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="mb-1 font-bold">本部から入庫</h2>
      <p className="mb-3 text-xs text-muted-foreground">
        通販で買い取った物を店舗で売るときに使います。仕入単価には、その商品を通販で直近に買い取った単価が入ります（直せます）。社内の振替なので古物台帳には載りません。
      </p>
      {!quote ? (
        <>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="型番・商品名で価格表から探す" className="h-10" autoFocus />
          {searching ? <p className="mt-2 text-xs text-muted-foreground">探しています…</p> : null}
          {query.trim() && !searching && results.length === 0 ? <p className="mt-2 text-xs text-muted-foreground">該当する商品がありません。価格表にない物は「手入力で入庫」を使ってください。</p> : null}
          {query.trim() && results.length > 0 ? (
            <ul className="mt-2 max-h-72 divide-y overflow-y-auto rounded-xl border">
              {results.map((p) => (
                <li key={p.id}>
                  <button type="button" disabled={pending} onClick={() => pick(p)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50">
                    <div className="flex-1">
                      <div className="font-medium leading-tight">{p.name}</div>
                      <div className="text-xs text-muted-foreground">{[p.model_number, p.set_number].filter(Boolean).join(' ')}</div>
                    </div>
                    <span className="text-xs text-muted-foreground">通販の買取</span>
                    <span className="tabular-nums">{formatYen(p.online_price)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="flex-1">
              <div className="font-medium">{quote.name}</div>
              <div className="text-xs text-muted-foreground">{quote.modelNumber}</div>
            </div>
            <Button type="button" variant="outline" onClick={reset} disabled={pending} className="h-9">
              商品を選び直す
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-muted-foreground">
              ランク
              <select value={rank} onChange={(e) => setRank(e.target.value)} className="mt-1 block h-10 rounded-md border bg-background px-2 text-sm">
                <option value="">なし</option>
                {activeRanks.map((r) => (
                  <option key={r.id} value={r.code}>
                    {r.code} {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">
              仕入単価
              <Input value={cost} onChange={(e) => changeCost(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="0" className="mt-1 h-10 w-28 text-right" />
            </label>
            <label className="text-xs text-muted-foreground">
              売価（税込）
              <Input value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="後で" className="mt-1 h-10 w-28 text-right" />
            </label>
            <label className="text-xs text-muted-foreground">
              数量
              <Input value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" className="mt-1 h-10 w-20 text-right" />
            </label>
            <SaleNote value={price} pricing={pricing} />
            <Button type="button" onClick={submit} disabled={pending} className="h-10">
              入庫する
            </Button>
          </div>
          <p className={`mt-2 text-xs ${quote.basis === 'recent' ? 'text-muted-foreground' : 'text-amber-700'}`}>
            仕入単価の初期値: {COST_BASIS_NOTES[quote.basis](quote.date)}
            {cost !== (quote.cost > 0 ? String(quote.cost) : '') ? '（手で直しています）' : ''}
          </p>
        </>
      )}
    </section>
  )
}

/**
 * 名前確認待ちの在庫を、その場で確認する（admin / manager）。価格表の「追加申請」と同じ処理。
 * 承認: 店舗の価格表に載せる。却下: 載せない。どちらでも、確かめた名前が在庫に入って振り分けできるようになる。
 */
function HeldReview({ held }: { held: HeldRequest }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState(held.name)
  const [model, setModel] = useState(held.model_number ?? '')
  const [price, setPrice] = useState(String(held.buy_price))

  function review(decision: 'approve' | 'reject') {
    const check = validateStoreProduct({ name, model_number: model, buy_price: price })
    if (!check.ok) return toast.error(check.error)
    if (decision === 'reject' && !window.confirm(`「${check.value.name}」を価格表に載せません（買取は取り消されません。在庫はこの名前で振り分けできるようになります）。よろしいですか？`)) return
    startTransition(async () => {
      const res = await reviewStoreProduct(held.requestId, { name, model_number: model, buy_price: price, decision })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(decision === 'approve' ? `${check.value.name} を承認しました。振り分けできます` : `${check.value.name} は価格表に載せません。振り分けできます`)
      router.refresh()
    })
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
      <p className="text-sm font-bold text-amber-900">名前確認待ち（価格表にない商品の追加申請）</p>
      <p className="mt-0.5 text-xs text-amber-900">商品名・型番・買取価格を確かめてください。承認すると店舗の価格表に載り、この在庫を振り分けできるようになります。</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="min-w-[200px] flex-1 text-xs text-amber-900">
          商品名
          <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-10 bg-white text-foreground" />
        </label>
        <label className="text-xs text-amber-900">
          型番
          <Input value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 h-10 w-32 bg-white text-foreground" />
        </label>
        <label className="text-xs text-amber-900">
          価格表の買取価格
          <Input value={price} onChange={(e) => setPrice(e.target.value.normalize('NFKC').replace(/[^\d]/g, ''))} inputMode="numeric" className="mt-1 h-10 w-28 bg-white text-right font-bold text-foreground" />
        </label>
        <Button type="button" variant="outline" onClick={() => review('reject')} disabled={pending} className="h-10 bg-white">
          価格表に載せない
        </Button>
        <Button type="button" onClick={() => review('approve')} disabled={pending} className="h-10">
          承認
        </Button>
      </div>
    </div>
  )
}
