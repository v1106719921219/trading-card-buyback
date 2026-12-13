'use client'

import { BULK_SINGLE_IDS, isBulkSingle } from '@/lib/single-product-groups'
import { SINGLE_CARD_RARITIES, UNKNOWN_RARITY, singleCardRarity } from '@/lib/single-card-rarity'
import { CardImage } from '@/components/admin/card-image'
import { promoImageFrame } from '@/lib/promo-image-framing'

import { useEffect, useState, useCallback } from 'react'
import { PortraitPriceSheets } from '@/components/admin/portrait-price-sheets'
import { ImagePostText } from '@/components/admin/image-post-text'
import { imagePublicationSelection } from '@/lib/image-publication'
import { ImagePublicationControl } from '@/components/admin/image-publication-control'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { RefreshCw, Save, ImageIcon } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import type { Product, Category, Subcategory } from '@/types/database'

const SETTING_KEY = 'sns_single_promo_default_products'
const CATEGORY_ID = 'db02ec12-d529-453c-a749-53da99e05533'
const SINGLE_SUBCATEGORY_ID = '19b8ce8e-1380-42ea-ba7a-0e2a0ad8a0b9'
const PROMO_SUBCATEGORY_ID = '14d18906-99e2-4efe-81bd-f7e6d0f1972c'
const RARITY_PAGE_SIZE = 24
const PROMO_PAGE_SIZE = 10

type ProductWithRelations = Product & {
  category: Category | null
  subcategory: Subcategory | null
}

type ImagePage = {
  key: string
  label: string
  singles: ProductWithRelations[]
  promos: ProductWithRelations[]
}

function rarityImagePages(singles: ProductWithRelations[], promos: ProductWithRelations[]): ImagePage[] {
  const groups = new Map<string, ProductWithRelations[]>()
  for (const product of singles) {
    const rarity = singleCardRarity(product.name)
    const name = product.name.normalize('NFKC')
    const combined = isBulkSingle(product) ? name.match(/^[A-Z]+(?:\s*\/\s*[A-Z]+)+(?=\s|$)/)?.[0] : undefined
    const grade = name.match(/\bPSA\s*(\d+)\b/i)?.[1]
    const base = combined ?? (rarity === UNKNOWN_RARITY ? (isBulkSingle(product) ? 'その他の最低保証' : 'レアリティ未設定') : rarity)
    const label = grade ? `${base} PSA${grade}` : base
    const products = groups.get(label) ?? []
    products.push(product)
    groups.set(label, products)
  }
  const labels = [...SINGLE_CARD_RARITIES, ...Array.from(groups.keys()).filter(label => !SINGLE_CARD_RARITIES.some(rarity => rarity === label))]
  const pages: ImagePage[] = []
  for (const label of [...labels, 'プロモカード']) {
    const products = label === 'プロモカード' ? promos : groups.get(label) ?? []
    const count = Math.ceil(products.length / RARITY_PAGE_SIZE)
    for (let index = 0; index < count; index++) {
      const items = products.slice(index * RARITY_PAGE_SIZE, (index + 1) * RARITY_PAGE_SIZE)
      pages.push({
        key: `${label}-${index}`,
        label: count > 1 ? `${label}（${index + 1}/${count}）` : label,
        singles: label === 'プロモカード' ? [] : items,
        promos: label === 'プロモカード' ? items : [],
      })
    }
  }
  return pages
}

export default function SinglePromoImagePage() {
  const [group, setGroup] = useState('promo')
  useEffect(() => {
    const requestedGroup = new URLSearchParams(window.location.search).get('group')
    if (requestedGroup === 'bulk' || requestedGroup === 'promo') setGroup(requestedGroup)
  }, [])
  const promoOnly = group === 'promo'
  const [allSingles, setSingles] = useState<ProductWithRelations[]>([])
  const [allPromos, setPromos] = useState<ProductWithRelations[]>([])
  const [manualSingleIds, setSelectedSingleIds] = useState<Set<string>>(new Set())
  const [manualPromoIds, setSelectedPromoIds] = useState<Set<string>>(new Set())
  const [highPriceIds, setHighPriceIds] = useState<Set<string>>(new Set())
  const [publishedOnly, setPublishedOnly] = useState(true)
  const { products: singles, selectedIds: selectedSingleIds } = imagePublicationSelection(allSingles, manualSingleIds, publishedOnly)
  const { products: promos, selectedIds: selectedPromoIds } = imagePublicationSelection(allPromos, manualPromoIds, publishedOnly)
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [byRarity, setByRarity] = useState(false)
  const [splitPromos, setSplitPromos] = useState(false)
  const [imagePageKey, setImagePageKey] = useState('')
  const [previewZoomed, setPreviewZoomed] = useState(false)
  const supabase = createClient()

  useEffect(() => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@700;800;900&display=block'
    document.head.appendChild(link)
    return () => { document.head.removeChild(link) }
  }, [])

  const fetchData = useCallback(async () => {
    setLoading(true)
    const [singlesResult, promosResult, settingResult] = await Promise.all([
      supabase
        .from('products')
        .select('*, category:categories(*), subcategory:subcategories(*)')
        .eq('is_active', true)
        .eq('category_id', CATEGORY_ID)
        .or(`subcategory_id.eq.${SINGLE_SUBCATEGORY_ID},id.in.(${BULK_SINGLE_IDS.join(',')})`)
        .order('sort_order'),
      supabase
        .from('products')
        .select('*, category:categories(*), subcategory:subcategories(*)')
        .eq('is_active', true)
        .eq('category_id', CATEGORY_ID)
        .eq('subcategory_id', PROMO_SUBCATEGORY_ID)
        .order('sort_order'),
      supabase.from('app_settings').select('value').eq('key', SETTING_KEY).maybeSingle(),
    ])

    if (singlesResult.error || promosResult.error) {
      toast.error('商品の取得に失敗しました')
      setLoading(false)
      return
    }

    const s = (singlesResult.data || []) as ProductWithRelations[]
    const p = (promosResult.data || []) as ProductWithRelations[]
    setSingles(s)
    setPromos(p)

    if (settingResult.data?.value) {
      try {
        const saved: { singles: string[]; promos: string[] } = JSON.parse(settingResult.data.value)
        setSelectedSingleIds(new Set(saved.singles.filter((id) => s.some((x) => x.id === id))))
        setSelectedPromoIds(new Set(saved.promos.filter((id) => p.some((x) => x.id === id))))
      } catch {
        setSelectedSingleIds(new Set(s.map((x) => x.id)))
        setSelectedPromoIds(new Set(p.map((x) => x.id)))
      }
    } else {
      setSelectedSingleIds(new Set(s.map((x) => x.id)))
      setSelectedPromoIds(new Set(p.map((x) => x.id)))
    }

    setLoading(false)
  }, [supabase])

  useEffect(() => { fetchData() }, [fetchData])

  function toggleSingle(id: string) {
    if (publishedOnly) return
    setSelectedSingleIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function toggleHighPrice(id: string) {
    setHighPriceIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function togglePromo(id: string) {
    if (publishedOnly) return
    setSelectedPromoIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  async function saveDefaults() {
    setSaving(true)
    const value = JSON.stringify({ singles: Array.from(selectedSingleIds), promos: Array.from(selectedPromoIds) })
    const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
    // Check if row exists
    const { data: existing } = await supabase.from('app_settings').select('key').eq('key', SETTING_KEY).maybeSingle()
    let error
    if (existing) {
      ({ error } = await supabase.from('app_settings').update({ value }).eq('key', SETTING_KEY))
    } else {
      ({ error } = await supabase.from('app_settings').insert({ key: SETTING_KEY, value, description: 'シングル・プロモ画像のデフォルト掲載商品', tenant_id: tenantId }))
    }
    setSaving(false)
    if (error) toast.error('保存に失敗しました')
    else toast.success('デフォルト選択を保存しました')
  }

  const groupSingles = promoOnly ? [] : singles.filter(p => group === 'all' || (group === 'bulk' || group === 'promo-bulk' ? isBulkSingle(p) : !isBulkSingle(p)))
  const selectedSingles = groupSingles.filter((p) => p.price > 0 && selectedSingleIds.has(p.id))
  const selectedPromos = group === 'bulk' ? [] : promos
    .filter((p) => p.price > 0 && selectedPromoIds.has(p.id))
    .sort((a, b) => b.price - a.price)
  const totalSelected = selectedSingles.length + selectedPromos.length
  const promoPageCount = Math.ceil(selectedPromos.length / PROMO_PAGE_SIZE)
  const pages: ImagePage[] = promoOnly
    ? Array.from({ length: splitPromos ? promoPageCount : 0 }, (_, index) => ({
        key: `promo-only-${index}`,
        label: `プロモカード（${index + 1}/${promoPageCount}）`,
        singles: [],
        promos: selectedPromos.slice(index * PROMO_PAGE_SIZE, (index + 1) * PROMO_PAGE_SIZE),
      }))
    : byRarity ? rarityImagePages(selectedSingles, selectedPromos) : []
  const imagePage = pages.find(page => page.key === imagePageKey) ?? pages[0]
  const previewSingles = imagePage?.singles ?? selectedSingles
  const previewPromos = imagePage?.promos ?? selectedPromos
  return (
    <div>
      <AdminHeader
        title="シングル・プロモ・最低保証 画像・投稿文生成"
        description="選んだシングル・プロモ・最低保証をまとめて買取画像にします（縦型）"
      />

      <ImagePublicationControl linked={publishedOnly} onChange={setPublishedOnly} count={totalSelected} loading={loading} refresh={() => void fetchData()} />

      <div className="mt-6 grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2 rounded-lg border bg-card px-4 py-3">
            <p className="text-xs text-muted-foreground">
              チェックを変更したら「デフォルトとして保存」で次回以降も同じ選択が維持されます
            </p>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">計 {totalSelected} 件選択中</span>
              <Button variant="outline" size="sm" onClick={saveDefaults} disabled={saving} className="gap-1">
                <Save className="h-3.5 w-3.5" />
                デフォルトとして保存
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {([['promo', 'プロモのみ'], ['promo-bulk', 'プロモ＋最低保証'], ['all', 'すべて'], ['bulk', 'まとめ買取・最低保証'], ['individual', '個別カード・プロモ']] as const).map(([value, label]) => <Button key={value} variant={group === value ? 'default' : 'outline'} disabled={downloading} onClick={() => { setGroup(value); setImagePageKey('') }}>{label}</Button>)}
            <Button variant="outline" asChild><a href="/admin/products">商品管理で価格・画像を編集</a></Button>
          </div>
          <p className="text-sm text-muted-foreground">商品管理の価格・画像を使用します。変更後は更新ボタンで読み直してください。0円の商品は画像・投稿文に掲載されません。</p>
          {/* シングルカード選択 */}
          {!promoOnly && <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">{group === 'bulk' || group === 'promo-bulk' ? 'まとめ買取・最低保証' : 'シングルカード'}</CardTitle>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">{selectedSingles.length} 件</span>
                  <Button variant="ghost" size="icon" onClick={fetchData}><RefreshCw className="h-4 w-4" /></Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? <p className="text-sm text-muted-foreground">読み込み中...</p> : (
                <div className="space-y-1.5 max-h-[30vh] overflow-y-auto pr-1">
                  {groupSingles.map((product) => (
                    <div key={product.id} className="flex items-center gap-3 rounded-md border px-3 py-2 hover:bg-muted transition-colors">
                      <Checkbox disabled={publishedOnly || product.price <= 0} checked={product.price > 0 && selectedSingleIds.has(product.id)} onCheckedChange={() => toggleSingle(product.id)} />
                      {product.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.image_url} alt="" className="w-8 h-8 object-cover rounded shrink-0" />
                      ) : (
                        <div className="w-8 h-8 rounded border bg-muted flex items-center justify-center shrink-0"><ImageIcon className="h-4 w-4 text-muted-foreground/40" /></div>
                      )}
                      <span className="flex-1 text-sm truncate">{product.name}</span>
                      <Badge variant="secondary" className="shrink-0 tabular-nums text-xs">{product.price.toLocaleString('ja-JP')}円</Badge>
                      <button
                        type="button"
                        onClick={() => toggleHighPrice(product.id)}
                        className={`shrink-0 text-xs px-2 py-0.5 rounded-full border font-bold ${highPriceIds.has(product.id) ? 'bg-red-500 text-white border-red-500' : 'bg-white text-gray-400 border-gray-300'}`}
                      >高額</button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>}

          {/* プロモカード選択 */}
          {group !== 'bulk' && <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">プロモカード</CardTitle>
                <span className="text-sm text-muted-foreground">{selectedPromos.length} 件</span>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? <p className="text-sm text-muted-foreground">読み込み中...</p> : (
                <div className="space-y-1.5 max-h-[30vh] overflow-y-auto pr-1">
                  {promos.map((product) => (
                    <div key={product.id} className="flex items-center gap-3 rounded-md border px-3 py-2 hover:bg-muted transition-colors">
                      <Checkbox disabled={publishedOnly || product.price <= 0} checked={product.price > 0 && selectedPromoIds.has(product.id)} onCheckedChange={() => togglePromo(product.id)} />
                      {product.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.image_url} alt="" className="w-8 h-8 object-cover rounded shrink-0" />
                      ) : (
                        <div className="w-8 h-8 rounded border bg-muted flex items-center justify-center shrink-0"><ImageIcon className="h-4 w-4 text-muted-foreground/40" /></div>
                      )}
                      <span className="flex-1 text-sm truncate">{product.name}</span>
                      <Badge variant="secondary" className="shrink-0 tabular-nums text-xs">{product.price.toLocaleString('ja-JP')}円</Badge>
                      <button
                        type="button"
                        onClick={() => toggleHighPrice(product.id)}
                        className={`shrink-0 text-xs px-2 py-0.5 rounded-full border font-bold ${highPriceIds.has(product.id) ? 'bg-red-500 text-white border-red-500' : 'bg-white text-gray-400 border-gray-300'}`}
                      >高額</button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>}

        </div>

        {/* プレビュー */}
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            {promoOnly && (
              <Button variant="outline" aria-pressed={previewZoomed} onClick={() => setPreviewZoomed(zoomed => !zoomed)}>
                {previewZoomed ? '全体を表示' : '拡大して確認'}
              </Button>
            )}
            {promoOnly && <label className="grid gap-1 text-sm">
              画像の分け方
              <select className="rounded-md border bg-background px-3 py-2" value={splitPromos ? 'split' : 'combined'} onChange={e => { setSplitPromos(e.target.value === 'split'); setImagePageKey('') }} disabled={downloading}>
                <option value="combined">1枚にまとめる</option>
                <option value="split">10商品ずつ分ける</option>
              </select>
            </label>}
            {!promoOnly && <label className="grid gap-1 text-sm">
              画像の分け方
              <select className="rounded-md border bg-background px-3 py-2" value={byRarity ? 'rarity' : 'combined'} onChange={e => setByRarity(e.target.value === 'rarity')} disabled={downloading}>
                <option value="combined">1枚にまとめる</option>
                <option value="rarity">レアリティ別</option>
              </select>
            </label>}
            {(promoOnly ? splitPromos : byRarity) && (
              <label className="grid gap-1 text-sm">
                表示する画像
                <select className="rounded-md border bg-background px-3 py-2" value={imagePage?.key ?? ''} onChange={e => setImagePageKey(e.target.value)} disabled={downloading || pages.length === 0}>
                  {pages.length === 0 && <option value="">対象商品なし</option>}
                  {pages.map(page => <option key={page.key} value={page.key}>{page.label}（{page.singles.length + page.promos.length}件）</option>)}
                </select>
              </label>
            )}
          </div>
          <PortraitPriceSheets pages={totalSelected ? [{ products: [...previewSingles, ...previewPromos], label: imagePage?.label }] : []}
            title={promoOnly ? 'ポケモン プロモ買取' : group === 'bulk' ? 'ポケモン 最低保証買取' : 'ポケモン シングル・プロモ買取'}
            brand="POKÉMON CARD GAME" zoomed={promoOnly && previewZoomed} onDownloadingChange={setDownloading}
            renderImage={p => p.image_url && <CardImage src={p.image_url} alt={p.name} frame={promoImageFrame(p)} loading="eager" />}
            detail={p => highPriceIds.has(p.id) ? '高額買取' : undefined}
            footer="美品の価格です。キズ・白かけ等がある場合は減額となります。" />
          <ImagePostText key={promoOnly ? 'promo' : 'standard'} products={[...previewSingles, ...previewPromos]} heading={promoOnly ? '🃏ポケモンカード プロモ買取強化中🃏' : group === 'promo-bulk' ? '🃏ポケモンカード プロモ・最低保証 買取強化中🃏' : '🃏ポケモンカード シングル＆プロモ 高価買取中🃏'} />
        </div>
      </div>
    </div>
  )
}
