'use client'

import { corporateRoleLabel, corporateUnverified, isCorporateOrder } from '@/lib/corporate-display'
import { Fragment, useEffect, useState } from 'react'
import Link from 'next/link'
import { LineEstimates } from '@/components/admin/line-estimates'
import { AdminHeader } from '@/components/admin/header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Search, Eye, ChevronLeft, ChevronRight, Download, Link as LinkIcon } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { getOrdersForCSV } from '@/actions/orders'
import { createWalkInApplyLink } from '@/actions/walk-in-link'
import { applyFormLiffUrl } from '@/lib/liff-url'
import { toast } from 'sonner'
import { paymentStatusLabel, remainingPayment, paidAmount } from '@/lib/payment-display'
import { ORDER_STATUSES, STATUS_COLORS, ITEMS_PER_PAGE, BUYBACK_TYPE_LABELS, BUYBACK_TYPE_COLORS, INSPECTION_STATUS_COLORS } from '@/lib/constants'
import type { Order, OrderItem, OrderStatus, BuybackType, InspectionStatus } from '@/types/database'

export default function OrdersPage() {
  const [orders, setOrders] = useState<Order[]>([])
  const [total, setTotal] = useState(0)
  // 日別合計（ページ内に表示中の日付について全件ベースで集計）
  const [dailyTotals, setDailyTotals] = useState<Map<string, { total: number; inspected: number; count: number; unpaid: number }>>(new Map())
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(1)
  const [csvLoading, setCsvLoading] = useState(false)
  const [walkInIssuing, setWalkInIssuing] = useState(false)
  const [summaryLoading, setSummaryLoading] = useState(false)

  const isChiba = (process.env.NEXT_PUBLIC_SITE_URL ?? '').includes('chiba')

  const now = new Date()
  const [csvMonth, setCsvMonth] = useState(
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  )

  const supabase = createClient()

  // Generate past 12 months options
  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const y = d.getFullYear()
    const m = d.getMonth() + 1
    return {
      value: `${y}-${String(m).padStart(2, '0')}`,
      label: `${y}年${String(m).padStart(2, '0')}月`,
    }
  })

  function escapeCSVField(value: string | null | undefined): string {
    // メール任意化などでnullが混ざってもCSV生成が止まらないようにする
    const s = value == null ? '' : String(value)
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`
    }
    return s
  }

  async function handleCSVDownload() {
    setCsvLoading(true)
    try {
      const [yearStr, monthStr] = csvMonth.split('-')
      const year = parseInt(yearStr, 10)
      const month = parseInt(monthStr, 10)

      const data = await getOrdersForCSV(year, month)

      const baseHeaders = [
        '注文番号', 'ステータス', '買取種別', '申込日', '氏名', 'LINE名', '生年月日',
        '職業', 'メール', '電話番号', '都道府県', '住所', '本人確認方法',
        '銀行名', '支店名', '口座種別', '口座番号', '口座名義',
        '追跡番号', '宛先', '商品名', '単価', '数量', '小計',
        '検品後数量', '返品数量', '後から追加', '見積合計', '検品後合計',
      ]
      const headers = isChiba
        ? [...baseHeaders, '到着日', '日次集計']
        : [...baseHeaders, '日次集計']

      // 日次集計を算出（注文単位で1回だけカウント）
      const dailyTotalMap = new Map<string, number>()
      const seenOrders = new Set<string>()
      for (const order of data ?? []) {
        if (seenOrders.has(order.id)) continue
        seenOrders.add(order.id)
        const dateKey = new Date(order.created_at).toLocaleDateString('ja-JP')
        const amount = (order.inspected_total_amount ?? order.total_amount) - (order.inspection_discount ?? 0)
        dailyTotalMap.set(dateKey, (dailyTotalMap.get(dateKey) ?? 0) + amount)
      }

      const rows: string[][] = []

      for (const order of data ?? []) {
        const items = (order.order_items ?? []) as OrderItem[]
        const officeName = (order.office as { name: string } | null)?.name ?? ''
        const dateKey = new Date(order.created_at).toLocaleDateString('ja-JP')

        const buybackTypeLabel = order.buyback_type
          ? (BUYBACK_TYPE_LABELS as Record<string, string>)[order.buyback_type] ?? ''
          : ''

        if (items.length === 0) {
          const row = [
            order.order_number,
            paymentStatusLabel(order),
            buybackTypeLabel,
            dateKey,
            order.customer_name,
            order.customer_line_name ?? '',
            order.customer_birth_date ?? '',
            order.customer_occupation ?? '',
            order.customer_email,
            order.customer_phone ?? '',
            order.customer_prefecture ?? '',
            order.customer_address ?? '',
            order.customer_identity_method ?? '',
            order.bank_name ?? '',
            order.bank_branch ?? '',
            order.bank_account_type ?? '',
            order.bank_account_number ?? '',
            order.bank_account_holder ?? '',
            order.tracking_number ?? '',
            officeName,
            '', '', '', '',
            '', '', '',
            String(order.total_amount),
            order.inspected_total_amount != null ? String(order.inspected_total_amount) : '',
          ]
          if (isChiba) row.push(order.arrival_date ?? '')
          row.push('')  // 日次集計
          rows.push(row)
        } else {
          for (const item of items) {
            const subtotal = item.unit_price * item.quantity
            const row = [
              order.order_number,
              paymentStatusLabel(order),
              buybackTypeLabel,
              dateKey,
              order.customer_name,
              order.customer_line_name ?? '',
              order.customer_birth_date ?? '',
              order.customer_occupation ?? '',
              order.customer_email,
              order.customer_phone ?? '',
              order.customer_prefecture ?? '',
              order.customer_address ?? '',
              order.customer_identity_method ?? '',
              order.bank_name ?? '',
              order.bank_branch ?? '',
              order.bank_account_type ?? '',
              order.bank_account_number ?? '',
              order.bank_account_holder ?? '',
              order.tracking_number ?? '',
              officeName,
              item.product_name,
              String(item.unit_price),
              String(item.quantity),
              String(subtotal),
              item.inspected_quantity != null ? String(item.inspected_quantity) : '',
              item.returned_quantity != null ? String(item.returned_quantity) : '',
              item.added_at ? '後から追加' : '',
              String(order.total_amount),
              order.inspected_total_amount != null ? String(order.inspected_total_amount) : '',
            ]
            if (isChiba) row.push(order.arrival_date ?? '')
            row.push('')  // 日次集計
            rows.push(row)
          }
        }
      }

      // 同じ日付の最後の行にだけ日次集計を入れる（申込日は列index=3）
      const dailyColIndex = headers.length - 1
      for (let i = rows.length - 1; i >= 0; i--) {
        const dateVal = rows[i][3]
        const nextDate = i < rows.length - 1 ? rows[i + 1][3] : null
        if (dateVal !== nextDate) {
          rows[i][dailyColIndex] = String(dailyTotalMap.get(dateVal) ?? '')
        }
      }

      const csvContent =
        headers.map(escapeCSVField).join(',') +
        '\n' +
        rows.map((row) => row.map(escapeCSVField).join(',')).join('\n')

      const bom = '\uFEFF'
      const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `古物台帳_${yearStr}年${String(month).padStart(2, '0')}月.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('CSV download failed:', e)
      toast.error('CSVの出力に失敗しました')
    } finally {
      setCsvLoading(false)
    }
  }

  async function handleSummaryCSVDownload() {
    setSummaryLoading(true)
    try {
      const [yearStr, monthStr] = csvMonth.split('-')
      const year = parseInt(yearStr, 10)
      const month = parseInt(monthStr, 10)

      const data = await getOrdersForCSV(year, month)

      // 注文単位で集計
      const customerMap = new Map<string, {
        orderNumber: string
        name: string
        email: string
        address: string
        totalAmount: number
        inspectedTotalAmount: number
        date: string
        arrivalDate: string
      }>()

      for (const order of data ?? []) {
        const key = order.id
        const amount = (order.inspected_total_amount ?? order.total_amount) - (order.inspection_discount ?? 0)
        const date = new Date(order.created_at).toLocaleDateString('ja-JP')

        customerMap.set(key, {
          orderNumber: order.order_number,
          name: order.customer_name,
          email: order.customer_email ?? '',
          address: `${order.customer_prefecture ?? ''}${order.customer_address ?? ''}`,
          totalAmount: order.total_amount,
          inspectedTotalAmount: amount,
          date,
          arrivalDate: order.arrival_date ?? '',
        })
      }

      // 日別に集計
      const dailyMap = new Map<string, {
        date: string
        orderCount: number
        totalAmount: number
        inspectedTotalAmount: number
      }>()

      for (const order of data ?? []) {
        const dateKey = new Date(order.created_at).toLocaleDateString('ja-JP')
        const amount = (order.inspected_total_amount ?? order.total_amount) - (order.inspection_discount ?? 0)
        const existing = dailyMap.get(dateKey)

        if (existing) {
          existing.orderCount++
          existing.totalAmount += order.total_amount
          existing.inspectedTotalAmount += amount
        } else {
          dailyMap.set(dateKey, {
            date: dateKey,
            orderCount: 1,
            totalAmount: order.total_amount,
            inspectedTotalAmount: amount,
          })
        }
      }

      // 日別集計セクション
      const dailyHeaders = ['日付', '件数', '見積合計', '検品後合計']
      const dailyRows: string[][] = []
      let monthTotal = 0
      let monthInspected = 0
      let monthCount = 0

      // 日付順にソート
      const sortedDays = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date))
      for (const day of sortedDays) {
        dailyRows.push([
          day.date,
          String(day.orderCount),
          String(day.totalAmount),
          String(day.inspectedTotalAmount),
        ])
        monthTotal += day.totalAmount
        monthInspected += day.inspectedTotalAmount
        monthCount += day.orderCount
      }
      // 月合計行
      dailyRows.push([
        '合計',
        String(monthCount),
        String(monthTotal),
        String(monthInspected),
      ])

      // 注文別集計セクション
      const customerBaseHeaders = [
        '注文番号', 'お客様名', 'メール', '住所', '申込日',
        '見積合計', '検品後合計',
      ]
      const customerHeaders = isChiba
        ? [...customerBaseHeaders, '到着日']
        : customerBaseHeaders

      const customerRows: string[][] = []
      for (const customer of customerMap.values()) {
        const row = [
          customer.orderNumber,
          customer.name,
          customer.email,
          customer.address,
          customer.date,
          String(customer.totalAmount),
          String(customer.inspectedTotalAmount),
        ]
        if (isChiba) row.push(customer.arrivalDate)
        customerRows.push(row)
      }

      // 日別集計 + 空行 + お客様別集計
      const csvContent =
        ['【日別集計】'].join(',') + '\n' +
        dailyHeaders.map(escapeCSVField).join(',') + '\n' +
        dailyRows.map((row) => row.map(escapeCSVField).join(',')).join('\n') +
        '\n\n' +
        ['【注文別集計】'].join(',') + '\n' +
        customerHeaders.map(escapeCSVField).join(',') + '\n' +
        customerRows.map((row) => row.map(escapeCSVField).join(',')).join('\n')

      const bom = '\uFEFF'
      const blob = new Blob([bom + csvContent], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `月次集計_${yearStr}年${String(month).padStart(2, '0')}月.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('Summary CSV download failed:', e)
      toast.error('月次集計の出力に失敗しました')
    } finally {
      setSummaryLoading(false)
    }
  }

  // 持ち込み買取用のリンク（商品なしで申込できる）を発行してコピーする。LINE でお客様に送る
  async function handleIssueWalkInLink() {
    if (walkInIssuing) return
    setWalkInIssuing(true)
    try {
      const res = await createWalkInApplyLink()
      if (!('token' in res) || !res.token) {
        toast.error(('error' in res && res.error) || 'リンクを発行できませんでした')
        return
      }
      // LINE で送ったとき LIFF で開くようにし、LINE 本人の紐付けと承認済みの本人確認を引き継ぐ
      const url = applyFormLiffUrl(`walkin=${encodeURIComponent(res.token)}`, window.location.origin)
      const expStr = new Date(res.expiresAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' })
      try {
        await navigator.clipboard.writeText(url)
        toast.success(`持ち込み用リンクをコピーしました（${expStr}まで有効）。LINE でお客様に送ってください`)
      } catch {
        window.prompt('リンクをコピーしてください', url)
      }
    } catch {
      toast.error('リンクを発行できませんでした')
    } finally {
      setWalkInIssuing(false)
    }
  }

  async function fetchOrders() {
    setLoading(true)
    const offset = (page - 1) * ITEMS_PER_PAGE

    let query = supabase
      .from('orders')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + ITEMS_PER_PAGE - 1)

    if (statusFilter === 'partial_paid') {
      query = query.gt('paid_amount', 0).not('status', 'in', '(振込済,振込確認済,精算済,キャンセル)')
    } else if (statusFilter === 'cash_paid') {
      query = query.in('status', ['振込済', '振込確認済']).eq('payment_method', 'cash')
    } else if (statusFilter === 'items_pending') {
      // 持ち込み用リンクから商品なしで申込され、まだ明細が入っていないもの
      query = query.eq('items_pending', true).neq('status', 'キャンセル')
    } else if (statusFilter !== 'all') {
      query = query.eq('status', statusFilter)
    }

    if (search) {
      query = query.or(
        `order_number.ilike.%${search}%,customer_name.ilike.%${search}%,customer_line_name.ilike.%${search}%`
      )
    }

    const { data, count, error } = await query
    if (error) {
      console.error(error)
      setLoading(false)
      return
    }

    setOrders(data || [])
    setTotal(count || 0)

    // 日別合計を全件ベースで集計（表示中ページの日付範囲の注文を全件取得）
    if (data && data.length > 0) {
      const times = data.map((o) => new Date(o.created_at).getTime())
      const rangeStart = new Date(Math.min(...times))
      rangeStart.setHours(0, 0, 0, 0)
      const rangeEnd = new Date(Math.max(...times))
      rangeEnd.setHours(24, 0, 0, 0)

      let totalsQuery = supabase
        .from('orders')
        .select('created_at, status, total_amount, inspected_total_amount, inspection_discount, paid_amount')
        .gte('created_at', rangeStart.toISOString())
        .lt('created_at', rangeEnd.toISOString())

      if (statusFilter === 'partial_paid') {
        totalsQuery = totalsQuery.gt('paid_amount', 0).not('status', 'in', '(振込済,振込確認済,精算済,キャンセル)')
      } else if (statusFilter === 'cash_paid') {
        totalsQuery = totalsQuery.in('status', ['振込済', '振込確認済']).eq('payment_method', 'cash')
      } else if (statusFilter === 'items_pending') {
        totalsQuery = totalsQuery.eq('items_pending', true).neq('status', 'キャンセル')
      } else if (statusFilter !== 'all') {
        totalsQuery = totalsQuery.eq('status', statusFilter)
      }
      if (search) {
        totalsQuery = totalsQuery.or(
          `order_number.ilike.%${search}%,customer_name.ilike.%${search}%,customer_line_name.ilike.%${search}%`
        )
      }

      const { data: totalsData } = await totalsQuery
      const map = new Map<string, { total: number; inspected: number; count: number; unpaid: number }>()
      for (const order of totalsData ?? []) {
        const dateKey = new Date(order.created_at).toLocaleDateString('ja-JP')
        const amount = (order.inspected_total_amount ?? order.total_amount) - (order.inspection_discount ?? 0)
        // 残り振込: まだ振込していない注文（振込済・振込確認済・キャンセルを除く）
        const isUnpaid = !['振込済', '振込確認済', '精算済', 'キャンセル'].includes(order.status)
        const existing = map.get(dateKey)
        if (existing) {
          existing.total += order.total_amount
          existing.inspected += amount
          existing.count++
          if (isUnpaid) existing.unpaid += remainingPayment(order)
        } else {
          map.set(dateKey, { total: order.total_amount, inspected: amount, count: 1, unpaid: isUnpaid ? remainingPayment(order) : 0 })
        }
      }
      setDailyTotals(map)
    } else {
      setDailyTotals(new Map())
    }

    setLoading(false)
  }

  useEffect(() => {
    fetchOrders()
  }, [statusFilter, search, page])

  function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    setPage(1)
    setSearch(searchInput)
  }

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE)

  return (
    <div className="space-y-6">
      <AdminHeader
        title="注文管理"
        description={`全${total}件`}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={handleIssueWalkInLink}
              disabled={walkInIssuing}
              title="商品を入れずに申込できるリンクです。持ち込みのお客様に LINE で送ります"
            >
              <LinkIcon className="h-4 w-4 mr-1" />
              {walkInIssuing ? '発行中...' : '持ち込み用リンク'}
            </Button>
            <Select value={csvMonth} onValueChange={setCsvMonth}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {monthOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              onClick={handleCSVDownload}
              disabled={csvLoading}
            >
              <Download className="h-4 w-4 mr-1" />
              {csvLoading ? '出力中...' : 'CSV出力'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSummaryCSVDownload}
              disabled={summaryLoading}
            >
              <Download className="h-4 w-4 mr-1" />
              {summaryLoading ? '出力中...' : '月次集計'}
            </Button>
          </>
        }
      />

      {!isChiba && <LineEstimates />}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 sm:gap-4">
        <form onSubmit={handleSearch} className="relative flex-1 sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="注文番号・お名前・LINE名で検索..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="pl-9"
          />
        </form>
        <Select
          value={statusFilter}
          onValueChange={(v) => {
            setStatusFilter(v)
            setPage(1)
          }}
        >
          <SelectTrigger className="w-full sm:w-40">
            <SelectValue placeholder="全ステータス" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全ステータス</SelectItem>
            <SelectItem value="cash_paid">現金支払済</SelectItem>
            <SelectItem value="partial_paid">一部支払済</SelectItem>
            <SelectItem value="items_pending">商品未入力（持ち込み）</SelectItem>
            {ORDER_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>{s === '振込済' ? '支払済（振込・現金）' : s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>注文番号</TableHead>
              <TableHead>ステータス</TableHead>
              <TableHead>お客様名</TableHead>
              <TableHead className="text-right">合計金額</TableHead>
              <TableHead className="hidden sm:table-cell">申込日</TableHead>
              <TableHead className="w-12 sm:w-16"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                  読み込み中...
                </TableCell>
              </TableRow>
            ) : orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                  注文がありません
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order, index) => {
                const dateKey = new Date(order.created_at).toLocaleDateString('ja-JP')
                const prevDateKey = index > 0
                  ? new Date(orders[index - 1].created_at).toLocaleDateString('ja-JP')
                  : null
                const isNewDate = dateKey !== prevDateKey
                const daily = dailyTotals.get(dateKey)

                return (
                  <Fragment key={order.id}>
                    {isNewDate && daily && (
                      <TableRow className="bg-muted/50">
                        <TableCell colSpan={3} className="font-semibold text-sm py-2">
                          {dateKey}（{daily.count}件）
                        </TableCell>
                        <TableCell className="text-right font-semibold text-sm py-2">
                          <span className="text-orange-600 mr-3">
                            残り振込 {daily.unpaid.toLocaleString()}円
                          </span>
                          {daily.inspected.toLocaleString()}円
                          {daily.inspected !== daily.total && (
                            <span className="text-xs text-muted-foreground line-through ml-2">
                              {daily.total.toLocaleString()}円
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell py-2" />
                        <TableCell className="py-2" />
                      </TableRow>
                    )}
                    <TableRow>
                      <TableCell className="font-mono text-sm">
                        <Link href={`/admin/orders/${order.id}`} className="text-primary hover:underline" title={order.order_number}>
                          {order.order_number.replace(/^BB-\d{8}-/, 'BB-')}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <Badge className={STATUS_COLORS[order.status as OrderStatus]}>
                            {paymentStatusLabel(order)}
                          </Badge>
                          {order.items_pending && order.status !== 'キャンセル' && <Badge className="bg-red-100 text-red-900">商品未入力</Badge>}
                          {order.kyc_deferred && !order.identity_verified_at && <Badge className="bg-amber-100 text-amber-900">本人確認待ち（仮受付）</Badge>}
                          {corporateUnverified(order) && <Badge className="bg-amber-100 text-amber-900">登記簿 未確認</Badge>}
                          {order.inspection_status && (
                            <Badge className={INSPECTION_STATUS_COLORS[order.inspection_status as InspectionStatus]}>
                              {order.inspection_status}
                            </Badge>
                          )}
                          {order.buyback_type && (
                            <Badge className={BUYBACK_TYPE_COLORS[order.buyback_type as BuybackType]}>
                              {BUYBACK_TYPE_LABELS[order.buyback_type as BuybackType]}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        {isCorporateOrder(order) ? (
                          <>
                            <Badge className="mr-1.5 bg-primary text-primary-foreground">法人</Badge>{order.corporate_name}
                            <div className="text-xs text-muted-foreground">申込者: {order.customer_name}（{corporateRoleLabel(order.corporate_applicant_role)}）</div>
                          </>
                        ) : order.customer_name}
                      </TableCell>
                      <TableCell className="text-right">
                        {order.inspected_total_amount != null ? (
                          <div>
                            <span className="font-medium">
                              {((order.inspected_total_amount) - (order.inspection_discount ?? 0)).toLocaleString()}円
                            </span>
                            {(order.inspected_total_amount - (order.inspection_discount ?? 0)) !== order.total_amount && (
                              <span className="text-xs text-muted-foreground line-through ml-2">
                                {order.total_amount.toLocaleString()}円
                              </span>
                            )}
                          </div>
                        ) : (
                          <span>{order.total_amount.toLocaleString()}円</span>
                        )}
                        {Number(order.paid_amount) > 0 && <div className="text-xs text-emerald-700">支払済 {paidAmount(order).toLocaleString()}円<br />残額 {remainingPayment(order).toLocaleString()}円</div>}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground hidden sm:table-cell">
                        {dateKey}
                      </TableCell>
                      <TableCell>
                        <Link href={`/admin/orders/${order.id}`}>
                          <Button variant="ghost" size="icon">
                            <Eye className="h-4 w-4" />
                          </Button>
                        </Link>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            {(page - 1) * ITEMS_PER_PAGE + 1}-{Math.min(page * ITEMS_PER_PAGE, total)} / {total}件
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page === totalPages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
