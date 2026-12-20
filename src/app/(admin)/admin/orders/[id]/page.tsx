'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { RevisionHistory } from '@/components/admin/line-estimates'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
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
import { ArrowLeft, ClipboardCheck, Clock, MapPin, Truck, ShieldCheck, ExternalLink, FileDown, Trash2, AlertTriangle, Pencil, Plus, ChevronsUpDown, IdCard, Sparkles, ArrowRightLeft } from 'lucide-react'
import { addTrackingNumber, deleteOrder, updateOrderItemQuantities, updateBuybackType, updateOrderOffice, addOrderItem, approveOrder } from '@/actions/orders'
import { getOrderKycInfo } from '@/actions/kyc'
import { downloadInspectionPdf } from '@/actions/payments'
import { PaperKycPanel } from '@/components/admin/paper-kyc-panel'
import { CorporateInfoPanel } from '@/components/admin/corporate-info-panel'
import { corporateRoleLabel, isCorporateOrder } from '@/lib/corporate-display'
import { CashPaymentCard } from '@/components/admin/cash-payment-card'
import { ChatItemsImport } from '@/components/admin/chat-items-import'
import { deleteOrderItem } from '@/actions/order-item-import'
import { OrderItemsMove, OrderItemMoveHistory } from '@/components/admin/order-items-move'
import { createClient } from '@/lib/supabase/client'
import { normalizeTrackingNumber, trackingBadgeClass } from '@/lib/yamato-status'
import { fetchAllUuidRows } from '@/lib/fetch-all-rows'
import { STATUS_TRANSITIONS, STATUS_REVERT, STATUS_COLORS, BUYBACK_TYPE_LABELS, BUYBACK_TYPE_COLORS, INSPECTION_STATUS_COLORS } from '@/lib/constants'
import { toast } from 'sonner'
import { paymentStatusLabel } from '@/lib/payment-display'
import type { Order, OrderItem, OrderStatusHistory, OrderStatus, Office, UserRole, BuybackType, InspectionStatus } from '@/types/database'

export default function OrderDetailPage() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const orderId = params.id as string
  // 事務所ページから開いた場合のみ事務所の注文一覧に戻る（?from=office）
  const fromOffice = searchParams.get('from') === 'office'

  const [order, setOrder] = useState<Order | null>(null)
  const [items, setItems] = useState<OrderItem[]>([])
  const [history, setHistory] = useState<OrderStatusHistory[]>([])
  const [office, setOffice] = useState<Office | null>(null)
  const [loading, setLoading] = useState(true)
  const [newStatus, setNewStatus] = useState<string>('')
  const [notes, setNotes] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const [newTrackingNumber, setNewTrackingNumber] = useState('')
  const [addingTracking, setAddingTracking] = useState(false)
  const [changingStatus, setChangingStatus] = useState(false)
  const [revertingStatus, setRevertingStatus] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [userRole, setUserRole] = useState<UserRole | null>(null)
  const [userProfile, setUserProfile] = useState<{ id: string; display_name: string } | null>(null)

  interface OrderKycInfo {
    identityMethod: string | null
    identityVerifiedAt: string | null
    kycId: string | null
    kycStatus: string | null
    documentLabel: string | null
    rejectionReason: string | null
    aiReview: {
      verdict: 'pass' | 'needs_review'
      summary: string
      concerns: string[]
    } | null
    autoApproved: boolean
    images: { label: string; url: string }[]
  }
  const [kycInfo, setKycInfo] = useState<OrderKycInfo | null>(null)

  // 検品者必須化・検品完了の直接変更制限は東京のみ（千葉は従来通り）
  const isChiba = (process.env.NEXT_PUBLIC_SITE_URL ?? '').includes('chiba')
  const [duplicateOrders, setDuplicateOrders] = useState<{ id: string; order_number: string; status: string; created_at: string; total_amount: number }[]>([])
  const [editingQuantities, setEditingQuantities] = useState(false)
  const [editItems, setEditItems] = useState<{ id: string; quantity: number; unit_price: number }[]>([])
  const [savingQuantities, setSavingQuantities] = useState(false)
  const [savingBuybackType, setSavingBuybackType] = useState(false)
  const [offices, setOffices] = useState<Office[]>([])
  const [savingOffice, setSavingOffice] = useState(false)
  const [products, setProducts] = useState<ProductOption[]>([])
  const [productsLoading, setProductsLoading] = useState(false)
  const [addingItem, setAddingItem] = useState(false)
  const [newItemProductId, setNewItemProductId] = useState('')
  const [newItemQuantity, setNewItemQuantity] = useState('1')
  const [productSearchOpen, setProductSearchOpen] = useState(false)
  const [savingNewItem, setSavingNewItem] = useState(false)
  // LINE のやりとりを貼り付けて明細をまとめて登録する欄を開いているか
  const [importingChat, setImportingChat] = useState(false)
  // 明細を別の注文へ移す欄を開いているか
  const [movingItems, setMovingItems] = useState(false)
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null)

  const supabase = createClient()

  async function fetchOrder() {
    // ユーザーロール取得
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('id, role, display_name')
        .eq('id', user.id)
        .single()
      if (profile) {
        setUserRole(profile.role as UserRole)
        setUserProfile({ id: profile.id, display_name: profile.display_name })
      }
    }

    const [orderResult, historyResult] = await Promise.all([
      supabase
        .from('orders')
        .select('*, order_items(*)')
        .eq('id', orderId)
        .single(),
      supabase
        .from('order_status_history')
        .select('*')
        .eq('order_id', orderId)
        .order('changed_at', { ascending: true }),
    ])

    if (orderResult.error || !orderResult.data) {
      toast.error('注文が見つかりません')
      router.push('/admin/orders')
      return
    }

    const orderData = orderResult.data as Order
    setOrder(orderData)
    setItems(orderData.order_items || [])
    setNotes(orderResult.data.notes || '')
    setHistory((historyResult.data || []) as OrderStatusHistory[])

    // 重複注文チェック: 同じ顧客名＋同じ合計金額の別注文を検索
    const { data: dupes } = await supabase
      .from('orders')
      .select('id, order_number, status, created_at, total_amount')
      .eq('customer_name', orderData.customer_name)
      .eq('total_amount', orderData.total_amount)
      .neq('id', orderId)
      .order('created_at', { ascending: false })
      .limit(10)
    setDuplicateOrders(dupes || [])

    // Fetch offices list and current office
    const { data: allOffices } = await supabase
      .from('offices')
      .select('*')
      .eq('is_active', true)
      .order('name')
    if (allOffices) setOffices(allOffices as Office[])

    if (orderData.office_id) {
      const currentOffice = (allOffices || []).find((o: Office) => o.id === orderData.office_id)
      if (currentOffice) setOffice(currentOffice as Office)
    }

    setLoading(false)
    // 書類画像の署名URL取得を待たずに注文・紙の承認欄を表示する。
    try {
      const kycResult = await getOrderKycInfo(orderId)
      setKycInfo(kycResult.data ? kycResult.data as OrderKycInfo : null)
    } catch {
      setKycInfo(null)
    }
  }

  useEffect(() => {
    fetchOrder()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId])

  async function handleStatusChange() {
    if (!newStatus || !order || changingStatus) return
    setChangingStatus(true)

    // 検品完了への直接変更はadminのみ（それ以外は検品入力を通る）。実行者を検品者として記録する（東京のみ）
    const update: Record<string, unknown> = { status: newStatus }
    if (!isChiba && newStatus === '検品完了' && userProfile) {
      update.inspected_by = userProfile.id
      update.inspected_by_name = userProfile.display_name
    }

    const { error } = await supabase
      .from('orders')
      .update(update)
      .eq('id', orderId)

    setChangingStatus(false)
    if (error) {
      toast.error(`ステータス変更に失敗しました: ${error.message}`)
      return
    }

    toast.success(`ステータスを「${newStatus}」に変更しました`)
    setNewStatus('')
    fetchOrder()
  }

  async function handleRevertStatus() {
    if (!order || revertingStatus) return
    const revertTo = STATUS_REVERT[order.status as OrderStatus]
    if (!revertTo) return
    if (order.status === '振込済' && userRole !== 'admin') {
      toast.error('振込済から検品完了に戻せるのは管理者のみです')
      return
    }
    setRevertingStatus(true)

    const { error } = await supabase
      .from('orders')
      .update({ status: revertTo })
      .eq('id', orderId)

    setRevertingStatus(false)
    if (error) {
      toast.error(`ステータスの変更に失敗しました: ${error.message}`)
      return
    }

    toast.success(`ステータスを「${revertTo}」に戻しました`)
    fetchOrder()
  }

  async function handleApprove() {
    if (!order || changingStatus) return
    setChangingStatus(true)

    const result = await approveOrder(orderId)

    setChangingStatus(false)
    if (result.error) {
      toast.error(`承認に失敗しました: ${result.error}`)
      return
    }

    toast.success('注文を承認しました')
    fetchOrder()
  }

  async function handleDelete() {
    if (!order || deleting) return
    setDeleting(true)
    const result = await deleteOrder(orderId)
    if (result.error) {
      toast.error(result.error)
      setDeleting(false)
      return
    }
    toast.success('注文を削除しました')
    router.push('/admin/orders')
  }

  async function handleSaveNotes() {
    setSavingNotes(true)
    const { error } = await supabase
      .from('orders')
      .update({ notes })
      .eq('id', orderId)

    setSavingNotes(false)
    if (error) {
      toast.error('メモの保存に失敗しました')
      return
    }
    toast.success('メモを保存しました')
  }

  async function handleAddTrackingNumber() {
    if (!order || !newTrackingNumber.trim()) return
    setAddingTracking(true)
    const result = await addTrackingNumber(order.order_number, newTrackingNumber.trim())
    setAddingTracking(false)
    if (result.error) {
      toast.error(result.error)
      return
    }
    toast.success('追跡番号を追加しました')
    setNewTrackingNumber('')
    fetchOrder()
  }

  async function handleDownloadPdf() {
    const result = await downloadInspectionPdf(orderId)
    if (result.error || !result.data) {
      toast.error(result.error ?? 'PDF生成に失敗しました')
      return
    }
    const byteArray = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))
    const blob = new Blob([byteArray], { type: 'application/pdf' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = result.filename
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleStartEditQuantities() {
    setEditItems(items.map((item) => ({ id: item.id, quantity: item.quantity, unit_price: item.unit_price })))
    setEditingQuantities(true)
  }

  function handleCancelEditQuantities() {
    setEditingQuantities(false)
    setEditItems([])
  }

  async function handleSaveQuantities() {
    setSavingQuantities(true)
    const result = await updateOrderItemQuantities(orderId, editItems)
    setSavingQuantities(false)
    if (result.error) {
      toast.error(result.error)
      return
    }
    toast.success('申告数量を更新しました')
    setEditingQuantities(false)
    setEditItems([])
    fetchOrder()
  }

  // 商品マスタは「商品追加」を開いたときに1回だけ読み込む（注文を開くたびには取得しない）
  async function loadProducts() {
    if (products.length > 0 || productsLoading) return
    setProductsLoading(true)
    try {
      // 商品は数万件ある。id の範囲を 4 つに分けて並行で読む（1 本ずつ読むと数分かかる）
      const { data, error } = await fetchAllUuidRows<ProductOption>((after, size, lower, upper) => {
        let query = supabase.from('products').select(PRODUCT_OPTION_COLUMNS).eq('is_active', true).gte('id', lower).order('id').limit(size)
        if (upper) query = query.lt('id', upper)
        if (after) query = query.gt('id', after)
        return query as unknown as PromiseLike<{ data: ProductOption[] | null; error: unknown }>
      }, { size: 1000 })
      if (error || !data) throw new Error(error instanceof Error && error.message ? error.message : '商品を読み込めませんでした')
      setProducts(data.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ja', { numeric: true })))
    } catch (e) {
      // 失敗を握りつぶすと「読み込み中」のまま候補が出ない。開き直せば再読み込みできる
      toast.error(e instanceof Error ? e.message : '商品を読み込めませんでした')
    } finally {
      setProductsLoading(false)
    }
  }

  // 入力中は空欄も許容し（1を消して打ち直せるように）、追加時に1以上の整数かを確認する
  const newItemQuantityNum = Number(newItemQuantity.normalize('NFKC').trim())
  const newItemQuantityValid = Number.isInteger(newItemQuantityNum) && newItemQuantityNum >= 1

  async function handleAddItem() {
    if (!newItemProductId || !newItemQuantityValid) return
    const product = products.find((p) => p.id === newItemProductId)
    if (!product) return
    setSavingNewItem(true)
    const result = await addOrderItem(orderId, {
      product_id: product.id,
      product_name: product.name,
      unit_price: product.price,
      quantity: newItemQuantityNum,
    })
    setSavingNewItem(false)
    if (result.error) {
      toast.error(result.error)
      return
    }
    toast.success('商品を追加しました')
    setAddingItem(false)
    setNewItemProductId('')
    setNewItemQuantity('1')
    fetchOrder()
  }

  // 明細の行を消す（仮の商品や入れ間違いの取り消し）。検品前の注文に限る
  async function handleDeleteItem(itemId: string, productName: string) {
    if (deletingItemId) return
    if (!window.confirm(`「${productName}」を明細から削除します。よろしいですか？`)) return
    setDeletingItemId(itemId)
    try {
      const result = await deleteOrderItem(orderId, itemId)
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success('商品を削除しました')
      setEditingQuantities(false)
      setEditItems([])
      fetchOrder()
    } catch {
      toast.error('削除結果を確認できませんでした。画面を再読み込みしてください')
    } finally {
      setDeletingItemId(null)
    }
  }

  async function handleOfficeChange(value: string) {
    setSavingOffice(true)
    const result = await updateOrderOffice(orderId, value)
    setSavingOffice(false)
    if (result.error) {
      toast.error(`事務所の変更に失敗しました: ${result.error}`)
      return
    }
    toast.success('到着事務所を変更しました')
    fetchOrder()
  }

  async function handleBuybackTypeChange(value: string) {
    setSavingBuybackType(true)
    const buybackType = value === 'none' ? null : (value as BuybackType)
    const result = await updateBuybackType(orderId, buybackType)
    setSavingBuybackType(false)
    if (result.error) {
      toast.error(`買取種別の変更に失敗しました: ${result.error}`)
      return
    }
    toast.success('買取種別を変更しました')
    fetchOrder()
  }

  if (loading || !order) {
    return <div className="p-8 text-center text-muted-foreground">読み込み中...</div>
  }

  // 検品完了への直接変更はadminのみ（東京のみ）。それ以外のスタッフは検品入力画面（検品者選択必須）を通す
  const allowedTransitions = (STATUS_TRANSITIONS[order.status as OrderStatus] || []).filter(
    (s) => s !== '振込済' && (isChiba || s !== '検品完了' || userRole === 'admin')
  )

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href={fromOffice && order.office_id ? `/admin/offices/${order.office_id}` : '/admin/orders'}>
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <AdminHeader
          title={order.order_number}
          actions={
            <div className="flex items-center gap-2">
              {order.status === '発送済' && (
                <Link href={`/admin/orders/${orderId}/inspect`}>
                  <Button variant="outline">
                    <ClipboardCheck className="mr-2 h-4 w-4" />
                    検品入力
                  </Button>
                </Link>
              )}
              {(['検品完了', '振込済'] as OrderStatus[]).includes(order.status as OrderStatus) && (
                <Link href={`/admin/orders/${orderId}/verify`}>
                  <Button variant="outline">
                    <ShieldCheck className="mr-2 h-4 w-4" />
                    検品確認
                  </Button>
                </Link>
              )}
              {(['検品完了', '振込済', '振込確認済'] as OrderStatus[]).includes(order.status as OrderStatus) && (
                <Button variant="outline" onClick={handleDownloadPdf}>
                  <FileDown className="mr-2 h-4 w-4" />
                  査定結果PDF
                </Button>
              )}
              {order.buyback_type && (
                <Badge className={`text-sm px-3 py-1 ${BUYBACK_TYPE_COLORS[order.buyback_type]}`}>
                  {BUYBACK_TYPE_LABELS[order.buyback_type]}
                </Badge>
              )}
              <Badge className={`text-sm px-3 py-1 ${STATUS_COLORS[order.status as OrderStatus]}`}>
                {paymentStatusLabel(order)}
              </Badge>
              {order.inspection_status && (
                <Badge className={`text-sm px-3 py-1 ${INSPECTION_STATUS_COLORS[order.inspection_status as InspectionStatus]}`}>
                  {order.inspection_status}
                </Badge>
              )}
            </div>
          }
        />
      </div>

      {/* 重複注文アラート */}
      {duplicateOrders.length > 0 && (
        <div className="rounded-lg border border-orange-300 bg-orange-50 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-orange-600 mt-0.5 shrink-0" />
            <div className="space-y-2">
              <p className="font-medium text-orange-800">
                重複の可能性がある注文が {duplicateOrders.length} 件あります
              </p>
              <p className="text-sm text-orange-700">
                同じ顧客名・同じ合計金額の注文です。重複振込にご注意ください。
              </p>
              <div className="flex flex-wrap gap-2">
                {duplicateOrders.map((d) => (
                  <Link
                    key={d.id}
                    href={`/admin/orders/${d.id}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-orange-300 bg-white px-3 py-1.5 text-sm font-medium text-orange-800 hover:bg-orange-100 transition-colors"
                  >
                    {d.order_number}
                    <Badge variant="outline" className="text-xs">
                      {d.status}
                    </Badge>
                    <span className="text-xs text-orange-600">
                      ({new Date(d.created_at).toLocaleDateString('ja-JP')})
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Main content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Order items */}
          <Card>
            <CardHeader>
              <CardTitle>注文明細</CardTitle>
              <RevisionHistory id={orderId}/>
              {!editingQuantities && !addingItem && !importingChat && !movingItems && (() => {
                const postInspectionStatuses: OrderStatus[] = ['検品完了', '振込済', '振込確認済']
                const isPostInspection = postInspectionStatuses.includes(order.status as OrderStatus)
                const canEdit = !isPostInspection || (userRole && ['admin', 'manager'].includes(userRole))
                const canAddItem = (['申込', '発送済'] as OrderStatus[]).includes(order.status as OrderStatus)
                return (
                  <div data-slot="card-action" className="flex gap-2">
                    {(canAddItem || order.status === '承認待ち') && (
                      <Button variant="outline" size="sm" onClick={() => { setImportingChat(true); loadProducts() }}>
                        <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                        LINEから読み取り
                      </Button>
                    )}
                    {(canAddItem || order.status === '承認待ち') && items.some((i) => i.inspected_quantity == null) && (
                      <Button variant="outline" size="sm" onClick={() => setMovingItems(true)}>
                        <ArrowRightLeft className="mr-1.5 h-3.5 w-3.5" />
                        別の注文へ移す
                      </Button>
                    )}
                    {canAddItem && (
                      <Button variant="outline" size="sm" onClick={() => { setAddingItem(true); loadProducts() }}>
                        <Plus className="mr-1.5 h-3.5 w-3.5" />
                        商品追加
                      </Button>
                    )}
                    {canEdit && (
                      <Button variant="outline" size="sm" onClick={handleStartEditQuantities}>
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        編集
                      </Button>
                    )}
                  </div>
                )
              })()}
            </CardHeader>
            <CardContent>
              {order.items_pending && items.length === 0 && (
                <div className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                  持ち込みの申込です。商品がまだ入力されていません。来店後に「LINEから読み取り」または「商品追加」で買取内容を登録してください。
                </div>
              )}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>商品名</TableHead>
                    <TableHead className="text-right">単価</TableHead>
                    <TableHead className="text-right">申告数量</TableHead>
                    {items.some((i) => i.inspected_quantity != null) && (
                      <TableHead className="text-right">検品数量</TableHead>
                    )}
                    {items.some((i) => (i.returned_quantity ?? 0) > 0) && (
                      <TableHead className="text-right">返品数量</TableHead>
                    )}
                    <TableHead className="text-right">小計</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">
                        {item.product_name}
                        {item.added_at && (
                          <Badge
                            variant="outline"
                            className="ml-2 border-amber-400 bg-amber-50 text-amber-800"
                            title={`お客様が申込後に追加（${new Date(item.added_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}）`}
                          >
                            後から追加
                          </Badge>
                        )}
                        {/* 編集中だけ、検品前の行を消せる（仮の商品や入れ間違いの取り消し用） */}
                        {editingQuantities && item.inspected_quantity == null && (['承認待ち', '申込', '発送済'] as OrderStatus[]).includes(order.status as OrderStatus) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="ml-2 h-7 px-2 text-destructive hover:text-destructive"
                            disabled={deletingItemId !== null}
                            onClick={() => handleDeleteItem(item.id, item.product_name)}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            {deletingItemId === item.id ? '削除中...' : '削除'}
                          </Button>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {editingQuantities ? (
                          <div className="flex items-center justify-end gap-1">
                            <Input
                              type="text"
                              inputMode="numeric"
                              className="w-28 text-right"
                              value={editItems.find((e) => e.id === item.id)?.unit_price ?? item.unit_price}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => {
                                const val = parseInt(e.target.value.replace(/,/g, ''), 10)
                                setEditItems((prev) =>
                                  prev.map((ei) =>
                                    ei.id === item.id ? { ...ei, unit_price: isNaN(val) ? 0 : val } : ei
                                  )
                                )
                              }}
                            />
                            <span className="text-sm">円</span>
                          </div>
                        ) : (
                          `${item.unit_price.toLocaleString()}円`
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {editingQuantities ? (
                          <Input
                            type="text"
                            inputMode="numeric"
                            className="w-20 ml-auto text-right"
                            value={editItems.find((e) => e.id === item.id)?.quantity ?? item.quantity}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => {
                              const val = parseInt(e.target.value, 10)
                              setEditItems((prev) =>
                                prev.map((ei) =>
                                  ei.id === item.id ? { ...ei, quantity: isNaN(val) ? 0 : val } : ei
                                )
                              )
                            }}
                          />
                        ) : (
                          item.quantity
                        )}
                      </TableCell>
                      {items.some((i) => i.inspected_quantity != null) && (
                        <TableCell className="text-right">
                          {item.inspected_quantity != null ? (
                            <span className={item.inspected_quantity !== item.quantity ? 'text-destructive font-medium' : ''}>
                              {item.inspected_quantity}
                            </span>
                          ) : '-'}
                        </TableCell>
                      )}
                      {items.some((i) => (i.returned_quantity ?? 0) > 0) && (
                        <TableCell className="text-right">
                          {(item.returned_quantity ?? 0) > 0 ? (
                            <span className="text-destructive font-medium">
                              {item.returned_quantity}
                            </span>
                          ) : '-'}
                        </TableCell>
                      )}
                      <TableCell className="text-right font-medium">
                        {(item.unit_price * ((item.inspected_quantity ?? item.quantity) - (item.returned_quantity ?? 0))).toLocaleString()}円
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell colSpan={3 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-right font-bold">
                      合計
                    </TableCell>
                    <TableCell className="text-right font-bold text-lg">
                      {(order.inspected_total_amount ?? order.total_amount).toLocaleString()}円
                    </TableCell>
                  </TableRow>
                  {order.inspection_discount > 0 && (
                    <>
                      <TableRow>
                        <TableCell colSpan={3 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-right text-sm text-muted-foreground">
                          減額
                        </TableCell>
                        <TableCell className="text-right text-sm text-destructive">
                          -{order.inspection_discount.toLocaleString()}円
                        </TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell colSpan={3 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-right font-bold">
                          振込金額
                        </TableCell>
                        <TableCell className="text-right font-bold text-lg">
                          {((order.inspected_total_amount ?? order.total_amount) - order.inspection_discount).toLocaleString()}円
                        </TableCell>
                      </TableRow>
                    </>
                  )}
                  {order.inspection_discount > 0 && (
                    <TableRow>
                      <TableCell colSpan={4 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-sm">
                        お客様の選択: {
                          order.reduction_decision === 'accept_discount' ? <span className="text-emerald-700 font-medium">減額内容で買取を希望</span>
                          : order.reduction_decision === 'return_items' ? <span className="text-destructive font-medium">着払いで返送を希望</span>
                          : <span className="text-muted-foreground">未回答（お客様のLINEにてご案内中）</span>
                        }
                      </TableCell>
                    </TableRow>
                  )}
                  {order.inspected_total_amount != null && order.inspected_total_amount !== order.total_amount && (
                    <TableRow>
                      <TableCell colSpan={3 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-right text-sm text-muted-foreground">
                        申告時合計
                      </TableCell>
                      <TableCell className="text-right text-sm text-muted-foreground line-through">
                        {order.total_amount.toLocaleString()}円
                      </TableCell>
                    </TableRow>
                  )}
                  {order.inspection_notes && (
                    <TableRow>
                      <TableCell colSpan={4 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-sm text-muted-foreground">
                        検品メモ: {order.inspection_notes}
                      </TableCell>
                    </TableRow>
                  )}
                  {order.inspected_by_name && (
                    <TableRow>
                      <TableCell colSpan={4 + (items.some((i) => i.inspected_quantity != null) ? 1 : 0) + (items.some((i) => (i.returned_quantity ?? 0) > 0) ? 1 : 0)} className="text-sm text-muted-foreground">
                        検品者: {order.inspected_by_name}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              {editingQuantities && (
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={handleCancelEditQuantities} disabled={savingQuantities}>
                    キャンセル
                  </Button>
                  <Button onClick={handleSaveQuantities} disabled={savingQuantities}>
                    {savingQuantities ? '保存中...' : '保存'}
                  </Button>
                </div>
              )}
              {order.line_chat_note && (
                <details className="mt-4 rounded-md border p-3 text-sm">
                  <summary className="cursor-pointer font-medium">明細のもとになった LINE のやりとり</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{order.line_chat_note}</pre>
                </details>
              )}
              <OrderItemMoveHistory orderId={orderId} refreshKey={`${order.updated_at}:${items.length}`} />
              {movingItems && (
                <OrderItemsMove
                  orderId={orderId}
                  orderNumber={order.order_number}
                  items={items}
                  onClose={() => setMovingItems(false)}
                  onMoved={() => { setMovingItems(false); fetchOrder() }}
                />
              )}
              {importingChat && (
                <ChatItemsImport
                  orderId={orderId}
                  products={products}
                  productsLoading={productsLoading}
                  onClose={() => setImportingChat(false)}
                  onRegistered={() => { setImportingChat(false); fetchOrder() }}
                />
              )}
              {addingItem && (
                <div className="mt-4 rounded-lg border p-4 space-y-3">
                  <p className="text-sm font-medium">商品を追加</p>
                  <div className="flex gap-2 items-end">
                    <div className="flex-1">
                      <Popover open={productSearchOpen} onOpenChange={setProductSearchOpen}>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            role="combobox"
                            aria-expanded={productSearchOpen}
                            className="w-full justify-between font-normal"
                          >
                            {newItemProductId
                              ? (() => {
                                  const p = products.find((p) => p.id === newItemProductId)
                                  return p ? `${p.name}（${p.price.toLocaleString()}円）` : '商品を選択'
                                })()
                              : '商品を選択'}
                            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                          <ProductSearchList
                            products={products}
                            loading={productsLoading}
                            selectedId={newItemProductId}
                            onSelect={(productId) => {
                              setNewItemProductId(productId)
                              setProductSearchOpen(false)
                            }}
                          />
                        </PopoverContent>
                      </Popover>
                    </div>
                    <div className="w-24">
                      <Input
                        type="text"
                        inputMode="numeric"
                        min={1}
                        value={newItemQuantity}
                        onChange={(e) => setNewItemQuantity(e.target.value)}
                        onFocus={(e) => e.target.select()}
                        placeholder="数量"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => { setAddingItem(false); setNewItemProductId(''); setNewItemQuantity('1') }}
                      disabled={savingNewItem}
                    >
                      キャンセル
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleAddItem}
                      disabled={savingNewItem || !newItemProductId || !newItemQuantityValid}
                    >
                      {savingNewItem ? '追加中...' : '追加'}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Customer info */}
          <Card>
            <CardHeader>
              <CardTitle>{isCorporateOrder(order) ? 'お客様情報（申込者）' : 'お客様情報'}</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[120px_1fr] gap-3 text-sm">
                <dt className="text-muted-foreground">お名前</dt>
                <dd>{order.customer_name}</dd>
                {isCorporateOrder(order) && (
                  <>
                    <dt className="text-muted-foreground">申込者の立場</dt>
                    <dd>{order.corporate_name}の{corporateRoleLabel(order.corporate_applicant_role)}</dd>
                  </>
                )}
                {order.customer_line_name && (
                  <>
                    <dt className="text-muted-foreground">LINE登録名</dt>
                    <dd>{order.customer_line_name}</dd>
                  </>
                )}
                <dt className="text-muted-foreground">LINE連携</dt>
                <dd>
                  {order.line_user_id ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <Badge className="bg-green-100 text-green-800">連携済み</Badge>
                      <span className="font-mono text-xs text-muted-foreground break-all">
                        {order.line_user_id}
                      </span>
                    </span>
                  ) : (
                    <Badge variant="outline" className="text-muted-foreground">未連携</Badge>
                  )}
                </dd>
                <dt className="text-muted-foreground">メール</dt>
                <dd>{order.customer_email}</dd>
                {order.customer_phone && (
                  <>
                    <dt className="text-muted-foreground">電話番号</dt>
                    <dd>{order.customer_phone}</dd>
                  </>
                )}
                {order.customer_birth_date && (
                  <>
                    <dt className="text-muted-foreground">生年月日</dt>
                    <dd>{order.customer_birth_date}</dd>
                  </>
                )}
                {order.customer_occupation && (
                  <>
                    <dt className="text-muted-foreground">{isCorporateOrder(order) ? '役職' : '職業'}</dt>
                    <dd>{order.customer_occupation}</dd>
                  </>
                )}
                {order.customer_prefecture && (
                  <>
                    <dt className="text-muted-foreground">都道府県</dt>
                    <dd>{order.customer_prefecture}</dd>
                  </>
                )}
                {order.customer_address && (
                  <>
                    <dt className="text-muted-foreground">住所</dt>
                    <dd>{order.customer_address}</dd>
                  </>
                )}
                <dt className="text-muted-foreground">適格請求書発行</dt>
                <dd>
                  {order.customer_not_invoice_issuer ? 'なし' : 'あり'}
                  {order.invoice_issuer_number && (
                    <span className="ml-1 font-mono text-xs">({order.invoice_issuer_number})</span>
                  )}
                </dd>
                {order.customer_identity_method && (
                  <>
                    <dt className="text-muted-foreground">本人確認方法</dt>
                    <dd>
                      {order.customer_identity_method}
                      {order.identity_verified_at && (
                        <span className="ml-1.5 inline-block rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-medium text-green-800">
                          確認済み {new Date(order.identity_verified_at).toLocaleDateString('ja-JP')}
                        </span>
                      )}
                    </dd>
                  </>
                )}
              </dl>
            </CardContent>
          </Card>

          {/* 法人申込: 法人情報と登記簿の確認（個人の申込では表示されない） */}
          <CorporateInfoPanel order={order} role={userRole} onSaved={fetchOrder} />

          {/* Bank info */}
          <Card>
            <CardHeader>
              <CardTitle>振込先口座</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[120px_1fr] gap-3 text-sm">
                <dt className="text-muted-foreground">銀行名</dt>
                <dd>{order.bank_name}</dd>
                <dt className="text-muted-foreground">支店名</dt>
                <dd>{order.bank_branch}</dd>
                <dt className="text-muted-foreground">口座種別</dt>
                <dd>{order.bank_account_type}</dd>
                <dt className="text-muted-foreground">口座番号</dt>
                <dd>{order.bank_account_number}</dd>
                <dt className="text-muted-foreground">口座名義</dt>
                <dd>{order.bank_account_holder}</dd>
              </dl>
            </CardContent>
          </Card>

          {/* Tracking number */}
          {(order.tracking_number || order.status !== '申込') && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Truck className="h-4 w-4" />
                  追跡番号
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {order.tracking_number && (
                  <div className="space-y-2">
                    {order.tracking_number.split('\n').filter(Boolean).map((tn, i) => {
                      const ts = order.tracking_statuses?.[normalizeTrackingNumber(tn)]
                      return (
                      <div key={i} className="flex flex-wrap items-center gap-3">
                        <p className="font-mono text-lg">{tn}</p>
                        {ts && (
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${trackingBadgeClass(ts.status)}`}>
                            {ts.status}
                          </span>
                        )}
                        {ts?.last_event && (
                          <span className="text-xs text-muted-foreground">最終更新 {ts.last_event}</span>
                        )}
                        <a
                          href={`https://jizen.kuronekoyamato.co.jp/jizen/servlet/crjz.b.NQ0010?id=${tn}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                        >
                          ヤマト追跡
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      )
                    })}
                  </div>
                )}
                {order.status !== '申込' && (
                  <div className="flex gap-2">
                    <Input
                      value={newTrackingNumber}
                      onChange={(e) => setNewTrackingNumber(e.target.value)}
                      placeholder="追跡番号を追加"
                      className="flex-1"
                    />
                    <Button
                      onClick={handleAddTrackingNumber}
                      disabled={addingTracking || !newTrackingNumber.trim()}
                      size="sm"
                    >
                      {addingTracking ? '追加中...' : '追加'}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Shipping office */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MapPin className="h-4 w-4" />
                宛先
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {offices.length > 1 && (
                <Select
                  value={order.office_id || ''}
                  onValueChange={handleOfficeChange}
                  disabled={savingOffice}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="事務所を選択" />
                  </SelectTrigger>
                  <SelectContent>
                    {offices.map((o) => (
                      <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {office && (
                <dl className="grid grid-cols-[120px_1fr] gap-3 text-sm">
                  <dt className="text-muted-foreground">宛名</dt>
                  <dd>買取スクエア</dd>
                  <dt className="text-muted-foreground">郵便番号</dt>
                  <dd>〒{office.postal_code}</dd>
                  <dt className="text-muted-foreground">住所</dt>
                  <dd>{office.address}</dd>
                  {office.phone && (
                    <>
                      <dt className="text-muted-foreground">電話番号</dt>
                      <dd>{office.phone}</dd>
                    </>
                  )}
                </dl>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          <CashPaymentCard order={order} role={userRole} onSaved={fetchOrder} />
          {/* Status change */}
          {order.status === '承認待ち' && (
            <Card className="border-purple-200 bg-purple-50">
              <CardHeader>
                <CardTitle className="text-purple-800">承認待ち</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-purple-700">
                  LINE未経由の申込です。内容を確認の上、承認してください。<br />
                  承認するとお客様に申込完了のLINEが送信されます。
                </p>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button className="w-full bg-purple-600 hover:bg-purple-700" disabled={changingStatus}>
                      {changingStatus ? '承認中...' : '承認する（申込に変更）'}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>この注文を承認しますか？</AlertDialogTitle>
                      <AlertDialogDescription>
                        承認すると「申込」ステータスに変更され、お客様が追跡番号を入力・発送できるようになります。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>キャンセル</AlertDialogCancel>
                      <AlertDialogAction onClick={handleApprove}>
                        承認する
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </CardContent>
            </Card>
          )}

          {allowedTransitions.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>ステータス変更</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <Select value={newStatus} onValueChange={setNewStatus}>
                  <SelectTrigger>
                    <SelectValue placeholder="変更先を選択" />
                  </SelectTrigger>
                  <SelectContent>
                    {allowedTransitions.map((s) => (
                      <SelectItem key={s} value={s}>{s}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button className="w-full" disabled={!newStatus || changingStatus}>
                      {changingStatus ? '変更中...' : 'ステータスを変更'}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>ステータスを変更しますか？</AlertDialogTitle>
                      <AlertDialogDescription>
                        「{paymentStatusLabel(order)}」から「{newStatus}」に変更します。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>キャンセル</AlertDialogCancel>
                      <AlertDialogAction onClick={handleStatusChange}>
                        変更する
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </CardContent>
            </Card>
          )}

          {/* ステータスを戻す（振込済→検品完了はadminのみ: 二重振込防止・DBトリガーでも強制） */}
          {userRole && STATUS_REVERT[order.status as OrderStatus] &&
            (order.status !== '振込済' || userRole === 'admin') && (
            <Card className="border-amber-300">
              <CardHeader>
                <CardTitle className="text-sm text-amber-700">ステータスを戻す</CardTitle>
              </CardHeader>
              <CardContent>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" className="w-full border-amber-300 text-amber-700 hover:bg-amber-50" disabled={revertingStatus}>
                      {revertingStatus ? '変更中...' : `「${STATUS_REVERT[order.status as OrderStatus]}」に戻す`}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>ステータスを戻しますか？</AlertDialogTitle>
                      <AlertDialogDescription>
                        「{paymentStatusLabel(order)}」から「{STATUS_REVERT[order.status as OrderStatus]}」に戻します。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>キャンセル</AlertDialogCancel>
                      <AlertDialogAction onClick={handleRevertStatus}>
                        戻す
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </CardContent>
            </Card>
          )}

          {/* 買取種別 */}
          <Card>
            <CardHeader>
              <CardTitle>買取種別</CardTitle>
            </CardHeader>
            <CardContent>
              <Select
                value={order.buyback_type ?? 'none'}
                onValueChange={handleBuybackTypeChange}
                disabled={savingBuybackType}
              >
                <SelectTrigger>
                  <SelectValue placeholder="未設定" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">未設定</SelectItem>
                  <SelectItem value="ar_quality">AR美品</SelectItem>
                  <SelectItem value="minimum_guarantee">最低保証</SelectItem>
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          {/* 本人確認（eKYC） */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IdCard className="h-4 w-4" />
                本人確認
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {order.kyc_deferred && !order.identity_verified_at && <p className="rounded border border-amber-300 bg-amber-50 p-3">本人確認待ち（仮受付）。商品・申込内容は保存済みです。承認完了まで支払いできません。</p>}
              <div className="flex flex-wrap items-center gap-1.5">
                <span>{kycInfo?.identityMethod ?? order.customer_identity_method ?? '未選択'}</span>
                {kycInfo?.identityVerifiedAt ? (
                  <Badge className="bg-green-100 text-green-800">
                    {kycInfo.autoApproved ? 'AI自動承認' : '確認済み'}
                  </Badge>
                ) : kycInfo?.kycStatus === 'processing' ? (
                  <Badge className="bg-amber-100 text-amber-800">要確認</Badge>
                ) : kycInfo?.kycStatus === 'pending' ? (
                  <Badge className="bg-yellow-100 text-yellow-800">アップロード待ち</Badge>
                ) : kycInfo?.kycStatus === 'rejected' ? (
                  <Badge className="bg-red-100 text-red-800">否認</Badge>
                ) : null}
              </div>

              {kycInfo?.aiReview && (
                <div className={`rounded-md border p-2 text-xs ${
                  kycInfo.aiReview.verdict === 'pass'
                    ? 'border-green-200 bg-green-50 text-green-800'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}>
                  <p className="font-medium">
                    AI判定: {kycInfo.aiReview.verdict === 'pass' ? '問題なし' : '要人間確認'}
                  </p>
                  <p>{kycInfo.aiReview.summary}</p>
                  {kycInfo.aiReview.concerns.length > 0 && (
                    <ul className="mt-1 list-disc pl-4">
                      {kycInfo.aiReview.concerns.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {kycInfo?.images && kycInfo.images.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {kycInfo.images.map((img) => (
                    <a key={img.label} href={img.url} target="_blank" rel="noreferrer" className="block text-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.url} alt={img.label} className="h-16 rounded border object-cover" />
                      <span className="text-[10px] text-muted-foreground">{img.label}</span>
                    </a>
                  ))}
                </div>
              )}

              {kycInfo?.kycStatus === 'rejected' && kycInfo.rejectionReason && (
                <p className="text-xs text-destructive">否認理由: {kycInfo.rejectionReason}</p>
              )}

              <PaperKycPanel order={order} role={userRole} onSaved={fetchOrder} />
              {kycInfo?.kycId ? (
                <Link href={`/admin/kyc/${kycInfo.kycId}`} className="inline-block">
                  <Button variant="outline" size="sm">
                    <ExternalLink className="mr-1 h-3 w-3" />
                    本人確認の詳細を開く
                  </Button>
                </Link>
              ) : !order.identity_verified_at ? (
                <p className="text-xs text-muted-foreground">書類のアップロードはまだありません</p>
              ) : null}
            </CardContent>
          </Card>

          {/* Notes */}
          <Card>
            <CardHeader>
              <CardTitle>メモ</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="内部メモを入力..."
                rows={4}
              />
              <Button
                variant="outline"
                className="w-full"
                onClick={handleSaveNotes}
                disabled={savingNotes}
              >
                {savingNotes ? '保存中...' : 'メモを保存'}
              </Button>
            </CardContent>
          </Card>

          {/* Status history */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="h-4 w-4" />
                ステータス履歴
              </CardTitle>
            </CardHeader>
            <CardContent>
              {history.length === 0 ? (
                <p className="text-sm text-muted-foreground">履歴がありません</p>
              ) : (
                <div className="space-y-3">
                  {history.map((h) => (
                    <div key={h.id} className="flex gap-3">
                      <div className="flex flex-col items-center">
                        <div className="w-2 h-2 rounded-full bg-primary mt-2" />
                        <div className="w-0.5 flex-1 bg-border" />
                      </div>
                      <div className="pb-3">
                        <div className="flex items-center gap-2">
                          {h.old_status && (
                            <>
                              <Badge variant="outline" className="text-xs">{h.old_status}</Badge>
                              <span className="text-xs">→</span>
                            </>
                          )}
                          <Badge className={`text-xs ${STATUS_COLORS[h.new_status as OrderStatus]}`}>
                            {h.new_status}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">
                          {new Date(h.changed_at).toLocaleString('ja-JP')}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 削除ボタン（admin/managerのみ） */}
          {userRole && ['admin', 'manager'].includes(userRole) && (
            <Card className="border-destructive/50">
              <CardContent className="pt-6">
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" className="w-full" disabled={deleting}>
                      <Trash2 className="mr-2 h-4 w-4" />
                      {deleting ? '削除中...' : 'この注文を削除'}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>注文を削除しますか？</AlertDialogTitle>
                      <AlertDialogDescription>
                        注文「{order.order_number}」を完全に削除します。この操作は取り消せません。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>キャンセル</AlertDialogCancel>
                      <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                        削除する
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

    </div>
  )
}
