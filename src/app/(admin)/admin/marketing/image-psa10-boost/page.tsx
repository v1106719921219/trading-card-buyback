'use client'

import { useEffect, useState, useCallback } from 'react'
import { PortraitPriceSheets, splitPriceSheets } from '@/components/admin/portrait-price-sheets'
import { imagePublicationSelection } from '@/lib/image-publication'
import { ImagePublicationControl } from '@/components/admin/image-publication-control'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import { RefreshCw, Save, ImageIcon, Copy } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import type { Product, Category, Subcategory } from '@/types/database'

const SETTING_KEY = 'sns_psa10_boost_default_products'
const CATEGORY_ID = 'db02ec12-d529-453c-a749-53da99e05533'
const PSA10_SUBCATEGORY_ID = '8b34c75d-d7f8-4393-89fe-7685b3f61e5b'
const TENANT_ID = 'aaaaaaaa-0000-0000-0000-000000000001'
type ProductWithRelations = Product & {
  category: Category | null
  subcategory: Subcategory | null
}

export default function PSA10BoostImagePage() {
  const [allProducts, setProducts] = useState<ProductWithRelations[]>([])
  const [manualSelectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [publishedOnly, setPublishedOnly] = useState(true)
  const { products, selectedIds } = imagePublicationSelection(allProducts, manualSelectedIds, publishedOnly)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const supabase = createClient()

  useEffect(() => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@700;800;900&family=Inter:wght@700;800;900&display=block'
    document.head.appendChild(link)
    return () => { document.head.removeChild(link) }
  }, [])

  const fetchData = useCallback(async () => {
    setLoading(true)
    const [productsResult, settingResult] = await Promise.all([
      supabase
        .from('products')
        .select('*, category:categories(*), subcategory:subcategories(*)')
        .eq('is_active', true)
        .eq('category_id', CATEGORY_ID)
        .eq('subcategory_id', PSA10_SUBCATEGORY_ID)
        .order('price', { ascending: false }),
      supabase.from('app_settings').select('value').eq('key', SETTING_KEY).maybeSingle(),
    ])

    if (productsResult.error) {
      toast.error('商品の取得に失敗しました')
      setLoading(false)
      return
    }

    const prods = (productsResult.data || []) as ProductWithRelations[]
    setProducts(prods)

    if (settingResult.data?.value) {
      try {
        const savedIds: string[] = JSON.parse(settingResult.data.value)
        setSelectedIds(new Set(savedIds.filter((id) => prods.some((p) => p.id === id))))
      } catch {
        // Default to first 6
        setSelectedIds(new Set(prods.slice(0, 6).map((p) => p.id)))
      }
    } else {
      setSelectedIds(new Set(prods.slice(0, 6).map((p) => p.id)))
    }

    setLoading(false)
  }, [supabase])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  function toggleProduct(id: string) {
    if (publishedOnly) return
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
    const { data: existing } = await supabase.from('app_settings').select('key').eq('key', SETTING_KEY).maybeSingle()
    let error
    if (existing) {
      ({ error } = await supabase.from('app_settings').update({ value }).eq('key', SETTING_KEY))
    } else {
      ({ error } = await supabase.from('app_settings').insert({ key: SETTING_KEY, value, description: 'PSA10強化買取画像のデフォルト掲載商品IDリスト', tenant_id: TENANT_ID }))
    }
    setSaving(false)
    if (error) toast.error('保存に失敗しました')
    else toast.success('デフォルト選択を保存しました')
  }

  const selectedProducts = products.filter((p) => selectedIds.has(p.id))
  const noImageCount = selectedProducts.filter((p) => !p.image_url).length
  const postText = [
    '🔥PSA10 買取強化中🔥',
    '',
    ...selectedProducts.map((p) => `${p.name.replace(/\s*PSA10\s*$/i, '').trim()}　${p.price.toLocaleString('ja-JP')}円`),
    '',
    '⚠️各商品1枚限定！',
    'お申込みが入り次第、その商品は〆切となります。',
    '',
    '📩お申込みは公式LINEから！',
    'https://lin.ee/MYCtHk9',
    '',
    '▼買取価格一覧▼',
    'https://kaitorisquare.com/prices',
    '',
    '※価格・受付状況は申込時にご確認ください。',
    '#ポケカ買取 #PSA10 #買取スクエア',
  ].join('\n')

  async function copyPostText() {
    try {
      await navigator.clipboard.writeText(postText)
      toast.success('買取強化の投稿文をコピーしました')
    } catch {
      toast.error('コピーに失敗しました。投稿文を選択してコピーしてください')
    }
  }


  return (
    <div>
      <AdminHeader
        title="PSA10強化買取画像・投稿文生成"
        description="PSA10買取強化の画像を自動生成します（1440×2510）"
      />

      <ImagePublicationControl linked={publishedOnly} onChange={setPublishedOnly} count={products.length} loading={loading} refresh={() => void fetchData()} />

      <div className="mt-6 grid grid-cols-1 xl:grid-cols-[minmax(280px,1fr)_minmax(0,2fr)] gap-6">
        {/* Left: product selection */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">掲載する商品（4〜8件推奨）</CardTitle>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    {selectedIds.size} 件選択中
                  </span>
                  <Button variant="outline" size="sm" onClick={saveDefaults} disabled={saving} className="gap-1">
                    <Save className="h-3.5 w-3.5" />
                    デフォルト保存
                  </Button>
                  <Button variant="ghost" size="icon" onClick={fetchData}>
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {selectedIds.size > 9 && (
                <p className="text-xs text-amber-600 mt-1">
                  ⚠ 9件以上選択されています。3〜9件を推奨します。
                </p>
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
                  {products.map((product) => (
                    <label
                      key={product.id}
                      className="flex items-center gap-3 rounded-md border px-3 py-2 cursor-pointer hover:bg-muted transition-colors"
                    >
                      <Checkbox
                        disabled={publishedOnly} checked={selectedIds.has(product.id)}
                        onCheckedChange={() => toggleProduct(product.id)}
                      />
                      {product.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.image_url} alt="" className="w-8 h-8 object-cover rounded shrink-0" />
                      ) : (
                        <div className="w-8 h-8 rounded border bg-muted flex items-center justify-center shrink-0">
                          <ImageIcon className="h-4 w-4 text-muted-foreground/40" />
                        </div>
                      )}
                      <span className="flex-1 text-sm truncate">{product.name}</span>
                      <Badge variant="secondary" className="shrink-0 tabular-nums text-xs">
                        {product.price.toLocaleString('ja-JP')}円
                      </Badge>
                    </label>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right: preview */}
        <div className="space-y-4">
          <PortraitPriceSheets pages={splitPriceSheets(selectedProducts).map(products => ({ products }))}
            title="PSA10 強化買取" brand="POKÉMON CARD GAME" detail={p => `${p.wanted_quantity ?? 1}枚限定`}
            footer="当日限り有効。相場や在庫状況により価格が変わる場合があります。" />
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">買取強化の投稿文</CardTitle>
                <Button variant="outline" size="sm" onClick={copyPostText} disabled={loading || selectedProducts.length === 0} className="gap-2">
                  <Copy className="h-4 w-4" />投稿文をコピー
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">画像に選択した商品・買取価格を反映します。</p>
            </CardHeader>
            <CardContent>
              <Textarea aria-label="買取強化の投稿文" readOnly value={loading ? '' : postText} rows={16} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
