'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import React from 'react'
import { singleCardRarity } from '@/lib/single-card-rarity'
import { imagePublicationSelection } from '@/lib/image-publication'
import { ImagePublicationControl } from '@/components/admin/image-publication-control'
import { CardImage } from '@/components/admin/card-image'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Download, RefreshCw, Save, ImageIcon, Copy } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { formatXProductLine, xUpdateDateLine } from '@/lib/sns-text'
import type { Product, Category, Subcategory } from '@/types/database'

const SETTING_KEY = 'sns_psa10_default_products'
const DEFAULT_HEADER = '🃏PSA10鑑定カード 高価買取中🃏'
const DEFAULT_FOOTER = '▼ 買取価格一覧 ▼\nkaitorisquare.com/prices\n手続きは簡単！LINEから気軽に買取査定が可能です。\nhttp://lin.ee/MYCtHk9'
const CATEGORY_ID = 'db02ec12-d529-453c-a749-53da99e05533'
const PSA10_SUBCATEGORY_ID = '8b34c75d-d7f8-4393-89fe-7685b3f61e5b'
const TENANT_ID = 'aaaaaaaa-0000-0000-0000-000000000001'
const MAX_COLUMNS = 5
const MAX_PER_PAGE = MAX_COLUMNS * 8
const CANVAS_WIDTH = 1440

// プレビューとPNGで同じ寸法を使う。少数のグループも縦型に収める。
function sheetLayout(count: number) {
  const cols = count <= 2 ? 1 : count <= 4 ? 2 : count <= 8 ? 3 : count <= 10 ? 4 : MAX_COLUMNS
  const rows = Math.ceil(count / cols)
  const padX = 20
  const gap = 10
  const gridTop = 130
  const footerH = 68
  const cellW = Math.min(800, Math.floor((CANVAS_WIDTH - padX * 2 - gap * (cols - 1)) / cols))
  const imgH = Math.round((cellW - 4) * 88 / 63)
  const modelH = Math.round(cellW * 0.14)
  const priceBarH = Math.round(cellW * 0.22)
  const cellH = imgH + modelH + priceBarH + 4
  const height = gridTop + rows * cellH + (rows - 1) * gap + footerH
  return { height, gridTop, footerH, padX, gap, cellW, cellH, imgH, modelH, priceBarH }
}
const MA_GROUP = 'MA'
const ALL_GROUP = '全商品'

// ポケモン別グループ（先に長い名前からマッチさせる: ミュウツー→ミュウ の順が必須）
const CHARACTER_GROUPS = [
  'ミュウツー', 'ミュウ', 'リザードン', 'ピカチュウ', 'ブラッキー', 'イーブイ',
  'ニンフィア', 'エーフィ', 'リーフィア', 'グレイシア', 'シャワーズ', 'サンダース',
  'ブースター', 'コイキング', 'ゲンガー', 'カイリュー',
  'レシラム', 'ゼクロム', 'ゲッコウガ', 'ルカリオ', 'ミミッキュ',
  'ガブリアス', 'レックウザ', 'サーナイト', 'ルギア',
]
const OTHER_GROUP = 'その他'

function characterOf(name: string): string {
  return CHARACTER_GROUPS.find((c) => name.includes(c)) ?? OTHER_GROUP
}

// 関連するポケモンをまとめ、少数の商品だけで画像が増えないようにする。
const DISPLAY_GROUPS: { label: string; characters: string[] }[] = [
  { label: 'ピカチュウ', characters: ['ピカチュウ'] },
  { label: 'イーブイ・進化系', characters: ['イーブイ', 'ブラッキー', 'ニンフィア', 'エーフィ', 'リーフィア', 'グレイシア', 'シャワーズ', 'サンダース', 'ブースター'] },
  { label: 'ミュウ・ミュウツー・サーナイト', characters: ['ミュウ', 'ミュウツー', 'サーナイト'] },
  { label: 'ゲッコウガ・ルカリオ', characters: ['ゲッコウガ', 'ルカリオ'] },
  { label: 'ルギア・レックウザ', characters: ['ルギア', 'レックウザ'] },
  { label: 'リザードン', characters: ['リザードン'] },
  { label: 'カイリュー・ガブリアス', characters: ['カイリュー', 'ガブリアス'] },
  { label: 'ゲンガー・ミミッキュ・コイキング', characters: ['ゲンガー', 'ミミッキュ', 'コイキング'] },
  { label: 'レシラム・ゼクロム', characters: ['レシラム', 'ゼクロム'] },
]
function displayGroupOf(name: string): string {
  const character = characterOf(name)
  return DISPLAY_GROUPS.find((g) => g.characters.includes(character))?.label ?? character
}

type ProductWithRelations = Product & {
  category: Category | null
  subcategory: Subcategory | null
}

type PageDef = {
  group: string
  /** グループ内のページ番号（1始まり）。グループが1枚に収まる場合は0 */
  pageNo: number
  totalPages: number
  products: ProductWithRelations[]
}

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

export default function PSA10ImagePage() {
  const [allProducts, setProducts] = useState<ProductWithRelations[]>([])
  const [manualSelectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [header, setHeader] = useState(DEFAULT_HEADER)
  const [footer, setFooter] = useState(DEFAULT_FOOTER)
  const [publishedOnly, setPublishedOnly] = useState(true)
  const [groupMode, setGroupMode] = useState<'character' | 'ma' | 'all'>('character')
  const eligibleProducts = groupMode === 'ma'
    ? allProducts.filter((product) => singleCardRarity(product.name) === 'MA').sort((a, b) => b.price - a.price)
    : groupMode === 'all'
      ? [...allProducts].sort((a, b) => b.price - a.price)
      : allProducts
  const { products, selectedIds } = imagePublicationSelection(eligibleProducts, manualSelectedIds, publishedOnly)
  const groupOf = groupMode === 'ma' ? () => MA_GROUP : groupMode === 'all' ? () => ALL_GROUP : displayGroupOf
  const [loading, setLoading] = useState(true)
  const [downloading, setDownloading] = useState(false)
  const [saving, setSaving] = useState(false)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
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
        .gt('price', 0)
        .order('price', { ascending: false }),
      supabase.from('app_settings').select('value').eq('key', SETTING_KEY).maybeSingle(),
    ])

    if (productsResult.error) {
      toast.error('商品の取得に失敗しました')
      setLoading(false)
      return
    }

    // 表示グループ別 → 価格が高い順に整列（グループの並びは最高額の高い順）
    const raw = (productsResult.data || []) as ProductWithRelations[]
    const groupOrder = [...new Set(raw.map((p) => displayGroupOf(p.name)))]
      .sort((a, b) => {
        const maxA = Math.max(...raw.filter((p) => displayGroupOf(p.name) === a).map((p) => p.price))
        const maxB = Math.max(...raw.filter((p) => displayGroupOf(p.name) === b).map((p) => p.price))
        return maxB - maxA
      })
    const prods = groupOrder.flatMap((g) =>
      raw.filter((p) => displayGroupOf(p.name) === g).sort((a, b) => b.price - a.price)
    )
    setProducts(prods)

    if (settingResult.data?.value) {
      try {
        const saved = JSON.parse(settingResult.data.value)
        const savedIds: unknown[] = Array.isArray(saved) ? saved : saved.ids
        if (!Array.isArray(savedIds)) throw new Error('Invalid saved selection')
        const valid = savedIds.filter((id): id is string => typeof id === 'string' && prods.some((p) => p.id === id))
        setSelectedIds(new Set(valid))
        setHeader(typeof saved.header === 'string' ? saved.header : DEFAULT_HEADER)
        setFooter(typeof saved.footer === 'string' ? saved.footer : DEFAULT_FOOTER)
      } catch {
        setSelectedIds(new Set(prods.map((p) => p.id)))
      }
    } else {
      setSelectedIds(new Set(prods.map((p) => p.id)))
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

  function toggleGroup(group: string, ids: string[]) {
    if (publishedOnly) return
    setSelectedIds((prev) => {
      const next = new Set(prev)
      const allSelected = ids.every((id) => next.has(id))
      for (const id of ids) {
        if (allSelected) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  async function saveDefaults() {
    setSaving(true)
    const value = JSON.stringify({ ids: Array.from(selectedIds), header, footer })
    const { data: existing } = await supabase.from('app_settings').select('key').eq('key', SETTING_KEY).maybeSingle()
    let error
    if (existing) {
      ({ error } = await supabase.from('app_settings').update({ value }).eq('key', SETTING_KEY))
    } else {
      ({ error } = await supabase.from('app_settings').insert({ key: SETTING_KEY, value, description: 'PSA10買取画像の掲載商品・投稿文設定', tenant_id: TENANT_ID }))
    }
    setSaving(false)
    if (error) toast.error('保存に失敗しました')
    else toast.success('商品選択と投稿文設定を保存しました')
  }

  async function handleDownload() {
    setDownloading(true)
    try {
      await document.fonts.load('700 16px "Noto Sans JP"')
      await document.fonts.load('800 16px "Noto Sans JP"')
      await document.fonts.load('900 16px "Noto Sans JP"')
      await document.fonts.load('900 16px "Inter"')
      await document.fonts.ready

      const { toPng, getFontEmbedCSS } = await import('html-to-image')
      const dateStr = new Intl.DateTimeFormat('ja-JP', {
        timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date()).replace(/\//g, '')
      if (groupMode !== 'character' && pages.length === 1) {
        const node = pageRefs.current[0]
        if (!node) throw new Error('Preview unavailable')
        const link = document.createElement('a')
        link.href = await toPng(node, { includeQueryParams: true, pixelRatio: 1 })
        link.download = `PSA10買取表_${groupMode === 'ma' ? 'MA' : ALL_GROUP}_${dateStr}.png`
        link.click()
        toast.success('買取画像をダウンロードしました')
        return
      }
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      let count = 0
      let fontEmbedCSS: string | undefined
      for (let i = 0; i < pages.length; i++) {
        const node = pageRefs.current[i]
        if (!node) throw new Error('Preview unavailable')
        // フォント埋め込みCSSの生成は重いので最初の1回だけ行い全ページで使い回す
        if (fontEmbedCSS === undefined) {
          fontEmbedCSS = await getFontEmbedCSS(node)
          await toPng(node, { includeQueryParams: true, pixelRatio: 1, fontEmbedCSS }) // 初回のみウォームアップ
        }
        const dataUrl = await toPng(node, { includeQueryParams: true, pixelRatio: 1, fontEmbedCSS })
        const page = pages[i]
        const suffix = page.pageNo > 0 ? `${page.pageNo}` : ''
        zip.file(`PSA10買取表_${page.group}${suffix}_${dateStr}.png`, dataUrl.split(',')[1], { base64: true })
        count++
      }
      // ブラウザの連続ダウンロード制限を避けるため1つのZIPにまとめる
      const blob = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `PSA10買取表${groupMode === 'ma' ? '_MA' : groupMode === 'all' ? `_${ALL_GROUP}` : ''}_${dateStr}.zip`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(`${count}枚の画像をZIPでダウンロードしました`)
    } catch (e) {
      console.error(e)
      toast.error('画像の生成に失敗しました')
    } finally {
      setDownloading(false)
    }
  }

  const selectedProducts = products.filter((p) => selectedIds.has(p.id))
  const noImageCount = selectedProducts.filter((p) => !p.image_url).length

  // 画像と投稿文を同じ順番で分割し、ページ間の件数差を1件以内にする。
  const pages: PageDef[] = []
  {
    const groups = [...new Set(selectedProducts.map((p) => groupOf(p.name)))]
    for (const group of groups) {
      const groupProducts = selectedProducts.filter((p) => groupOf(p.name) === group)
      const totalPages = Math.ceil(groupProducts.length / MAX_PER_PAGE)
      const perPage = Math.floor(groupProducts.length / totalPages)
      const remainder = groupProducts.length % totalPages
      let start = 0
      for (let i = 0; i < totalPages; i++) {
        const end = start + perPage + (i < remainder ? 1 : 0)
        pages.push({
          group,
          pageNo: totalPages > 1 ? i + 1 : 0,
          totalPages,
          products: groupProducts.slice(start, end),
        })
        start = end
      }
    }
  }
  pageRefs.current.length = pages.length

  // 左リストのグループ見出し用
  const listGroups = [...new Set(products.map((p) => groupOf(p.name)))]

  // 価格先頭型: 「¥29,000 ピカチュウ ミラー (SA-L)」。
  // 画像1枚（ページ）ごとに投稿文を分け、写真とセットで投稿できるようにする
  const withFooter = (body: string) => footer.trim() ? `${body}\n\n${footer}` : body
  const pageMessages = pages.map((page) => {
    const label = page.pageNo > 0 ? `${page.group} ${CIRCLED[page.pageNo - 1] ?? page.pageNo}` : page.group
    const body = [
      header,
      xUpdateDateLine(),
      '',
      `【${label}】`,
      ...page.products.map((p) => formatXProductLine(p.name, p.price)),
    ].join('\n')
    return { label, count: page.products.length, body, text: withFooter(body) }
  })

  async function copyPageMessage(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`「${label}」の投稿文をコピーしました`)
    } catch { toast.error('コピーに失敗しました。プレビューからコピーしてください') }
  }

  async function copyAllPageMessages() {
    try {
      const combined = pageMessages.map((message) => message.body).join('\n\n\n')
      await navigator.clipboard.writeText(withFooter(combined))
      toast.success(`${pageMessages.length}件の投稿文をまとめてコピーしました`)
    } catch { toast.error('投稿文の一括コピーに失敗しました') }
  }

  return (
    <div>
      <AdminHeader
        title="PSA10買取画像・投稿文生成"
        description="PSA10鑑定カードの買取価格画像と投稿文を生成します"
      />

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="画像のまとめ方">
        <Button variant={groupMode === 'all' ? 'default' : 'outline'} aria-pressed={groupMode === 'all'} disabled={downloading} onClick={() => setGroupMode('all')}>
          全商品
        </Button>
        <Button variant={groupMode === 'character' ? 'default' : 'outline'} aria-pressed={groupMode === 'character'} disabled={downloading} onClick={() => setGroupMode('character')}>
          ポケモン別
        </Button>
        <Button variant={groupMode === 'ma' ? 'default' : 'outline'} aria-pressed={groupMode === 'ma'} disabled={downloading} onClick={() => setGroupMode('ma')}>
          MAをまとめる
        </Button>
      </div>

      <ImagePublicationControl linked={publishedOnly} onChange={setPublishedOnly} count={products.length} loading={loading} refresh={() => void fetchData()} />

      <div className="mt-6 grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Left: product selection */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base">掲載する商品</CardTitle>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    {selectedProducts.length} 件選択中
                  </span>
                  <Button variant="outline" size="sm" onClick={saveDefaults} disabled={saving || loading} className="gap-1">
                    <Save className="h-3.5 w-3.5" />
                    デフォルト保存
                  </Button>
                  <Button variant="ghost" size="icon" onClick={fetchData}>
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {noImageCount > 0 && (
                <p className="text-xs text-amber-600 mt-1">
                  ⚠ 画像未設定の商品が {noImageCount} 件あります
                </p>
              )}
            </CardHeader>
            <CardContent>
              {loading ? (
                <p className="text-sm text-muted-foreground">読み込み中...</p>
              ) : groupMode !== 'character' && products.length === 0 ? (
                <p className="text-sm text-muted-foreground">掲載できる{groupMode === 'ma' ? 'MA' : ''}商品がありません。</p>
              ) : (
                <div className="space-y-1.5 max-h-[70vh] overflow-y-auto pr-1">
                  {listGroups.map((group) => {
                    const groupProducts = products.filter((p) => groupOf(p.name) === group)
                    const groupIds = groupProducts.map((p) => p.id)
                    const selectedCount = groupIds.filter((id) => selectedIds.has(id)).length
                    return (
                      <div key={group}>
                        <div className="flex items-center gap-2 sticky top-0 bg-background py-1.5 z-10 border-b">
                          <Checkbox
                            disabled={publishedOnly} checked={selectedCount === groupIds.length}
                            onCheckedChange={() => toggleGroup(group, groupIds)}
                          />
                          <span className="text-sm font-bold">{group}</span>
                          <span className="text-xs text-muted-foreground">
                            {selectedCount}/{groupIds.length}件
                          </span>
                        </div>
                        {groupProducts.map((product) => (
                          <label
                            key={product.id}
                            className="flex items-center gap-3 rounded-md border px-3 py-2 mt-1.5 cursor-pointer hover:bg-muted transition-colors"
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
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right: post text and download */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">SNS投稿文</CardTitle>
              <Button variant="outline" size="sm" onClick={copyAllPageMessages} disabled={loading || pageMessages.length === 0} className="gap-1.5">
                <Copy className="h-3.5 w-3.5" />全投稿文をまとめてコピー
              </Button>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">画像と同じ選択商品・買取価格を反映します。「デフォルト保存」で商品選択と冒頭・末尾を保存できます。</p>
              <label className="block space-y-2 text-sm">
                <span>投稿文の冒頭</span>
                <Textarea aria-label="投稿文の冒頭" value={header} onChange={e => setHeader(e.target.value)} rows={2} disabled={loading} />
              </label>
              <label className="block space-y-2 text-sm">
                <span>投稿文の末尾（まとめてコピーするときは最後に1回だけ付きます）</span>
                <Textarea aria-label="投稿文の末尾" value={footer} onChange={e => setFooter(e.target.value)} rows={4} disabled={loading} />
              </label>
              <div className="space-y-3">
                {pageMessages.map((m, i) => (
                  <div key={`${m.label}-${i}`} className="rounded-md border p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        {m.label}（{m.count}件）
                        <span className="ml-2 text-xs text-muted-foreground">{Array.from(m.text).length.toLocaleString('ja-JP')}文字</span>
                      </span>
                      <Button size="sm" onClick={() => copyPageMessage(m.text, m.label)} disabled={loading} className="gap-1.5">
                        <Copy className="h-3.5 w-3.5" />コピー
                      </Button>
                    </div>
                    <Textarea aria-label={`${m.label}の投稿文`} readOnly value={m.text} rows={6} className="font-mono text-xs" />
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">画像1枚につき1投稿。同じ名前の画像とセットで投稿してください。</p>
            </CardContent>
          </Card>
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              縦型プレビュー（最大{MAX_COLUMNS}列・1枚{MAX_PER_PAGE}件まで） 全{pages.length}枚
            </p>
            <Button onClick={handleDownload} disabled={loading || downloading || pages.length === 0} className="gap-2">
              <Download className="h-4 w-4" />
              {downloading ? '生成中...' : groupMode !== 'character' && pages.length === 1 ? 'PNGダウンロード' : `${pages.length}枚ダウンロード`}
            </Button>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        {pages.map((page, i) => (
          <div key={`${page.group}-${page.pageNo}`} className="mx-auto w-full max-w-2xl min-w-0">
            <p className="text-sm text-muted-foreground mb-1">
              {page.group}{page.pageNo > 0 ? ` ${page.pageNo}/${page.totalPages}` : ''}（{page.products.length}件）
            </p>
            <PreviewFrame height={sheetLayout(page.products.length).height}>
              <PSA10Canvas
                ref={(el) => { pageRefs.current[i] = el }}
                products={page.products}
                groupLabel={page.group}
                pageLabel={page.pageNo > 0 ? CIRCLED[page.pageNo - 1] ?? `(${page.pageNo})` : undefined}
              />
            </PreviewFrame>
          </div>
        ))}
      </div>
    </div>
  )
}

function PreviewFrame({ height, children }: { height: number; children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.55)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setScale(Math.min(el.clientWidth / CANVAS_WIDTH, 1))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={containerRef} className="border rounded-lg bg-muted/30 w-full overflow-hidden">
      <div style={{ width: '100%', height: Math.ceil(height * scale), overflow: 'hidden', position: 'relative' }}>
        <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: CANVAS_WIDTH, height, position: 'absolute', top: 0, left: 0 }}>
          {children}
        </div>
      </div>
    </div>
  )
}

// --- PSA10 Canvas ---
const PSA10Canvas = React.forwardRef<HTMLDivElement, {
  products: ProductWithRelations[]
  groupLabel?: string
  pageLabel?: string
}>(({ products, groupLabel, pageLabel }, ref) => {
  const today = new Date()
  const updatedDateStr = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' }).format(today) + ' 更新'

  const { height, gridTop, footerH, padX, gap, cellW, cellH, imgH, modelH, priceBarH } = sheetLayout(products.length)
  const priceFontSize = Math.floor(priceBarH * 0.82)
  const sectionLabel = [groupLabel, pageLabel].filter(Boolean).join(' ')

  return (
    <div
      ref={ref}
      style={{
        width: CANVAS_WIDTH,
        height,
        background: '#fff7eb',
        position: 'relative',
        overflow: 'hidden',
        fontFamily: '"Noto Sans JP", sans-serif',
        boxSizing: 'border-box',
        color: '#201913',
      }}
    >
      {/* Header: logo + title + section label（シングル買取価格表と同じフラットな構成） */}
      <header style={{
        display: 'flex', alignItems: 'center', gap: 22, margin: '0 20px', height: gridTop - 14,
        borderBottom: '4px solid #ea630c', color: '#201913',
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/logo-full.png" alt="買取スクエア" style={{ width: 94, height: 94, objectFit: 'contain' }} crossOrigin="anonymous" />
        <span style={{ fontSize: 56, fontWeight: 900 }}>PSA10買取価格表</span>
        {sectionLabel && (
          <span style={{
            background: '#dc2626', color: '#fff', padding: '5px 18px', borderRadius: 6,
            fontSize: 28, fontWeight: 900, whiteSpace: 'nowrap',
          }}>{sectionLabel}</span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 30, fontWeight: 800 }}>{products.length > 0 ? `${products.length}商品` : ''}</span>
      </header>

      <div style={{
        position: 'absolute', top: gridTop, left: padX, right: padX,
        display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap,
      }}>
        {products.map((product) => {
          const setCode = product.set_number?.trim() || product.name.match(/\[([^\]]+)\]/)?.[1] || ''
          const modelCode = product.model_number?.trim() || ''
          const cardCode = [setCode, ...(modelCode && !setCode.includes(modelCode) ? [modelCode] : [])].filter(Boolean).join(' / ')
          const priceLabel = `¥${product.price.toLocaleString('ja-JP')}`
          const fittedPriceFontSize = Math.min(priceFontSize, Math.floor((cellW - 12) / (priceLabel.length * 0.7)))
          const codeWidth = Array.from(cardCode).reduce((w, c) => w + (c.charCodeAt(0) > 127 ? 1 : 0.7), 0)
          const codeFontSize = Math.min(Math.floor(modelH * 0.78), Math.floor((cellW - 12) / Math.max(codeWidth, 1)))

          return (
            <div key={product.id} style={{
              flex: 'none', width: cellW, height: cellH,
              background: '#fff',
              border: '2px solid #111',
              borderRadius: 7,
              overflow: 'hidden', zIndex: 2,
              boxSizing: 'border-box',
              boxShadow: '1px 1px 0 #111',
            }}>
              {/* Image area */}
              <div style={{ position: 'relative', width: '100%', height: imgH, background: '#fff' }}>
                {product.image_url ? (
                  <CardImage src={product.image_url} alt={product.name} loading="eager" />
                ) : (
                  <div style={{
                    width: '100%', height: '100%',
                    background: 'repeating-linear-gradient(135deg, #f3f3f3 0 8px, #eaeaea 8px 16px)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: 'rgba(138,106,42,0.5)', fontSize: 22,
                    fontWeight: 700, letterSpacing: '0.2em',
                  }}>
                    NO IMAGE
                  </div>
                )}

              </div>
              {/* 商品名は表示せず、型番のみ表示して写真を大きくする */}
              <div data-card-code={cardCode} style={{ height: modelH, background: '#111', color: '#fff', fontFamily: "'Inter', sans-serif", fontSize: codeFontSize, fontWeight: 800, textAlign: 'center', lineHeight: modelH + 'px', whiteSpace: 'nowrap' }}>
                {cardCode || '型番未登録'}
              </div>

              {/* Price bar */}
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: '#111',
                height: priceBarH,
              }}>
                <span data-card-price={product.price} style={{
                  whiteSpace: 'nowrap', flexShrink: 0,
                  color: '#FCD34D', fontSize: fittedPriceFontSize, fontWeight: 900,
                  lineHeight: 1, letterSpacing: '-0.01em',
                  fontFamily: "'Inter', sans-serif",
                }}>
                  {priceLabel}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {/* Footer */}
      <footer style={{
        position: 'absolute', bottom: 0, left: padX, right: padX, height: footerH,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        fontSize: 22, color: '#111', fontWeight: 700, zIndex: 4,
      }}>
        <span>※買取価格は日付当日限り有効です。相場や在庫状況によって予告なく変更になる場合がございます。</span>
        <span style={{ fontSize: 26, fontWeight: 900, whiteSpace: 'nowrap', marginLeft: 20 }}>{updatedDateStr}</span>
      </footer>
    </div>
  )
})
PSA10Canvas.displayName = 'PSA10Canvas'
