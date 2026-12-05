'use client'

import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Loader2 } from 'lucide-react'
import { getOrderCorporateInfo, reviewCorporateRegistration, type OrderCorporateInfo } from '@/actions/corporate'
import { corporateRoleLabel } from '@/lib/corporate-display'
import type { Order, UserRole } from '@/types/database'
import { toast } from 'sonner'

const STATUS_BADGE: Record<OrderCorporateInfo['status'], { label: string; className: string }> = {
  draft: { label: '登記簿 未提出', className: 'bg-amber-100 text-amber-900' },
  pending: { label: '登記簿 確認待ち', className: 'bg-amber-100 text-amber-900' },
  approved: { label: '登記簿 確認済み', className: 'bg-green-100 text-green-800' },
  rejected: { label: '登記簿 差し戻し（再提出待ち）', className: 'bg-red-100 text-red-800' },
}

/**
 * 受付の詳細: 法人申込の法人情報と、登記簿（履歴事項全部証明書）の確認。
 * 「確認済みにする」と、この登記簿を使う注文が支払えるようになる。個人の申込では何も表示しない。
 */
export function CorporateInfoPanel({ order, role, onSaved }: { order: Order; role: UserRole | null; onSaved: () => void }) {
  const [info, setInfo] = useState<OrderCorporateInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [checks, setChecks] = useState<boolean[]>([])
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  const isRepresentative = order.corporate_applicant_role !== 'employee'
  // 登記簿との照合項目。代表者の氏名は、代表者本人の申込のときだけ照合する（登記簿に載るのは代表者だけ）
  // ai は AI の自動チェックの結果（参考表示）。AI が一致と判断していても、スタッフのチェックは自分で入れる
  const aiReview = info?.ai?.review ?? null
  const checkItems = [
    { label: '法人名が登記簿と同じ', compare: `申込: ${order.corporate_name ?? ''}`, ai: aiReview?.corporate_name_match, read: aiReview?.extracted_corporate_name },
    { label: '法人の住所が登記簿と同じ', compare: `申込: ${order.corporate_prefecture ?? ''}${order.corporate_address ?? ''}`, ai: aiReview?.address_match, read: aiReview?.extracted_address },
    ...(isRepresentative ? [{ label: '登記簿の代表者が申込者と同じ', compare: `申込者: ${order.customer_name}`, ai: aiReview?.representative_match, read: aiReview?.extracted_representatives.join('、') }] : []),
    { label: '口座名義が法人名と同じ', compare: `名義: ${order.bank_account_holder ?? ''}`, ai: aiReview?.account_holder_match, read: null },
  ]

  const load = useCallback(async () => {
    try {
      const r = await getOrderCorporateInfo(order.id)
      setLoadError(r.error ?? null)
      setInfo(r.data ?? null)
    } catch {
      setLoadError('法人情報を取得できませんでした')
    } finally {
      setLoading(false)
    }
  }, [order.id])

  const corporate = order.applicant_type === 'corporate'
  useEffect(() => {
    if (!corporate) return
    setLoading(true)
    setChecks([])
    setRejecting(false)
    setReason('')
    load()
  }, [corporate, load, order.updated_at])

  if (!corporate) return null

  const canReview = ['admin', 'manager', 'staff'].includes(role ?? '') && info?.status === 'pending'
  const allChecked = checkItems.every((_, i) => checks[i])

  async function review(approve: boolean) {
    if (saving) return
    setSaving(true)
    try {
      const r = await reviewCorporateRegistration({ orderId: order.id, approve, reason: approve ? undefined : reason, allChecked })
      if (r.error) toast.error(r.error)
      else {
        toast.success(approve ? '登記簿を確認済みにしました' : '登記簿を差し戻しました')
        onSaved()
        await load()
      }
    } catch {
      toast.error('登記簿の確認を登録できませんでした')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          法人情報
          {info && <Badge className={STATUS_BADGE[info.status].className}>{STATUS_BADGE[info.status].label}{info.reused ? '（前回分）' : ''}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-[120px_1fr] gap-3 text-sm">
          <dt className="text-muted-foreground">法人名</dt>
          <dd>{order.corporate_name}</dd>
          {order.corporate_number && (
            <>
              <dt className="text-muted-foreground">法人番号</dt>
              <dd className="font-mono">{order.corporate_number}</dd>
            </>
          )}
          <dt className="text-muted-foreground">法人の住所</dt>
          <dd>{order.corporate_prefecture}{order.corporate_address}</dd>
          <dt className="text-muted-foreground">申込者の立場</dt>
          <dd>{corporateRoleLabel(order.corporate_applicant_role)}</dd>
        </dl>

        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />登記簿を読み込んでいます...</p>
        ) : loadError ? (
          <p className="text-sm text-destructive">{loadError}</p>
        ) : info && (
          <>
            <div className="space-y-2">
              <p className="text-sm font-medium">登記簿（履歴事項全部証明書）</p>
              {info.files.length === 0 ? (
                <p className="text-sm text-muted-foreground">画像がありません</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {info.files.map((file, i) => (
                    <a key={file.id} href={file.url} target="_blank" rel="noopener noreferrer" className="block">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={file.url} alt={`登記簿 ${i + 1}枚目`} className="h-28 w-20 rounded border object-cover" />
                      <span className="block text-center text-[11px] text-muted-foreground">{i + 1}枚目{file.after_review ? '（再提出）' : ''}</span>
                    </a>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">画像を押すと別のタブで拡大して見られます（表示から5分で期限切れになるので、見られないときは再読み込みしてください）</p>
            </div>

            {info.status === 'rejected' && info.reject_reason && (
              <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">差し戻しの理由: {info.reject_reason}</p>
            )}
            {info.status === 'approved' && (
              <p className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                {info.reused ? 'この法人の登記簿は以前の申込で確認済みです。照合の作業は不要です。'
                  : info.ai?.status === 'auto_approved' ? '登記簿は AI の自動チェックで確認済みになりました（申込内容とすべて一致）。照合の作業は不要です。'
                  : '登記簿は確認済みです。'}
                {info.reviewed_at && `（${new Date(info.reviewed_at).toLocaleDateString('ja-JP')}）`}
              </p>
            )}

            {info.business_cards.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">名刺（担当者・任意）</p>
                <div className="flex flex-wrap gap-2">
                  {info.business_cards.map((card, i) => (
                    <a key={card.id} href={card.url} target="_blank" rel="noopener noreferrer" className="block">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={card.url} alt={`名刺 ${i + 1}枚目`} className="h-20 w-32 rounded border object-cover" />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {info.ai && !info.reused && (
              <div className={`space-y-2 rounded-md border p-3 text-sm ${info.ai.status === 'auto_approved' ? 'border-green-200 bg-green-50' : 'border-amber-200 bg-amber-50'}`}>
                <p className="font-medium">
                  AI の自動チェック: {info.ai.status === 'auto_approved' ? 'すべて一致（自動で確認済み）' : info.status === 'pending' ? 'スタッフの確認が必要' : '一致しない点あり'}
                </p>
                {info.ai.review.summary && <p>{info.ai.review.summary}</p>}
                {info.ai.review.concerns.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5">
                    {info.ai.review.concerns.map((concern, i) => <li key={i}>{concern}</li>)}
                  </ul>
                )}
                <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1 text-xs">
                  <dt className="text-muted-foreground">登記簿の商号</dt>
                  <dd>{info.ai.review.extracted_corporate_name ?? '読み取れず'}</dd>
                  <dt className="text-muted-foreground">登記簿の本店</dt>
                  <dd>{info.ai.review.extracted_address ?? '読み取れず'}</dd>
                  <dt className="text-muted-foreground">登記簿の代表者</dt>
                  <dd>{info.ai.review.extracted_representatives.join('、') || '読み取れず'}</dd>
                  <dt className="text-muted-foreground">発行日</dt>
                  <dd>{info.ai.review.issue_date ?? '読み取れず'}</dd>
                </dl>
                <p className="text-xs text-muted-foreground">AI が画像から読み取った内容です。読み違いがあり得るので、確認済みにする前に画像で確かめてください。</p>
              </div>
            )}

            {canReview && (
              <div className="space-y-3 rounded-md border p-3">
                <p className="text-sm font-medium">登記簿との照合</p>
                {checkItems.map((item, i) => (
                  <label key={item.label} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!!checks[i]}
                      onChange={(e) => setChecks((prev) => { const next = [...prev]; next[i] = e.target.checked; return next })}
                    />
                    <span>
                      {item.label}
                      <span className="block text-xs text-muted-foreground break-all">{item.compare}</span>
                      {item.ai != null && (
                        <span className={`block text-xs break-all ${item.ai ? 'text-green-700' : 'text-red-700'}`}>
                          AI: {item.ai ? '一致' : '一致しない'}{item.read ? `（登記簿: ${item.read}）` : ''}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
                {rejecting ? (
                  <div className="space-y-2">
                    <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="差し戻しの理由（例: 2ページ目が写っていません）" />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="destructive" disabled={saving || !reason.trim()} onClick={() => review(false)}>差し戻しを確定する</Button>
                      <Button variant="outline" disabled={saving} onClick={() => setRejecting(false)}>やめる</Button>
                    </div>
                    <p className="text-xs text-muted-foreground">差し戻すと、お客様は申込完了ページから登記簿を再提出できます。再提出のお願いは公式LINEで連絡してください（自動では送られません）。</p>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={saving || !allChecked} onClick={() => review(true)}>確認済みにする</Button>
                    <Button variant="outline" disabled={saving} onClick={() => setRejecting(true)}>差し戻す（再提出を依頼）</Button>
                  </div>
                )}
                {!allChecked && !rejecting && <p className="text-xs text-muted-foreground">すべてにチェックを入れると「確認済みにする」を押せます。確認済みにするまで、この申込は支払いできません。</p>}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
