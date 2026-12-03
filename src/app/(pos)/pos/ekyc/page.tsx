'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Search, ChevronLeft, ChevronRight } from 'lucide-react'
import { getKycRequests } from '@/actions/kyc'
import { KYC_STATUS_LABELS, KYC_STATUS_COLORS, type KycRequestWithOrder, type KycStatus } from '@/types/kyc'

const ITEMS_PER_PAGE = 20
const KYC_STATUSES: KycStatus[] = ['pending', 'processing', 'approved', 'rejected', 'expired']

/**
 * 本人確認（eKYC）の一覧・承認（docs/pos/design.md 6.3 節。店舗テナントは /admin が見えないため /pos 側に置く）。
 * 通販の管理画面と同じ actions・審査部品（src/components/admin/kyc）をそのまま使う。
 */
export default function PosEkycPage() {
  const [requests, setRequests] = useState<KycRequestWithOrder[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<string>('processing')
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(1)

  const fetchData = useCallback(async () => {
    setLoading(true)
    const result = await getKycRequests({
      status: statusFilter !== 'all' ? (statusFilter as KycStatus) : undefined,
      search: search || undefined,
      page,
      limit: ITEMS_PER_PAGE,
    })
    if (!result.error && result.data) {
      setRequests(result.data)
      setTotal(result.count ?? 0)
    }
    setLoading(false)
  }, [statusFilter, search, page])

  useEffect(() => {
    void Promise.resolve().then(fetchData)
  }, [fetchData])

  function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    setPage(1)
    setSearch(searchInput)
  }

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE)

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <div>
        <h1 className="text-lg font-bold">本人確認（LINE事前eKYC）</h1>
        <p className="text-sm text-muted-foreground">
          客がLINEで事前に送った身分証を確認し、承認すると来店時にPOSの本人確認画面を自動で飛ばせます。
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <form onSubmit={handleSearch} className="relative flex-1 sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="お名前で検索..."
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
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue placeholder="全ステータス" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全ステータス</SelectItem>
            {KYC_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {KYC_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="rounded-2xl border bg-card">
        {loading ? (
          <p className="p-4 text-sm text-muted-foreground">読み込み中…</p>
        ) : requests.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">該当する申請はありません。</p>
        ) : (
          <ul className="divide-y">
            {requests.map((r) => (
              <li key={r.id}>
                <Link href={`/pos/ekyc/${r.id}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50">
                  <span className={`rounded-full px-2 py-0.5 text-xs ${KYC_STATUS_COLORS[r.status]}`}>{KYC_STATUS_LABELS[r.status]}</span>
                  <span className="flex-1 font-medium">{r.customer_name ?? '（氏名未入力）'}</span>
                  {r.order ? <span className="text-xs text-muted-foreground">受付 {r.order.order_number}</span> : null}
                  <span className="text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {totalPages > 1 ? (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            {(page - 1) * ITEMS_PER_PAGE + 1}-{Math.min(page * ITEMS_PER_PAGE, total)} / {total}件
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button variant="outline" size="sm" disabled={page === totalPages} onClick={() => setPage(page + 1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
