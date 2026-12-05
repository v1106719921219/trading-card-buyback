'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2 } from 'lucide-react'
import { getCorporateRegistryStatus, resubmitCorporateRegistry, uploadCorporateRegistryFile } from '@/actions/corporate'
import { initLiff } from '@/lib/liff-client'
import { shrinkImageForUpload } from '@/lib/shrink-image'
import { toast } from 'sonner'

const MAX_FILES = 6

/**
 * 申込完了ページ: 法人申込の登記簿の状態。確認待ちなら案内、差し戻しなら再提出の受付を出す。
 * 個人の申込・確認済みの場合は何も表示しない。
 */
export function CorporateRegistryStatus({ orderNumber }: { orderNumber: string | null }) {
  const [status, setStatus] = useState<{ status: string; reject_reason: string | null } | null>(null)
  const [idToken, setIdToken] = useState<string | undefined>(undefined)
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (!orderNumber) return
    let active = true
    initLiff().then(async ({ idToken: token }) => {
      const result = await getCorporateRegistryStatus(orderNumber, token ?? undefined)
      if (!active) return
      setIdToken(token ?? undefined)
      setStatus(result)
    }).catch(() => {})
    return () => { active = false }
  }, [orderNumber])

  if (!orderNumber || !status) return null

  if (status.status === 'pending') {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-left text-sm">
        <p className="font-bold">登記簿を確認しています</p>
        <p className="mt-2">法人でのお申し込みは、登記簿の確認が終わるまでお支払いができません。確認が終わりましたら、そのままお手続きが進みます。</p>
      </div>
    )
  }
  if (status.status !== 'rejected') return null

  function addFiles(list: FileList | null) {
    if (!list) return
    const next = [...files]
    for (const file of Array.from(list)) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast.error('登記簿は写真（JPEG・PNG）でアップロードしてください'); continue }
      if (file.size > 10 * 1024 * 1024) { toast.error('写真は1枚10MB以下にしてください'); continue }
      if (next.length >= MAX_FILES) { toast.error(`登記簿の写真は${MAX_FILES}枚までです`); break }
      next.push(file)
    }
    setFiles(next)
  }

  async function send() {
    if (sending || !orderNumber || files.length === 0) return
    setSending(true)
    try {
      for (const file of files) {
        const body = new FormData()
        body.set('order_number', orderNumber)
        if (idToken) body.set('line_id_token', idToken)
        body.set('file', await shrinkImageForUpload(file), 'registry.jpg')
        const uploaded = await uploadCorporateRegistryFile(body)
        if (uploaded.error) { toast.error(uploaded.error); return }
      }
      const result = await resubmitCorporateRegistry(orderNumber, idToken)
      if (result.error) { toast.error(result.error); return }
      toast.success('登記簿を再提出しました')
      setFiles([])
      setStatus({ status: 'pending', reject_reason: null })
    } catch {
      toast.error('送信に失敗しました。通信環境を確認してもう一度お試しください')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-red-300 bg-red-50 p-4 text-left text-sm">
      <p className="font-bold">登記簿の再提出をお願いします</p>
      {status.reject_reason && <p>理由: {status.reject_reason}</p>}
      <p>登記簿（履歴事項全部証明書）の全ページの写真を、もう一度アップロードしてください（{MAX_FILES}枚まで・PDFは不可）。</p>
      <Input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={sending} onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} className="bg-white" />
      {files.length > 0 && (
        <ul className="list-disc pl-5">
          {files.map((file, i) => <li key={`${file.name}-${file.lastModified}-${i}`} className="break-all">{i + 1}枚目: {file.name}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={sending || files.length === 0} onClick={send}>
          {sending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />送信中...</> : '登記簿を再提出する'}
        </Button>
        {files.length > 0 && !sending && <Button type="button" variant="outline" onClick={() => setFiles([])}>選び直す</Button>}
      </div>
    </div>
  )
}
