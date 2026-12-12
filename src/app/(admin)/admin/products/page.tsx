'use client'

import { parseInlineProductPrice } from '@/lib/inline-product-price'
import { PromoProductImage } from '@/components/admin/card-image'
import { MarketUpdateStamp } from '@/components/admin/market-update-stamp'
import { CardrushMarketCell, useCardrushMarket } from '@/components/admin/cardrush-market'
import { changePriceListVisibility, type VisibilityRow } from '@/lib/price-list-visibility'
import { sortProductsByPrice, type ProductPriceOrder } from '@/lib/product-price-order'
import { SINGLE_CARD_RARITIES, UNKNOWN_RARITY, singleCardRarity } from '@/lib/single-card-rarity'
import { currentCardrushAmount } from '@/lib/cardrush-freshness'
import { SingleSeriesPicker } from '@/components/admin/single-series-picker'
import { fetchAllUuidRows } from '@/lib/fetch-all-rows'

import { CardrushSingleUpdate } from '@/components/admin/cardrush-single-update'
import { singleSeriesOptions, singleSeriesCode } from '@/lib/single-series'
import { isBulkSingle, isIndividualSingle } from '@/lib/single-product-groups'

import { createContext, useContext, useEffect, useRef, useState, useMemo } from 'react'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { createBackdatedPriceLink } from '@/actions/price-lock-link'
import { applyFormLiffUrl } from '@/lib/liff-url'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import { Plus, Pencil, Trash2, Search, Upload, Download, Eye, EyeOff, Settings, ImageIcon, RefreshCw, GripVertical, Link as LinkIcon, ExternalLink } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import Link from 'next/link'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Category, Product, Subcategory } from '@/types/database'

// 現在の相場条件を表示し、相場保留を申込締切と混同させない。
function psa10VisibilityStatus(product: Product & { subcategory: Subcategory | null }) {
  if (product.subcategory?.name !== 'PSA10' || product.show_in_price_list) return null
  if (!product.is_active) return { label: '対象外', reason: '商品が無効' }
  if (product.price <= 0) return { label: '未設定', reason: '買取価格が未設定' }
  if (!Number.isInteger(product.market_listing_count) || (product.market_listing_count ?? 0) < 3) {
    return { label: '相場確認待ち', reason: product.market_listing_count == null ? '出品数が未確認' : `出品${product.market_listing_count}件（3件以上が必要）` }
  }
  const checked = Date.parse(product.market_price_updated_at ?? '')
  if (!Number.isFinite(checked) || checked > Date.now() || Date.now() - checked > 86400000) return { label: '相場確認待ち', reason: '相場の更新が24時間超・日時未確認' }
  if (!(product.market_price != null && product.market_price > 0)) return { label: '相場確認待ち', reason: '相場価格が未確認' }
  return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DragHandleContext = createContext<{ attributes: Record<string, any>; listeners: Record<string, any> | undefined }>({ attributes: {}, listeners: undefined })

function SortableRow({ id, children, disabled = false }: { id: string; children: React.ReactNode; disabled?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }
  return (
    <DragHandleContext.Provider value={{ attributes, listeners }}>
      <TableRow ref={setNodeRef} style={style}>
        {children}
      </TableRow>
    </DragHandleContext.Provider>
  )
}

function DragHandle() {
  const { attributes, listeners } = useContext(DragHandleContext)
  return (
    <button type="button" {...attributes} {...listeners} className="touch-none">
      <GripVertical className="h-4 w-4 text-muted-foreground cursor-grab active:cursor-grabbing" />
    </button>
  )
}

type SingleABQuote = { quote: { A: { price: number }; B: { price: number }; checked_at: string } }

const DEFAULT_BUYBACK_GROUPS = [
  { key: 'default_single_buyback', label: 'シングル', matches: isIndividualSingle },
  { key: 'default_promo_buyback', label: 'プロモ', matches: (product: { subcategory?: { name: string } | null }) => product.subcategory?.name === 'プロモカード' },
  { key: 'default_psa10_buyback', label: 'PSA10', matches: (product: { subcategory?: { name: string } | null }) => product.subcategory?.name === 'PSA10' },
]

function canShowProduct(product: { is_active: boolean; price: number; auto_closed_at?: string | null }) {
  return product.is_active && product.price > 0 && !product.auto_closed_at
}

function currentMarketReference(product: Product) {
  const ref = product.market_reference
  if (!ref || !product.market_price_updated_at || !ref.url?.startsWith('https://')) return null
  return Date.parse(ref.checked_at) === Date.parse(product.market_price_updated_at) ? ref : null
}

export default function ProductsPage() {
  const [singleABQuotes, setSingleABQuotes] = useState<Record<string, SingleABQuote>>({})
  const [products, setProducts] = useState<(Product & { category: Category; subcategory: Subcategory | null })[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [subcategories, setSubcategories] = useState<Subcategory[]>([])
  const [loading, setLoading] = useState(true)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogLoadError, setCatalogLoadError] = useState('')
  const [loadedCount, setLoadedCount] = useState(0)
  const catalogReady = !catalogLoading && !catalogLoadError
  const fetchGeneration = useRef(0)
  const [visibleCount, setVisibleCount] = useState(100)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [singleScope, setSingleScope] = useState('all')
  const [filterCategory, setFilterCategory] = useState<string>('all')
  const [filterSubcategory, setFilterSubcategory] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [filterSeries, setFilterSeries] = useState('all')
  const [filterRarity, setFilterRarity] = useState('all')
  const [filterVisibility, setFilterVisibility] = useState('all')
  const [usualBuybackFilter, setUsualBuybackFilter] = useState<'all' | 'usual' | 'default_single_buyback' | 'default_promo_buyback' | 'default_psa10_buyback'>('all')
  const [priceBasis, setPriceBasis] = useState('buyback')
  const [priceOrder, setPriceOrder] = useState<ProductPriceOrder>('default')
  const [minPrice, setMinPrice] = useState('')
  const [maxPrice, setMaxPrice] = useState('')

  // Form state
  const [formName, setFormName] = useState('')
  const [formModelNumber, setFormModelNumber] = useState('')
  const [formSetNumber, setFormSetNumber] = useState('')
  const [formCategoryId, setFormCategoryId] = useState('')
  const [formSubcategoryId, setFormSubcategoryId] = useState('none')
  const [formPrice, setFormPrice] = useState(0)
  const [formPriceNoShrink, setFormPriceNoShrink] = useState<number | null>(null)
  const [formSnkrdunkUrl, setFormSnkrdunkUrl] = useState('')
  const [formImageUrl, setFormImageUrl] = useState<string | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  // PSA10紐付け: 新規作成時の「PSA10版も同時作成」と、PSA10商品編集時の素体リンク
  const [formCreatePsa10, setFormCreatePsa10] = useState(false)
  const [formBaseProductId, setFormBaseProductId] = useState<string | null>(null)
  const [baseSearch, setBaseSearch] = useState('')

  // Inline price editing
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null)
  const [editingPriceValue, setEditingPriceValue] = useState('')
  const editingPriceRef = useRef('')
  const priceSaveLock = useRef(false)
  const [savingPrice, setSavingPrice] = useState(false)

  // Inline snkrdunk URL editing
  const [editingUrlId, setEditingUrlId] = useState<string | null>(null)
  const [editingUrlValue, setEditingUrlValue] = useState('')
  const editingUrlRef = useRef('')

  // Bulk price list toggle
  const [bulkAction, setBulkAction] = useState<'show' | 'hide' | null>(null)
  const [bulkUpdating, setBulkUpdating] = useState(false)
  const [defaultBuybackIds, setDefaultBuybackIds] = useState<Map<string, Set<string>> | null>(null)
  const [defaultBuybackDraftIds, setDefaultBuybackDraftIds] = useState<Map<string, Set<string>> | null>(null)
  const [savingDefaultBuyback, setSavingDefaultBuyback] = useState(false)
  const [resettingNonUsualPsa10, setResettingNonUsualPsa10] = useState(false)
  const [repricingUsualPsa10, setRepricingUsualPsa10] = useState(false)
  const visibilityLocks = useRef(new Set<string>())
  const visibilityOverrides = useRef(new Map<string, VisibilityRow>())
  const [visibilitySaving, setVisibilitySaving] = useState<Set<string>>(new Set())

  // CSV import
  const [csvDialogOpen, setCsvDialogOpen] = useState(false)
  const [csvText, setCsvText] = useState('')
  const [csvPreview, setCsvPreview] = useState<{ name: string; modelNumber: string; setNumber: string; imageUrl: string; category: string; categoryId: string; subcategory: string; subcategoryId: string; price: number; showInPriceList?: boolean; isActive?: boolean; isUpdate: boolean; error?: string }[]>([])
  const [csvImporting, setCsvImporting] = useState(false)

  // インライン画像アップロード
  const [inlineUploadingId, setInlineUploadingId] = useState<string | null>(null)
  const inlineImageInputRef = useRef<HTMLInputElement>(null)
  const inlineUploadTargetId = useRef<string | null>(null)
  const [imagePreview, setImagePreview] = useState<{ id: string; name: string; url: string } | null>(null)
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null)
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null)

  // 千葉同期
  const [syncing, setSyncing] = useState(false)

  // 全シングルPSA10一括登録
  const [psa10BulkDialogOpen, setPsa10BulkDialogOpen] = useState(false)
  const [psa10BulkProgress, setPsa10BulkProgress] = useState('')
  const [psa10BulkRunning, setPsa10BulkRunning] = useState(false)

  // スニダン相場更新
  const [refreshingMarket, setRefreshingMarket] = useState(false)

  // 美品査定受付トグル
  const [arQualityEnabled, setArQualityEnabled] = useState(false)
  const [savingArQuality, setSavingArQuality] = useState(false)

  const supabase = createClient()
  const [tenantId, setTenantId] = useState<string | null>(null)

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data.user) {
        supabase.from('profiles').select('tenant_id').eq('id', data.user.id).single().then(({ data: profile }) => {
          if (profile) setTenantId(profile.tenant_id)
        })
      }
    })
    supabase.from('app_settings').select('value').eq('key', 'ar_quality_enabled').single().then(({ data }) => {
      if (data) setArQualityEnabled(data.value === 'true')
    })
  }, [])

  useEffect(() => {
    if (!tenantId) return
    const settingsTenantId = tenantId
    const keys = DEFAULT_BUYBACK_GROUPS.map(group => `${group.key}_${settingsTenantId}`)
    let cancelled = false
    setDefaultBuybackIds(null)
    async function loadDefaults() {
      const { data, error } = await supabase.from('app_settings').select('key,value')
        .eq('tenant_id', settingsTenantId).in('key', keys)
      if (cancelled) return
      try {
        if (error) throw error
        const settings = new Map<string, Set<string>>()
        for (const row of data ?? []) {
          const ids: unknown = JSON.parse(row.value)
          if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Invalid product list')
          settings.set(row.key, new Set(ids))
        }
        setDefaultBuybackIds(settings)
        setDefaultBuybackDraftIds(new Map([...settings].map(([key, ids]) => [key, new Set(ids)])))
      } catch {
        toast.error('いつもの買取商品の設定を読み込めませんでした')
      }
    }
    void loadDefaults()
    return () => { cancelled = true }
  }, [supabase, tenantId])

  async function fetchData() {
    const generation = ++fetchGeneration.current
    const current = () => generation === fetchGeneration.current
    const scrollY = window.scrollY
    setCatalogLoading(true)
    setCatalogLoadError('')
    setLoadedCount(0)
    try {
      const [categoriesResult, subcategoriesResult] = await Promise.all([
        supabase.from('categories').select('*').order('sort_order'),
        supabase.from('subcategories').select('*').order('sort_order'),
      ])
      if (!current()) return
      if (categoriesResult.error || subcategoriesResult.error) throw Error('カテゴリを読み込めませんでした。再試行してください。')
      const cats = categoriesResult.data ?? [], subs = subcategoriesResult.data ?? []
      setCategories(cats)
      setSubcategories(subs)
      const catMap = new Map(cats.map(c => [c.id, c])), subMap = new Map(subs.map(s => [s.id, s]))
      const displayRows = (rows: Product[]) => rows.map(p => {
        const local = visibilityOverrides.current.get(p.id)
        return {
          ...p,
          ...(local && (visibilityLocks.current.has(p.id) || local.updated_at >= p.updated_at) ? { show_in_price_list: local.show_in_price_list, auto_closed_at: local.auto_closed_at, updated_at: local.updated_at } : {}),
          category: catMap.get(p.category_id) ?? null,
          subcategory: subMap.get(p.subcategory_id ?? '') ?? null,
        }
      }).sort((a,b) => (a.category?.sort_order ?? 0)-(b.category?.sort_order ?? 0) || (a.subcategory?.sort_order ?? -1)-(b.subcategory?.sort_order ?? -1) || (a.sort_order ?? 0)-(b.sort_order ?? 0))

      let warmed = products.length > 0
      // 先頭カテゴリを先に表示。全件の取得はこの後に行い、件数確定前の一括操作は無効にする。
      if (products.length === 0 && cats[0]) {
        const firstSub = subs.find(s => s.category_id === cats[0].id)
        let query = supabase.from('products').select('*').eq('category_id', cats[0].id).order('sort_order').order('id').limit(100)
        if (firstSub) query = query.eq('subcategory_id', firstSub.id)
        const abort = new AbortController()
        const timer = setTimeout(() => abort.abort(), 1500)
        try {
          const warm = await query.abortSignal(abort.signal)
          if (!current()) return
          if (warm.data?.length) {
            warmed = true
            setProducts(displayRows(warm.data) as never[])
            setLoading(false)
            setLoadedCount(warm.data.length)
          }
        } catch { /* 先行取得が遅い場合も全件取得を続ける。 */ }
        finally { clearTimeout(timer) }
      }
      const productsResult = await fetchAllUuidRows((after,size,lower,upper) => {
        let q = supabase.from('products').select('*').order('id').limit(size).gte('id',lower)
        if (upper) q = q.lt('id',upper)
        if (after) q = q.gt('id',after)
        return q
      }, { shouldContinue: current, onProgress: read => { if (current()) setLoadedCount(read) }, onBatch: rows => { if (current() && !warmed) { warmed = true; setProducts(displayRows(rows) as never[]); setLoading(false) } } })
      if (!current()) return
      if (productsResult.error || !productsResult.data) throw Error('商品一覧を最後まで読み込めませんでした。再試行してください。')
      setProducts(displayRows(productsResult.data) as never[])
      requestAnimationFrame(() => window.scrollTo(0,scrollY))
      void loadSingleABQuotes(productsResult.data.filter(p=>p.snkrdunk_url).map(p=>p.id),generation)
    } catch (e) {
      if (current()) {
        const message = e instanceof Error ? e.message : '商品を読み込めませんでした'
        setCatalogLoadError(message)
        toast.error(message)
      }
    } finally {
      if (current()) { setLoading(false); setCatalogLoading(false) }
    }
  }

  async function loadSingleABQuotes(ids: string[], generation: number) {
    const quotes: Record<string, SingleABQuote> = {}
    let nextOffset = 0
    let quoteError = false
    async function worker() {
      while (nextOffset < ids.length && generation === fetchGeneration.current) {
        const offset = nextOffset
        nextOffset += 50
        const keys = ids.slice(offset, offset + 50).map(id => `single_ab_source_${id}`)
        try {
          const { data, error } = await supabase.from('app_settings').select('key,value').in('key', keys)
          if (error) { quoteError = true; continue }
          for (const row of data ?? []) {
            try {
              const source = JSON.parse(row.value)
              if (source.quote?.currency !== 'JPY' ||
                  !Number.isFinite(source.quote?.A?.price) ||
                  !Number.isFinite(source.quote?.B?.price)) continue
              quotes[row.key.slice('single_ab_source_'.length)] = source
            } catch { /* Ignore malformed saved quotes. */ }
          }
        } catch { quoteError = true }
      }
    }
    await Promise.all(Array.from({ length: 4 }, () => worker()))
    if (generation !== fetchGeneration.current) return
    setSingleABQuotes(quotes)
    if (quoteError) toast.error('一部の状態A・B相場を取得できませんでした。商品一覧は利用できます。')
  }

  useEffect(() => {
    fetchData()
    return () => { fetchGeneration.current += 1 }
  }, [])

  const filteredSubcategories = subcategories.filter((s) =>
    filterCategory === 'all' ? true : s.category_id === filterCategory
  ).sort((a, b) => {
    const parentA = categories.findIndex((c) => c.id === a.category_id)
    const parentB = categories.findIndex((c) => c.id === b.category_id)
    return parentA - parentB || a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ja')
  })

  const seriesOptions = useMemo(() => {
    return singleSeriesOptions(products.filter(isIndividualSingle).map(singleSeriesCode))
  }, [products])

  // PSA10は単独シリーズを持たないため、素体シングルのシリーズを引き継ぐ。
  // 旧データでbase_product_idが未設定の場合も、同カテゴリの商品名が一意なら表示上で対応付ける。
  const psa10BaseIdByProductId = useMemo(() => {
    const singlesByName = new Map<string, Product[]>()
    const singlesById = new Map<string, Product>()
    for (const product of products) {
      if (!isIndividualSingle(product)) continue
      singlesById.set(product.id, product)
      const key = `${product.category_id}|${product.name.normalize('NFKC').toLowerCase().replace(/[\s:：]/g, '')}`
      singlesByName.set(key, [...(singlesByName.get(key) ?? []), product])
    }

    const result = new Map<string, string>()
    for (const product of products) {
      if (product.subcategory?.name !== 'PSA10') continue
      if (product.base_product_id && singlesById.has(product.base_product_id)) {
        result.set(product.id, product.base_product_id)
        continue
      }
      const baseName = product.name.replace(/\s*PSA\s*10\s*$/i, '')
      if (baseName === product.name) continue
      const key = `${product.category_id}|${baseName.normalize('NFKC').toLowerCase().replace(/[\s:：]/g, '')}`
      const candidates = singlesByName.get(key) ?? []
      if (candidates.length === 1) result.set(product.id, candidates[0].id)
    }
    return result
  }, [products])
  const singleSeriesByProductId = useMemo(() => {
    const result = new Map<string, string>()
    const singlesById = new Map(products.filter(isIndividualSingle).map(product => [product.id, product]))
    for (const product of singlesById.values()) result.set(product.id, singleSeriesCode(product))
    for (const [psa10Id, baseId] of psa10BaseIdByProductId) {
      const base = singlesById.get(baseId)
      if (base) result.set(psa10Id, singleSeriesCode(base))
    }
    return result
  }, [products, psa10BaseIdByProductId])

  const rarityById = useMemo(() => new Map(
    products.filter(p => isIndividualSingle(p) || p.subcategory?.name === 'PSA10').map(p => [p.id, singleCardRarity(p.name)])
  ), [products])
  const rarityOptions = useMemo(() => {
    const found = new Set(rarityById.values())
    return [...SINGLE_CARD_RARITIES, UNKNOWN_RARITY].filter(r => found.has(r))
  }, [rarityById])

  const defaultBuybackGroups = useMemo(() => DEFAULT_BUYBACK_GROUPS.map(group => {
    const key = `${group.key}_${tenantId}`
    const savedIds = defaultBuybackIds?.get(key)
    const selectedIds = defaultBuybackDraftIds?.get(key) ?? savedIds
    const groupProducts = products.filter(group.matches)
    const saved = groupProducts.filter(p => savedIds?.has(p.id))
    const selected = groupProducts.filter(p => selectedIds?.has(p.id))
    const targets = saved.filter(p => !p.show_in_price_list && canShowProduct(p))
    const dirty = saved.length !== selected.length || saved.some(p => !selectedIds?.has(p.id))
    return { ...group, key, label: group.label, selected, saved, targets, dirty }
  }), [products, tenantId, defaultBuybackIds, defaultBuybackDraftIds])
  const psa10UsualMissingQuoteIds = useMemo(() => {
    const group = defaultBuybackGroups.find(item => item.key === `default_psa10_buyback_${tenantId}`)
    return (group?.saved ?? []).filter(p => p.snkrdunk_url && (p.market_price == null || p.market_price <= 0)).map(p => p.id)
  }, [defaultBuybackGroups, tenantId])
  const usualBuybackIds = useMemo(
    () => new Set(defaultBuybackGroups.flatMap(group => group.saved.map(product => product.id))),
    [defaultBuybackGroups],
  )
  const usualBuybackIdsByGroup = useMemo(
    () => new Map(defaultBuybackGroups.map(group => [group.key.slice(0, group.key.lastIndexOf('_')), new Set(group.saved.map(product => product.id))])),
    [defaultBuybackGroups],
  )
  const usualBuybackOnly = usualBuybackFilter !== 'all'
  const nonUsualPsa10PriceCount = useMemo(() => {
    if (!tenantId || defaultBuybackIds === null) return 0
    const savedIds = defaultBuybackIds.get(`default_psa10_buyback_${tenantId}`) ?? new Set<string>()
    return products.filter(product => product.subcategory?.name === 'PSA10' && !savedIds.has(product.id) && (product.price !== 0 || product.show_in_price_list)).length
  }, [products, defaultBuybackIds, tenantId])
  const psa10UsualMarketCounts = useMemo(() => {
    const saved = defaultBuybackGroups.find(group => group.key === `default_psa10_buyback_${tenantId}`)?.saved ?? []
    return {
      withMarket: saved.filter(product => product.market_price != null && product.market_price > 0).length,
      missingMarket: saved.filter(product => product.market_price == null || product.market_price <= 0).length,
    }
  }, [defaultBuybackGroups, tenantId])

  const filteredProducts = useMemo(() => sortProductsByPrice(products.filter((p) => {
    const matchesVisibility = filterVisibility === 'all' || (filterVisibility === 'shown' ? p.show_in_price_list : !p.show_in_price_list)
    const matchesCategory = filterCategory === 'all' || p.category_id === filterCategory
    const matchesSubcategory = filterSubcategory === 'all' || p.subcategory_id === filterSubcategory
    const matchesSearch = !search || p.name.toLowerCase().includes(search.toLowerCase()) || (p.model_number && p.model_number.toLowerCase().includes(search.toLowerCase())) || (p.set_number && p.set_number.toLowerCase().includes(search.toLowerCase()))
    const amount = priceBasis === 'market' ? (isIndividualSingle(p) ? null : p.market_price) : p.price
    const hasPriceFilter = minPrice !== '' || maxPrice !== ''
    const matchesPrice = !hasPriceFilter || (amount != null && amount > 0 &&
      (minPrice === '' || amount >= Number(minPrice)) &&
      (maxPrice === '' || amount <= Number(maxPrice)))
    const seriesBase = psa10BaseIdByProductId.get(p.id)
    const matchesSeries = filterSeries === 'all' || singleSeriesByProductId.get(p.id) === filterSeries
    const matchesSingleScope = singleScope === 'all' ||
      (singleScope === 'bulk' ? isBulkSingle(p) : isIndividualSingle(p) || seriesBase != null)
    // いつもの買取商品はグループごとに独立して絞り込む。
    const matchesUsual = usualBuybackFilter === 'all' || (usualBuybackFilter === 'usual'
      ? usualBuybackIds.has(p.id)
      : usualBuybackIdsByGroup.get(usualBuybackFilter)?.has(p.id) === true)
    return matchesUsual && matchesVisibility && (filterRarity === 'all' || rarityById.get(p.id) === filterRarity) && matchesSeries && matchesSingleScope && matchesCategory && matchesSubcategory && matchesSearch && matchesPrice
  }), priceOrder), [products, priceOrder, usualBuybackFilter, usualBuybackIds, usualBuybackIdsByGroup, filterVisibility, filterRarity, rarityById, psa10BaseIdByProductId, singleSeriesByProductId, filterSeries, singleScope, filterCategory, filterSubcategory, search, priceBasis, minPrice, maxPrice])

  useEffect(() => {
    setVisibleCount(100)
  }, [usualBuybackFilter, filterVisibility, filterRarity, filterSeries, singleScope, filterCategory, filterSubcategory, search, priceBasis, minPrice, maxPrice, priceOrder])

  const visibleProducts = useMemo(() => filteredProducts.slice(0, visibleCount), [filteredProducts, visibleCount])

  // 素体と紐付くPSA10は、管理画面では一つのカード行にまとめて表示する。
  const linkedPsa10ByBaseId = useMemo(() => {
    const m = new Map<string, (typeof products)[number]>()
    for (const p of products) {
      const baseId = psa10BaseIdByProductId.get(p.id)
      if (baseId) m.set(baseId, p)
    }
    return m
  }, [products, psa10BaseIdByProductId])
  const tableRows = useMemo(() => {
    const filteredIds = new Set(filteredProducts.map((p) => p.id))
    const rows: { product: (typeof products)[number]; psa10: (typeof products)[number] | null }[] = []
    for (const p of visibleProducts) {
      // 素体が一覧にある場合、PSA10商品は素体の行にまとめる。
      const baseId = psa10BaseIdByProductId.get(p.id)
      if (baseId && filteredIds.has(baseId)) continue
      // PSA10カテゴリで絞り込んだ場合は、素体を表示せずPSA10を単独行にする。
      if (p.subcategory?.name === 'PSA10') {
        rows.push({ product: p, psa10: null })
        continue
      }
      const linkedPsa = linkedPsa10ByBaseId.get(p.id)
      const psa = linkedPsa && filteredIds.has(linkedPsa.id) ? linkedPsa : null
      rows.push({ product: p, psa10: psa ?? null })
    }
    return rows
  }, [filteredProducts, visibleProducts, linkedPsa10ByBaseId, psa10BaseIdByProductId])

  const rushMarketIds = catalogReady ? (usualBuybackOnly ? filteredProducts : visibleProducts).filter(isIndividualSingle).map(p => p.id) : []
  const rushMarket = useCardrushMarket(rushMarketIds)

  const bulkShowTargets = filteredProducts.filter(canShowProduct)
  const defaultBuybackBusy = loading || !catalogReady || !tenantId || bulkUpdating || visibilitySaving.size > 0 || savingDefaultBuyback || defaultBuybackIds === null
  const bulkTargetCount = bulkAction === 'show' ? bulkShowTargets.length : filteredProducts.length

  async function handleBulkCreatePsa10() {
    if (!catalogReady || !tenantId || psa10BulkRunning) return
    const singleCategory = categories.find(category => category.name === 'ポケモンカード')
    const psa10Subcategory = subcategories.find(subcategory => subcategory.category_id === singleCategory?.id && subcategory.name === 'PSA10')
    if (!singleCategory || !psa10Subcategory) {
      toast.error('ポケモンカード／PSA10カテゴリを確認できませんでした')
      return
    }

    setPsa10BulkRunning(true)
    setPsa10BulkProgress('対象商品と既存PSA10を照合中…')
    let insertedCount = 0
    let linkedCount = 0
    let ambiguousCount = 0
    try {
      // 通常シングルに加え、30th等の専用サブカテゴリも含める。まとめ商品は対象外。
      const bases = products.filter(product => product.category_id === singleCategory.id && isIndividualSingle(product))
      const psaItems = products.filter(product => product.category_id === singleCategory.id && product.subcategory_id === psa10Subcategory.id)
      const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s:：]/g, '')
      const baseName = (value: string) => value.replace(/\s*PSA\s*10\s*$/i, '')
      const seriesKey = (value: string | null) => value?.trim().split(/\s+/)[0]?.normalize('NFKC').toLowerCase() ?? ''
      const signature = (product: Product) => product.model_number && seriesKey(product.set_number)
        ? `${normalize(product.model_number)}|${seriesKey(product.set_number)}`
        : ''
      const basesByName = new Map<string, Product[]>()
      const basesBySignature = new Map<string, Product[]>()
      const psaByName = new Map<string, Product[]>()
      const psaBySignature = new Map<string, Product[]>()
      const append = (map: Map<string, Product[]>, key: string, product: Product) => {
        if (!key) return
        map.set(key, [...(map.get(key) ?? []), product])
      }
      for (const base of bases) {
        append(basesByName, normalize(base.name), base)
        append(basesBySignature, signature(base), base)
      }
      for (const psa of psaItems) {
        append(psaByName, normalize(baseName(psa.name)), psa)
        append(psaBySignature, signature(psa), psa)
      }

      // 既存PSA10は商品名、次に型番とシリーズで照合。複数候補は変更しない。
      const links: { psaId: string; baseId: string; imageUrl?: string }[] = []
      const basesById = new Map(bases.map(base => [base.id, base]))
      const linkedBaseIds = new Set(psaItems.flatMap(psa => psa.base_product_id ? [psa.base_product_id] : []))
      for (const psa of psaItems) {
        if (psa.base_product_id) {
          const base = basesById.get(psa.base_product_id)
          if (base && !psa.image_url && base.image_url) links.push({ psaId: psa.id, baseId: base.id, imageUrl: base.image_url })
          continue
        }
        let candidates = basesByName.get(normalize(baseName(psa.name))) ?? []
        if (candidates.length !== 1 && signature(psa)) candidates = basesBySignature.get(signature(psa)) ?? []
        if (candidates.length === 1 && !linkedBaseIds.has(candidates[0].id)) {
          const base = candidates[0]
          links.push({ psaId: psa.id, baseId: base.id, ...(!psa.image_url && base.image_url ? { imageUrl: base.image_url } : {}) })
          linkedBaseIds.add(base.id)
        } else if (candidates.length > 1) {
          ambiguousCount++
        }
      }

      const toInsert: Record<string, unknown>[] = []
      for (const base of bases) {
        if (linkedBaseIds.has(base.id)) continue
        const exactExisting = psaByName.get(normalize(base.name)) ?? []
        const signatureExisting = signature(base) ? (psaBySignature.get(signature(base)) ?? []) : []
        if (exactExisting.length || signatureExisting.length) {
          ambiguousCount++
          continue
        }
        const sameNameBases = basesByName.get(normalize(base.name)) ?? []
        if (sameNameBases.length > 1) {
          ambiguousCount++
          continue
        }
        toInsert.push({
          category_id: base.category_id,
          subcategory_id: psa10Subcategory.id,
          base_product_id: base.id,
          name: `${base.name} PSA10`,
          model_number: base.model_number,
          set_number: base.set_number,
          price: 0,
          price_no_shrink: null,
          is_active: true,
          show_in_price_list: false,
          sort_order: 0,
          image_url: base.image_url ?? null,
          snkrdunk_url: null,
          market_price: null,
          market_listing_count: null,
          market_price_updated_at: null,
          auto_closed_at: null,
          tenant_id: tenantId,
        })
      }

      setPsa10BulkProgress(`既存PSA10を${links.length.toLocaleString()}件紐付けています…`)
      for (let offset = 0; offset < links.length; offset += 25) {
        const batch = links.slice(offset, offset + 25)
        const results = await Promise.all(batch.map(link => supabase.from('products').update({ base_product_id: link.baseId, ...(link.imageUrl ? { image_url: link.imageUrl } : {}) }).eq('id', link.psaId).eq('tenant_id', tenantId)))
        const failed = results.find(result => result.error)
        if (failed?.error) throw failed.error
        linkedCount += batch.length
      }

      const maxSortOrder = Math.max(0, ...psaItems.map(item => item.sort_order ?? 0))
      for (let offset = 0; offset < toInsert.length; offset += 300) {
        const batch = toInsert.slice(offset, offset + 300).map((item, index) => ({ ...item, sort_order: maxSortOrder + offset + index + 1 }))
        const { error } = await supabase.from('products').insert(batch)
        if (error) throw error
        insertedCount += batch.length
        setPsa10BulkProgress(`PSA10商品を登録中… ${insertedCount.toLocaleString()} / ${toInsert.length.toLocaleString()}件`)
      }

      setPsa10BulkProgress(`完了：新規${insertedCount.toLocaleString()}件、既存紐付け${linkedCount.toLocaleString()}件${ambiguousCount ? `、要確認${ambiguousCount.toLocaleString()}件` : ''}`)
      toast.success(`PSA10一括登録が完了しました（新規${insertedCount.toLocaleString()}件・既存紐付け${linkedCount.toLocaleString()}件）`)
      await fetchData()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setPsa10BulkProgress(`途中停止：新規${insertedCount.toLocaleString()}件、既存紐付け${linkedCount.toLocaleString()}件。再読み込み後に未登録分を確認してください。`)
      toast.error(`PSA10一括登録を停止しました: ${message}`)
      await fetchData()
    } finally {
      setPsa10BulkRunning(false)
    }
  }

  async function syncToChiba() {
    setSyncing(true)
    try {
      const res = await fetch('/api/sync-prices-to-chiba', { method: 'POST' })
      const data = await res.json()
      if (data.skipped) {
        // 千葉設定なし（千葉デプロイ自身）
      } else if (data.success) {
        toast.success(`千葉に${data.syncCount}件同期しました（シングル・PSAは対象外）`)
      } else {
        toast.error(`千葉への同期に失敗しました: ${data.error ?? ''}`)
      }
    } catch {
      toast.error('千葉への同期に失敗しました')
    } finally {
      setSyncing(false)
    }
  }

  // 過去日時の価格で申し込めるリンク（署名付き）
  const [backdateOpen, setBackdateOpen] = useState(false)
  const [backdateAt, setBackdateAt] = useState('')
  const [backdateDays, setBackdateDays] = useState('3')
  const [backdateIssuing, setBackdateIssuing] = useState(false)

  function openBackdateDialog() {
    // 既定値は「昨日の23:00（JST）」＝その日の最終価格
    const now = new Date()
    const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
    jst.setUTCDate(jst.getUTCDate() - 1)
    setBackdateAt(jst.toISOString().slice(0, 10) + 'T23:00')
    setBackdateDays('3')
    setBackdateOpen(true)
  }

  async function issueBackdatedLink() {
    if (!backdateAt) return
    setBackdateIssuing(true)
    try {
      // datetime-local はタイムゾーンを持たないのでJSTとして解釈する
      const res = await createBackdatedPriceLink(`${backdateAt}:00+09:00`, Number(backdateDays))
      if ('error' in res && res.error) {
        toast.error(res.error)
        return
      }
      if (!('token' in res) || !res.token) {
        toast.error('リンクを発行できませんでした')
        return
      }
      // LINE で送ったとき LIFF で開くようにし、承認済みの本人確認を引き継げるようにする
      const url = applyFormLiffUrl(`pl=${encodeURIComponent(res.token)}`, window.location.origin)
      const atStr = new Date(res.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      const expStr = new Date(res.expiresAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      try {
        await navigator.clipboard.writeText(url)
        toast.success(`${atStr}時点の価格で申込できるリンクをコピーしました（${expStr}まで有効）`)
      } catch {
        window.prompt('リンクをコピーしてください', url)
      }
      setBackdateOpen(false)
    } catch {
      toast.error('リンクを発行できませんでした')
    } finally {
      setBackdateIssuing(false)
    }
  }

  async function copyPriceLockLink() {
    const now = new Date()
    const url = applyFormLiffUrl(`price_at=${encodeURIComponent(now.toISOString())}`, window.location.origin)
    const expires = new Date(now.getTime() + 60 * 60 * 1000)
    const expiresStr = expires.toLocaleTimeString('ja-JP', {
      timeZone: 'Asia/Tokyo',
      hour: '2-digit',
      minute: '2-digit',
    })
    try {
      await navigator.clipboard.writeText(url)
      toast.success(`価格保証リンクをコピーしました（${expiresStr}まで有効）`)
    } catch {
      toast.error('コピーに失敗しました')
    }
  }

  function handleCsvExport() {
    if (!catalogReady) { toast.info('全件の読み込み完了後に出力できます'); return }
    const headers = ['カテゴリ', 'サブカテゴリ', '商品名', 'カード型番', 'セット型番', '買取価格', '画像URL', '価格表', '相場', '出品数', '掲載元の更新日', '相場の参照先', '取得状況']
    const rows = filteredProducts.map((p) => [
      p.category?.name ?? '',
      p.subcategory?.name ?? '',
      p.name,
      p.model_number ?? '',
      p.set_number ?? '',
      String(p.price),
      p.image_url ?? '',
      p.show_in_price_list ? '表示' : '非表示',
      isIndividualSingle(p) ? String(currentCardrushAmount(rushMarket.quotes[p.id]) ?? '') : p.market_price != null ? String(p.market_price) : '',
      !isIndividualSingle(p) && p.market_listing_count != null ? String(p.market_listing_count) : '',
      (isIndividualSingle(p) ? rushMarket.quotes[p.id]?.sourceUpdated : p.market_price_updated_at) ?? '',
      isIndividualSingle(p) ? 'カードラッシュ買取' : currentMarketReference(p)?.label ?? 'スニダン',
      isIndividualSingle(p) ? currentCardrushAmount(rushMarket.quotes[p.id]) !== null ? '本日更新' : rushMarket.quotes[p.id]?.reason || '本日未取得' : '',
    ])

    const escapeField = (v: string) => {
      if (v.includes(',') || v.includes('"') || v.includes('\n')) {
        return `"${v.replace(/"/g, '""')}"`
      }
      return v
    }

    const csvContent =
      headers.map(escapeField).join(',') + '\n' +
      rows.map((row) => row.map(escapeField).join(',')).join('\n')

    const bom = '\uFEFF'
    const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `商品一覧_${new Date().toLocaleDateString('ja-JP').replace(/\//g, '')}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  function openCreate() {
    setEditing(null)
    setFormName('')
    setFormModelNumber('')
    setFormSetNumber('')
    setFormCategoryId(categories[0]?.id || '')
    setFormSubcategoryId('none')
    setFormPrice(0)
    setFormPriceNoShrink(null)
    setFormSnkrdunkUrl('')
    setFormImageUrl(null)
    setFormCreatePsa10(false)
    setFormBaseProductId(null)
    setBaseSearch('')
    setDialogOpen(true)
  }

  function openEdit(product: Product) {
    setEditing(product)
    setFormName(product.name)
    setFormModelNumber(product.model_number ?? '')
    setFormSetNumber(product.set_number ?? '')
    setFormCategoryId(product.category_id)
    setFormSubcategoryId(product.subcategory_id || 'none')
    setFormPrice(product.price)
    setFormPriceNoShrink(product.price_no_shrink ?? null)
    setFormSnkrdunkUrl(product.snkrdunk_url ?? '')
    setFormImageUrl(product.image_url ?? null)
    setFormCreatePsa10(false)
    setFormBaseProductId(product.base_product_id ?? null)
    setBaseSearch('')
    setDialogOpen(true)
  }

  async function refreshMarketPrices() {
    rushMarket.refresh()
    setRefreshingMarket(true)
    try {
      const res = await fetch('/api/admin/market-prices', { method: 'POST' })
      const data = await res.json()
      if (data.success) {
        toast.success(`相場を${data.updated}件更新しました`)
        if (data.errors?.length) toast.error(`エラー: ${data.errors.slice(0, 3).join(' / ')}`)
        fetchData()
      } else {
        toast.error(`相場の更新に失敗しました: ${data.error ?? ''}`)
      }
    } catch {
      toast.error('相場の更新に失敗しました')
    } finally {
      setRefreshingMarket(false)
    }
  }

  async function refreshMissingPsa10UsualMarketPrices() {
    if (psa10UsualMissingQuoteIds.length === 0) return
    setRefreshingMarket(true)
    try {
      const res = await fetch('/api/admin/market-prices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productIds: psa10UsualMissingQuoteIds }),
      })
      const data = await res.json()
      if (data.success) {
        toast.success(`PSA10「いつもの」の未取得相場を${data.updated}件更新しました`)
        if (data.errors?.length) toast.error(`エラー: ${data.errors.slice(0, 3).join(' / ')}`)
        fetchData()
      } else {
        toast.error(`対象商品の相場更新に失敗しました: ${data.error ?? ''}`)
      }
    } catch {
      toast.error('対象商品の相場更新に失敗しました')
    } finally {
      setRefreshingMarket(false)
    }
  }

  async function resetNonUsualPsa10Prices() {
    setResettingNonUsualPsa10(true)
    try {
      const res = await fetch('/api/admin/psa10-non-usual-prices', { method: 'POST' })
      const data = await res.json()
      if (!res.ok || !data.success) {
        toast.error(data.error ?? 'PSA10の買取価格を更新できませんでした')
        return
      }
      toast.success(`いつものPSA10以外を0円にしました（${data.updated.toLocaleString()}件）`)
      await fetchData()
    } catch {
      toast.error('PSA10の買取価格を更新できませんでした')
    } finally {
      setResettingNonUsualPsa10(false)
    }
  }

  async function repriceUsualPsa10At93Percent() {
    setRepricingUsualPsa10(true)
    try {
      const res = await fetch('/api/admin/psa10-usual-93', { method: 'POST' })
      const data = await res.json()
      if (!res.ok || !data.success) {
        toast.error(data.error ?? `PSA10の一括更新に失敗しました（${data.failed ?? 0}件）`)
        if (data.updated > 0) await fetchData()
        return
      }
      toast.success(`いつものPSA10を相場93％に更新しました（${data.updated.toLocaleString()}件・100円単位切り上げ）`)
      if (data.skippedMissingMarket > 0) toast.info(`相場未取得のため${data.skippedMissingMarket}件は変更していません`)
      await fetchData()
    } catch {
      toast.error('PSA10の一括更新に失敗しました。再読み込みして価格を確認してください')
      await fetchData()
    } finally {
      setRepricingUsualPsa10(false)
    }
  }

  function startInlineImageUpload(productId: string) {
    if (inlineUploadingId) return
    inlineUploadTargetId.current = productId
    inlineImageInputRef.current?.click()
  }

  async function handleInlineImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    const productId = inlineUploadTargetId.current
    e.target.value = ''
    if (!file || !productId || !tenantId || inlineUploadingId) return
    setInlineUploadingId(productId)
    const ext = file.name.split('.').pop()
    const path = `${tenantId}/${crypto.randomUUID()}.${ext}`
    const { error } = await supabase.storage
      .from('product-images')
      .upload(path, file, { upsert: false })
    if (error) {
      toast.error('画像のアップロードに失敗しました')
      setInlineUploadingId(null)
      return
    }
    const { data } = supabase.storage.from('product-images').getPublicUrl(path)
    const { error: updateError } = await supabase
      .from('products')
      .update({ image_url: data.publicUrl })
      .eq('id', productId)
    setInlineUploadingId(null)
    if (updateError) {
      toast.error('画像の保存に失敗しました')
      return
    }
    setImagePreview(current => current?.id === productId ? { ...current, url: data.publicUrl } : current)
    toast.success('画像をアップロードしました')
    fetchData()
  }

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !tenantId) return
    setUploadingImage(true)
    const ext = file.name.split('.').pop()
    const path = `${tenantId}/${crypto.randomUUID()}.${ext}`
    const { error } = await supabase.storage
      .from('product-images')
      .upload(path, file, { upsert: false })
    if (error) {
      toast.error('画像のアップロードに失敗しました')
      setUploadingImage(false)
      return
    }
    const { data } = supabase.storage.from('product-images').getPublicUrl(path)
    setFormImageUrl(data.publicUrl)
    setUploadingImage(false)
    toast.success('画像をアップロードしました')
  }

  // PSA10紐付けフォーム用の派生値
  const psa10SubcategoryIds = useMemo(() => new Set(subcategories.filter(s => s.name === 'PSA10').map(s => s.id)), [subcategories])
  const formPsa10Subcategory = subcategories.find(s => s.category_id === formCategoryId && s.name === 'PSA10')
  const formIsPsa10 = formSubcategoryId !== 'none' && psa10SubcategoryIds.has(formSubcategoryId)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()

    // セット型番は在庫管理システムとの紐付けキーのため未入力なら警告
    if (!formSetNumber.trim()) {
      const ok = confirm('セット型番が未入力です。\nセット型番は在庫管理システムとの自動紐付けに使用されます。\nこのまま保存しますか？')
      if (!ok) return
    }

    if (editing) {
      const updateData: Record<string, unknown> = { name: formName, model_number: formModelNumber || null, set_number: formSetNumber || null, category_id: formCategoryId, subcategory_id: formSubcategoryId === 'none' ? null : formSubcategoryId, price: formPrice, price_no_shrink: formPriceNoShrink, snkrdunk_url: formSnkrdunkUrl.trim() || null }
      if (formImageUrl !== null) updateData.image_url = formImageUrl
      if (formPrice === 0) updateData.show_in_price_list = false
      // 素体リンクはPSA10商品のみ保持（PSA10以外に変更したら解除）
      updateData.base_product_id = formIsPsa10 ? formBaseProductId : null
      const { error } = await supabase
        .from('products')
        .update(updateData)
        .eq('id', editing.id)

      if (error) {
        toast.error(error.message)
        return
      }
      toast.success('商品を更新しました')

      // 素体商品の変更をリンク済みPSA10版へ反映（商品名・型番。画像はPSA10側が未設定の場合のみ）
      if (!formIsPsa10) {
        const linkedPsa10 = products.filter(p => p.base_product_id === editing.id)
        for (const psa of linkedPsa10) {
          const psaUpdate: Record<string, unknown> = { name: `${formName} PSA10`, model_number: formModelNumber || null, set_number: formSetNumber || null }
          if (formImageUrl && !psa.image_url) psaUpdate.image_url = formImageUrl
          const { error: psaError } = await supabase.from('products').update(psaUpdate).eq('id', psa.id)
          if (psaError) toast.error(`PSA10版「${psa.name}」への反映に失敗: ${psaError.message}`)
        }
        if (linkedPsa10.length > 0) toast.success(`PSA10版にも商品名・型番を反映しました（${linkedPsa10.length}件）`)
      }
      fetch('/api/sync-prices-to-chiba', { method: 'POST' })
        .then((r) => r.json())
        .then((data) => {
          if (data.success) toast.success(`千葉にも同期しました（${data.syncCount}件）`)
        })
        .catch(() => toast.error('千葉への同期に失敗しました'))
    } else {
      const { data: created, error } = await supabase
        .from('products')
        .insert({ name: formName, model_number: formModelNumber || null, set_number: formSetNumber || null, category_id: formCategoryId, subcategory_id: formSubcategoryId === 'none' ? null : formSubcategoryId, price: formPrice, price_no_shrink: formPriceNoShrink, snkrdunk_url: formSnkrdunkUrl.trim() || null, show_in_price_list: formPrice > 0, tenant_id: tenantId, ...(formImageUrl !== null ? { image_url: formImageUrl } : {}) })
        .select('id')
        .single()

      if (error) {
        toast.error(error.code === '23505' ? 'この商品名は既に存在します' : error.message)
        return
      }
      toast.success('商品を作成しました')

      // PSA10版の同時作成（素体に紐付け・価格は未設定で開始）
      if (formCreatePsa10 && !formIsPsa10 && formPsa10Subcategory && created) {
        const { error: psaError } = await supabase.from('products').insert({
          name: `${formName} PSA10`,
          model_number: formModelNumber || null,
          set_number: formSetNumber || null,
          category_id: formCategoryId,
          subcategory_id: formPsa10Subcategory.id,
          base_product_id: created.id,
          price: 0,
          show_in_price_list: false,
          tenant_id: tenantId,
          ...(formImageUrl !== null ? { image_url: formImageUrl } : {}),
        })
        if (psaError) toast.error(psaError.code === '23505' ? 'PSA10版は既に存在するため作成をスキップしました' : `PSA10版の作成に失敗: ${psaError.message}`)
        else toast.success('PSA10版も作成しました（価格未設定・スニダンURL設定で相場更新対象になります）')
      }
      fetch('/api/sync-prices-to-chiba', { method: 'POST' }).catch(() => {})
    }

    setDialogOpen(false)
    fetchData()
  }

  async function handleDelete(id: string) {
    const { error } = await supabase.from('products').delete().eq('id', id)
    if (error) {
      toast.error('削除に失敗しました')
      return
    }
    toast.success('商品を削除しました')
    fetchData()
  }

  async function saveInlineUrl(id: string) {
    const url = editingUrlRef.current.trim()
    const { error } = await supabase
      .from('products')
      .update({ snkrdunk_url: url || null })
      .eq('id', id)

    if (error) {
      toast.error('スニダンURLの更新に失敗しました')
      return
    }
    toast.success(url ? 'スニダンURLを設定しました。「相場を更新」で相場を取得できます' : 'スニダンURLを削除しました')
    setEditingUrlId(null)
    fetchData()
  }

  async function saveInlinePrice(id: string) {
    if (priceSaveLock.current) return
    const priceNum = parseInlineProductPrice(editingPriceRef.current)
    if (priceNum === null) { toast.error('0以上の金額を数字で入力してください'); return }
    const original = products.find(p => p.id === id)
    if (!original || !tenantId) { toast.error('商品情報を読み込み直してください'); return }
    if (priceNum === original.price) { setEditingPriceId(null); toast.success('入力済みの金額です'); return }
    priceSaveLock.current = true
    setSavingPrice(true)
    try {
      const updateData: Record<string, unknown> = { price: priceNum }
      if (priceNum === 0) updateData.show_in_price_list = false
      const { data, error } = await supabase.from('products').update(updateData)
        .eq('id', id).eq('tenant_id', tenantId).eq('price', original.price)
        .select('id,price,show_in_price_list,updated_at').abortSignal(AbortSignal.timeout(15000)).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data) {
        // Refresh this row only, so unsaved selections and the draft price are preserved.
        const { data: latest } = await supabase.from('products')
          .select('id,price,show_in_price_list,updated_at')
          .eq('id', id).eq('tenant_id', tenantId).maybeSingle()
        if (!latest) throw new Error('商品情報を取得できません。再読み込みしてください')
        setProducts(prev => prev.map(p => p.id === id ? { ...p, ...latest } : p))
        if (latest.price === priceNum) {
          setEditingPriceId(null)
          toast.success('入力済みの金額です')
          return
        }
        throw new Error(`買取価格が${latest.price.toLocaleString()}円に変更されました。${priceNum.toLocaleString()}円に変更する場合はもう一度保存してください`)
      }
      setProducts(prev => prev.map(p => p.id === id ? { ...p, ...data } : p))
      setEditingPriceId(null)
      toast.success('価格を保存しました')
    } catch (error) {
      toast.error(error instanceof Error && !/abort|timeout/i.test(error.message) ? `保存できませんでした：${error.message}` : '保存結果を確認できませんでした。再読み込みして金額を確認してください')
      return
    } finally {
      priceSaveLock.current = false
      setSavingPrice(false)
    }

    // 千葉への自動同期（東京のみ有効・バックグラウンド）
    fetch('/api/sync-prices-to-chiba', { method: 'POST' })
      .then((r) => r.json())
      .then((data) => {
        if (data.success) toast.success(`千葉にも同期しました（${data.syncCount}件）`)
        else toast.info(`千葉同期: ${JSON.stringify(data)}`)
      })
      .catch((e) => toast.error(`千葉への同期に失敗しました: ${e}`))
  }

  function setInlinePriceDraft(amount: number) {
    const value = String(amount)
    editingPriceRef.current = value
    setEditingPriceValue(value)
  }

  function parseCsv() {
    if (!catalogReady) { toast.info('全件の読み込み完了後に利用できます'); return }
    let lines = csvText.trim().split('\n').filter((l) => l.trim())
    const results: typeof csvPreview = []

    // Skip header row
    if (lines.length > 0 && (lines[0].includes('商品名') || lines[0].includes('カテゴリ') || lines[0].includes('価格'))) {
      lines = lines.slice(1)
    }

    for (const line of lines) {
      // Support: カテゴリ名,サブカテゴリ名,商品名,価格[,価格表,状態] or カテゴリ名,商品名,価格 or 商品名,価格
      const parts = line.split(/[,\t]/).map((s) => s.trim())
      if (parts.length < 2) {
        results.push({ name: parts[0] || '', modelNumber: '', setNumber: '', imageUrl: '', category: '', categoryId: '', subcategory: '', subcategoryId: '', price: 0, isUpdate: false, error: '列が不足しています' })
        continue
      }

      let categoryName = '', subcategoryName = '', name = '', modelNumber = '', setNumber = '', priceStr = '', imageUrl = ''

      if (parts.length >= 7) {
        // カテゴリ名,サブカテゴリ名,商品名,カード型番,セット型番,価格,画像URL[,価格表,状態]
        categoryName = parts[0]
        subcategoryName = parts[1]
        name = parts[2]
        modelNumber = parts[3]
        setNumber = parts[4]
        priceStr = parts[5]
        imageUrl = parts[6]
      } else if (parts.length === 6) {
        // カテゴリ名,サブカテゴリ名,商品名,カード型番,セット型番,価格
        categoryName = parts[0]
        subcategoryName = parts[1]
        name = parts[2]
        modelNumber = parts[3]
        setNumber = parts[4]
        priceStr = parts[5]
      } else if (parts.length === 5) {
        // カテゴリ名,サブカテゴリ名,商品名,カード型番,価格
        categoryName = parts[0]
        subcategoryName = parts[1]
        name = parts[2]
        modelNumber = parts[3]
        priceStr = parts[4]
      } else if (parts.length === 4) {
        // カテゴリ名,サブカテゴリ名,商品名,価格（旧形式互換）
        categoryName = parts[0]
        subcategoryName = parts[1]
        name = parts[2]
        priceStr = parts[3]
      } else if (parts.length === 3) {
        // カテゴリ名,商品名,価格
        categoryName = parts[0]
        name = parts[1]
        priceStr = parts[2]
      } else {
        // 商品名,価格
        name = parts[0]
        priceStr = parts[1]
      }

      const price = priceStr && priceStr.trim() !== '' ? parseInt(priceStr, 10) : 0

      if (!name) { results.push({ name, modelNumber, setNumber, imageUrl, category: categoryName, categoryId: '', subcategory: subcategoryName, subcategoryId: '', price: 0, isUpdate: false, error: '商品名が空です' }); continue }
      if (isNaN(price) || price < 0) { results.push({ name, modelNumber, setNumber, imageUrl, category: categoryName, categoryId: '', subcategory: subcategoryName, subcategoryId: '', price: 0, isUpdate: false, error: '価格が不正です' }); continue }

      // Match category
      let matchedCat = categories[0]
      if (categoryName) {
        const found = categories.find((c) => c.name === categoryName || c.name.includes(categoryName) || categoryName.includes(c.name))
        if (found) {
          matchedCat = found
        } else {
          results.push({ name, modelNumber, setNumber, imageUrl, category: categoryName, categoryId: '', subcategory: subcategoryName, subcategoryId: '', price, isUpdate: false, error: `カテゴリ「${categoryName}」が見つかりません` })
          continue
        }
      } else if (filterCategory !== 'all') {
        matchedCat = categories.find((c) => c.id === filterCategory) || categories[0]
      }

      // Match subcategory
      let matchedSubId = ''
      let matchedSubName = ''
      if (subcategoryName) {
        const found = subcategories.find((s) => s.category_id === matchedCat.id && (s.name === subcategoryName || s.name.includes(subcategoryName) || subcategoryName.includes(s.name)))
        if (found) {
          matchedSubId = found.id
          matchedSubName = found.name
        } else {
          results.push({ name, modelNumber, setNumber, imageUrl, category: matchedCat.name, categoryId: matchedCat.id, subcategory: subcategoryName, subcategoryId: '', price, isUpdate: false, error: `サブカテゴリ「${subcategoryName}」が見つかりません` })
          continue
        }
      }

      // Parse optional columns: 価格表, 状態（位置はカラム数に依存）
      const optStart = parts.length >= 7 ? 7 : parts.length >= 6 ? 6 : parts.length >= 5 ? 5 : 4
      const showInPriceList = parts[optStart] === '表示' ? true : parts[optStart] === '非表示' ? false : undefined
      // 相場列などが混ざっても誤解釈しないよう「有効/無効」のみ受け付ける
      const isActive = parts[optStart + 1] === '無効' ? false : parts[optStart + 1] === '有効' ? true : undefined

      // Check if product already exists (same name + same category)
      const existing = products.find((p) => p.name === name && p.category_id === matchedCat.id)
      const isUpdate = !!existing

      results.push({ name, modelNumber, setNumber, imageUrl, category: matchedCat.name, categoryId: matchedCat.id, subcategory: matchedSubName, subcategoryId: matchedSubId, price, showInPriceList, isActive, isUpdate, error: undefined })
    }

    setCsvPreview(results)
  }

  async function handleCsvImport() {
    if (!catalogReady) return
    const validItems = csvPreview.filter((item) => !item.error)
    if (validItems.length === 0) {
      toast.error('インポートできる商品がありません')
      return
    }

    setCsvImporting(true)

    let insertCount = 0
    let updateCount = 0

    // Assign sort_order based on CSV row order (per category)
    const sortOrderMap = new Map<string, number>()
    for (const item of validItems) {
      const current = sortOrderMap.get(item.categoryId) ?? 0
      sortOrderMap.set(item.categoryId, current + 1)
    }
    // Reset counters for actual assignment
    const sortCounters = new Map<string, number>()

    // Process all items in CSV order to preserve sort_order
    for (const item of validItems) {
      const counter = sortCounters.get(item.categoryId) ?? 0
      const sortOrder = counter + 1
      sortCounters.set(item.categoryId, sortOrder)

      // 画像URLがある場合、Supabaseにアップロード
      let uploadedImageUrl: string | null = null
      if (item.imageUrl) {
        const existing = item.isUpdate ? products.find((p) => p.name === item.name && p.category_id === item.categoryId) : null
        // 既に画像がある商品は上書きしない
        if (!existing?.image_url) {
          try {
            toast.info(`「${item.name}」の画像をアップロード中...`)
            const res = await fetch('/api/upload-image-from-url', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: item.imageUrl }),
            })
            const data = await res.json()
            if (data.publicUrl) {
              uploadedImageUrl = data.publicUrl
            } else {
              toast.error(`「${item.name}」の画像: ${data.error}`)
            }
          } catch {
            toast.error(`「${item.name}」の画像アップロードに失敗`)
          }
        }
      }

      if (item.isUpdate) {
        const existing = products.find((p) => p.name === item.name && p.category_id === item.categoryId)
        if (!existing) continue
        const updateData: Record<string, unknown> = { price: item.price, model_number: item.modelNumber || null, set_number: item.setNumber || null, subcategory_id: item.subcategoryId || null, sort_order: sortOrder }
        if (uploadedImageUrl) updateData.image_url = uploadedImageUrl
        if (item.showInPriceList !== undefined) updateData.show_in_price_list = item.showInPriceList
        else if (item.price === 0) updateData.show_in_price_list = false
        if (item.isActive !== undefined) updateData.is_active = item.isActive
        const { error } = await supabase
          .from('products')
          .update(updateData)
          .eq('id', existing.id)
        if (error) {
          toast.error(`「${item.name}」の更新に失敗: ${error.message}`)
          setCsvImporting(false)
          return
        }
        updateCount++
      } else {
        const { error } = await supabase.from('products').insert({
          name: item.name,
          model_number: item.modelNumber || null,
          set_number: item.setNumber || null,
          category_id: item.categoryId,
          subcategory_id: item.subcategoryId || null,
          price: item.price,
          show_in_price_list: item.showInPriceList ?? item.price > 0,
          is_active: item.isActive ?? true,
          sort_order: sortOrder,
          tenant_id: tenantId,
          ...(uploadedImageUrl ? { image_url: uploadedImageUrl } : {}),
        })
        if (error) {
          toast.error(`「${item.name}」の追加に失敗: ${error.message}`)
          setCsvImporting(false)
          return
        }
        insertCount++
      }
    }

    setCsvImporting(false)

    const msgs = []
    if (insertCount > 0) msgs.push(`${insertCount}件新規追加`)
    if (updateCount > 0) msgs.push(`${updateCount}件更新`)
    toast.success(msgs.join('、'))

    setCsvDialogOpen(false)
    setCsvText('')
    setCsvPreview([])
    fetchData()

    // 千葉への自動同期（東京のみ有効・バックグラウンド）
    fetch('/api/sync-prices-to-chiba', { method: 'POST' })
      .then((r) => r.json())
      .then((data) => {
        if (data.success) toast.success(`千葉にも同期しました（${data.syncCount}件）`)
        else toast.info(`千葉同期: ${JSON.stringify(data)}`)
      })
      .catch((e) => toast.error(`千葉への同期に失敗しました: ${e}`))
  }

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    // Skip header row if it looks like a header
    const lines = text.trim().split('\n')
    const firstLine = lines[0].toLowerCase()
    if (firstLine.includes('商品名') || firstLine.includes('name') || firstLine.includes('カテゴリ')) {
      setCsvText(lines.slice(1).join('\n'))
    } else {
      setCsvText(text)
    }
  }

  function patchVisibility(row: VisibilityRow) {
    visibilityOverrides.current.set(row.id, row)
    setProducts(old => old.map(p => p.id === row.id ? { ...p, show_in_price_list: row.show_in_price_list, auto_closed_at: row.auto_closed_at, updated_at: row.updated_at } : p))
  }

  async function togglePriceList(product: Product, newValue: boolean) {
    if (bulkUpdating || !tenantId || visibilityLocks.current.has(product.id)) return
    try {
      const save = changePriceListVisibility(product, newValue, visibilityLocks.current, patchVisibility, async () => {
        const { data, error } = await supabase.from('products')
          .update(newValue ? { show_in_price_list: true, auto_closed_at: null } : { show_in_price_list: false })
          .eq('tenant_id', tenantId).eq('id', product.id).eq('show_in_price_list', product.show_in_price_list)
          .select('id,show_in_price_list,auto_closed_at,updated_at').single()
        if (error || !data) throw Error(error?.message || '保存結果を確認できませんでした')
        return data
      })
      setVisibilitySaving(new Set(visibilityLocks.current))
      if (await save) toast.success(`価格表を${newValue ? '表示' : '非表示'}にしました`)
    } catch (e) {
      toast.error(`表示設定を保存できませんでした。元に戻しました：${e instanceof Error ? e.message : '通信を確認してください'}`)
    } finally { setVisibilitySaving(new Set(visibilityLocks.current)) }
  }

  function toggleDefaultBuybackSelection(groupKey: string, productId: string, checked: boolean) {
    setDefaultBuybackDraftIds(previous => {
      if (!previous) return previous
      const next = new Map(previous)
      const ids = new Set(next.get(groupKey) ?? defaultBuybackIds?.get(groupKey) ?? [])
      if (checked) ids.add(productId)
      else ids.delete(productId)
      next.set(groupKey, ids)
      return next
    })
  }

  async function saveDefaultBuyback(group: typeof defaultBuybackGroups[number]) {
    if (defaultBuybackBusy || !tenantId || !group.dirty || !defaultBuybackDraftIds) return
    // Use the same group-wide selection as the count, including rows outside the current filter.
    const ids = group.selected.map(product => product.id)
    setSavingDefaultBuyback(true)
    try {
      const response = await fetch('/api/admin/default-buyback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupKey: group.key.slice(0, group.key.lastIndexOf('_')), ids }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || '保存に失敗しました')
      const savedIds = new Set(ids)
      setDefaultBuybackIds(previous => new Map(previous ?? []).set(group.key, savedIds))
      setDefaultBuybackDraftIds(previous => new Map(previous ?? []).set(group.key, new Set(savedIds)))
      toast.success(`${group.label}の選択${ids.length}件を保存しました`)
    } catch (error) {
      toast.error(`いつもの買取商品を保存できませんでした${error instanceof Error ? `: ${error.message}` : ''}`)
    } finally {
      setSavingDefaultBuyback(false)
    }
  }

  async function handleBulkTogglePriceList(show: boolean, savedTargets?: { id: string }[]) {
    if (!catalogReady || !tenantId || visibilityLocks.current.size || bulkUpdating) return
    const targets = savedTargets ?? (show ? bulkShowTargets : filteredProducts)
    const ids = targets.map((p) => p.id)
    if (ids.length === 0) return

    setBulkUpdating(true)
    let updatedCount = 0
    try {
      // PostgREST places the ID filter in the URL; keep each request bounded.
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batchIds = ids.slice(offset, offset + 100)
        let query = supabase.from('products').update({ show_in_price_list: show }).eq('tenant_id', tenantId).in('id', batchIds)
        if (savedTargets) query = query.eq('show_in_price_list', false)
        if (show) query = query.is('auto_closed_at', null).gt('price', 0).eq('is_active', true)
        const { data: updated, error } = await query.select('id,show_in_price_list,auto_closed_at,updated_at')
        if (error) throw error
        for (const row of updated ?? []) visibilityOverrides.current.set(row.id, row)
        const rows = new Map((updated ?? []).map(row => [row.id, row]))
        setProducts(old => old.map(p => rows.has(p.id) ? { ...p, ...rows.get(p.id)! } : p))
        updatedCount += updated?.length ?? 0
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : (error as { message?: string }).message || '不明なエラー'
      toast.error(`${updatedCount}件更新済み。残りの一括更新に失敗しました: ${message}`)
      return
    } finally {
      setBulkUpdating(false)
      setBulkAction(null)
    }
    const skipped = savedTargets ? ids.length - updatedCount : show ? filteredProducts.length - updatedCount : 0
    const msg = `${updatedCount}件を価格表${show ? '表示' : '非表示'}にしました`
    if (savedTargets && skipped > 0) {
      toast.success(`${msg}（状態が変わった${skipped}件は再読み込みして確認してください）`)
    } else {
      toast.success(skipped > 0 ? `${msg}（0円・受付停止中の${skipped}件は非表示のまま）` : msg)
    }
  }

  async function handleDragEnd(event: DragEndEvent) {
    if (!catalogReady || usualBuybackOnly || priceOrder !== 'default') return
    const { active, over } = event
    if (!over || active.id === over.id) return

    const oldIndex = filteredProducts.findIndex((p) => p.id === active.id)
    const newIndex = filteredProducts.findIndex((p) => p.id === over.id)
    if (oldIndex === -1 || newIndex === -1) return

    const draggedProduct = filteredProducts[oldIndex]
    const targetProduct = filteredProducts[newIndex]

    // Only allow drag within same category
    if (draggedProduct.category_id !== targetProduct.category_id) {
      toast.error('カテゴリをまたいだ移動はできません')
      return
    }
    // サブカテゴリ単位でまとめて表示しているため、またいだ移動は不可
    // （所属を変える場合は編集画面でサブカテゴリを変更する）
    if (draggedProduct.subcategory_id !== targetProduct.subcategory_id) {
      toast.error('サブカテゴリをまたいだ移動はできません（編集からサブカテゴリを変更してください）')
      return
    }

    // Reorder siblings in the same category
    const siblings = filteredProducts
      .filter((p) => p.category_id === draggedProduct.category_id)
      .sort((a, b) => a.sort_order - b.sort_order)

    const oldSibIdx = siblings.findIndex((p) => p.id === active.id)
    const newSibIdx = siblings.findIndex((p) => p.id === over.id)
    if (oldSibIdx === -1 || newSibIdx === -1) return

    const reordered = [...siblings]
    const [moved] = reordered.splice(oldSibIdx, 1)
    reordered.splice(newSibIdx, 0, moved)

    // Optimistic update
    const updatedProducts = products.map((p) => {
      const idx = reordered.findIndex((r) => r.id === p.id)
      if (idx !== -1) return { ...p, sort_order: idx }
      return p
    })
    updatedProducts.sort((a, b) => {
      const catA = a.category?.sort_order ?? 0
      const catB = b.category?.sort_order ?? 0
      if (catA !== catB) return catA - catB
      return (a.sort_order ?? 0) - (b.sort_order ?? 0)
    })
    setProducts(updatedProducts as never[])

    // Persist to database
    const updates = reordered.map((p, i) =>
      supabase.from('products').update({ sort_order: i }).eq('id', p.id)
    )
    const results = await Promise.all(updates)
    if (results.some((r) => r.error)) {
      toast.error('並び替えに失敗しました')
      fetchData()
    }
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  )

  const sortableIds = useMemo(() => tableRows.map((r) => r.product.id), [tableRows])

  return (
    <div className="space-y-6">
      <AdminHeader
        title="商品管理"
        description="買取商品の管理"
        actions={
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" onClick={copyPriceLockLink}>
              <LinkIcon className="mr-2 h-4 w-4" />
              価格保証リンクをコピー
            </Button>
            <Button variant="outline" onClick={openBackdateDialog}>
              <LinkIcon className="mr-2 h-4 w-4" />
              過去価格リンクを発行
            </Button>
<Button variant="outline" onClick={syncToChiba} disabled={syncing}>
              <RefreshCw className={`mr-2 h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? '同期中...' : '千葉に同期（シングル・PSA除く）'}
            </Button>
            <Button variant="outline" onClick={refreshMarketPrices} disabled={refreshingMarket}>
              <RefreshCw className={`mr-2 h-4 w-4 ${refreshingMarket ? 'animate-spin' : ''}`} />
              {refreshingMarket ? '相場取得中...' : '相場を更新'}
            </Button>
            <Button variant="outline" onClick={refreshMissingPsa10UsualMarketPrices} disabled={refreshingMarket || psa10UsualMissingQuoteIds.length === 0}>
              <RefreshCw className={`mr-2 h-4 w-4 ${refreshingMarket ? 'animate-spin' : ''}`} />
              PSA10未取得を更新（{psa10UsualMissingQuoteIds.length}件）
            </Button>
            <Button variant="outline" disabled={!catalogReady || rushMarket.busy || rushMarketIds.length === 0} onClick={rushMarket.refresh}>{rushMarket.busy ? 'カードラッシュ取得中…' : 'カードラッシュ相場を再取得'}</Button>
            <CardrushSingleUpdate disabled={!catalogReady} ids={filteredProducts.filter(isIndividualSingle).map(p => p.id)} onApplied={() => { rushMarket.refresh(); void fetchData() }} />
            <Button variant="outline" onClick={handleCsvExport} disabled={!catalogReady}>
              <Download className="mr-2 h-4 w-4" />
              CSVエクスポート
            </Button>
            <AlertDialog open={psa10BulkDialogOpen} onOpenChange={open => { if (!psa10BulkRunning) setPsa10BulkDialogOpen(open) }}>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={!catalogReady || psa10BulkRunning} onClick={() => setPsa10BulkProgress('')}>
                  {psa10BulkRunning ? 'PSA10登録中…' : 'PSA10を一括登録'}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>全シングルにPSA10商品を登録</AlertDialogTitle>
                  <AlertDialogDescription>
                    ポケモンカードの個別シングル全件（C・R・30th等を含み、まとめ商品は除外）を対象にします。既存PSA10は一致が一意のものだけ通常版と紐付け、未登録分は買取価格0円・価格表非表示で追加します。既存商品の価格は変更しません。
                    {psa10BulkProgress && <span className="mt-2 block font-medium text-foreground">{psa10BulkProgress}</span>}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={psa10BulkRunning}>閉じる</AlertDialogCancel>
                  <Button onClick={() => void handleBulkCreatePsa10()} disabled={psa10BulkRunning || !catalogReady || !tenantId}>
                    {psa10BulkRunning ? '処理中…' : '全件を登録する'}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Dialog open={csvDialogOpen} onOpenChange={(open) => { setCsvDialogOpen(open); if (!open) { setCsvText(''); setCsvPreview([]) } }}>
              <DialogTrigger asChild>
                <Button variant="outline" disabled={!catalogReady}>
                  <Upload className="mr-2 h-4 w-4" />
                  CSVインポート
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
                <DialogHeader>
                  <DialogTitle>CSVインポート</DialogTitle>
                </DialogHeader>
                <div className="space-y-4 overflow-y-auto flex-1 min-h-0">
                  <div>
                    <Label>CSVファイルを選択、またはテキストを貼り付け</Label>
                    <p className="text-xs text-muted-foreground mb-2">
                      形式: カテゴリ名,サブカテゴリ名,商品名,カード型番,セット型番,価格,画像URL（型番・画像URL省略可。既存画像は上書きしません）
                    </p>
                    <Input type="file" accept=".csv,.tsv,.txt" onChange={handleCsvFile} className="mb-2" />
                    <Textarea
                      value={csvText}
                      onChange={(e) => setCsvText(e.target.value)}
                      placeholder={"ポケモンカード,鑑定品,リザードンex SAR PSA,217/187,SV8a,175000,https://drive.google.com/...\nポケモンカード,シュリンク付きBOX,インフェルノX,,,14400,\nポケモンカード,リザードンex SAR,15000"}
                      rows={6}
                    />
                  </div>
                  <Button variant="outline" onClick={parseCsv} disabled={!catalogReady || !csvText.trim()}>
                    プレビュー
                  </Button>

                  {csvPreview.length > 0 && (
                    <div className="max-h-80 overflow-y-auto rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>商品名</TableHead>
                            <TableHead>カテゴリ</TableHead>
                            <TableHead>サブカテゴリ</TableHead>
                            <TableHead className="text-right">価格</TableHead>
                            <TableHead>状態</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {csvPreview.map((item, i) => (
                            <TableRow key={i} className={item.error ? 'bg-destructive/5' : item.isUpdate ? 'bg-yellow-50' : ''}>
                              <TableCell className="text-sm">{item.name}</TableCell>
                              <TableCell className="text-sm">{item.category}</TableCell>
                              <TableCell className="text-sm text-muted-foreground">{item.subcategory || '-'}</TableCell>
                              <TableCell className="text-right text-sm">{item.price ? `${item.price.toLocaleString()}円` : '-'}</TableCell>
                              <TableCell>
                                {item.error ? (
                                  <span className="text-xs text-destructive">{item.error}</span>
                                ) : item.isUpdate ? (
                                  <Badge variant="outline" className="text-xs border-yellow-500 text-yellow-700">上書</Badge>
                                ) : (
                                  <Badge variant="outline" className="text-xs">新規</Badge>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>

                {csvPreview.length > 0 && (
                  <div className="flex items-center justify-between border-t pt-4 shrink-0">
                    <p className="text-sm text-muted-foreground">
                      {csvPreview.filter((i) => !i.error).length}件インポート可能
                      {csvPreview.filter((i) => i.error).length > 0 && (
                        <span className="text-destructive ml-2">
                          （{csvPreview.filter((i) => i.error).length}件エラー）
                        </span>
                      )}
                    </p>
                    <Button
                      onClick={handleCsvImport}
                      disabled={csvImporting || csvPreview.filter((i) => !i.error).length === 0}
                    >
                      {csvImporting ? 'インポート中...' : 'インポート実行'}
                    </Button>
                  </div>
                )}
              </DialogContent>
            </Dialog>
            <Link href="/admin/products/bulk-update">
              <Button variant="outline">一括価格更新</Button>
            </Link>
            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
              <DialogTrigger asChild>
                <Button onClick={openCreate}>
                  <Plus className="mr-2 h-4 w-4" />
                  新規商品
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>
                    {editing ? '商品編集' : '新規商品'}
                  </DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="space-y-2">
                    <Label>カテゴリ</Label>
                    <Select value={formCategoryId} onValueChange={(v) => { setFormCategoryId(v); setFormSubcategoryId('none') }}>
                      <SelectTrigger>
                        <SelectValue placeholder="カテゴリを選択" />
                      </SelectTrigger>
                      <SelectContent>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {subcategories.filter((s) => s.category_id === formCategoryId).length > 0 && (
                    <div className="space-y-2">
                      <Label>サブカテゴリ</Label>
                      <Select value={formSubcategoryId} onValueChange={setFormSubcategoryId}>
                        <SelectTrigger>
                          <SelectValue placeholder="サブカテゴリを選択（任意）" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">なし</SelectItem>
                          {subcategories.filter((s) => s.category_id === formCategoryId).map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label>商品名</Label>
                    <Input
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      placeholder="例: リザードンex SAR PSA"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>カード型番</Label>
                    <Input
                      value={formModelNumber}
                      onChange={(e) => setFormModelNumber(e.target.value)}
                      placeholder="例: 217/187"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>セット型番</Label>
                    <Input
                      value={formSetNumber}
                      onChange={(e) => setFormSetNumber(e.target.value)}
                      placeholder="例: SV8a"
                      className={!formSetNumber.trim() ? 'border-amber-400' : undefined}
                    />
                    {!formSetNumber.trim() && (
                      <p className="text-xs text-amber-600">
                        未入力です。在庫管理との自動紐付けに使用されます（BOX等はsv8a・OP-15のような型番）
                      </p>
                    )}
                  </div>
                  {!editing && !formIsPsa10 && formPsa10Subcategory && (
                    <div className="flex items-start gap-2 rounded-md border p-3">
                      <Checkbox
                        id="create_psa10"
                        checked={formCreatePsa10}
                        onCheckedChange={(v) => setFormCreatePsa10(v === true)}
                      />
                      <div className="space-y-1">
                        <Label htmlFor="create_psa10" className="cursor-pointer">PSA10版も同時作成</Label>
                        <p className="text-xs text-muted-foreground">
                          「{formName || '商品名'} PSA10」をPSA10サブカテゴリに作成して素体と紐付けます（価格は未設定で開始）
                        </p>
                      </div>
                    </div>
                  )}
                  {editing && formIsPsa10 && (
                    <div className="space-y-2">
                      <Label>素体シングルとの紐付け</Label>
                      {formBaseProductId ? (
                        <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                          <span className="truncate">{products.find(p => p.id === formBaseProductId)?.name ?? '（別カテゴリの商品）'}</span>
                          <Button type="button" variant="ghost" size="sm" onClick={() => setFormBaseProductId(null)}>解除</Button>
                        </div>
                      ) : (
                        <>
                          <Input
                            value={baseSearch}
                            onChange={(e) => setBaseSearch(e.target.value)}
                            placeholder="素体の商品名で検索..."
                          />
                          {baseSearch.trim() && (
                            <div className="max-h-40 divide-y overflow-y-auto rounded-md border">
                              {products
                                .filter(p => p.category_id === formCategoryId && !psa10SubcategoryIds.has(p.subcategory_id ?? '') && p.name.toLowerCase().includes(baseSearch.trim().toLowerCase()))
                                .slice(0, 10)
                                .map(p => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                                    onClick={() => { setFormBaseProductId(p.id); setBaseSearch('') }}
                                  >
                                    {p.name}
                                  </button>
                                ))}
                            </div>
                          )}
                        </>
                      )}
                      <p className="text-xs text-muted-foreground">
                        紐付けると素体側の商品名・型番の変更が自動反映され、申込フォームで素体のカードからPSA10を選べます
                      </p>
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label>買取価格・シュリンク付き（円）</Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={formPrice === 0 ? '' : formPrice}
                      placeholder="0"
                      onChange={(e) => setFormPrice(Number(e.target.value.replace(/[^0-9]/g, '')) || 0)}
                      onFocus={(e) => e.target.select()}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>買取価格・シュリンク無し（円）<span className="text-muted-foreground text-xs ml-1">任意</span></Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={formPriceNoShrink == null ? '' : formPriceNoShrink}
                      placeholder="未設定"
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^0-9]/g, '')
                        setFormPriceNoShrink(v === '' ? null : Number(v))
                      }}
                      onFocus={(e) => e.target.select()}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>スニダンURL<span className="text-muted-foreground text-xs ml-1">任意・相場比較用</span></Label>
                    <Input
                      value={formSnkrdunkUrl}
                      onChange={(e) => setFormSnkrdunkUrl(e.target.value)}
                      placeholder="例: https://snkrdunk.com/trading-cards/424297"
                    />
                    <p className="text-xs text-muted-foreground">
                      URL設定後に上部の「相場を更新」を押すと取得できます。毎日午前11時にも自動更新され、買取価格は自動では変更されません。
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label>商品画像（SNS画像生成用）</Label>
                    {formImageUrl && (
                      <div className="relative w-20 h-20 rounded border overflow-hidden mb-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={formImageUrl} alt="商品画像" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setFormImageUrl(null)}
                          className="absolute top-0 right-0 bg-destructive text-destructive-foreground text-xs px-1"
                        >
                          ✕
                        </button>
                      </div>
                    )}
                    <Input
                      type="file"
                      accept="image/*"
                      onChange={handleImageUpload}
                      disabled={uploadingImage}
                    />
                    {uploadingImage && <p className="text-xs text-muted-foreground">アップロード中...</p>}
                  </div>
                  <Button type="submit" className="w-full" disabled={uploadingImage}>
                    {editing ? '更新' : '作成'}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      {/* 美品査定受付トグル */}
      <div className="flex items-center justify-between rounded-lg border p-4">
        <div className="space-y-0.5">
          <Label htmlFor="ar_quality_toggle" className="flex items-center gap-2 font-medium">
            <Settings className="h-4 w-4" />
            美品査定受付
          </Label>
          <p className="text-sm text-muted-foreground">
            ONにすると申込フォームに美品査定の選択肢が表示されます
          </p>
        </div>
        <Switch
          id="ar_quality_toggle"
          checked={arQualityEnabled}
          onCheckedChange={async (checked) => {
            setSavingArQuality(true)
            const { error } = await supabase
              .from('app_settings')
              .update({ value: checked ? 'true' : 'false' })
              .eq('key', 'ar_quality_enabled')
            setSavingArQuality(false)
            if (error) {
              toast.error('設定の更新に失敗しました')
              return
            }
            setArQualityEnabled(checked)
            toast.success(checked ? '美品査定受付を有効にしました' : '美品査定受付を無効にしました')
          }}
          disabled={savingArQuality}
        />
      </div>

      <div className="space-y-2 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-medium">いつもの買取商品</p>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="いつもの商品の表示範囲">
            {([
              ['all', 'すべて表示'],
              ['usual', 'いつもの全種類'],
              ['default_single_buyback', 'シングルのいつも'],
              ['default_promo_buyback', 'プロモのいつも'],
              ['default_psa10_buyback', 'PSA10のいつも'],
            ] as const).map(([filter, label]) => (
              <Button
                key={filter}
                variant={usualBuybackFilter === filter ? 'default' : 'outline'}
                size="sm"
                aria-pressed={usualBuybackFilter === filter}
                disabled={filter !== 'all' && defaultBuybackIds === null}
                onClick={() => setUsualBuybackFilter(filter)}
              >
                {label}{filter !== 'all' && `（${filter === 'usual' ? usualBuybackIds.size : usualBuybackIdsByGroup.get(filter)?.size ?? 0}件）`}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">商品一覧の「いつもの」欄で1件ずつ選び、種類ごとに保存します。選択の保存では価格表の公開状態は変わりません。</p>
        {defaultBuybackGroups.map(group => (
          <div key={group.key} className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={defaultBuybackBusy || !group.dirty} onClick={() => void saveDefaultBuyback(group)}>
              {group.label}の選択を保存（{group.selected.length}件）
            </Button>
            <Button size="sm" disabled={defaultBuybackBusy || group.targets.length === 0} onClick={() => void handleBulkTogglePriceList(true, group.targets)}>
              {group.label}を一括オン（{group.targets.length}件）
            </Button>
            {defaultBuybackIds !== null && <span className="text-sm text-muted-foreground">保存済み {group.saved.length}件{group.dirty ? '・未保存の変更あり' : ''}</span>}
          </div>
        ))}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive" size="sm" disabled={!catalogReady || defaultBuybackIds === null || resettingNonUsualPsa10}>
              {resettingNonUsualPsa10 ? '0円に更新中…' : `いつものPSA10以外を0円にする（${nonUsualPsa10PriceCount}件）`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>いつものPSA10以外を0円にしますか？</AlertDialogTitle>
              <AlertDialogDescription>
                保存済みの「いつものPSA10」にチェックがないPSA10商品だけを対象に、買取価格を0円にして価格表を非表示にします。チェック済み商品の価格は変更しません。対象は現在 {nonUsualPsa10PriceCount.toLocaleString()} 件です。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>キャンセル</AlertDialogCancel>
              <AlertDialogAction onClick={() => void resetNonUsualPsa10Prices()} disabled={resettingNonUsualPsa10}>
                0円にする
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm" disabled={!catalogReady || defaultBuybackIds === null || defaultBuybackBusy || repricingUsualPsa10 || psa10UsualMarketCounts.withMarket === 0}>
              {repricingUsualPsa10 ? '93％に更新中…' : `PSA10いつものを相場93％（${psa10UsualMarketCounts.withMarket}件）`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>いつものPSA10を相場の93％に更新しますか？</AlertDialogTitle>
              <AlertDialogDescription>
                保存済みの「いつものPSA10」だけを対象に、取得済み相場の93％を100円単位で切り上げて買取価格に設定します。未取得 {psa10UsualMarketCounts.missingMarket}件は変更しません。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>キャンセル</AlertDialogCancel>
              <AlertDialogAction onClick={() => void repriceUsualPsa10At93Percent()} disabled={repricingUsualPsa10}>
                93％で一括更新
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      {catalogLoading && <div role="status" aria-live="polite" className="rounded-lg border bg-muted/30 px-4 py-3 text-sm">商品を順次読み込み中（{loadedCount.toLocaleString()}件取得済み）。一括変更・CSV出力は全件そろってから利用できます。</div>}
      {catalogLoadError && <div role="alert" className="flex items-center gap-3 rounded-lg border border-amber-300 p-4 text-sm">{catalogLoadError}<Button variant="outline" size="sm" onClick={() => fetchData()}>再試行</Button></div>}
      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 sm:gap-4">
        <div className="relative min-w-64 flex-1 sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="商品名・カード型番・セット型番で検索..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={filterCategory} onValueChange={(v) => { setFilterCategory(v); setFilterSubcategory('all') }}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue placeholder="全カテゴリ" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全カテゴリ</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
          <Select value={singleScope} onValueChange={(value) => { setSingleScope(value); setFilterSeries('all'); setFilterCategory('all'); setFilterSubcategory('all') }}>
            <SelectTrigger aria-label="シングルの区分" className="w-[210px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">すべての商品</SelectItem>
              <SelectItem value="bulk">まとめ買取・最低保証</SelectItem>
              <SelectItem value="individual">個別シングルカード</SelectItem>
            </SelectContent>
          </Select>
          <SingleSeriesPicker options={seriesOptions} value={filterSeries} allowAll label="シングルのシリーズ" onChange={(value) => {
            setFilterSeries(value)
            if (value !== 'all') { setSingleScope('individual'); setFilterCategory('all'); setFilterSubcategory('all') }
          }} />
          <Button variant="outline" asChild><a href="/admin/marketing/image-single?group=bulk">まとめ買取の画像・投稿文</a></Button>
        {filteredSubcategories.length > 0 && (
          <Select value={filterSubcategory} onValueChange={setFilterSubcategory}>
            <SelectTrigger aria-label="サブカテゴリ" className="w-full sm:w-80">
              <SelectValue placeholder="全サブカテゴリ" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全サブカテゴリ</SelectItem>
              {filteredSubcategories.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {filterCategory === 'all'
                    ? `${categories.find((c) => c.id === s.category_id)?.name ?? '未分類'} / ${s.name}`
                    : s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select value={filterRarity} onValueChange={value => { setFilterRarity(value); if (value !== 'all') { setSingleScope('individual'); setFilterCategory('all'); setFilterSubcategory('all') } }}>
          <SelectTrigger aria-label="シングルのレアリティ" className="w-48"><SelectValue placeholder="全レアリティ" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全レアリティ</SelectItem>
            {rarityOptions.map(rarity => <SelectItem key={rarity} value={rarity}>{rarity === UNKNOWN_RARITY ? 'レアリティ未設定' : rarity}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterVisibility} onValueChange={setFilterVisibility}>
          <SelectTrigger aria-label="価格表の表示状態" className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">表示状態：すべて</SelectItem>
            <SelectItem value="shown">表示中のみ</SelectItem>
            <SelectItem value="hidden">非表示のみ</SelectItem>
          </SelectContent>
        </Select>
        <Select value={priceOrder} onValueChange={value => setPriceOrder(value as ProductPriceOrder)}>
          <SelectTrigger aria-label="商品の並び順" className="w-52"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="default">通常の並び順</SelectItem>
            <SelectItem value="price_desc">買取価格：高い順</SelectItem>
            <SelectItem value="price_asc">買取価格：安い順</SelectItem>
            <SelectItem value="rarity">レアリティ順</SelectItem>
          </SelectContent>
        </Select>
        {(priceOrder === 'price_asc' || priceOrder === 'price_desc') && <span className="text-xs text-muted-foreground">価格未設定は末尾</span>}
        <Select value={priceBasis} onValueChange={setPriceBasis}>
          <SelectTrigger aria-label="価格の基準" className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="buyback">買取価格で絞る</SelectItem>
            <SelectItem value="market">スニダン相場で絞る（BOX・PSA等）</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="価格の下限" type="number" min="0" placeholder="下限（円）" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} className="w-32" />
          <span>〜</span>
          <Input aria-label="価格の上限" type="number" min="0" placeholder="上限（円）" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} className="w-32" />
          <Button variant="ghost" size="sm" onClick={() => { setMinPrice(''); setMaxPrice('') }}>価格条件を解除</Button>
        </div>
        <p className="text-sm text-muted-foreground w-full">
          {!catalogReady && '読み込み済みの商品から ' }絞り込み {filteredProducts.length}件 ／ 一括表示対象 {bulkShowTargets.length}件
          （0円・受付停止中は表示対象外。価格帯指定時は価格未取得・0円も除外）
        </p>
        <div className="flex gap-2 sm:ml-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setBulkAction('show')}
            disabled={!catalogReady || bulkUpdating || visibilitySaving.size > 0 || bulkShowTargets.length === 0}
          >
            <Eye className="mr-1 h-4 w-4" />
            まとめて表示
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setBulkAction('hide')}
            disabled={!catalogReady || bulkUpdating || visibilitySaving.size > 0 || filteredProducts.length === 0}
          >
            <EyeOff className="mr-1 h-4 w-4" />
            まとめて非表示
          </Button>
        </div>
        <AlertDialog open={bulkAction !== null} onOpenChange={(open) => { if (!open) setBulkAction(null) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                価格表の一括{bulkAction === 'show' ? '表示' : '非表示'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                現在の絞り込みから{bulkTargetCount}件の商品を価格表に{bulkAction === 'show' ? '表示' : '非表示'}にしますか？
                {bulkAction === 'show' && ` 0円・受付停止中の${filteredProducts.length - bulkShowTargets.length}件は除外します。`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={bulkUpdating}>キャンセル</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => handleBulkTogglePriceList(bulkAction === 'show')}
                disabled={!catalogReady || bulkUpdating}
              >
                {bulkUpdating ? '更新中...' : `${bulkTargetCount}件を${bulkAction === 'show' ? '表示' : '非表示'}にする`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 hidden md:table-cell"></TableHead>
              <TableHead className="w-10 hidden sm:table-cell">画像</TableHead>
              <TableHead>商品名</TableHead>
              <TableHead className="hidden md:table-cell">カード型番</TableHead>
              <TableHead className="hidden lg:table-cell">セット型番</TableHead>
              <TableHead className="hidden sm:table-cell">カテゴリ</TableHead>
              <TableHead className="hidden lg:table-cell">サブカテゴリ</TableHead>
              <TableHead className="w-28">いつもの</TableHead>
              <TableHead className="text-right">買取価格</TableHead>
              <TableHead className="text-right hidden md:table-cell">相場</TableHead>
              <TableHead className="w-20">価格表</TableHead>
              <TableHead className="w-20 sm:w-32 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={12} className="text-center py-8 text-muted-foreground">
                  読み込み中...
                </TableCell>
              </TableRow>
            ) : filteredProducts.length === 0 ? (
              <TableRow>
                <TableCell colSpan={12} className="text-center py-8 text-muted-foreground">
                  {catalogLoading ? '該当商品を読み込み中…' : catalogLoadError ? '商品一覧の読み込みを完了できませんでした' : '商品がありません'}
                </TableCell>
              </TableRow>
            ) : (
              tableRows.map(({ product, psa10 }) => {
                const variantProducts = psa10 ? [product, psa10] : [product]
                return <SortableRow key={product.id} id={product.id} disabled={!catalogReady || usualBuybackOnly || priceOrder !== 'default'}>
                  <TableCell className="hidden md:table-cell">
                    <DragHandle />
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <button
                      type="button"
                      className={product.image_url ? 'cursor-zoom-in hover:opacity-70 transition-opacity' : 'cursor-pointer hover:opacity-70 transition-opacity'}
                      title={product.image_url ? '画像を拡大' : '画像をアップロード'}
                      aria-label={`${product.name}の画像を${product.image_url ? '拡大' : 'アップロード'}`}
                      aria-haspopup={product.image_url ? 'dialog' : undefined}
                      disabled={inlineUploadingId === product.id || (!product.image_url && inlineUploadingId !== null)}
                      onClick={(event) => {
                        if (product.image_url) {
                          previewTriggerRef.current = event.currentTarget
                          setFailedPreviewUrl(null)
                          setImagePreview({ id: product.id, name: product.name, url: product.image_url })
                        } else {
                          startInlineImageUpload(product.id)
                        }
                      }}
                    >
                      {inlineUploadingId === product.id ? (
                        <RefreshCw className="h-5 w-5 text-muted-foreground animate-spin" />
                      ) : product.image_url && product.category?.name === 'ワンピースカード' && product.subcategory?.name === 'プロモカード' ? (
                        <div className="h-8 w-8"><PromoProductImage product={product} alt="" loading="lazy" /></div>
                      ) : product.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.image_url} alt="" loading="lazy" decoding="async" width={32} height={32} className="w-8 h-8 object-cover rounded" />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-muted-foreground/30" />
                      )}
                    </button>
                  </TableCell>
                  <TableCell className="font-medium">
                    <div className="flex flex-col gap-1.5">
                      {variantProducts.map((variant) => (
                        <div key={variant.id} className="min-w-0">
                          {variant === psa10 ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">PSA10</span>
                          ) : (
                            <span>{variant.name}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground hidden md:table-cell">
                    <div className="flex flex-col gap-1.5">{variantProducts.map(variant => <span key={variant.id}>{variant.model_number || '-'}</span>)}</div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground hidden lg:table-cell">
                    <div className="flex flex-col gap-1.5">{variantProducts.map(variant => <span key={variant.id}>{variant.set_number || '-'}</span>)}</div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="outline">{product.category?.name}</Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground hidden lg:table-cell">
                    <div className="flex flex-col gap-1.5">{variantProducts.map(variant => <span key={variant.id}>{variant.subcategory?.name || '-'}</span>)}</div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      {variantProducts.map(variant => defaultBuybackGroups.filter(group => group.matches(variant)).map(group => {
                        const selected = defaultBuybackDraftIds?.get(group.key)?.has(variant.id)
                          ?? defaultBuybackIds?.get(group.key)?.has(variant.id)
                          ?? false
                        return <label key={`${variant.id}-${group.key}`} className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                          <Checkbox
                            checked={selected}
                            disabled={!catalogReady || savingDefaultBuyback || defaultBuybackIds === null}
                            onCheckedChange={checked => toggleDefaultBuybackSelection(group.key, variant.id, checked === true)}
                            aria-label={`${variant.name}をいつもの${group.label}に${selected ? '含める' : '追加'}`}
                          />
                          {group.label}
                        </label>
                      }))}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-col items-end gap-1.5">
                      {variantProducts.map(variant => {
                        const cardrushAmount = currentCardrushAmount(rushMarket.quotes[variant.id])
                        const cardrushExcess = isIndividualSingle(variant) && cardrushAmount !== null && variant.price > cardrushAmount
                          ? variant.price - cardrushAmount
                          : null
                        return <div key={variant.id} className="flex flex-col items-end gap-1">
                        {variant === psa10 && <span className="mr-1 text-[10px] text-muted-foreground">PSA10</span>}
                        {editingPriceId === variant.id ? (
                          <div className="flex flex-col items-end gap-1.5">
                            <div className="flex items-center justify-end gap-1">
                              <Input
                                type="text"
                                inputMode="numeric"
                                value={editingPriceValue}
                                onChange={(e) => { const v = e.target.value; editingPriceRef.current = v; setEditingPriceValue(v) }}
                                aria-label={`${variant.name}の買取価格`}
                                disabled={savingPrice}
                                className="w-24 h-8 text-right"
                                onFocus={(e) => e.target.select()}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void saveInlinePrice(variant.id) }
                                  if (e.key === 'Escape' && !savingPrice) setEditingPriceId(null)
                                }}
                                autoFocus
                              />
                              <span className="text-sm">円</span>
                              <Button type="button" size="sm" disabled={savingPrice} onClick={() => void saveInlinePrice(variant.id)}>{savingPrice ? '保存中…' : '保存'}</Button>
                            </div>
                            <div className="flex max-w-[520px] flex-wrap justify-end gap-1">
                              <Button type="button" size="xs" variant="outline" disabled={savingPrice} onClick={() => setInlinePriceDraft(0)}>0円</Button>
                              {isIndividualSingle(variant) && (
                                <Button type="button" size="xs" variant="outline" disabled={savingPrice || cardrushAmount === null} onClick={() => { if (cardrushAmount !== null) setInlinePriceDraft(cardrushAmount) }}>
                                  カードラッシュ{cardrushAmount === null ? '未取得' : ` ${cardrushAmount.toLocaleString()}円`}
                                </Button>
                              )}
                              {variant.subcategory?.name === 'PSA10' && variant.snkrdunk_url && ([90, 93, 95, 97, 100] as const).map(percent => {
                                const amount = variant.market_price != null && variant.market_price > 0
                                  ? Math.ceil(variant.market_price * percent / 10000) * 100
                                  : null
                                return (
                                  <Button key={percent} type="button" size="xs" variant="outline" disabled={savingPrice || amount === null} onClick={() => { if (amount !== null) setInlinePriceDraft(amount) }}>
                                    {currentMarketReference(variant) ? '参考相場' : 'スニダン'}{percent}%{amount === null ? '' : ` ${amount.toLocaleString()}円`}
                                  </Button>
                                )
                              })}
                            </div>
                            <span className="text-[10px] text-muted-foreground">{parseInlineProductPrice(editingPriceValue) === 0 ? '「保存」で買取価格を0円にして非表示にします。相場は変わりません。' : '相場ボタンは金額を入力欄にセットします。保存で確定（相場からの計算は100円単位で切り上げ）'}</span>
                          </div>
                        ) : (
                          <div className="flex flex-col items-end gap-1">
                            <span
                              className={`cursor-pointer hover:text-primary ${cardrushExcess !== null ? 'font-semibold text-destructive' : ''}`}
                              title={cardrushExcess !== null ? `カードラッシュ相場 ${cardrushAmount!.toLocaleString()}円を ${cardrushExcess.toLocaleString()}円上回っています` : undefined}
                              onClick={() => {
                                setEditingPriceId(variant.id)
                                editingPriceRef.current = String(variant.price)
                                setEditingPriceValue(String(variant.price))
                              }}
                            >
                              {variant.price.toLocaleString()}円
                            </span>
                            {cardrushExcess !== null && (
                              <Badge variant="destructive" className="text-[10px]" aria-label={`カードラッシュ相場より${cardrushExcess.toLocaleString()}円高い`}>
                                相場超過 +{cardrushExcess.toLocaleString()}円
                              </Badge>
                            )}
                          </div>
                        )}
                      </div>
                      })}
                    </div>
                  </TableCell>
                  <TableCell className="text-right hidden md:table-cell">
                    <div className="flex flex-col items-end gap-1.5">
                      {variantProducts.map(variant => {
                        const reference = currentMarketReference(variant)
                        const sourceUrl = reference?.url ?? variant.snkrdunk_url
                        return (
                          <div key={variant.id} className="flex flex-col items-end">
                            {variant === psa10 && <span className="text-[10px] text-muted-foreground">PSA10</span>}
                            {isIndividualSingle(variant) ? (
                              <CardrushMarketCell row={rushMarket.quotes[variant.id]} busy={rushMarket.busy} error={rushMarket.error} refresh={rushMarket.refresh} />
                            ) : singleABQuotes[variant.id] ? (
                              <div className="inline-flex flex-col items-end gap-0.5 whitespace-nowrap text-sm">
                                <span>状態A：{singleABQuotes[variant.id].quote.A.price.toLocaleString()}円</span>
                                <span>状態B：{singleABQuotes[variant.id].quote.B.price.toLocaleString()}円</span>
                                <MarketUpdateStamp date={singleABQuotes[variant.id].quote.checked_at} kind="checked" />
                              </div>
                            ) : editingUrlId === variant.id ? (
                              <Input
                                type="text"
                                placeholder="スニダンURLを貼り付け"
                                value={editingUrlValue}
                                onChange={(e) => { editingUrlRef.current = e.target.value; setEditingUrlValue(e.target.value) }}
                                className="w-40 h-8 text-xs"
                                autoFocus
                                onFocus={(e) => e.target.select()}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') saveInlineUrl(variant.id)
                                  if (e.key === 'Escape') setEditingUrlId(null)
                                }}
                                onBlur={() => saveInlineUrl(variant.id)}
                              />
                            ) : (
                              <span className="inline-flex flex-col items-end gap-0.5">
                                <span className="inline-flex items-center justify-end gap-1.5">
                                  <span
                                    className="cursor-pointer hover:text-primary text-sm"
                                    title={variant.market_price != null
                                      ? `出品数: ${variant.market_listing_count ?? '-'}件\n更新: ${variant.market_price_updated_at ? new Date(variant.market_price_updated_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '-'}\nクリックでURL編集`
                                      : 'クリックでスニダンURLを設定'}
                                    onClick={() => {
                                      setEditingUrlId(variant.id)
                                      editingUrlRef.current = variant.snkrdunk_url || ''
                                      setEditingUrlValue(variant.snkrdunk_url || '')
                                    }}
                                  >
                                    {variant.market_price != null
                                      ? `${variant.market_price.toLocaleString()}円`
                                      : variant.snkrdunk_url
                                        ? <span className="text-muted-foreground/50">未取得</span>
                                        : <span className="text-muted-foreground/50">URL設定</span>}
                                  </span>
                                  {sourceUrl && (
                                    <a href={sourceUrl} target="_blank" rel="noopener noreferrer" title={`${reference?.label ?? 'スニダン'}で開く`} className="text-muted-foreground hover:text-primary" onClick={(e) => e.stopPropagation()}>
                                      <ExternalLink className="h-3.5 w-3.5" />
                                    </a>
                                  )}
                                </span>
                                {variant.market_price != null && <><span className="text-[10px] text-muted-foreground">{reference?.label ?? 'スニダン'}</span><MarketUpdateStamp date={variant.market_price_updated_at} kind="checked" /></>}
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1.5">
                      {variantProducts.map(variant => {
                        const status = psa10VisibilityStatus(variant)
                        const saving = visibilitySaving.has(variant.id)
                        return <div key={variant.id} className="min-w-28">
                          {variant === psa10 && <div className="mb-0.5 text-[10px] text-muted-foreground">PSA10</div>}
                          <div className="flex items-center gap-2">
                            <Switch
                              aria-label={`${variant.name}を価格表に表示`}
                              checked={variant.show_in_price_list}
                              disabled={saving || bulkUpdating}
                              title={status?.reason ?? (!variant.show_in_price_list && variant.auto_closed_at ? 'オンにすると受付を再開します' : '価格表の表示を切り替え')}
                              onCheckedChange={show => togglePriceList(variant, show)}
                            />
                            <span aria-live="polite" className={`whitespace-nowrap text-xs ${variant.show_in_price_list ? 'font-medium text-orange-600' : 'text-muted-foreground'}`}>{saving ? '保存中…' : variant.show_in_price_list ? '表示中' : '非表示'}</span>
                          </div>
                          {status && <div className="mt-1 max-w-44 text-xs text-muted-foreground">{status.reason}</div>}
                          {!variant.show_in_price_list && variant.auto_closed_at && !status && <div className="mt-1 text-xs text-muted-foreground">受付締切・オンで再開</div>}
                        </div>
                      })}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-col items-end gap-1.5">
                      {variantProducts.map(variant => <div key={variant.id} className="flex items-center justify-end gap-1">
                        {variant === psa10 && <span className="mr-1 text-[10px] text-muted-foreground">PSA10</span>}
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${variant.name}を編集`}
                          onClick={() => openEdit(variant)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={`${variant.name}を削除`}>
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>商品を削除</AlertDialogTitle>
                              <AlertDialogDescription>
                                「{variant.name}」を削除しますか？
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>キャンセル</AlertDialogCancel>
                              <AlertDialogAction onClick={() => handleDelete(variant.id)}>
                                削除
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>)}
                    </div>
                  </TableCell>
                </SortableRow>
              })
            )}
          </TableBody>
          </SortableContext>
        </Table>
      </div>
      </DndContext>
      {!loading && filteredProducts.length > 0 && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-muted-foreground">
            {filteredProducts.length}件中 {visibleProducts.length}件表示（{catalogReady ? '検索・一括操作は全該当商品が対象' : '全件読み込み中・件数はまだ確定していません'}）
          </p>
          {visibleProducts.length < filteredProducts.length && (
            <Button variant="outline" onClick={() => setVisibleCount(count => count + 100)}>
              次の100件を表示
            </Button>
          )}
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {filteredProducts.length}件の商品（価格をクリックして編集・画像をクリックして拡大）
      </p>
      {/* 隠しファイル入力（インライン画像アップロード用） */}
      <input
        ref={inlineImageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleInlineImageUpload}
      />

      <Dialog open={imagePreview !== null} onOpenChange={open => { if (!open) setImagePreview(null) }}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          onCloseAutoFocus={event => {
            if (previewTriggerRef.current?.isConnected) {
              event.preventDefault()
              previewTriggerRef.current.focus()
            }
          }}
        >
          {imagePreview && (
            <>
              <DialogHeader>
                <DialogTitle className="pr-6 break-words">{imagePreview.name}</DialogTitle>
                <DialogDescription>商品画像のプレビュー</DialogDescription>
              </DialogHeader>
              {failedPreviewUrl === imagePreview.url ? (
                <p className="py-12 text-center text-sm text-muted-foreground">画像を読み込めませんでした</p>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={imagePreview.url}
                  src={imagePreview.url}
                  alt={imagePreview.name}
                  onError={() => setFailedPreviewUrl(imagePreview.url)}
                  className="mx-auto max-h-[65dvh] max-w-full object-contain"
                />
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={inlineUploadingId !== null}
                  onClick={() => startInlineImageUpload(imagePreview.id)}
                >
                  <Upload className="h-4 w-4" />
                  {inlineUploadingId === imagePreview.id ? 'アップロード中…' : '画像を差し替え'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 過去日時の価格で申し込めるリンクを発行 */}
      <Dialog open={backdateOpen} onOpenChange={setBackdateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>過去価格リンクを発行</DialogTitle>
            <DialogDescription>
              指定した日時点の買取価格で申し込めるリンクを作ります。お客様が申込を忘れて価格が変わってしまった場合に使います。
              リンクは LINE のトークで送ってください。LINE から開くと、以前に本人確認済みのお客様は撮影なしで申込できます。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>価格の基準日時（JST）</Label>
              <Input
                type="datetime-local"
                value={backdateAt}
                onChange={(e) => setBackdateAt(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                例: 前日の最終価格なら「前日 23:00」。90日前まで指定できます。
              </p>
            </div>
            <div className="space-y-2">
              <Label>リンクの有効期間</Label>
              <Select value={backdateDays} onValueChange={setBackdateDays}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1日</SelectItem>
                  <SelectItem value="3">3日</SelectItem>
                  <SelectItem value="7">7日</SelectItem>
                  <SelectItem value="14">14日</SelectItem>
                  <SelectItem value="30">30日</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                期限を過ぎたリンクは最新価格での表示に切り替わります。
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBackdateOpen(false)}>
              キャンセル
            </Button>
            <Button onClick={issueBackdatedLink} disabled={!backdateAt || backdateIssuing}>
              {backdateIssuing ? '発行中...' : 'リンクを発行してコピー'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
