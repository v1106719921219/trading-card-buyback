'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ArrowLeft } from 'lucide-react'
import { getKycRequest, getKycAuditLogs } from '@/actions/kyc'
import { KycReviewPanel } from '@/components/admin/kyc/KycReviewPanel'
import { KycAuditTimeline } from '@/components/admin/kyc/KycAuditTimeline'
import { KycImageViewer } from '@/components/admin/kyc/KycImageViewer'
import {
  KYC_STATUS_LABELS,
  KYC_STATUS_COLORS,
  ID_DOCUMENT_TYPE_LABELS,
  type KycRequestWithOrder,
  type KycAuditLog,
} from '@/types/kyc'

/** 本人確認の詳細・承認（/pos側。中身は通販の管理画面と同じ actions・部品を使う） */
export default function PosEkycDetailPage() {
  const params = useParams()
  const id = params.id as string
  const [kycRequest, setKycRequest] = useState<KycRequestWithOrder | null>(null)
  const [auditLogs, setAuditLogs] = useState<KycAuditLog[]>([])
  const [loading, setLoading] = useState(true)

  const sharedApproval = kycRequest?.ocr_result?.shared_approval as { source: string; request_id: string; checked_at: string } | undefined
  const reusedFrom = (kycRequest?.ocr_result as { reused_from?: string } | null)?.reused_from

  async function fetchData() {
    setLoading(true)
    const [reqResult, logsResult] = await Promise.all([getKycRequest(id), getKycAuditLogs(id)])
    if (reqResult.data) setKycRequest(reqResult.data)
    if (logsResult.data) setAuditLogs(logsResult.data)
    setLoading(false)
  }

  useEffect(() => {
    fetchData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-12">
        <p className="text-muted-foreground">読み込み中...</p>
      </div>
    )
  }

  if (!kycRequest) {
    return (
      <div className="flex-1 space-y-4 p-4">
        <p className="text-muted-foreground">本人確認が見つかりません</p>
        <Link href="/pos/ekyc">
          <Button variant="outline">
            <ArrowLeft className="mr-2 h-4 w-4" />
            一覧に戻る
          </Button>
        </Link>
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 space-y-6 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-bold">本人確認 詳細</h1>
        <Link href="/pos/ekyc">
          <Button variant="outline" size="sm">
            <ArrowLeft className="mr-2 h-4 w-4" />
            一覧に戻る
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">申請情報</CardTitle>
            <Badge className={KYC_STATUS_COLORS[kycRequest.status]}>{KYC_STATUS_LABELS[kycRequest.status]}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">お名前</dt>
              <dd className="font-medium">{kycRequest.customer_name ?? '-'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">受付番号</dt>
              <dd className="font-medium">
                {kycRequest.order ? (
                  <Link href={`/pos/buy/${kycRequest.order.id}`} className="text-primary underline underline-offset-2">
                    {kycRequest.order.order_number}
                  </Link>
                ) : (
                  '-'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">身分証種類</dt>
              <dd className="font-medium">{ID_DOCUMENT_TYPE_LABELS[kycRequest.id_document_type]}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">申請日時</dt>
              <dd className="font-medium">{new Date(kycRequest.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</dd>
            </div>
            {kycRequest.ocr_extracted_address ? (
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">読取住所</dt>
                <dd className="font-medium">{kycRequest.ocr_extracted_address}</dd>
              </div>
            ) : null}
            {kycRequest.ocr_extracted_birth_date ? (
              <div>
                <dt className="text-muted-foreground">読取生年月日</dt>
                <dd className="font-medium">{kycRequest.ocr_extracted_birth_date}</dd>
              </div>
            ) : null}
            {kycRequest.reviewed_at ? (
              <div>
                <dt className="text-muted-foreground">承認日時</dt>
                <dd className="font-medium">{new Date(kycRequest.reviewed_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</dd>
              </div>
            ) : null}
            {kycRequest.rejection_reason ? (
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">否認理由</dt>
                <dd className="font-medium text-red-600">{kycRequest.rejection_reason}</dd>
              </div>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      {sharedApproval ? (
        <Card>
          <CardContent className="space-y-1 pt-6 text-sm">
            <p>{sharedApproval.source === 'tokyo' ? '東京・山口' : '千葉'}で承認済みの本人確認を引き継いでいます。書類画像は承認元で保管しています。</p>
            <p>承認元の本人確認ID：{sharedApproval.request_id}</p>
          </CardContent>
        </Card>
      ) : null}

      {reusedFrom ? (
        <Card>
          <CardContent className="pt-6 text-sm">
            <p>同じお客様の過去の承認済みeKYC（ID: {reusedFrom}）を引き継いでいます。今回の撮影はありません。</p>
          </CardContent>
        </Card>
      ) : null}

      {!reusedFrom && !sharedApproval ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">提出画像</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {kycRequest.id_front_image_path ? <KycImageViewer label="身分証（表面）" imagePath={kycRequest.id_front_image_path} /> : null}
              {kycRequest.id_back_image_path ? <KycImageViewer label="身分証（裏面）" imagePath={kycRequest.id_back_image_path} /> : null}
              {kycRequest.face_image_path ? <KycImageViewer label="顔写真" imagePath={kycRequest.face_image_path} /> : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {kycRequest.status === 'processing' ? <KycReviewPanel kycRequestId={kycRequest.id} onReviewed={fetchData} /> : null}

      <KycAuditTimeline logs={auditLogs} />
    </div>
  )
}
