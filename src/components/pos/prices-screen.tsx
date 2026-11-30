'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { RotateCcw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { resetStoreBuyPrice, setStoreBuyPrice } from '@/actions/pos-prices'
import { formatYen } from '@/lib/pos-buyback'
import { describePricing, storeSalePrice, validateBuyPriceOverride, type StorePricing } from '@/lib/pos-prices'
import type { CatalogProduct } from '@/lib/pos-catalog'

interface Filter {
  q: string
  categoryId: string
  adjustedOnly: boolean
  page: number
}

function hrefFor(filter: Filter): string {
  const p = new URLSearchParams()
  if (filter.q) p.set('q', filter.q)
  if (filter.categoryId) p.set('cat', filter.categoryId)
  if (filter.adjustedOnly) p.set('adj', '1')
  if (filter.page > 1) p.set('page', String(filter.page))
  const s = p.toString()
  return s ? `/pos/prices?${s}` : '/pos/prices'
}

/**
 * 価格表（docs/pos/design.md 6.3 節）。
 * 通販の買取価格・店舗の買取価格・売価の目安を並べる。店舗の買取価格だけ商品ごとに調整できる。
 */
export function PricesScreen({
  canEdit,
  products,
  hasMore,
  loadError,
  categories,
  sourceName,
  pricing,
  filter,
  pendingRequests,
}: {
  canEdit: boolean
  products: CatalogProduct[]
  hasMore: boolean
  loadError: string | null
  categories: { id: string; name: string }[]
  sourceName: string | null
  pricing: StorePricing
  filter: Filter
  /** 確認待ちの追加申請の件数 */
  pendingRequests: number
}) {
  const router = useRouter()
  const [query, setQuery] = useState(filter.q)

  function go(next: Partial<Filter>) {
    router.push(hrefFor({ ...filter, q: query.normalize('NFKC').trim(), page: 1, ...next }))
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold">価格表</h1>
        {!canEdit ? <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">閲覧のみ（価格の調整は管理者が行います）</span> : null}
        <Link
          href="/pos/prices/requests"
          className={`ml-auto rounded-full border px-4 py-1.5 text-sm ${pendingRequests > 0 ? 'border-amber-400 bg-amber-50 font-bold text-amber-900' : 'hover:bg-muted'}`}
        >
          追加申請・店舗で追加した商品{pendingRequests > 0 ? `（確認待ち ${pendingRequests} 件）` : ''}
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        {sourceName ? `${sourceName} の価格表をそのまま読んでいます（通販で価格が変わるとすぐ反映されます）。` : 'この店舗の商品を表示しています（通販の価格表が未設定です）。'}
        {describePricing(pricing)}。率と端数は設定タブで変えられます。
      </p>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          go({})
        }}
      >
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="型番・商品名で探す" className="h-11 pl-9" />
        </div>
        <select
          value={filter.categoryId}
          onChange={(e) => go({ categoryId: e.target.value })}
          className="h-11 rounded-md border bg-background px-2 text-sm"
          aria-label="カテゴリ"
        >
          <option value="">すべてのカテゴリ</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button type="submit" className="h-11">
          検索
        </Button>
        <Button type="button" variant={filter.adjustedOnly ? 'default' : 'outline'} className="h-11" onClick={() => go({ adjustedOnly: !filter.adjustedOnly })}>
          調整済みだけ
        </Button>
      </form>

      {loadError ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{loadError}</p> : null}

      {products.length === 0 && !loadError ? (
        <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
          {filter.adjustedOnly ? '調整済みの商品はありません。' : '該当する商品がありません。'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-normal">商品</th>
                <th className="px-3 py-2 text-right font-normal">通販の買取</th>
                <th className="px-3 py-2 text-right font-normal">店舗の買取</th>
                <th className="px-3 py-2 text-right font-normal">売価の目安</th>
                <th className="px-3 py-2 text-right font-normal">相場</th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <PriceRow key={`${p.id}:${p.price}:${p.adjusted}`} product={p} canEdit={canEdit} pricing={pricing} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between text-sm">
        {filter.page > 1 ? (
          <Link href={hrefFor({ ...filter, page: filter.page - 1 })} className="rounded-md border px-4 py-2 hover:bg-muted">
            前へ
          </Link>
        ) : (
          <span />
        )}
        <span className="text-xs text-muted-foreground">
          {filter.page} ページ目（通販の買取価格の高い順）
          {filter.adjustedOnly ? '・調整済みは新しい順に 200 件まで' : ''}
        </span>
        {hasMore ? (
          <Link href={hrefFor({ ...filter, page: filter.page + 1 })} className="rounded-md border px-4 py-2 hover:bg-muted">
            次へ
          </Link>
        ) : (
          <span />
        )}
      </div>
    </div>
  )
}

function PriceRow({ product, canEdit, pricing }: { product: CatalogProduct; canEdit: boolean; pricing: StorePricing }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [value, setValue] = useState(String(product.price))
  const dirty = value !== String(product.price)
  const typed = validateBuyPriceOverride(value)
  // 入力中は、その価格で仕入れたときの売価の目安を出す
  const saleGuide = typed.ok ? storeSalePrice(typed.value, pricing) : product.sale_guide

  function save() {
    if (!typed.ok) return toast.error(typed.error)
    if (typed.value > product.online_price && !window.confirm(`店舗の買取 ${formatYen(typed.value)} は通販の買取 ${formatYen(product.online_price)} より高くなります。このまま保存しますか？`)) return
    startTransition(async () => {
      const res = await setStoreBuyPrice(product.id, value)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(`${product.name} の買取価格を ${formatYen(typed.value)} にしました`)
      router.refresh()
    })
  }

  function reset() {
    startTransition(async () => {
      const res = await resetStoreBuyPrice(product.id)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(`${product.name} を自動計算（${formatYen(product.auto_price)}）に戻しました`)
      router.refresh()
    })
  }

  const code = [product.model_number, product.set_number].filter(Boolean).join(' ')

  return (
    <tr className="border-b last:border-b-0 align-middle">
      <td className="px-3 py-2">
        <div className="font-medium leading-tight">{product.name}</div>
        <div className="text-xs text-muted-foreground">
          {code}
          {product.hidden_online ? <span className="ml-2 rounded bg-muted px-1.5 py-0.5">通販は受付停止中</span> : null}
        </div>
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
        {formatYen(product.online_price)}
        {product.online_price_no_shrink !== null ? <div className="text-xs text-muted-foreground">シュリンクなし {formatYen(product.online_price_no_shrink)}</div> : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {canEdit ? (
          <div className="flex items-center justify-end gap-1.5">
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value.normalize('NFKC').replace(/[^\d]/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && dirty) save()
              }}
              inputMode="numeric"
              aria-label={`${product.name} の店舗の買取価格`}
              className={`h-10 w-28 text-right text-base font-bold tabular-nums ${product.adjusted ? 'border-amber-400 bg-amber-50' : ''}`}
            />
            {dirty ? (
              <Button type="button" size="sm" className="h-10" onClick={save} disabled={pending}>
                保存
              </Button>
            ) : product.adjusted ? (
              <Button type="button" size="sm" variant="outline" className="h-10" onClick={reset} disabled={pending} title={`自動計算（${formatYen(product.auto_price)}）に戻す`}>
                <RotateCcw className="h-4 w-4" />
                戻す
              </Button>
            ) : null}
          </div>
        ) : (
          <span className="text-base font-bold tabular-nums">{formatYen(product.price)}</span>
        )}
        {product.adjusted ? <div className="mt-0.5 text-xs text-amber-700">調整済み（自動なら {formatYen(product.auto_price)}）</div> : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{saleGuide === null ? '—' : formatYen(saleGuide)}</td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{product.market_price ? formatYen(product.market_price) : '—'}</td>
    </tr>
  )
}
