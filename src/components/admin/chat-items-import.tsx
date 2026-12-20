'use client'

import { useMemo, useState } from 'react'
import { ChevronsUpDown, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ProductSearchList, type ProductOption } from '@/components/admin/product-search-list'
import { parseChatForOrderItems, registerImportedOrderItems, type ParsedChatLine } from '@/actions/order-item-import'

/**
 * 注文の詳細画面の「LINE から読み取り」。
 * LINE のやりとりを貼り付け → AI が商品の表記・数量・単価を読み取る → スタッフが商品を確認して、まとめて明細に登録する。
 * どの商品かは必ずスタッフが確認する（略称だけでは決まらないことが多いため）。選んだ結果は略称として覚える。
 * 商品マスタに無い商品・まとめ売りの書き方は、行ごとに「LINE の表記のまま登録」を選べる（商品マスタには結び付かない）。
 */

/** 商品を選ばずに登録するときの商品名の長さの上限（サーバー側の registerImportedOrderItems と同じ） */
const FREE_NAME_MAX = 200

interface Row {
  key: number
  /** やりとりでの表記 */
  name: string
  include: boolean
  /** 商品を選ばず、LINE の表記のまま登録する */
  asIs: boolean
  /** asIs のときの商品名（初期値はやりとりでの表記。手直しできる） */
  freeName: string
  productId: string
  quantity: string
  unitPrice: string
  /** やりとりに単価が書かれていたか（書かれていなければ価格表の単価を入れている） */
  priceFromChat: boolean
  /** 商品を自動で当てた根拠 */
  matchedBy: 'alias' | 'name' | null
  candidates: ProductOption[]
  open: boolean
}

const toInt = (value: string) => {
  const n = Number(value.normalize('NFKC').replace(/[,，\s]/g, ''))
  return Number.isSafeInteger(n) ? n : NaN
}

interface Props {
  orderId: string
  /** 商品マスタ（注文の詳細画面が読み込んだもの） */
  products: ProductOption[]
  productsLoading: boolean
  onClose: () => void
  onRegistered: () => void
}

export function ChatItemsImport({ orderId, products, productsLoading, onClose, onRegistered }: Props) {
  const [text, setText] = useState('')
  const [parsing, setParsing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [remember, setRemember] = useState(true)
  // 読み取りで見つかった候補の商品（商品の一覧の読み込みが終わる前でも、名前と価格を表示できるように持っておく）
  const [known, setKnown] = useState<ProductOption[]>([])
  const productById = useMemo(() => new Map([...known, ...products].map((p) => [p.id, p])), [known, products])

  function update(key: number, patch: Partial<Row>) {
    setRows((prev) => prev && prev.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  function buildRows(lines: ParsedChatLine[]): Row[] {
    return lines.map((line, i) => {
        const candidates: ProductOption[] = line.candidates
        const aliasProduct = line.alias_product_id ? candidates.find((c) => c.id === line.alias_product_id) : undefined
        // 自動で選ぶのは、覚えている略称に一致したときと、候補が 1 つに決まったときだけ
        const picked = aliasProduct ?? (candidates.length === 1 ? candidates[0] : undefined)
        return {
          key: i,
          name: line.name,
          include: true,
          asIs: false,
          freeName: line.name,
          productId: picked?.id ?? '',
          quantity: String(line.quantity),
          unitPrice: String(line.unit_price ?? picked?.price ?? ''),
          priceFromChat: line.unit_price != null,
          matchedBy: aliasProduct ? 'alias' : picked ? 'name' : null,
          candidates,
          open: false,
        }
    })
  }

  async function handleParse() {
    if (parsing || !text.trim()) return
    setParsing(true)
    try {
      const result = await parseChatForOrderItems(orderId, text)
      if (result.error || !result.lines) {
        toast.error(result.error ?? '読み取りに失敗しました')
        return
      }
      if (result.truncated) toast.warning('文章が長く、途中までしか読み取れていない可能性があります。行数を確認してください')
      // 候補はサーバー側で探してあるので、商品の一覧（数万件）の読み込みを待たずに確認へ進む
      setKnown(result.lines.flatMap((l) => l.candidates))
      setRows(buildRows(result.lines))
    } catch {
      toast.error('読み取りに失敗しました。もう一度お試しください')
    } finally {
      setParsing(false)
    }
  }

  const included = (rows ?? []).filter((r) => r.include)
  const total = included.reduce((sum, r) => {
    const q = toInt(r.quantity), p = toInt(r.unitPrice)
    return sum + (Number.isNaN(q) || Number.isNaN(p) ? 0 : q * p)
  }, 0)
  const missingProduct = (r: Row) => (r.asIs ? !r.freeName.trim() : !r.productId)
  const problems = included.filter((r) => missingProduct(r) || !(toInt(r.quantity) >= 1) || !(toInt(r.unitPrice) >= 0))
  const unpicked = included.filter((r) => !r.asIs && !r.productId)
  const asIsCount = included.filter((r) => r.asIs).length
  const canSave = included.length > 0 && problems.length === 0 && !saving

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    try {
      const result = await registerImportedOrderItems(
        orderId,
        included.map((r) =>
          r.asIs
            ? { product_id: null, name: r.freeName.trim(), quantity: toInt(r.quantity), unit_price: toInt(r.unitPrice) }
            : { product_id: r.productId, quantity: toInt(r.quantity), unit_price: toInt(r.unitPrice), alias: r.name }
        ),
        text,
        remember,
      )
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success(`${included.length}行を明細に登録しました`)
      onRegistered()
    } catch {
      toast.error('登録結果を確認できませんでした。画面を再読み込みして明細を確認してください')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-3">
      <p className="text-sm font-medium flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" />LINE のやりとりから明細を作る</p>
      {rows === null ? (
        <>
          <p className="text-xs text-muted-foreground">商品・数量・価格が書かれた部分を貼り付けてください。「残りの分」「合計」などの行は読み飛ばします。読み取ったあと、商品を確認してから登録します。</p>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            placeholder={'例:\nシュリなし　29X6900=200,100\nシュリ付き　220X7300=1,606,000\nプロモ　30X3450=103,500'}
            disabled={parsing}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={parsing}>閉じる</Button>
            <Button size="sm" onClick={handleParse} disabled={parsing || !text.trim()}>{parsing ? '読み取り中...' : '読み取る'}</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">商品が合っているかを確認してください。単価はやりとりに書かれた金額です（書かれていない行は価格表の単価）。チェックを外した行は登録しません。商品マスタに無い商品は「LINE の表記のまま登録」にすると、商品を選ばずに登録できます。</p>
          {unpicked.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setRows((prev) => prev && prev.map((r) => (r.include && !r.asIs && !r.productId ? { ...r, asIs: true, open: false } : r)))}>
              商品が未選択の {unpicked.length} 行を、LINE の表記のままにする
            </Button>
          )}
          <div className="space-y-2">
            {rows.map((r) => {
              const product = !r.asIs && r.productId ? productById.get(r.productId) : undefined
              const q = toInt(r.quantity), p = toInt(r.unitPrice)
              const listPriceDiffers = product && !Number.isNaN(p) && product.price > 0 && product.price !== p
              return (
                <div key={r.key} className={`rounded-md border bg-background p-3 space-y-2 ${r.include ? '' : 'opacity-50'} ${r.include && missingProduct(r) ? 'border-red-400' : ''}`}>
                  <div className="flex items-center gap-2">
                    <Checkbox checked={r.include} onCheckedChange={(v) => update(r.key, { include: v === true })} aria-label="この行を登録する" />
                    <span className="text-sm font-medium">{r.name || '（商品名の記載なし）'}</span>
                    {!r.asIs && r.matchedBy === 'alias' && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-900">覚えた略称</span>}
                    {r.include && !r.asIs && !r.productId && <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-900">商品を選んでください</span>}
                    {r.include && r.asIs && !r.freeName.trim() && <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-900">商品名を入れてください</span>}
                    <label className="ml-auto flex items-center gap-1.5 text-xs">
                      <Checkbox checked={r.asIs} onCheckedChange={(v) => update(r.key, { asIs: v === true, open: false })} disabled={!r.include} />
                      LINE の表記のまま登録
                    </label>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    {r.asIs ? (
                      <Input className="flex-1" value={r.freeName} maxLength={FREE_NAME_MAX} onChange={(e) => update(r.key, { freeName: e.target.value })} disabled={!r.include} aria-label="商品名（LINE の表記のまま）" />
                    ) : (
                    <Popover open={r.open} onOpenChange={(open) => update(r.key, { open })}>
                      <PopoverTrigger asChild>
                        <Button variant="outline" role="combobox" className="flex-1 justify-between font-normal" disabled={!r.include}>
                          <span className="truncate">{product ? product.name : '商品を選択'}</span>
                          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                        <ProductSearchList
                          products={products}
                          loading={productsLoading}
                          selectedId={r.productId || null}
                          onSelect={(productId) => {
                            const picked = productById.get(productId)
                            update(r.key, {
                              productId,
                              open: false,
                              matchedBy: null,
                              // やりとりに単価が無かった行は、選んだ商品の価格表の単価に合わせる
                              ...(r.priceFromChat || !picked ? {} : { unitPrice: String(picked.price) }),
                            })
                          }}
                        />
                      </PopoverContent>
                    </Popover>
                    )}
                    <div className="flex items-center gap-1">
                      <Input className="w-20 text-right" inputMode="numeric" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} onFocus={(e) => e.target.select()} disabled={!r.include} aria-label="数量" />
                      <span className="text-sm">×</span>
                      <Input className="w-28 text-right" inputMode="numeric" value={r.unitPrice} onChange={(e) => update(r.key, { unitPrice: e.target.value, priceFromChat: true })} onFocus={(e) => e.target.select()} disabled={!r.include} aria-label="単価" />
                      <span className="text-sm">円</span>
                      <span className="w-28 text-right text-sm font-medium">{Number.isNaN(q) || Number.isNaN(p) ? '-' : `${(q * p).toLocaleString()}円`}</span>
                    </div>
                  </div>
                  {r.include && !r.asIs && !r.productId && r.candidates.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      <span className="text-xs text-muted-foreground">候補:</span>
                      {r.candidates.slice(0, 6).map((c) => (
                        <button key={c.id} type="button" className="rounded border px-1.5 py-0.5 text-xs hover:bg-muted" onClick={() => update(r.key, { productId: c.id, matchedBy: null, ...(r.priceFromChat ? {} : { unitPrice: String(c.price) }) })}>
                          {c.name}
                        </button>
                      ))}
                      {r.candidates.length > 6 && <span className="text-xs text-muted-foreground">ほか {r.candidates.length - 6} 件（上の欄から検索）</span>}
                    </div>
                  )}
                  {r.include && !r.asIs && !r.productId && r.candidates.length === 0 && (
                    <p className="text-xs text-muted-foreground">候補が見つかりませんでした。上の欄から検索して選ぶか、「LINE の表記のまま登録」にしてください{productsLoading ? '（商品の一覧を読み込み中です。商品数が多いため時間がかかります）' : ''}。</p>
                  )}
                  {r.include && r.asIs && <p className="text-xs text-muted-foreground">商品マスタには結び付けず、この商品名で登録します。商品ごとの集計には入りません。</p>}
                  {r.include && listPriceDiffers && (
                    <p className="text-xs text-amber-800">価格表の単価は {product!.price.toLocaleString()}円です（{p > product!.price ? '+' : ''}{(p - product!.price).toLocaleString()}円）</p>
                  )}
                  {r.include && !r.priceFromChat && <p className="text-xs text-amber-800">{r.asIs ? 'やりとりに単価がありません。単価を入力してください' : 'やりとりに単価がありません。価格表の単価を入れています'}</p>}
                </div>
              )
            })}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
              選んだ商品を略称として覚える（次回から自動で当てます）
            </label>
            <p className="text-sm font-bold">登録する {included.length} 行の合計：{total.toLocaleString()}円</p>
          </div>
          {problems.length > 0 && <p className="text-xs text-red-700">商品・数量・単価が未入力の行が {problems.length} 行あります。入力するか、チェックを外してください。</p>}
          {asIsCount > 0 && <p className="text-xs text-muted-foreground">{asIsCount} 行は、商品マスタに結び付けずに登録します。</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setRows(null)} disabled={saving}>貼り付けに戻る</Button>
            <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>閉じる</Button>
            <Button size="sm" onClick={handleSave} disabled={!canSave}>{saving ? '登録中...' : `${included.length}行を登録`}</Button>
          </div>
        </>
      )}
    </div>
  )
}
