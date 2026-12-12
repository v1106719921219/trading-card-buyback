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
 */

interface Row {
  key: number
  /** やりとりでの表記 */
  name: string
  include: boolean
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

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s　]/g, '')

/** 表記・検索語から候補を探す。完全一致 → 表記を含む → 検索語をすべて含む → どれか含む、の順で最初に見つかった組を返す */
function findCandidates(products: ProductOption[], name: string, keywords: string[]): ProductOption[] {
  const n = norm(name)
  const keys = [...new Set(keywords.map(norm).filter(Boolean))]
  if (n) {
    const exact = products.filter((p) => norm(p.name) === n)
    if (exact.length > 0) return exact
    const contains = products.filter((p) => norm(p.name).includes(n))
    if (contains.length > 0) return contains
  }
  if (keys.length > 0) {
    const all = products.filter((p) => keys.every((k) => norm(p.name).includes(k)))
    if (all.length > 0) return all
    const any = products.filter((p) => keys.some((k) => norm(p.name).includes(k)))
    if (any.length > 0) return any
  }
  return []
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
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  function update(key: number, patch: Partial<Row>) {
    setRows((prev) => prev && prev.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  function buildRows(lines: ParsedChatLine[]): Row[] {
    return lines.map((line, i) => {
        const aliasProduct = line.alias_product_id ? productById.get(line.alias_product_id) : undefined
        const candidates = aliasProduct ? [aliasProduct] : findCandidates(products, line.name, line.keywords).slice(0, 30)
        // 自動で選ぶのは、覚えている略称に一致したときと、候補が 1 つに決まったときだけ
        const picked = aliasProduct ?? (candidates.length === 1 ? candidates[0] : undefined)
        return {
          key: i,
          name: line.name,
          include: true,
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

  // 読み取りが済んでいて、商品の読み込みも終わったら、確認の一覧を作る
  const [pending, setPending] = useState<ParsedChatLine[] | null>(null)
  if (pending && !productsLoading && products.length > 0) {
    setRows(buildRows(pending))
    setPending(null)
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
      // 商品（数万件）の読み込みが終わっていなくても読み取りは先に進め、終わりしだい商品を当てる
      setPending(result.lines)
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
  const problems = included.filter((r) => !r.productId || !(toInt(r.quantity) >= 1) || !(toInt(r.unitPrice) >= 0))
  const canSave = included.length > 0 && problems.length === 0 && !saving

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    try {
      const result = await registerImportedOrderItems(
        orderId,
        included.map((r) => ({ product_id: r.productId, quantity: toInt(r.quantity), unit_price: toInt(r.unitPrice), alias: r.name })),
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
      {pending ? (
        <div className="space-y-2">
          <p className="text-sm">{pending.length} 行を読み取りました。{productsLoading ? '商品の一覧を読み込んでいます。そのままお待ちください（商品数が多いため、1 分ほどかかることがあります）。' : '商品の一覧を読み込めませんでした。「閉じる」を押して、もう一度「LINEから読み取り」を開いてください（貼り付けた文章は消えます）。'}</p>
          <div className="flex justify-end"><Button variant="outline" size="sm" onClick={onClose}>閉じる</Button></div>
        </div>
      ) : rows === null ? (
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
          <p className="text-xs text-muted-foreground">商品が合っているかを確認してください。単価はやりとりに書かれた金額です（書かれていない行は価格表の単価）。チェックを外した行は登録しません。</p>
          <div className="space-y-2">
            {rows.map((r) => {
              const product = r.productId ? productById.get(r.productId) : undefined
              const q = toInt(r.quantity), p = toInt(r.unitPrice)
              const listPriceDiffers = product && !Number.isNaN(p) && product.price > 0 && product.price !== p
              return (
                <div key={r.key} className={`rounded-md border bg-background p-3 space-y-2 ${r.include ? '' : 'opacity-50'} ${r.include && !r.productId ? 'border-red-400' : ''}`}>
                  <div className="flex items-center gap-2">
                    <Checkbox checked={r.include} onCheckedChange={(v) => update(r.key, { include: v === true })} aria-label="この行を登録する" />
                    <span className="text-sm font-medium">{r.name || '（商品名の記載なし）'}</span>
                    {r.matchedBy === 'alias' && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-900">覚えた略称</span>}
                    {r.include && !r.productId && <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-900">商品を選んでください</span>}
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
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
                    <div className="flex items-center gap-1">
                      <Input className="w-20 text-right" inputMode="numeric" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} onFocus={(e) => e.target.select()} disabled={!r.include} aria-label="数量" />
                      <span className="text-sm">×</span>
                      <Input className="w-28 text-right" inputMode="numeric" value={r.unitPrice} onChange={(e) => update(r.key, { unitPrice: e.target.value, priceFromChat: true })} onFocus={(e) => e.target.select()} disabled={!r.include} aria-label="単価" />
                      <span className="text-sm">円</span>
                      <span className="w-28 text-right text-sm font-medium">{Number.isNaN(q) || Number.isNaN(p) ? '-' : `${(q * p).toLocaleString()}円`}</span>
                    </div>
                  </div>
                  {r.include && !r.productId && r.candidates.length > 1 && (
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
                  {r.include && listPriceDiffers && (
                    <p className="text-xs text-amber-800">価格表の単価は {product!.price.toLocaleString()}円です（{p > product!.price ? '+' : ''}{(p - product!.price).toLocaleString()}円）</p>
                  )}
                  {r.include && !r.priceFromChat && <p className="text-xs text-amber-800">やりとりに単価がありません。価格表の単価を入れています</p>}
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
