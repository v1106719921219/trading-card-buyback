'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { reviewStoreProduct } from '@/actions/pos-product-requests'
import { formatDateTimeJst, formatYen } from '@/lib/pos-buyback'
import { STORE_PRODUCT_STATUS_LABELS, validateStoreProduct, type StoreProductStatus } from '@/lib/pos-product-requests'

export interface StoreProductRow {
  id: string
  name: string
  model_number: string | null
  buy_price: number
  status: StoreProductStatus
  requested_by_name: string | null
  requested_at: string
  requested_name: string | null
  requested_model_number: string | null
  reviewed_by_name: string | null
  reviewed_at: string | null
  review_note: string | null
  source_order_id: string | null
  order: { id: string; order_number: string; status: string } | null
}

const TABS: StoreProductStatus[] = ['pending', 'approved', 'rejected']

const EMPTY: Record<StoreProductStatus, string> = {
  pending: '確認待ちの申請はありません。査定で「自由入力」から価格表への追加を申請すると、ここに並びます。',
  approved: '店舗で追加した商品はまだありません。',
  rejected: '却下した申請はありません。',
}

/**
 * 追加申請・店舗で追加した商品（docs/pos/design.md 6.8 節）。
 * 申請中: 名前・型番・買取価格を直して承認／却下。登録済み・却下: 内容の修正と状態の変更。
 */
export function ProductRequestsScreen({
  canEdit,
  status,
  rows,
  loadError,
  counts,
}: {
  canEdit: boolean
  status: StoreProductStatus
  rows: StoreProductRow[]
  loadError: string | null
  counts: Record<StoreProductStatus, number>
}) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/pos/prices" className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
          <ArrowLeft className="h-4 w-4" />
          価格表
        </Link>
        <h1 className="text-lg font-bold">追加申請・店舗で追加した商品</h1>
        {!canEdit ? <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">閲覧のみ（確認は管理者が行います）</span> : null}
      </div>
      <p className="text-xs text-muted-foreground">
        価格表にない商品を現場が仮に作ったものです。買取は申請と同時に進んでいます。承認すると店舗の価格表として査定の検索に出ます。却下しても買取は取り消されません。
        どちらの場合も、ここで確かめた商品名・型番が在庫に反映され、「名前確認待ち」が外れて振り分けできるようになります。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <Link
            key={t}
            href={t === 'pending' ? '/pos/prices/requests' : `/pos/prices/requests?status=${t}`}
            className={['rounded-full border px-4 py-1.5 text-sm', status === t ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'].join(' ')}
          >
            {STORE_PRODUCT_STATUS_LABELS[t]} {counts[t]}
          </Link>
        ))}
      </div>

      {loadError ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{loadError}</p> : null}

      {rows.length === 0 && !loadError ? (
        <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">{EMPTY[status]}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <RequestRow key={`${row.id}:${row.name}:${row.model_number}:${row.buy_price}`} row={row} canEdit={canEdit} />
          ))}
        </ul>
      )}
      {rows.length >= 200 ? <p className="text-xs text-muted-foreground">200 件まで表示しています。</p> : null}
    </div>
  )
}

function RequestRow({ row, canEdit }: { row: StoreProductRow; canEdit: boolean }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState(row.name)
  const [model, setModel] = useState(row.model_number ?? '')
  const [price, setPrice] = useState(String(row.buy_price))
  const [note, setNote] = useState('')
  const dirty = name !== row.name || model !== (row.model_number ?? '') || price !== String(row.buy_price)
  const renamed = row.status !== 'pending' && (row.requested_name ?? row.name) !== row.name

  function review(decision: 'approve' | 'reject') {
    const check = validateStoreProduct({ name, model_number: model, buy_price: price })
    if (!check.ok) return toast.error(check.error)
    if (decision === 'reject' && !window.confirm(`「${check.value.name}」を却下します。価格表には載りません（買取は取り消されません）。よろしいですか？`)) return
    startTransition(async () => {
      const res = await reviewStoreProduct(row.id, { name, model_number: model, buy_price: price, decision, note })
      if (res.error) {
        toast.error(res.error)
        return
      }
      const stock = res.renamed ? `在庫 ${res.renamed} 件の名前をそろえました` : ''
      toast.success(`${check.value.name} を${decision === 'approve' ? '承認' : '却下'}しました。${stock}`)
      router.refresh()
    })
  }

  return (
    <li className="rounded-2xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>申請: {row.requested_by_name || '担当者不明'}（{formatDateTimeJst(row.requested_at)}）</span>
        {row.order ? (
          <Link href={`/pos/buy/${row.order.id}`} className="underline underline-offset-2 hover:text-foreground">
            買取 {row.order.order_number}（{row.order.status === 'キャンセル' ? '持ち帰り・取消' : row.order.status === '申込' || row.order.status === '検品完了' ? '進行中' : '支払済'}）
          </Link>
        ) : null}
        {row.reviewed_at ? (
          <span>
            確認: {row.reviewed_by_name || '—'}（{formatDateTimeJst(row.reviewed_at)}）{row.review_note ? ` ${row.review_note}` : ''}
          </span>
        ) : null}
        {renamed ? <span>申請時の名前: {row.requested_name}</span> : null}
      </div>
      {canEdit ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[220px] flex-1 text-xs text-muted-foreground">
              商品名
              <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-11 text-base text-foreground" />
            </label>
            <label className="text-xs text-muted-foreground">
              型番
              <Input value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 h-11 w-36 text-foreground" />
            </label>
            <label className="text-xs text-muted-foreground">
              買取価格
              <Input value={price} onChange={(e) => setPrice(e.target.value.normalize('NFKC').replace(/[^\d]/g, ''))} inputMode="numeric" className="mt-1 h-11 w-28 text-right text-base font-bold tabular-nums text-foreground" />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="メモ（任意。却下の理由など）" className="h-10 min-w-[200px] flex-1" />
            {row.status !== 'rejected' ? (
              <Button type="button" variant="outline" onClick={() => review('reject')} disabled={pending} className="h-10">
                <X className="h-4 w-4" />
                {row.status === 'approved' ? '価格表から外す' : '却下'}
              </Button>
            ) : null}
            <Button type="button" onClick={() => review('approve')} disabled={pending || (row.status === 'approved' && !dirty)} className="h-10">
              <Check className="h-4 w-4" />
              {row.status === 'approved' ? '修正を保存' : row.status === 'rejected' ? '承認して価格表に載せる' : dirty ? '直して承認' : '承認'}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="font-medium">{row.name}</span>
          <span className="text-sm text-muted-foreground">{row.model_number}</span>
          <span className="ml-auto font-bold tabular-nums">{formatYen(row.buy_price)}</span>
        </div>
      )}
    </li>
  )
}
