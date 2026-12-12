'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import React from 'react'
import { PromoProductImage } from '@/components/admin/card-image'
import { ImagePostText } from '@/components/admin/image-post-text'
import { imagePublicationSelection } from '@/lib/image-publication'
import { ImagePublicationControl } from '@/components/admin/image-publication-control'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Download, RefreshCw, Save, ImageIcon } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import type { Product, Category, Subcategory } from '@/types/database'

const SETTING_KEY = 'sns_onepiece_box_default_products'
const BOX_SUBCATEGORY_ID = '09daefe5-d36f-4ccd-931b-e42f3191ff4a'
const PROMO_SUBCATEGORY_ID = '8f5717b7-0a69-4ca4-b012-85608793695f'
const PROMO_SETTING_KEY = 'sns_onepiece_promo_default_products'
const COLS = 8
const PROMO_WIDTH = 1440
const PROMO_HEIGHT = 2510

function todayPromoOrderKey() {
  return 'sns_onepiece_promo_lead_' + new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

type OrderSetting = { key: string; value: string | null }
type Trend = 'up' | 'down' | 'flat'

type ProductWithRelations = Product & {
  tenant_id: string
  category: Category | null
  subcategory: Subcategory | null
}

type ProductWithTrend = ProductWithRelations & {
  trend: Trend
}

export function OnePieceImagePage({ promoOnly = false }: { promoOnly?: boolean }) {
  const settingKey = promoOnly ? PROMO_SETTING_KEY : SETTING_KEY
  const heading = promoOnly ? "ワンピースカード プロモ買取" : "🏴‍☠️ワンピースカード BOX 高価買取中🏴‍☠️"
  const [allProducts, setProducts] = useState<ProductWithTrend[]>([])
  const [manualSelectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const manualEdits = useRef(false)
  const loadVersion = useRef(0)
  const [publishedOnly, setPublishedOnly] = useState(true)
  const [orderSetting, setOrderSetting] = useState<OrderSetting | null>(null)
  const [draftOrder, setDraftOrder] = useState<{ base: OrderSetting; ids: string[] } | null>(null)
  const [savingOrder, setSavingOrder] = useState(false)
  const draft = draftOrder && draftOrder.base.key === orderSetting?.key ? draftOrder : null
  const order = new Map(draft?.ids.map((id, index) => [id, index]))
  const orderedProducts = draft ? [...allProducts].sort((a, b) =>
    (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size)) : allProducts
  const { products, selectedIds } = imagePublicationSelection(orderedProducts, manualSelectedIds, publishedOnly)
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const [saving, setSaving] = useState(false)
  const previewRef1 = useRef<HTMLDivElement>(null)
  const previewRef2 = useRef<HTMLDivElement>(null)
  const [promoScale, setPromoScale] = useState(0.35)
  const promoColumn = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!promoOnly || !promoColumn.current) return
    const observer = new ResizeObserver(([entry]) => setPromoScale(Math.min(1, entry.contentRect.width / PROMO_WIDTH)))
    observer.observe(promoColumn.current)
    return () => observer.disconnect()
  }, [promoOnly])
  const promoRefs = useRef(new Map<number, HTMLDivElement>())
  const supabase = createClient()

  // Noto Sans JPをページに動的に読み込む
  useEffect(() => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@700;800;900&display=block'
    document.head.appendChild(link)
    return () => { document.head.removeChild(link) }
  }, [])

  const fetchData = useCallback(async () => {
    const version = ++loadVersion.current
    setLoading(true)
    const leadKey = todayPromoOrderKey()
    const [productsResult, cartonResult, settingResult, historyResult] = await Promise.all([
      supabase
        .from('products')
        .select('*, category:categories(*), subcategory:subcategories(*)')
        .in('is_active', promoOnly ? [true, false] : [true])
        .eq('category_id', '3fbd50ad-f5b6-4541-b08b-f87d107dae9c')
        .in('subcategory_id', promoOnly ? [PROMO_SUBCATEGORY_ID] : [BOX_SUBCATEGORY_ID, PROMO_SUBCATEGORY_ID])
        .order('sort_order'),
      supabase
        .from('products')
        .select('name, price')
        .eq('is_active', true)
        .eq('category_id', '3fbd50ad-f5b6-4541-b08b-f87d107dae9c')
        .eq('subcategory_id', '424d3a2b-daad-4246-8263-a1cbaa4a0d8c'),
      supabase.from('app_settings').select('key, value').in('key', promoOnly ? [settingKey, leadKey] : [settingKey]),
      supabase
        .from('product_price_history')
        .select('product_id, old_price, new_price, changed_at')
        .order('changed_at', { ascending: false }),
    ])

    if (version !== loadVersion.current) return
    if (productsResult.error) {
      toast.error('商品の取得に失敗しました')
      setLoading(false)
      return
    }

    const prevPriceMap = new Map<string, number>()
    if (historyResult.data) {
      for (const h of historyResult.data) {
        if (!prevPriceMap.has(h.product_id)) {
          prevPriceMap.set(h.product_id, h.old_price)
        }
      }
    }

    // Build carton price map: strip "カートン"/"ボックス" to match
    const cartonPriceMap = new Map<string, number>()
    if (cartonResult.data) {
      for (const c of cartonResult.data) {
        const baseName = c.name.replace(/\s*(カートン|ボックス)\s*$/i, '').trim()
        if (c.price > 0) cartonPriceMap.set(baseName, c.price)
      }
    }

    const fetched = ((productsResult.data || []) as ProductWithRelations[])
      .filter((p) => !promoOnly || p.price > 0)
    // BOX → プロモの順に並べる（各グループ内はsort_order順を維持）
    const ordered = [
      ...fetched.filter((p) => p.subcategory_id === BOX_SUBCATEGORY_ID),
      ...fetched.filter((p) => p.subcategory_id === PROMO_SUBCATEGORY_ID),
    ]
    if (promoOnly) {
      const lead: string | undefined = settingResult.data?.find(row => row.key === leadKey)?.value
      setOrderSetting(settingResult.error ? null : { key: leadKey, value: lead ?? null })
      const priority = new Map((lead ?? '').split(',').map((id, index) => [id.trim(), index]))
      ordered.sort((a, b) => (priority.get(a.id) ?? priority.size) - (priority.get(b.id) ?? priority.size) || b.price - a.price)
    }

    const prods = ordered.map((p): ProductWithTrend => {
      const prevPrice = prevPriceMap.get(p.id)
      let trend: Trend = 'flat'
      if (prevPrice != null) {
        if (p.price > prevPrice) trend = 'up'
        else if (p.price < prevPrice) trend = 'down'
      }
      // カートン価格の併記はBOXのみ（プロモには適用しない）
      const baseName = p.name.replace(/\s*(カートン|ボックス)\s*$/i, '').trim()
      const cartonPrice = p.subcategory_id === BOX_SUBCATEGORY_ID ? (cartonPriceMap.get(baseName) ?? null) : null
      return { ...p, price_no_shrink: cartonPrice, trend }
    })

    setProducts(prods)

    const savedSelection = settingResult.data?.find(row => row.key === settingKey)?.value
    if (promoOnly && manualEdits.current) {
      const eligible = new Set(prods.map(p => p.id))
      setSelectedIds(previous => new Set([...previous].filter(id => eligible.has(id))))
    } else if (savedSelection) {
      try {
        const savedIds: string[] = JSON.parse(savedSelection)
        setSelectedIds(new Set(savedIds.filter((id) => prods.some((p) => p.id === id))))
      } catch {
        setSelectedIds(new Set(prods.map((p) => p.id)))
      }
    } else {
      setSelectedIds(new Set(prods.map((p) => p.id)))
    }

    setLoading(false)
  }, [supabase, promoOnly, settingKey])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  useEffect(() => {
    if (!promoOnly || !publishedOnly || downloading || savingOrder) return
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchData()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [promoOnly, publishedOnly, downloading, savingOrder, fetchData])

  function toggleProduct(id: string) {
    if (publishedOnly) return
    manualEdits.current = true
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function saveDefaults() {
    setSaving(true)
    const value = JSON.stringify(Array.from(selectedIds))
    const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
    const { data: existing } = await supabase.from('app_settings').select('key').eq('key', settingKey).maybeSingle()
    let error
    if (existing) {
      ({ error } = await supabase.from('app_settings').update({ value }).eq('key', settingKey))
    } else {
      ({ error } = await supabase.from('app_settings').insert({ key: settingKey, value, description: 'SNS投稿文のデフォルト掲載商品IDリスト', tenant_id: tenantId }))
    }
    setSaving(false)
    if (error) toast.error('保存に失敗しました')
    else toast.success('デフォルト選択を保存しました')
  }

  async function renderPng(node: HTMLDivElement | null | undefined, fontEmbedCSS?: string) {
    if (!node) throw new Error("プレビューがありません")
    if (promoOnly) await Promise.all(Array.from(node.querySelectorAll("img"), (img) => img.decode()))
    const { toPng } = await import('html-to-image')
    const options = { includeQueryParams: true, quality: 1, pixelRatio: promoOnly ? 1 : 2, fontEmbedCSS }
    if (!promoOnly) await toPng(node, options)
    return toPng(node, options)
  }

  function saveImage(dataUrl: string, filename: string) {
    const a = document.createElement('a')
    a.href = dataUrl
    a.download = filename
    a.click()
  }

  async function downloadImage(node: HTMLDivElement | null | undefined, filename: string) {
    saveImage(await renderPng(node), filename)
  }

  async function handleDownload() {
    setDownloading(true)
    try {
      await document.fonts.load('700 16px "Noto Sans JP"')
      await document.fonts.load('800 16px "Noto Sans JP"')
      await document.fonts.load('900 16px "Noto Sans JP"')
      await document.fonts.ready

      const dateStr = new Date().toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' }).replace(/\//g, '')
      if (promoOnly && promoPages.length > 1) {
        const firstPage = promoRefs.current.get(0)
        if (!firstPage) throw new Error('プレビューがありません')
        const [{ default: JSZip }, { getFontEmbedCSS }] = await Promise.all([import('jszip'), import('html-to-image')])
        const fontEmbedCSS = await getFontEmbedCSS(firstPage)
        const zip = new JSZip()
        for (const [index] of promoPages.entries()) {
          const png = await renderPng(promoRefs.current.get(index), fontEmbedCSS)
          zip.file(`ワンピースプロモ買取価格表_${dateStr}_${index + 1}.png`, png.split(',')[1], { base64: true })
        }
        const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }))
        saveImage(url, `ワンピースプロモ買取価格表_${dateStr}.zip`)
        window.setTimeout(() => URL.revokeObjectURL(url), 60000)
        toast.success(`${promoPages.length}枚をZIPにまとめました`)
      } else if (promoOnly) {
        await downloadImage(promoRefs.current.get(0), `ワンピースプロモ買取価格表_${dateStr}.png`)
        toast.success('画像をダウンロードしました')
      } else if (totalPages >= 2) {
        await downloadImage(previewRef1.current, `ワンピース買取価格表_1_${dateStr}.png`)
        await downloadImage(previewRef2.current, `ワンピース買取価格表_2_${dateStr}.png`)
        toast.success(`${totalPages}枚の画像をダウンロードしました`)
      } else {
        await downloadImage(previewRef1.current, `ワンピース買取価格表_${dateStr}.png`)
        toast.success('画像をダウンロードしました')
      }
    } catch (e) {
      console.error(e)
      toast.error('画像の生成に失敗しました')
    } finally {
      setDownloading(false)
    }
  }

  const selectedProducts = products.filter((p) => selectedIds.has(p.id))
  const positions = new Map(selectedProducts.map((p, i) => [p.id, i + 1]))

  function moveProduct(id: string, position: number) {
    if (!orderSetting) return
    const ids = selectedProducts.map(p => p.id)
    const from = ids.indexOf(id)
    if (from < 0 || position === from + 1 || position < 1 || position > ids.length) return
    ids.splice(from, 1)
    ids.splice(position - 1, 0, id)
    let next = 0
    // Preserve the slots of products excluded by the current selection.
    setDraftOrder({ base: draft?.base ?? orderSetting, ids: orderedProducts.map(p => selectedIds.has(p.id) ? ids[next++] : p.id) })
  }

  async function saveOrder() {
    if (!draft || savingOrder || !allProducts.length) return
    if (draft.base.key !== todayPromoOrderKey()) {
      await fetchData()
      toast.error('日付が変わりました。本日分の掲載順を選び直してください')
      return
    }
    setSavingOrder(true)
    try {
      const tenantId = allProducts[0].tenant_id
      const { key, value: previous } = draft.base
      const value = draft.ids.join(',')
      const result = previous === null
        ? await supabase.from('app_settings').insert({ tenant_id: tenantId, key, value, description: '当日のワンピースプロモ掲載順' }).select('key')
        : await supabase.from('app_settings').update({ value }).eq('tenant_id', tenantId).eq('key', key).eq('value', previous).select('key')
      if (result.error || !result.data?.length) {
        toast.error('掲載順を保存できませんでした。「元に戻す」で最新の順番を読み込めます')
        return
      }
      setProducts(orderedProducts)
      setOrderSetting({ key, value })
      setDraftOrder(null)
      toast.success('本日の掲載順を保存しました')
    } finally {
      setSavingOrder(false)
    }
  }

  const noImageCount = selectedProducts.filter((p) => !p.image_url).length

  // 1枚目: BOX、2枚目: プロモ（BOXが32件を超えた分は2枚目の先頭へ）
  const perPage = 32
  const boxProducts = selectedProducts.filter((p) => p.subcategory_id === BOX_SUBCATEGORY_ID)
  const promoProducts = selectedProducts.filter((p) => p.subcategory_id === PROMO_SUBCATEGORY_ID)
  const page1Products = boxProducts.slice(0, perPage)
  const page2Products = [...boxProducts.slice(perPage), ...promoProducts].slice(0, perPage)
  const promoSinglePageLimit = 24
  const promoPageSize = promoProducts.length <= promoSinglePageLimit
    ? promoSinglePageLimit
    : Math.min(promoSinglePageLimit, Math.ceil(promoProducts.length / 3))
  const promoPages = Array.from({ length: Math.ceil(promoProducts.length / promoPageSize) }, (_, index) =>
    promoProducts.slice(index * promoPageSize, (index + 1) * promoPageSize))
  const totalPages = promoOnly ? promoPages.length : page2Products.length > 0 ? 2 : 1

  return (
    <div>
      <AdminHeader
        title={promoOnly ? "ワンピースプロモ価格画像・投稿文生成" : "ワンピースBOX価格画像・投稿文生成"}
        description={promoOnly ? "X投稿用の縦長買取価格画像を自動生成します（1440×2510）" : "X投稿用の買取価格画像を自動生成します（1920×1080）"}
      />

      <ImagePublicationControl linked={publishedOnly} onChange={setPublishedOnly} count={products.length} loading={loading} refresh={() => void fetchData()} />

      <div className={`mt-6 grid grid-cols-1 gap-6 ${promoOnly ? "xl:grid-cols-[minmax(280px,1fr)_minmax(0,2fr)]" : "xl:grid-cols-2"}`}>
        {/* 左カラム: 商品選択 */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">掲載する商品</CardTitle>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    {selectedIds.size} 件選択中
                  </span>
                  <Button variant="outline" size="sm" onClick={saveDefaults} disabled={saving || (promoOnly && publishedOnly)} className="gap-1">
                    <Save className="h-3.5 w-3.5" />
                    デフォルト保存
                  </Button>
                  <Button variant="ghost" size="icon" onClick={fetchData} aria-label="商品を再読み込み">
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {promoOnly && (
                <div className="flex items-center gap-2">
                  <span className="mr-auto text-xs text-muted-foreground">掲載順（1番が1枚目の左上）</span>
                  {draft && <Button variant="ghost" size="sm" disabled={savingOrder} onClick={() => { setDraftOrder(null); void fetchData() }}>元に戻す</Button>}
                  <Button size="sm" onClick={saveOrder} disabled={!draft || savingOrder || loading || downloading}>本日の掲載順を保存</Button>
                </div>
              )}
              {noImageCount > 0 && (
                <p className="text-xs text-amber-600 mt-1">
                  ⚠ 画像未設定の商品が {noImageCount} 件あります
                </p>
              )}
            </CardHeader>
            <CardContent>
              {loading ? (
                <p className="text-sm text-muted-foreground">読み込み中...</p>
              ) : (
                <div className="space-y-1.5 max-h-[70vh] overflow-y-auto pr-1">
                  {products.map((product, index) => (
                    <React.Fragment key={product.id}>
                    {(index === 0 || products[index - 1].subcategory_id !== product.subcategory_id) && (
                      <p className="text-xs font-semibold text-muted-foreground pt-2 first:pt-0">
                        {product.subcategory?.name ?? 'その他'}
                      </p>
                    )}
                    <div className="flex items-center gap-2 rounded-md border px-3 py-2 hover:bg-muted">
                    {promoOnly && selectedIds.has(product.id) && (
                      <select
                        aria-label={product.name + 'の掲載順'}
                        className="h-8 shrink-0 rounded border bg-background px-1 text-sm tabular-nums"
                        value={positions.get(product.id)}
                        disabled={!orderSetting || savingOrder || downloading || selectedProducts.length < 2}
                        onChange={event => moveProduct(product.id, Number(event.target.value))}
                      >
                        {selectedProducts.map((p, i) => <option key={p.id} value={i + 1}>{i + 1}番</option>)}
                      </select>
                    )}
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <Checkbox
                        disabled={publishedOnly} checked={selectedIds.has(product.id)}
                        onCheckedChange={() => toggleProduct(product.id)}
                      />
                      {product.image_url && product.subcategory_id === PROMO_SUBCATEGORY_ID ? (
                        <div className="h-8 w-8 shrink-0"><PromoProductImage product={product} alt="" /></div>
                      ) : product.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.image_url} alt="" className="w-8 h-8 object-cover rounded shrink-0" />
                      ) : (
                        <div className="w-8 h-8 rounded border bg-muted flex items-center justify-center shrink-0">
                          <ImageIcon className="h-4 w-4 text-muted-foreground/40" />
                        </div>
                      )}
                      <span className="flex-1 text-sm truncate">{product.name}</span>
                      {product.trend !== 'flat' && (
                        <span className={`text-xs ${product.trend === 'up' ? 'text-green-600' : 'text-red-500'}`}>
                          {product.trend === 'up' ? '▲' : '▼'}
                        </span>
                      )}
                      {promoOnly && !product.is_active && <Badge variant="outline">受付停止中</Badge>}
                      <Badge variant="secondary" className="shrink-0 tabular-nums text-xs">
                        {product.price.toLocaleString('ja-JP')}円
                      </Badge>
                    </label>
                    </div>
                    </React.Fragment>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* 右カラム: プレビュー */}
        <div ref={promoColumn} className="min-w-0 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              プレビュー（{promoOnly ? "1440×2510" : "1920×1080 / X推奨 16:9"}）{totalPages > 1 && ` — ${totalPages}枚に分割`}
            </p>
            <Button onClick={handleDownload} disabled={downloading || loading || selectedIds.size === 0} className="gap-2">
              <Download className="h-4 w-4" />
              {downloading ? '生成中...' : promoOnly && totalPages > 1 ? `全${totalPages}枚をZIPで保存` : totalPages > 1 ? `${totalPages}枚ダウンロード` : 'PNG ダウンロード'}
            </Button>
          </div>

          {promoOnly ? (
            promoPages.length ? (
              <>
                {promoPages.map((page, index) => (
                  <div key={index} className="space-y-2">
                    {totalPages > 1 && <p className="text-xs text-muted-foreground">{index + 1} / {totalPages}枚目（{page.length}商品）</p>}
                    <div className="relative w-full overflow-hidden rounded-lg border" style={{ aspectRatio: PROMO_WIDTH / PROMO_HEIGHT, maxWidth: PROMO_WIDTH }}>
                      <div style={{ position: 'absolute', top: 0, left: 0, transform: `scale(${promoScale})`, transformOrigin: 'top left' }}>
                        <PromoImage products={page} layoutCount={promoPages[0].length} ref={(node) => {
                          if (node) promoRefs.current.set(index, node)
                          else promoRefs.current.delete(index)
                        }} />
                      </div>
                    </div>
                  </div>
                ))}
                <ImagePostText products={promoProducts.map(product => ({ ...product, name: promoListingName(product.name) }))} heading={heading} label="全画像まとめて投稿文" description={`選択中の${promoProducts.length}商品を全${totalPages}枚の掲載順でまとめています。`} />
              </>
            ) : <p className="text-sm text-muted-foreground">{loading ? '読み込み中…' : publishedOnly ? '価格表に表示中のプロモがありません。連動をオフにすると、受付停止中を含む価格設定済みの商品で画像を準備できます。' : '掲載する商品を選んでください。'}</p>
          ) : <>
          {totalPages > 1 && <p className="text-xs text-muted-foreground">1枚目</p>}
          <div className="border rounded-lg bg-muted/30" style={{ width: Math.ceil(1920 * 0.35), height: Math.ceil(1080 * 0.35), overflow: 'hidden', position: 'relative' }}>
            <div style={{ transform: 'scale(0.35)', transformOrigin: 'top left', width: '1920px', height: '1080px', position: 'absolute', top: 0, left: 0 }}>
              <PriceImageCanvas
                ref={previewRef1}
                products={page1Products}
              />
            </div>
          </div>
              <ImagePostText products={page1Products} heading="🏴‍☠️ワンピースカード BOX 高価買取中🏴‍☠️" label="画像1の投稿文" />

          {page2Products.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">2枚目</p>
              <div className="border rounded-lg bg-muted/30" style={{ width: Math.ceil(1920 * 0.35), height: Math.ceil(1080 * 0.35), overflow: 'hidden', position: 'relative' }}>
                <div style={{ transform: 'scale(0.35)', transformOrigin: 'top left', width: '1920px', height: '1080px', position: 'absolute', top: 0, left: 0 }}>
                  <PriceImageCanvas
                    ref={previewRef2}
                    products={page2Products}
                  />
                </div>
              </div>
              <ImagePostText products={page2Products} heading="🏴‍☠️ワンピースカード BOX 高価買取中🏴‍☠️" label="画像2の投稿文" />
            </>
          )}
          </>}
        </div>
      </div>
    </div>
  )
}

const PriceImageCanvas = React.forwardRef<HTMLDivElement, {
  products: ProductWithTrend[]
}>(({ products }, ref) => {
  const today = new Date()
  const fmt = (d: Date) =>
    `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
  const updatedAt = fmt(today)

  const W = 1920
  const H = 1080
  const padX = 4
  const gap = 1

  const gridTop = 350
  const footerH = 20
  const gridH = H - gridTop - footerH
  const gridW = W - padX * 2

  const cols = COLS
  const rows = 4

  const cellW = Math.floor((gridW - gap * (cols - 1)) / cols)
  const cellH = Math.floor((gridH - gap * (rows - 1)) / rows)

  const priceH = 32
  const imgH = cellH - priceH
  const nameFontSize = Math.max(Math.min(Math.floor(cellH * 0.08), 12), 8)
  const priceFontSize = Math.max(Math.min(Math.floor(priceH * 0.85), 26), 16)

  return (
    <div
      ref={ref}
      style={{
        width: W, height: H,
        position: 'relative', overflow: 'hidden',
        fontFamily: '"Noto Sans JP", sans-serif',
        boxSizing: 'border-box',
      }}
    >
      {/* Background image */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/assets/onepiece-box-bg.png"
        alt=""
        style={{ position: 'absolute', top: 0, left: 0, width: W, height: H, objectFit: 'cover', zIndex: 0 }}
        crossOrigin="anonymous"
      />

      {/* Title overlay（背景画像のタイトルを上書き） */}
      <div style={{
        position: 'absolute', top: 30, left: 545, width: 880, height: 68,
        background: '#111', borderRadius: 34,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 1,
      }}>
        <span style={{ color: '#fff', fontSize: 36, fontWeight: 900, letterSpacing: '0.02em', lineHeight: 1 }}>
          ワンピースカードBOX/プロモ 買取価格表
        </span>
      </div>

      {/* Product cards */}
      {products.map((product, index) => {
        const col = index % cols
        const row = Math.floor(index / cols)
        const x = padX + col * (cellW + gap)
        const y = gridTop + row * (cellH + gap)
        return (
          <div key={product.id} style={{
            position: 'absolute', left: x, top: y, width: cellW, height: cellH,
            background: '#fff', border: '1.5px solid #111', borderRadius: 3,
            overflow: 'hidden', boxShadow: '1px 1px 0 #111', zIndex: 2,
            boxSizing: 'border-box',
          }}>
            <div style={{ position: 'relative', width: '100%', height: imgH }}>
              {product.image_url && product.subcategory_id === PROMO_SUBCATEGORY_ID ? (
                <PromoProductImage product={product} />
              ) : product.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={product.image_url} alt={product.name} crossOrigin="anonymous"
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <div style={{ width: '100%', height: '100%', background: 'rgba(0,0,0,0.04)' }} />
              )}
              <div style={{
                position: 'absolute', bottom: 0, left: 0, right: 0,
                background: 'rgba(0,0,0,0.6)', padding: '2px 3px',
                fontSize: nameFontSize, fontWeight: 900, color: '#fff', textAlign: 'center',
                lineHeight: 1.2, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
              }}>
                {product.name}
              </div>
            </div>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: '#111', height: priceH, borderRadius: '0 0 2px 2px',
            }}>
              {product.price_no_shrink != null ? (
                <span style={{ color: '#FCD34D', fontSize: Math.floor(priceFontSize * 0.82), fontWeight: 900, lineHeight: 1 }}>
                  ¥{product.price.toLocaleString('ja-JP')}<span style={{ color: '#777', margin: '0 2px' }}>/</span><span style={{ color: '#999' }}>¥{product.price_no_shrink.toLocaleString('ja-JP')}<span style={{ fontSize: Math.floor(priceFontSize * 0.45), marginLeft: 1 }}>カートン</span></span>
                </span>
              ) : (
                <span style={{ color: '#FCD34D', fontSize: priceFontSize, fontWeight: 900, lineHeight: 1, letterSpacing: '-0.01em' }}>
                  ¥{product.price.toLocaleString('ja-JP')}
                </span>
              )}
            </div>
          </div>
        )
      })}

      {/* Footer */}
      <footer style={{
        position: 'absolute', bottom: 4, left: padX, right: padX, height: footerH,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        fontSize: 12, color: '#fff', fontWeight: 600, zIndex: 2,
      }}>
        <span>※ 買取価格は状態・在庫状況により変動する場合がございます。</span>
        <span style={{ fontWeight: 900 }}>更新日：{updatedAt}</span>
      </footer>
    </div>
  )
})
PriceImageCanvas.displayName = 'PriceImageCanvas'

function promoListingName(name: string) {
  return name.replace(/^(ONE PIECE CHOPPER[’']s 1)（付録カード付き・書籍）$/, '$1（付録カード必須・書籍は有無不問）')
}

const PromoImage = React.forwardRef<HTMLDivElement, { products: ProductWithTrend[]; layoutCount: number }>(({ products, layoutCount }, ref) => {
  const columns = layoutCount <= 4 ? 2 : layoutCount <= 12 ? 3 : 4
  const rows = Math.max(2, Math.ceil(layoutCount / columns))
  // Reserve room for the longest product names and prices in every row.
  const photoSize = Math.min(780, Math.floor(2200 / rows) - 162)
  const displayName = (name: string) => name
    .replace('プレミアムカードコレクション ', 'プレミアムカード ')
    .replace('ONE PIECEカードゲーム ', '')
    .replace('ONE PIECE CARD GAME ', '')
    .replace('プロモーションパック', 'プロモパック')
    .replace('プロモーションカードセット', 'プロモカードセット')


  return (
  <div ref={ref} style={{ width: PROMO_WIDTH, height: PROMO_HEIGHT, background: '#fff9ef', color: '#191e2a', fontFamily: '"Noto Sans JP", sans-serif', display: 'flex', flexDirection: 'column' }}>
    <header style={{ height: 155, flexShrink: 0, background: '#191e2a', color: 'white', borderBottom: '8px solid #ffb14e', padding: '26px 72px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <div>
        <p style={{ color: '#ffb14e', fontSize: 32, margin: 0 }}>ONE PIECE CARD GAME</p>
        <p style={{ fontSize: 63, fontWeight: 900, margin: 0 }}>ワンピース プロモ買取</p>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.png" alt="買取スクエア" style={{ width: 112, height: 112, objectFit: 'contain', background: 'white', borderRadius: 18 }} />
    </header>
    <div style={{ flex: 1, minHeight: 0, padding: '20px 60px', display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`, gap: 12 }}>
      {products.map((product) => {
        const name = displayName(promoListingName(product.name))
        const details = name.match(/（([^（）]+)）$/)
        const title = details ? name.slice(0, details.index).trim() : name
        return (
        <div key={product.id} style={{ background: 'white', border: '2px solid #e9d7bd', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 4, padding: '8px 10px' }}>
          <div style={{ width: '100%', height: photoSize, flexShrink: 0, padding: 8, background: '#fff' }}>
            {product.image_url && <PromoProductImage product={product} />}
          </div>
          <div style={{ minWidth: 0, width: '100%' }}>
            <div style={{ fontSize: title.length > 26 ? 21 : 26, lineHeight: 1.22, fontWeight: 800, overflowWrap: 'anywhere' }}>{title}</div>
            {details && <div style={{ marginTop: 3, fontSize: 18, lineHeight: 1.2, color: '#625448', overflowWrap: 'anywhere' }}>{details[1]}</div>}
            <div style={{ marginTop: 6, fontSize: 36, lineHeight: 1.1, fontWeight: 900, color: '#aa4108' }}>¥{product.price.toLocaleString('ja-JP')}</div>
          </div>
        </div>
        )
      })}
    </div>
    <footer style={{ background: '#191e2a', color: 'white', padding: '16px 72px', fontSize: 27 }}>
      買取価格・受付状況は公式LINEへ
    </footer>
  </div>
  )
})
PromoImage.displayName = 'PromoImage'
