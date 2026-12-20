'use client'
import { notice as chibaNotice } from '@/lib/square-line/estimate'

import { useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AlertTriangle, CheckCircle, Minus, Package, Plus, Search, Trash2, Truck } from 'lucide-react'
import { Footer } from '@/components/public/footer'
import { Header } from '@/components/public/header'
import {
  getOrderByOrderNumber,
  getOrderWithItems,
  submitTrackingNumber,
  addTrackingNumber,
  updateOrderItems,
} from '@/actions/orders'
import { getActiveProducts } from '@/actions/products'
import { getEkycRolloutEnabled } from '@/actions/kyc'
import { initLiff } from '@/lib/liff-client'
import { CorporateRegistryStatus } from '@/components/public/corporate-registry-status'
import type { Office, Product } from '@/types/database'

interface EditableItem {
  product_id: string
  product_name: string
  unit_price: number
  quantity: number
}

function CompleteContent() {
  const searchParams = useSearchParams()
  const orderNumber = searchParams.get('order_number')
  const officeId = searchParams.get('office_id')
  // 持ち込み買取（商品なしの申込）。発送・追跡番号・商品編集の案内は出さず、来店の案内だけにする
  const isWalkIn = searchParams.get('walkin') === '1'
  const [office, setOffice] = useState<Office | null>(null)
  const [trackingNumber, setTrackingNumber] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const [orderStatus, setOrderStatus] = useState<string | null>(null)
  const [existingTrackingNumber, setExistingTrackingNumber] = useState<string | null>(null)
  const [kycWaiting, setKycWaiting] = useState(false)
  const [identityMethod, setIdentityMethod] = useState<string | null>(null)
  const [ekycRollout, setEkycRollout] = useState(false)

  useEffect(() => {
    getEkycRolloutEnabled().then(setEkycRollout)
  }, [])

  // Order items state
  const [orderItems, setOrderItems] = useState<EditableItem[]>([])
  const [originalItems, setOriginalItems] = useState<EditableItem[]>([])
  const [itemsLoading, setItemsLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState('')

  // Product selection dialog
  const [showProductDialog, setShowProductDialog] = useState(false)
  const [products, setProducts] = useState<Product[]>([])
  const [productsLoading, setProductsLoading] = useState(false)
  const [productSearch, setProductSearch] = useState('')

  // 送付先は通常のAPI（並列・即時）で取得。Server Actionの直列実行に巻き込まれず速く表示される
  useEffect(() => {
    if (officeId) {
      fetch(`/api/offices/${officeId}`)
        .then((r) => r.json())
        .then((data) => { if (data) setOffice(data) })
        .catch(() => {})
    }
  }, [officeId])

  useEffect(() => {
    if (orderNumber) {
      initLiff().then(({ idToken }) => getOrderByOrderNumber(orderNumber, idToken ?? undefined)).then((order) => {
        if (order) {
          setManaged(order.managed)
          setOrderStatus(order.status)
          setExistingTrackingNumber(order.tracking_number)
          setIdentityMethod(order.customer_identity_method ?? null)
          setKycWaiting(!!order.kyc_deferred && !order.identity_verified_at)
          if (!officeId && order.office_id) {
            fetch(`/api/offices/${order.office_id}`)
              .then((r) => r.json())
              .then((data) => { if (data) setOffice(data) })
              .catch(() => {})
          }
        }
      })
    }
  }, [orderNumber, officeId])

  const [managed,setManaged]=useState(false)
  // Fetch order items
  useEffect(() => {
    if (orderNumber) {
      setItemsLoading(true)
      initLiff().then(({ idToken }) => getOrderWithItems(orderNumber, idToken ?? undefined)).then((order) => {
        if (order?.order_items) {
          const items: EditableItem[] = order.order_items.map((item) => ({
            product_id: item.product_id || '',
            product_name: item.product_name,
            unit_price: item.unit_price,
            quantity: item.quantity,
          }))
          setOrderItems(items)
          setOriginalItems(items)
        } else {
          setError('注文を確認できません。公式LINEの「査定状況」からお開きください。')
        }
        setItemsLoading(false)
      })
    }
  }, [orderNumber])

  const trackingNumbers = existingTrackingNumber
    ? existingTrackingNumber.split('\n').filter(Boolean)
    : []

  async function handleSubmitTracking(e: React.FormEvent) {
    e.preventDefault()
    if (!orderNumber || !trackingNumber.trim()) return

    setSubmitting(true)
    setError('')

    const isFirst = orderStatus === '申込' && trackingNumbers.length === 0
    const result = isFirst
      ? await submitTrackingNumber(orderNumber, trackingNumber.trim())
      : await addTrackingNumber(orderNumber, trackingNumber.trim())

    setSubmitting(false)

    if (result.error) {
      setError(result.error)
      return
    }

    if (isFirst) {
      setSubmitted(true)
      setOrderStatus('発送済')
    }

    const updated = existingTrackingNumber
      ? `${existingTrackingNumber}\n${trackingNumber.trim()}`
      : trackingNumber.trim()
    setExistingTrackingNumber(updated)
    setTrackingNumber('')
  }

  // Order items editing
  const isEditable = !managed && (orderStatus === '申込' || orderStatus === '承認待ち')

  // 編集可能な場合は現在の商品価格を先に読み込む（数量追加分を現在価格で計上するため）
  useEffect(() => {
    if (isEditable && products.length === 0) {
      setProductsLoading(true)
      getActiveProducts()
        .then((data) => setProducts(data))
        .catch(() => {})
        .finally(() => setProductsLoading(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditable])

  const totalAmount = orderItems.reduce(
    (sum, item) => sum + item.unit_price * item.quantity,
    0
  )

  const hasChanges = JSON.stringify(orderItems) !== JSON.stringify(originalItems)

  const updateQuantity = useCallback((index: number, delta: number) => {
    setOrderItems((prev) => {
      const line = prev[index]

      // 数量追加時: 現在の商品価格が注文時と異なる場合は、追加分を現在価格の別行として計上する
      // （値下げ後に旧価格のまま積み増しされるのを防ぐ）
      if (delta > 0 && line.product_id) {
        const current = products.find((p) => p.id === line.product_id)
        if (current && current.price !== line.unit_price) {
          const sameLine = prev.findIndex(
            (item, i) => i !== index && item.product_id === line.product_id && item.unit_price === current.price
          )
          if (sameLine >= 0) {
            if (prev[sameLine].quantity + delta > 999) return prev
            const next = [...prev]
            next[sameLine] = { ...next[sameLine], quantity: next[sameLine].quantity + delta }
            return next
          }
          return [
            ...prev,
            {
              product_id: line.product_id,
              product_name: line.product_name,
              unit_price: current.price,
              quantity: delta,
            },
          ]
        }
      }

      const next = [...prev]
      const newQty = next[index].quantity + delta
      if (newQty < 1) return prev
      if (newQty > 999) return prev
      next[index] = { ...next[index], quantity: newQty }
      return next
    })
  }, [products])

  const removeItem = useCallback((index: number) => {
    setOrderItems((prev) => prev.filter((_, i) => i !== index))
  }, [])

  const addProduct = useCallback((product: Product) => {
    setOrderItems((prev) => {
      // 同一商品でも価格が違う行には合流させない（追加分は現在価格で計上）
      const existing = prev.findIndex(
        (item) => item.product_id === product.id && item.unit_price === product.price
      )
      if (existing >= 0) {
        const next = [...prev]
        next[existing] = { ...next[existing], quantity: next[existing].quantity + 1 }
        return next
      }
      return [
        ...prev,
        {
          product_id: product.id,
          product_name: product.name,
          unit_price: product.price,
          quantity: 1,
        },
      ]
    })
    setShowProductDialog(false)
    setProductSearch('')
  }, [])

  async function handleOpenProductDialog() {
    setShowProductDialog(true)
    if (products.length === 0) {
      setProductsLoading(true)
      try {
        const data = await getActiveProducts()
        setProducts(data)
      } catch {
        // ignore
      }
      setProductsLoading(false)
    }
  }

  async function handleSaveItems() {
    if (!orderNumber || orderItems.length === 0) return
    setSaving(true)
    setSaveMessage('')
    setSaveError('')

    const result = await updateOrderItems(orderNumber, orderItems)

    setSaving(false)

    if (result.error) {
      setSaveError(result.error)
      return
    }

    setOriginalItems([...orderItems])
    setSaveMessage('変更を保存しました')
    setTimeout(() => setSaveMessage(''), 3000)
  }

  const filteredProducts = productSearch
    ? products.filter((p) =>
        p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
        (p.category?.name && p.category.name.toLowerCase().includes(productSearch.toLowerCase()))
      )
    : products

  const isFirstTracking = orderStatus === '申込' && trackingNumbers.length === 0
  const showTrackingForm = isFirstTracking || (orderStatus === '発送済')
  const showTrackingInfo = trackingNumbers.length > 0

  if (isWalkIn) {
    return (
      <div className="min-h-screen bg-muted/50 flex flex-col">
        <Header />
        <div className="flex-1 flex items-center justify-center px-4 py-8">
          <div className="w-full max-w-lg space-y-4">
            <Card className="text-center">
              <CardHeader>
                <div className="flex justify-center mb-4">
                  <CheckCircle className="h-16 w-16 text-green-500" />
                </div>
                <CardTitle className="text-2xl">お持ち込みの受付が完了しました</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {orderNumber && (
                  <div className="bg-muted p-4 rounded-md">
                    <p className="text-sm text-muted-foreground mb-1">受付番号</p>
                    <p className="text-2xl font-bold font-mono">{orderNumber}</p>
                  </div>
                )}
                <div className="text-sm text-left space-y-2">
                  <p>商品の入力は不要です。ご来店時に、スタッフが商品を確認して買取内容を登録します。</p>
                  <p>ご来店の際は、この受付番号をスタッフにお伝えください。</p>
                  {kycWaiting && <p className="text-amber-800">本人確認がまだ完了していません。ご来店までに、公式LINEの案内から本人確認をお済ませください。</p>}
                </div>
                {office && (
                  <div className="rounded-md border p-4 text-sm text-left space-y-1">
                    <p className="font-medium">お持ち込み先</p>
                    <p>〒{office.postal_code}</p>
                    <p>{office.address}</p>
                    {office.phone && <p>TEL: {office.phone}</p>}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-muted/50 flex flex-col">
      <Header />
      <div className="flex-1 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-lg space-y-4">
        <Card className="text-center">
          <CardHeader>
            {orderStatus === '承認待ち' ? (
              <>
                <div className="flex justify-center mb-4">
                  <AlertTriangle className="h-16 w-16 text-red-500" />
                </div>
                <CardTitle className="text-2xl text-red-600">承認待ち</CardTitle>
              </>
            ) : (
              <>
                <div className="flex justify-center mb-4">
                  <CheckCircle className="h-16 w-16 text-green-500" />
                </div>
                <CardTitle className="text-2xl">
                  {submitted ? '追跡番号を登録しました' : kycWaiting ? '本人確認待ちで仮受付しました' : '申込が完了しました'}
                </CardTitle>
              </>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {orderNumber && (
              <div className="bg-muted p-4 rounded-md">
                <p className="text-sm text-muted-foreground mb-1">注文番号</p>
                <p className="text-2xl font-bold font-mono">{orderNumber}</p>
              </div>
            )}

            {orderStatus === '承認待ち' && (
              <div className="bg-red-50 border border-red-200 p-4 rounded-md">
                <p className="text-sm text-red-700">
                  お申込みを受け付けましたが、まだ承認されていません。<strong>必ずLINEにてご連絡ください。</strong>LINEでのご連絡が確認できない場合、承認されませんのでご注意ください。承認されるまで発送はお控えください。
                </p>
              </div>
            )}

            {submitted && (
              <div className="bg-green-50 border border-green-200 p-4 rounded-md">
                <div className="flex items-center justify-center gap-2 mb-2">
                  <Truck className="h-5 w-5 text-green-600" />
                  <p className="font-medium text-green-800">発送済みとして登録されました</p>
                </div>
              </div>
            )}

            {showTrackingInfo && (
              <div className="bg-muted p-4 rounded-md">
                <div className="flex items-center justify-center gap-2 mb-2">
                  <Package className="h-5 w-5 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">登録済み追跡番号</p>
                </div>
                <ul className="space-y-1">
                  {trackingNumbers.map((tn, i) => (
                    <li key={i} className="font-bold font-mono">{tn}</li>
                  ))}
                </ul>
              </div>
            )}

            {showTrackingForm && (
              <form onSubmit={handleSubmitTracking} className="space-y-3 text-left">
                <div className="space-y-2">
                  <Label htmlFor="tracking_number">追跡番号</Label>
                  <Input
                    id="tracking_number"
                    value={trackingNumber}
                    onChange={(e) => setTrackingNumber(e.target.value)}
                    placeholder="追跡番号を入力してください"
                  />
                </div>
                {error && (
                  <p className="text-sm text-destructive">{error}</p>
                )}
                <Button type="submit" className="w-full" disabled={submitting || !trackingNumber.trim()}>
                  {submitting
                    ? '送信中...'
                    : isFirstTracking
                      ? '追跡番号を登録して発送済みにする'
                      : '追跡番号を追加する'}
                </Button>
                {isFirstTracking && (
                  <>
                    <p className="text-xs text-muted-foreground text-center">
                      複数の荷物がある場合は、登録後に追加で入力できます
                    </p>
                    <div className="bg-blue-50 border border-blue-200 p-3 rounded-md">
                      <p className="text-xs text-blue-700 text-center">
                        💡 今すぐ追跡番号がわからない場合は、公式LINEの<strong>「査定状況」</strong>からいつでも入力できます
                      </p>
                    </div>
                  </>
                )}
              </form>
            )}

            {/* Order Items Section - inline */}
            {!itemsLoading && orderItems.length > 0 && (
              <div className={`rounded-lg p-4 text-left space-y-3 ${
                isEditable
                  ? 'border-2 border-[#FF6B00]/40 bg-[#FF6B00]/5'
                  : 'border-t pt-4'
              }`}>
                <div>
                  <p className="text-lg font-semibold">
                    申込商品一覧
                  </p>
                  {isEditable && (
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="text-xs font-medium text-[#FF6B00] bg-[#FF6B00]/10 px-2 py-0.5 rounded-full">編集可能</span>
                      <span className="text-xs text-muted-foreground">タップして数量を変更できます</span>
                    </div>
                  )}
                </div>
                {orderItems.map((item, index) => (
                  <div
                    key={`${item.product_id}-${index}`}
                    className="flex items-center justify-between gap-2 py-2 border-b last:border-b-0"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{item.product_name}</p>
                      <p className="text-xs text-muted-foreground">
                        ¥{item.unit_price.toLocaleString()} × {item.quantity}点
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {isEditable ? (
                        <>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-9 w-9 sm:h-7 sm:w-7"
                            onClick={() => updateQuantity(index, -1)}
                            disabled={item.quantity <= 1}
                          >
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="w-8 text-center text-sm font-medium">
                            {item.quantity}
                          </span>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-9 w-9 sm:h-7 sm:w-7"
                            onClick={() => updateQuantity(index, 1)}
                            disabled={item.quantity >= 999}
                          >
                            <Plus className="h-3 w-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9 sm:h-7 sm:w-7 text-destructive hover:text-destructive"
                            onClick={() => removeItem(index)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </>
                      ) : (
                        <span className="text-sm font-medium">
                          ¥{(item.unit_price * item.quantity).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>
                ))}

                <div className="flex justify-between pt-2 border-t font-medium">
                  <span>合計見積額</span>
                  <span>¥{totalAmount.toLocaleString()}</span>
                </div>

                {isEditable && (
                  <div className="space-y-2 pt-2">
                    <Button
                      variant="outline"
                      className="w-full"
                      onClick={handleOpenProductDialog}
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      商品を追加
                    </Button>

                    {saveError && (
                      <p className="text-sm text-destructive text-center">{saveError}</p>
                    )}
                    {saveMessage && (
                      <p className="text-sm text-green-600 text-center">{saveMessage}</p>
                    )}

                    <Button
                      className="w-full"
                      disabled={saving || !hasChanges || orderItems.length === 0}
                      onClick={handleSaveItems}
                    >
                      {saving ? '保存中...' : '変更を保存'}
                    </Button>
                  </div>
                )}
              </div>
            )}

            <CorporateRegistryStatus orderNumber={orderNumber} />
            {kycWaiting && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-left text-sm">
                <p className="font-bold">本人確認待ちで仮受付しました</p>
                <p className="mt-2">商品・申込内容は保存されています。本人確認の承認が完了するまで、振込・現金でのお支払いはできません。撮影できない場合は、受付番号を添えて公式LINEへご相談ください。</p>
                <p className="mt-2 text-sm">撮影が難しく紙の書類で確認をご希望の場合は、公式LINEでご相談ください。書類が届いただけでは支払いは進みません。担当者の確認・承認が必要です。</p>
                <Button asChild className="mt-3"><Link href={`/kyc?order=${encodeURIComponent(orderNumber ?? '')}`}>本人確認を再開する</Link></Button>
              </div>
            )}
            {!submitted && (
              <>
                <p className="text-sm text-muted-foreground">
                  商品を下記住所までお送りください。到着後、検品を行い、検品・お振込みの進捗は公式LINEの「査定状況」からご確認いただけます。
                </p>

                {identityMethod && !kycWaiting && (
                  <div className="bg-green-50 border border-green-200 p-4 rounded-md text-sm text-left">
                    <p className="font-medium text-green-800 mb-1">本人確認について</p>
                    <p className="text-green-700">
                      本人確認は完了しています。書類の同梱は不要です。
                    </p>
                  </div>
                )}

                <div className="bg-muted p-4 rounded-md text-sm text-left">
                  <p className="font-medium mb-1">送付先</p>
                  {office?.address?.trimStart().startsWith('千葉県') && <p role="note" className="mb-3 rounded-lg border border-amber-400 bg-amber-50 p-3 font-bold text-red-800">千葉　{chibaNotice}</p>}
                  {office ? (
                    <>
                      <p>〒{office.postal_code}</p>
                      <p>{office.address}</p>
                      <p>買取スクエア 宛</p>
                      {office.phone && <p>TEL: {office.phone}</p>}
                    </>
                  ) : (
                    <p className="text-muted-foreground">読み込み中...</p>
                  )}
                </div>
              </>
            )}

            <Link href="/">
              <Button variant="outline" className="w-full mt-4">
                トップページに戻る
              </Button>
            </Link>
          </CardContent>
        </Card>

        {/* Product Selection Dialog */}
        <Dialog open={showProductDialog} onOpenChange={setShowProductDialog}>
          <DialogContent className="max-h-[80vh] flex flex-col">
            <DialogHeader>
              <DialogTitle>商品を追加</DialogTitle>
            </DialogHeader>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="商品名で検索..."
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="flex-1 overflow-y-auto max-h-[50vh] space-y-1">
              {productsLoading ? (
                <p className="text-sm text-muted-foreground text-center py-4">読み込み中...</p>
              ) : filteredProducts.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">商品が見つかりません</p>
              ) : (
                filteredProducts.map((product) => (
                  <button
                    key={product.id}
                    className="w-full text-left px-3 py-2 rounded-md hover:bg-muted transition-colors"
                    onClick={() => addProduct(product)}
                  >
                    <p className="text-sm font-medium">{product.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {product.category?.name && `${product.category.name} · `}
                      ¥{product.price.toLocaleString()}
                    </p>
                  </button>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
      </div>

      <Footer />
    </div>
  )
}

export default function CompletePage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">読み込み中...</div>}>
      <CompleteContent />
    </Suspense>
  )
}
