'use client'

import { Fragment, useState, useTransition } from 'react'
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

import type { Release } from '@/lib/pos-release-order'

const sorts = {
  latest: '発売日が新しい順',
  oldest: '発売日が古い順',
  price: '通販の買取価格が高い順',
  name: '商品名順',
}

interface Filter {
  sort: keyof typeof sorts
  series: string
  q: string
  categoryId: string
  sub: string
  adjustedOnly: boolean
  page: number
}

function hrefFor(filter: Filter): string {
  const p = new URLSearchParams()
  if (filter.sort && filter.sort !== 'latest') p.set('sort', filter.sort)
  if (filter.series) p.set('series', filter.series)
  if (filter.q) p.set('q', filter.q)
  if (filter.categoryId) p.set('cat', filter.categoryId)
  if (filter.sub) p.set('sub', filter.sub)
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
  groups,
  groupError,
  sourceName,
  pricing,
  filter,
  pendingRequests,
  release,
}: {
  canEdit: boolean
  products: CatalogProduct[]
  hasMore: boolean
  loadError: string | null
  categories: { id: string; name: string }[]
  groups: { name: string; ids: string[] }[] | null
  groupError: string | null
  sourceName: string | null
  pricing: StorePricing
  filter: Filter
  /** 確認待ちの追加申請の件数 */
  pendingRequests: number
  release?: { seriesById: Record<string, Release | null>; total: number; unknown: boolean; options: Release[] }
}) {
  const router = useRouter()
  const [query, setQuery] = useState(filter.q)

  const categoriesById = new Map(categories.map(c => [c.id, c.name]))
  const typesById = new Map(groups?.flatMap(g => g.ids.map(id => [id, g.name] as const)))
  const [loading, navigate] = useTransition()

  const selectedSeries = release?.options.find(o => o.code === filter.series)
  function go(next: Partial<Filter>) {
    navigate(() => router.push(hrefFor({ ...filter, q: query.normalize('NFKC').trim(), page: 1, ...next }), { scroll: false }))
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold">価格表</h1>
        {!canEdit ? <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">閲覧のみ（価格の調整は管理者が行います）</span> : null}
        {groups && <Button asChild variant="outline" className="h-11">
          <Link prefetch={false} href={'/pos/prices/showcase?' + new URLSearchParams({ cat: filter.categoryId, sub: filter.sub })}>買取強化中の札を印刷</Link>
        </Button>}
        {groups && <Button asChild className="h-11">
          <Link href={'/pos/prices/post?' + new URLSearchParams({ cat: filter.categoryId, sub: filter.sub })}>X投稿を作成</Link>
        </Button>}
        <Link
          href="/pos/prices/requests"
          className="ml-auto rounded-full border px-4 py-1.5 text-sm hover:bg-muted"
        >
          店舗で追加した商品{pendingRequests > 0 ? `（申請中 ${pendingRequests} 件）` : ''}
        </Link>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">価格の計算方法・参照元</summary>
        <p className="mt-1">
        {sourceName ? `${sourceName} の価格表をそのまま読んでいます（通販で価格が変わるとすぐ反映されます）。` : 'この店舗の商品を表示しています（通販の価格表が未設定です）。'}
        {describePricing(pricing)}。率と端数は設定タブで変えられます。
        </p>
      </details>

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
        {!groups && <select
          value={filter.categoryId}
          onChange={(e) => go({ categoryId: e.target.value, sub: '', series: '' })}
          className="h-11 rounded-md border bg-background px-2 text-sm"
          aria-label="カテゴリ"
        >
          <option value="">すべてのカテゴリ</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>}
        <Button type="submit" className="h-11">
          検索
        </Button>
        <Button type="button" variant={filter.adjustedOnly ? 'default' : 'outline'} className="h-11" onClick={() => go({ adjustedOnly: !filter.adjustedOnly })}>
          調整済みだけ
        </Button>
        {groups && (query || filter.series || filter.q || filter.categoryId || filter.sub || filter.adjustedOnly) && (
          <Button type="button" variant="ghost" className="h-11" onClick={() => {
            setQuery('')
            go({ q: '', categoryId: '', sub: '', series: '', adjustedOnly: false })
          }}>絞り込み解除</Button>
        )}
      </form>
      {groups && <div className="space-y-3 rounded-xl border bg-card p-3" aria-busy={loading}>
        <FilterButtons label="ゲーム" value={filter.categoryId} options={categories}
          onSelect={categoryId => go({ categoryId, sub: '', series: '' })} disabled={loading} />
        <div className="border-t" />
        <FilterButtons label="商品種別" value={filter.sub} disabled={loading}
          options={[...groups.map(({ name }) => ({ id: name, name })), { id: 'unassigned', name: '未分類' }]}
          onSelect={sub => go({ sub })} />
      </div>}
      {(groups || groupError) && <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2 font-medium">並び順
          <select className="h-11 rounded-lg border bg-card px-2" value={filter.sort} disabled={loading}
            onChange={e => go({ sort: e.target.value as Filter['sort'],
              series: ['latest', 'oldest'].includes(e.target.value) ? filter.series : '' })}>
            {Object.entries(sorts).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {release && <>
          <select className="h-11 min-w-0 max-w-full flex-1 rounded-lg border bg-card px-2 sm:max-w-sm"
            aria-label="シリーズ" value={filter.series} disabled={loading}
            onChange={e => go({ series: e.target.value })}>
            <option value="">全シリーズ</option>
            {filter.series && !selectedSeries && filter.series !== 'unknown' && <option value={filter.series}>選択中のシリーズ（該当なし）</option>}
            {release.options.map(r => <option key={r.code} value={r.code}>
              {r.date.replaceAll('-', '/')}　{r.name}（{r.code}）
            </option>)}
            {(release.unknown || filter.series === 'unknown') && <option value="unknown">発売日未確認</option>}
          </select>
          <span className="ml-auto text-muted-foreground tabular-nums">{release.total.toLocaleString('ja-JP')}件</span>
        </>}
      </div>}
      {loading && <p className="text-sm text-muted-foreground" role="status">価格表を更新中…</p>}
      {groupError && <p className="text-sm text-destructive" role="alert">{groupError} <Link href="/pos/prices" className="underline">価格表に戻る</Link></p>}

      {loadError ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{loadError}</p> : null}

      {products.length === 0 && !loadError && !groupError ? (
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
              {products.map((p, i) => {
                const series = release?.seriesById[p.id]
                const section = release && (!i || series?.code !== release.seriesById[products[i-1].id]?.code)
                return <Fragment key={p.id}>
                  {section && <tr className="border-y bg-muted/70">
                    <th colSpan={5} className="px-3 py-2.5 text-left">
                      {series ? <div className="flex items-center gap-3">
                        <time dateTime={series.date} className="text-xs font-medium tabular-nums text-muted-foreground">
                          {series.date.replaceAll('-', '/')} 発売
                        </time>
                        <span>{series.name}</span>
                        <span className="text-xs font-normal text-muted-foreground">{series.code}</span>
                      </div> : '発売日未確認'}
                    </th>
                  </tr>}
                  <PriceRow key={[p.id,p.price,p.adjusted].join(':')} product={p} canEdit={canEdit} pricing={pricing}
                    category={groups ? categoriesById.get(p.category_id ?? '') : undefined}
                    productType={groups ? (p.subcategory_id ? typesById.get(p.subcategory_id) ?? '種別不明' : '未分類') : undefined} />
                </Fragment>
              })}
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
          {filter.page} ページ目（{sorts[filter.sort]}）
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

function FilterButtons({ label, value, options, onSelect, disabled }: {
  label: string
  value: string
  options: { id: string; name: string }[]
  onSelect: (id: string) => void
  disabled: boolean
}) {
  return <div className="flex flex-col gap-2 sm:flex-row sm:items-start" role="group" aria-label={label}>
    <span className="shrink-0 text-sm font-semibold sm:w-16 sm:pt-2.5">{label}</span>
    <div className="flex flex-wrap gap-1.5">
      {[{ id: '', name: 'すべて' }, ...options].map(option => (
        <Button key={option.id} type="button" className="h-10 px-3" aria-pressed={value === option.id}
          variant={value === option.id ? 'default' : 'outline'} disabled={disabled}
          onClick={() => { if (value !== option.id) onSelect(option.id) }}>{option.name}</Button>
      ))}
    </div>
  </div>
}

function PriceRow({ product, canEdit, pricing, category, productType }: {
  product: CatalogProduct; canEdit: boolean; pricing: StorePricing; category?: string; productType?: string
}) {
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
        {productType && <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {category}<span className="rounded bg-primary/10 px-1.5 py-0.5 font-semibold text-primary">{productType}</span>
        </div>}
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
