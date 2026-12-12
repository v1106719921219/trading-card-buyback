'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent } from '@/components/ui/card'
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ProductSearchList, PRODUCT_OPTION_COLUMNS, type ProductOption } from '@/components/admin/product-search-list'
import { ArrowLeft, Save, Plus, Trash2, ChevronsUpDown, Copy } from 'lucide-react'
import { fetchAllActiveProducts } from '@/lib/fetch-active-products'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { notifyDiscordInspectionIssue } from '@/lib/discord'
import { getInspectorOptions } from '@/actions/inspection'
import { notifyReductionLine, getOrderLineDisplayName } from '@/actions/orders'
import { reductionMessage } from '@/lib/line-messages'
import type { Order, OrderItem, InspectionStatus } from '@/types/database'
import { getPsaInspectionState } from '@/lib/psa-inspection-state'
import { INSPECTION_STATUSES, INSPECTION_REDUCTION_REASONS_SINGLE, INSPECTION_REDUCTION_REASONS_BOX } from '@/lib/constants'
import { validateCostBands, itemSubtotal, bandsReduction, inspectionBaseSubtotal, inspectionNetTotal, type InspectionCostBand } from '@/lib/inspection-costs'

interface InspectItem {
  id: string
  product_id: string | null
  product_name: string
  unit_price: number
  quantity: number
  _inspected: number | null  // null = 未入力
  _inspected_price: number
  _returned: number
  _isNew: boolean
  _isCustom: boolean
  /** お客様が申込後に追加した明細（申込時の明細と区別する） */
  _certs?: string
  _psa?: boolean
  _addedAt?: string | null
  _costBands: InspectionCostBand[]
  _isBox: boolean
}

const REDUCTION_REASON_SEPARATOR = '・'

function toggleReductionReason(current: string, label: string): string {
  const parts = current.split(REDUCTION_REASON_SEPARATOR).map((s) => s.trim()).filter(Boolean)
  const next = parts.includes(label) ? parts.filter((p) => p !== label) : [...parts, label]
  return next.join(REDUCTION_REASON_SEPARATOR)
}

export default function InspectPage() {
  const params = useParams()
  const router = useRouter()
  const orderId = params.id as string

  const [order, setOrder] = useState<Order | null>(null)
  const [items, setItems] = useState<InspectItem[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [inspectionNotes, setInspectionNotes] = useState('')
  const [products, setProducts] = useState<ProductOption[]>([])
  const [productsLoading, setProductsLoading] = useState(false)
  const [inspectionStatus, setInspectionStatus] = useState<InspectionStatus | ''>('')
  const [arrivalDate, setArrivalDate] = useState('')
  const [openProductSearch, setOpenProductSearch] = useState<string | null>(null)
  const [inspectors, setInspectors] = useState<string[]>([])
  const [inspectorName, setInspectorName] = useState('')
  const [lineDisplayName, setLineDisplayName] = useState<string | null>(null)
  const [lineDisplayNameLoaded, setLineDisplayNameLoaded] = useState(false)

  const isChiba = (process.env.NEXT_PUBLIC_SITE_URL ?? '').includes('chiba')
  const supabase = createClient()

  async function fetchOrder() {
    const orderResult = await supabase
      .from('orders')
      .select('*, order_items(*, products!order_items_product_id_fkey(subcategories(name))), office:offices(name)')
      .eq('id', orderId)
      .single()

    if (orderResult.error || !orderResult.data) {
      toast.error('注文が見つかりません')
      router.push('/admin/orders')
      return
    }

    if (orderResult.data.status !== '発送済') {
      toast.error('発送済の注文のみ検品入力ができます')
      router.push(`/admin/orders/${orderId}`)
      return
    }

    const orderData = orderResult.data as Order
    setOrder(orderData)
    setInspectionNotes(orderData.inspection_notes ?? '')
    setInspectionStatus(orderData.inspection_status ?? '')
    setArrivalDate(orderData.arrival_date ?? '')
    setInspectorName(orderData.inspected_by_name ?? '')
    setItems(
      ((orderResult.data as Order).order_items || []).map((item) => ({
        _certs: (item.psa_cert_numbers ?? []).join("\n"),
        _psa: item.products?.subcategories?.name === "PSA10" || /PSA/i.test(item.product_name),
        _isBox: /BOX|ボックス/i.test(item.products?.subcategories?.name ?? '') || /BOX|ボックス/i.test(item.product_name),
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        unit_price: item.unit_price,
        quantity: item.quantity,
        _inspected: item.inspected_quantity ?? null,
        _inspected_price: item.unit_price,
        _returned: item.returned_quantity ?? 0,
        _isNew: false,
        _isCustom: false,
        _addedAt: item.added_at ?? null,
        _costBands: item.inspection_cost_bands ?? [],
      }))
    )
    setLoading(false)
  }

  // 商品マスタは「商品追加」を押したときに1回だけ読み込む（検品画面を開くたびには取得しない）
  async function loadProducts() {
    if (products.length > 0 || productsLoading) return
    setProductsLoading(true)
    try {
      const activeProducts = await fetchAllActiveProducts<
        ProductOption & { sort_order: number; category: { sort_order: number } | null }
      >(supabase, `${PRODUCT_OPTION_COLUMNS}, sort_order, category:categories(sort_order)`)
      setProducts([...activeProducts].sort((a, b) => {
        const catA = a.category?.sort_order ?? 0
        const catB = b.category?.sort_order ?? 0
        if (catA !== catB) return catA - catB
        return (a.sort_order ?? 0) - (b.sort_order ?? 0)
      }))
    } catch (e) {
      // 失敗を握りつぶすと「読み込み中」のまま候補が出ない。開き直せば再読み込みできる
      toast.error(e instanceof Error ? e.message : '商品を読み込めませんでした')
    } finally {
      setProductsLoading(false)
    }
  }

  useEffect(() => {
    fetchOrder()
  }, [orderId])

  useEffect(() => {
    // 検品者の選択必須化は東京のみ（千葉は従来通り）。選択肢は注文の担当事務所所属スタッフのみ
    if (!isChiba && order) getInspectorOptions(order.office_id).then(setInspectors)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.office_id])

  function updateItem(id: string, field: '_inspected_price' | '_returned', value: number) {
    setItems(items.map((item) =>
      item.id === id ? { ...item, [field]: Math.max(0, value) } : item
    ))
  }

  function updateInspected(id: string, raw: string) {
    setItems(items.map((item) => {
      if (item.id !== id) return item
      if (raw === '') return { ...item, _inspected: null }
      const val = parseInt(raw, 10)
      return { ...item, _inspected: isNaN(val) ? null : Math.max(0, val) }
    }))
  }

  function addItem() {
    loadProducts()
    const newId = `new_${Date.now()}`
    setItems([...items, {
      id: newId,
      product_id: null,
      product_name: '',
      unit_price: 0,
      quantity: 0,
      _inspected: 1,
      _inspected_price: 0,
      _returned: 0,
      _isNew: true,
      _isCustom: false,
      _costBands: [],
      _isBox: false,
    }])
  }

  function selectProduct(itemId: string, productId: string) {
    const product = products.find((p) => p.id === productId)
    if (!product) return
    setItems(items.map((item) =>
      item.id === itemId
        ? { ...item, product_id: productId, product_name: product.name, _inspected_price: product.price }
        : item
    ))
  }

  async function removeItem(id: string, isNew: boolean) {
    if (!isNew) {
      const { error } = await supabase.from('order_items').delete().eq('id', id)
      if (error) {
        toast.error(`商品の削除に失敗しました: ${error.message}`)
        return
      }
    }
    setItems(items.filter((item) => item.id !== id))
  }

  const originalTotal = items
    .filter((i) => !i._isNew)
    .reduce((sum, item) => sum + item.unit_price * item.quantity, 0)

  const inspectedQuantityTotal = items.reduce((sum, item) => sum + (item._inspected ?? 0), 0)

  // 商品ごとの減額は cost bands に保存し、注文の検品小計には減額前の価格を記録する。
  // 支払額を計算する全画面が inspection_discount を差し引くため、ここで減額後小計を保存すると二重控除になる。
  const inspectedSubtotal = items.reduce(
    (sum, item) => sum + inspectionBaseSubtotal(item._inspected_price, Math.max(0, (item._inspected ?? 0) - item._returned)), 0
  )
  const itemCostBandsReduction = items.reduce(
    (sum, item) => sum + bandsReduction(item._inspected_price, item._costBands), 0
  )

  // 既存商品（_isNew=false）が全て入力済みかどうか
  const allInspected = items.filter((i) => !i._isNew).every((i) => i._inspected !== null)

  const psaState = getPsaInspectionState(items)
  const discount = itemCostBandsReduction

  // 商品ごとの減額理由チップの選択内容を、LINE連絡文の「理由」に自動反映する
  const itemReasonLines = items
    .filter((i) => !i._isNew && i._costBands.some((b) => b.reason.trim()))
    .map((i) => {
      const reasons = Array.from(new Set(
        i._costBands.flatMap((b) => b.reason.split(REDUCTION_REASON_SEPARATOR).map((s) => s.trim()).filter(Boolean))
      ))
      return `${i.product_name}: ${reasons.join(REDUCTION_REASON_SEPARATOR)}`
    })
  const lineReasonNote = [...itemReasonLines, inspectionNotes.trim()].filter(Boolean).join('\n')
  const inspectedTotal = inspectionNetTotal(inspectedSubtotal, discount)
  const difference = inspectedTotal - originalTotal

  useEffect(() => {
    // LINE連絡文を使う場面だけ取得する（減額が発生して初めて必要になるため）
    if (lineDisplayNameLoaded || !order || discount <= 0) return
    setLineDisplayNameLoaded(true)
    getOrderLineDisplayName(orderId).then(setLineDisplayName).catch(() => setLineDisplayName(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, discount, lineDisplayNameLoaded])

  async function handleSave(): Promise<boolean> {
    // Validate: 既存商品の検品数量が全て入力済みか
    const uninspected = items.filter((i) => !i._isNew && i._inspected === null)
    if (uninspected.length > 0) {
      toast.error(`${uninspected.length}件の商品の検品数量が未入力です`)
      return false
    }
    // Validate new items
    for (const item of items) {
      if (item._isNew && (!item.product_name || item._inspected_price <= 0)) {
        toast.error('追加商品の商品名と単価を入力してください')
        return false
      }
    }

    for (const item of items) {
      const available = Math.max(0, (item._inspected ?? 0) - item._returned)
      const bandError = item._costBands.length ? validateCostBands(item._inspected_price, available, item._costBands) : null
      if (bandError) { toast.error(`${item.product_name || '追加商品'}：${bandError}`); return false }
    }

    if (discount > inspectedSubtotal) {
      toast.error('商品ごとの減額合計が検品小計を超えています')
      return false
    }

    const allCerts = items.flatMap(i => (i._certs ?? '').split(/\s+/).filter(Boolean))
    if (allCerts.some(c => !/^\d{7,12}$/.test(c)) || new Set(allCerts).size !== allCerts.length) {
      toast.error('PSA鑑定番号は7〜12桁の数字で入力してください。同じ番号は登録できません')
      return false
    }
    for (const item of items) {
      if ((item._certs ?? '').trim().split(/\s+/).filter(Boolean).length > Math.max(0, (item._inspected ?? 0) - item._returned)) {
        toast.error('鑑定番号の数が買取枚数を超えています'); return false
      }
    }
    setSaving(true)

    // Update existing items
    for (const item of items) {
      if (item._isNew) continue
      const { error } = await supabase
        .from('order_items')
        .update({
          inspected_quantity: item._inspected ?? 0,
          unit_price: item._inspected_price,
          returned_quantity: item._returned,
          psa_cert_numbers: (item._certs ?? "").split(/\s+/).filter(Boolean),
          inspection_cost_bands: item._costBands,
        })
        .eq('id', item.id)

      if (error) {
        toast.error(`検品数量の更新に失敗しました: ${error.message}`)
        setSaving(false)
        return false
      }
    }

    // Insert new items
    const newItems = items.filter((i) => i._isNew)
    if (newItems.length > 0) {
      const inserts = newItems.map((item) => ({
        order_id: orderId,
        product_id: item.product_id,
        product_name: item.product_name,
        unit_price: item._inspected_price,
        quantity: 0,
        inspected_quantity: item._inspected,
        returned_quantity: item._returned,
        psa_cert_numbers: (item._certs ?? "").split(/\s+/).filter(Boolean),
        inspection_cost_bands: item._costBands,
        tenant_id: order?.tenant_id,
      }))

      const { error } = await supabase.from('order_items').insert(inserts)
      if (error) {
        toast.error(`追加商品の保存に失敗しました: ${error.message}`)
        setSaving(false)
        return false
      }
    }

    // Update order's inspected_total_amount, discount, notes, and return_status
    // inspected_total_amount は減額前の小計を保存（表示時に inspection_discount を引く）
    const hasReturns = items.some((item) => item._returned > 0)
    const { error } = await supabase
      .from('orders')
      .update({
        inspected_total_amount: inspectedSubtotal,
        inspection_discount: discount,
        inspection_notes: inspectionNotes || null,
        inspection_status: inspectionStatus || null,
        return_status: hasReturns ? '返送待ち' : null,
        ...(isChiba ? { arrival_date: arrivalDate || null } : {}),
      })
      .eq('id', orderId)

    if (error) {
      toast.error(`検品合計の更新に失敗しました: ${error.message}`)
      setSaving(false)
      return false
    }

    toast.success('検品結果を保存しました')
    setSaving(false)

    // 問題ありステータスに初めて変更されたときだけDiscordに通知（既に問題ありなら通知しない）
    if (inspectionStatus === '問題あり' && order && order.inspection_status !== '問題あり') {
      const result = await notifyDiscordInspectionIssue({
        orderId,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        notes: inspectionNotes,
        totalAmount: inspectedTotal,
        officeKey: order.office?.name ?? undefined,
      })
      if (result.success) {
        toast.info('Discordに検品問題を通知しました 📸')
      } else {
        toast.error(`Discord通知失敗: ${result.error}`)
      }
    }

    // Re-fetch to get inserted items with proper IDs
    fetchOrder()
    return true
  }

  async function handleComplete() {
    if (!isChiba && !inspectorName) {
      toast.error('検品者を選択してください')
      return
    }

    if (!psaState.complete) {
      toast.error('PSAの買取枚数分の鑑定番号を読み取ってください'); return
    }
    const saved = await handleSave()
    if (saved === false) return

    const { error } = await supabase
      .from('orders')
      .update({
        status: '検品完了',
        inspection_status: null,
        ...(inspectorName ? { inspected_by_name: inspectorName } : {}),
      })
      .eq('id', orderId)

    if (error) {
      toast.error(`ステータスの変更に失敗しました: ${error.message}`)
      return
    }

    // 減額があればLINE連携済みのお客様へ自動通知
    notifyReductionLine(orderId).catch(() => {})

    toast.success('検品が完了しました')

    const officeId = order?.office_id
    router.push(officeId ? `/admin/offices/${officeId}` : `/admin/orders`)
  }

  if (loading || !order) {
    return <div className="p-8 text-center text-muted-foreground">読み込み中...</div>
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div className="flex items-center gap-3">
        <Link href={order.office_id ? `/admin/offices/${order.office_id}` : '/admin/orders'}>
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <AdminHeader
          title={`検品 - ${order.order_number.replace(/^BB-\d{8}-/, 'BB-')}`}
          description={`${order.customer_name} 様`}
        />
      </div>

      {/* Item cards */}
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">商品一覧（{items.length}件）</h3>
        <Button variant="outline" size="sm" onClick={addItem}>
          <Plus className="mr-1 h-4 w-4" />
          商品追加
        </Button>
      </div>

      <div className="space-y-4">
        {items.map((item, index) => {
          const available = Math.max(0, (item._inspected ?? 0) - item._returned)
          const subtotal = itemSubtotal(item._inspected_price, available, item._costBands)
          const isMismatch = !item._isNew && item._inspected !== null && item._inspected !== item.quantity
          const isUnfilled = !item._isNew && item._inspected === null
          const certState = psaState.items[index]
          const bandError = item._costBands.length ? validateCostBands(item._inspected_price, available, item._costBands) : null
          return (
            <Card key={item.id} className={isMismatch ? 'border-red-400' : isUnfilled ? 'border-amber-400' : ''}>
              <CardContent className="pt-5 pb-4 space-y-4">
                {/* Product name */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    {item._isNew ? (
                      item._isCustom ? (
                        <div className="flex gap-2">
                          <Input
                            type="text"
                            value={item.product_name}
                            onChange={(e) =>
                              setItems(items.map((i) =>
                                i.id === item.id ? { ...i, product_name: e.target.value } : i
                              ))
                            }
                            className="flex-1 h-10 text-base"
                            placeholder="商品名を入力（例: 送料キャッシュバック）"
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0 h-10 text-xs"
                            onClick={() =>
                              setItems(items.map((i) =>
                                i.id === item.id ? { ...i, _isCustom: false, product_id: null, product_name: '', _inspected_price: 0 } : i
                              ))
                            }
                          >
                            一覧から選択
                          </Button>
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <Popover open={openProductSearch === item.id} onOpenChange={(open) => setOpenProductSearch(open ? item.id : null)}>
                            <PopoverTrigger asChild>
                              <Button
                                variant="outline"
                                role="combobox"
                                className="flex-1 justify-between font-normal h-10"
                              >
                                {item.product_id
                                  ? products.find((p) => p.id === item.product_id)?.name ?? '商品を選択'
                                  : '商品を選択'}
                                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                              <ProductSearchList
                                products={products}
                                loading={productsLoading}
                                selectedId={item.product_id}
                                onSelect={(productId) => {
                                  selectProduct(item.id, productId)
                                  setOpenProductSearch(null)
                                }}
                              />
                            </PopoverContent>
                          </Popover>
                          <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0 h-10 text-xs"
                            onClick={() =>
                              setItems(items.map((i) =>
                                i.id === item.id ? { ...i, _isCustom: true, product_id: null, product_name: '', _inspected_price: 0 } : i
                              ))
                            }
                          >
                            任意入力
                          </Button>
                        </div>
                      )
                    ) : (
                      <p className="font-medium text-base">{item.product_name}</p>
                    )}
                    {item._isNew && (
                      <Badge variant="outline" className="mt-1">追加</Badge>
                    )}
                    {item._addedAt && (
                      <Badge
                        variant="outline"
                        className="mt-1 border-amber-400 bg-amber-50 text-amber-800"
                        title={`お客様が申込後に追加（${new Date(item._addedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}）`}
                      >
                        後から追加
                      </Badge>
                    )}
                    {!item._isNew && (
                      <div className="mt-0.5 space-y-0.5">
                        <p className="text-sm text-muted-foreground">
                          単価: {item.unit_price.toLocaleString()}円
                        </p>
                        {item.product_name.includes('AR') && (
                          <p className="text-sm font-medium text-blue-700">
                            申告数量: {item.quantity}個
                          </p>
                        )}
                      </div>
                    )}
                    {isMismatch && (
                      <p className="text-xs text-red-600 font-medium mt-0.5">
                        ⚠ 申告数量（{item.quantity}個）と異なります
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-lg font-bold">{item._inspected !== null ? subtotal.toLocaleString() : '-'}円</p>
                    <p className="text-xs text-muted-foreground">検品後小計</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => removeItem(item.id, item._isNew)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>

                {/* Input fields - grid layout for touch */}
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label className="text-xs text-muted-foreground mb-1 block">検品単価</Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={item._inspected_price || ''}
                      onChange={(e) =>
                        updateItem(item.id, '_inspected_price', Number(e.target.value))
                      }
                      onFocus={(e) => e.target.select()}
                      className="text-right h-12 text-base"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label className={`text-xs mb-1 block font-medium ${isUnfilled ? 'text-amber-600' : isMismatch ? 'text-red-600' : 'text-muted-foreground'}`}>
                      検品数量{isUnfilled && ' ※要入力'}
                    </Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={item._inspected === null ? '' : String(item._inspected)}
                      onChange={(e) => updateInspected(item.id, e.target.value)}
                      onFocus={(e) => e.target.select()}
                      className={`text-right h-12 text-base ${isUnfilled ? 'border-amber-400 bg-amber-50' : isMismatch ? 'border-red-400 bg-red-50' : ''}`}
                      placeholder="未入力"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground mb-1 block">返品数量</Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={item._returned || ''}
                      onChange={(e) =>
                        updateItem(item.id, '_returned', Number(e.target.value))
                      }
                      onFocus={(e) => e.target.select()}
                      className="text-right h-12 text-base"
                      placeholder="0"
                    />
                  </div>
                </div>
                {!item._isNew && (
                  <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-sm font-medium">商品ごとの減額（状態が違う場合は分けて入力）</p>
                    <p className="text-xs text-muted-foreground">対象外のカードは検品単価のままです。ここで入力した減額は下の「減額」欄に自動で合計されます。</p>
                    {item._costBands.map((band, bandIndex) => (
                      <div key={bandIndex} className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">減額対象の枚数</Label>
                          <Input type="text" inputMode="numeric" value={band.quantity || ''} onFocus={(e) => e.target.select()}
                            onChange={(e) => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: i._costBands.map((b, n) => n === bandIndex ? { ...b, quantity: Math.max(0, Number(e.target.value) || 0) } : b) } : i))} />
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground mb-1 block">減額後の1枚単価（円）</Label>
                          <Input type="text" inputMode="numeric" value={band.unit_price || ''} onFocus={(e) => e.target.select()}
                            onChange={(e) => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: i._costBands.map((b, n) => n === bandIndex ? { ...b, unit_price: Math.max(0, Number(e.target.value) || 0) } : b) } : i))} />
                        </div>
                        <div className="sm:col-span-2">
                          <Label className="text-xs text-muted-foreground mb-1 block">減額理由（複数選択可）</Label>
                          <div className="flex flex-wrap gap-1 mb-1">
                            {(item._isBox ? INSPECTION_REDUCTION_REASONS_BOX : INSPECTION_REDUCTION_REASONS_SINGLE).map((label) => {
                              const selected = band.reason.split(REDUCTION_REASON_SEPARATOR).map((s) => s.trim()).includes(label)
                              return (
                                <Button
                                  key={label}
                                  type="button"
                                  size="sm"
                                  variant={selected ? 'default' : 'outline'}
                                  className="h-7 px-2 text-xs"
                                  onClick={() => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: i._costBands.map((b, n) => n === bandIndex ? { ...b, reason: toggleReductionReason(b.reason, label) } : b) } : i))}
                                >
                                  {label}
                                </Button>
                              )
                            })}
                          </div>
                          <Input value={band.reason} placeholder="自由入力・追加編集も可能"
                            onChange={(e) => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: i._costBands.map((b, n) => n === bandIndex ? { ...b, reason: e.target.value } : b) } : i))} />
                        </div>
                        <div className="flex items-end">
                          <Button type="button" variant="ghost" size="sm" onClick={() => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: i._costBands.filter((_, n) => n !== bandIndex) } : i))}>
                            <Trash2 className="mr-1 h-4 w-4" />この減額行を削除
                          </Button>
                        </div>
                      </div>
                    ))}
                    <Button type="button" variant="outline" size="sm" onClick={() => setItems(items.map((i) => i.id === item.id ? { ...i, _costBands: [...i._costBands, { quantity: 1, unit_price: Math.max(0, item._inspected_price - 1), reason: '' }] } : i))}>
                      減額対象を追加
                    </Button>
                    {bandError ? (
                      <p className="text-xs text-destructive">{bandError}</p>
                    ) : item._costBands.length > 0 && (
                      <p className="text-xs">商品減額 {bandsReduction(item._inspected_price, item._costBands).toLocaleString()}円 ／ 商品の減額後小計 {subtotal.toLocaleString()}円</p>
                    )}
                  </div>
                )}
                {(certState.required || certState.optional || !!item._certs) && (
                  <div className={`mt-3 rounded-lg border p-3 ${certState.complete ? 'border-green-200 bg-green-50' : 'border-amber-400 bg-amber-50'}`}>
                    <Label htmlFor={`psa-certs-${item.id}`} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      PSA鑑定番号
                      {certState.required && certState.expected > 0 && <Badge variant="destructive">検品完了時に必須</Badge>}
                      {certState.optional && <Badge variant="secondary">任意</Badge>}
                      <span>{certState.count} / {certState.expected}枚 入力済み</span>
                    </Label>
                    <p id={`psa-help-${item.id}`} className="my-2 text-sm">
                      {certState.message || (certState.optional ? '最低保証品は鑑定番号なしでも検品完了できます。' : '必要な鑑定番号を入力済みです。')}
                      {' '}ケースのラベルにある7〜12桁の鑑定番号を、1行に1枚ずつ入力するかバーコードで読み取ってください。
                    </p>
                    <Textarea id={`psa-certs-${item.id}`} aria-label={`${item.product_name}のPSA鑑定番号`} aria-required={certState.required && certState.expected > 0} aria-invalid={!certState.complete} aria-describedby={`psa-help-${item.id}`} placeholder="例：12345678（1行に1枚）" lang="en" autoComplete="off" value={item._certs ?? ''} onChange={e => setItems(old => old.map(i => i.id === item.id ? {...i, _certs:e.target.value} : i))} />
                  </div>
                )}
              </CardContent>
            </Card>
          )
        })}
      </div>

      {/* Inspection Status, Discount & Notes */}
      <div className={`grid gap-4 grid-cols-1 ${isChiba ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
        <div>
          <Label className="text-sm font-medium mb-1 block">検品進捗</Label>
          <Select
            value={inspectionStatus}
            onValueChange={(v) => setInspectionStatus(v === 'none' ? '' : v as InspectionStatus)}
          >
            <SelectTrigger className="h-12 text-base">
              <SelectValue placeholder="未設定" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">未設定</SelectItem>
              {INSPECTION_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>{s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground mt-1">一時保存時に記録されます</p>
        </div>
        <div>
          <Label className="text-sm font-medium mb-1 block">減額</Label>
          <p className="h-12 flex items-center justify-end text-base font-medium border rounded-md px-3 bg-muted/30">
            {discount > 0 ? `-${discount.toLocaleString()}円` : '0円'}
          </p>
          <p className="text-xs text-muted-foreground mt-1">商品ごとの減額（上の各商品欄）の合計が自動で反映されます。</p>
        </div>
        <div>
          <Label className="text-sm font-medium mb-1 block">検品メモ</Label>
          <Textarea
            value={inspectionNotes}
            onChange={(e) => setInspectionNotes(e.target.value)}
            className="min-h-[48px] text-base resize-none"
            placeholder="減額理由など..."
            rows={2}
          />
        </div>
        {isChiba && (
          <div>
            <Label className="text-sm font-medium mb-1 block">到着日</Label>
            <Input
              type="date"
              value={arrivalDate}
              onChange={(e) => setArrivalDate(e.target.value)}
              className="h-12 text-base"
            />
            <p className="text-xs text-muted-foreground mt-1">荷物の到着日を記録</p>
          </div>
        )}
      </div>

      {discount > 0 && order && (
        <Card>
          <CardContent className="pt-5 pb-4 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <Label className="text-sm font-medium">お客様へのLINE連絡文（コピーしてトークに貼り付け）</Label>
                {lineDisplayName && (
                  <p className="text-xs text-muted-foreground mt-0.5">LINE名: <span className="font-medium text-foreground">{lineDisplayName}</span>（トーク一覧で検索）</p>
                )}
                {lineDisplayNameLoaded && !lineDisplayName && (
                  <p className="text-xs text-muted-foreground mt-0.5">LINE名を取得できませんでした（未連携・ブロック中の可能性）</p>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(
                    reductionMessage(order.order_number, originalTotal, inspectedTotal, lineReasonNote)
                  )
                  toast.success('コピーしました')
                }}
              >
                <Copy className="mr-1 h-4 w-4" />コピー
              </Button>
            </div>
            <Textarea
              readOnly
              value={reductionMessage(order.order_number, originalTotal, inspectedTotal, lineReasonNote)}
              className="min-h-[160px] text-sm resize-none bg-muted/30"
            />
          </CardContent>
        </Card>
      )}

      {/* Summary */}
      <div className="grid gap-4 grid-cols-2 sm:grid-cols-4">
        <Card>
          <CardContent className="pt-5 pb-4">
            <p className="text-xs sm:text-sm text-muted-foreground">申告合計</p>
            <p className="text-lg sm:text-2xl font-bold">{originalTotal.toLocaleString()}円</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4">
            <p className="text-xs sm:text-sm text-muted-foreground">検品小計</p>
            <p className="text-lg sm:text-2xl font-bold">{inspectedSubtotal.toLocaleString()}円</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4">
            <p className="text-xs sm:text-sm text-muted-foreground">減額</p>
            <p className="text-lg sm:text-2xl font-bold text-destructive">
              {discount > 0 ? `-${discount.toLocaleString()}` : '0'}円
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5 pb-4">
            <p className="text-xs sm:text-sm text-muted-foreground">検品後合計</p>
            <p className={`text-lg sm:text-2xl font-bold ${difference < 0 ? 'text-destructive' : ''}`}>
              {inspectedTotal.toLocaleString()}円
            </p>
            {difference !== 0 && (
              <p className={`text-xs ${difference < 0 ? 'text-destructive' : 'text-green-600'}`}>
                申告比 {difference > 0 ? '+' : ''}{difference.toLocaleString()}円
              </p>
            )}
          </CardContent>
        </Card>
        <div className="col-span-full flex items-center justify-between rounded-xl border px-4 py-3">
          <span className="text-sm text-muted-foreground">検品数量合計</span>
          <span className="text-lg font-bold tabular-nums">{inspectedQuantityTotal.toLocaleString('ja-JP')}個</span>
        </div>
      </div>

      {!psaState.complete && (
        <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">PSA鑑定番号の入力が必要です</p>
          {psaState.items.filter(i => !i.complete).map(i => <p key={i.id}>{i.name}：{i.message}</p>)}
          <p className="mt-2">対象商品の「PSA鑑定番号」を入力してください。未入力のまま一時保存できますが、検品完了はできません。</p>
        </div>
      )}
      {/* Actions */}
      <div className="bg-background border-t py-4 -mx-4 px-4 md:-mx-8 md:px-8 flex flex-wrap items-center justify-end gap-3">
        {!allInspected && (
          <p className="text-sm text-amber-600 mr-auto">
            {items.filter((i) => !i._isNew && i._inspected === null).length}件の検品数量が未入力です
          </p>
        )}
        {!isChiba && (
          <div className="flex items-center gap-2">
            <Label className="whitespace-nowrap text-sm">
              検品者 <span className="text-destructive">*</span>
            </Label>
            <Select value={inspectorName} onValueChange={setInspectorName}>
              <SelectTrigger className="w-36">
                <SelectValue placeholder="選択してください" />
              </SelectTrigger>
              <SelectContent>
                {inspectors.map((name) => (
                  <SelectItem key={name} value={name}>{name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <Button variant="outline" size="lg" onClick={handleSave} disabled={saving}>
          <Save className="mr-2 h-4 w-4" />
          一時保存
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button size="lg" disabled={saving || !allInspected || !psaState.complete || (!isChiba && !inspectorName)}>検品完了にする</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>検品を完了しますか？</AlertDialogTitle>
              <AlertDialogDescription>
                検品後合計: {inspectedTotal.toLocaleString()}円
                {difference !== 0 && ` （申告比: ${difference > 0 ? '+' : ''}${difference.toLocaleString()}円）`}
                {!isChiba && `　検品者: ${inspectorName || '未選択'}`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>キャンセル</AlertDialogCancel>
              <AlertDialogAction onClick={handleComplete}>
                検品完了
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

    </div>
  )
}
