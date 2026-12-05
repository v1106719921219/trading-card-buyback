'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { getCorporateRegistryQueue, type CorporateRegistryQueueItem } from '@/actions/corporate'
import { corporateRoleLabel } from '@/lib/corporate-display'

/**
 * 「本人確認」画面: 登記簿が未確認の法人申込の一覧。行を押すと受付の詳細（法人情報の欄）で確認できる。
 * 対象が無いときは何も表示しない。
 */
export function CorporateRegistryQueue() {
  const [items, setItems] = useState<CorporateRegistryQueueItem[]>([])

  useEffect(() => {
    let active = true
    getCorporateRegistryQueue().then((r) => { if (active) setItems(r.data) }).catch(() => {})
    return () => { active = false }
  }, [])

  if (items.length === 0) return null
  const pending = items.filter((i) => i.status === 'pending').length

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          法人申込の登記簿
          {pending > 0 && <Badge className="bg-amber-100 text-amber-900">確認待ち {pending}件</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <ul className="divide-y rounded-md border">
          {items.map((item) => (
            <li key={item.order_id}>
              <Link href={`/admin/orders/${item.order_id}`} className="block px-3 py-2 text-sm hover:bg-muted/50">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-primary underline">{item.order_number}</span>
                  <span className="font-medium">{item.corporate_name}</span>
                  <span className="text-muted-foreground">{item.customer_name}（{corporateRoleLabel(item.applicant_role)}）</span>
                  {item.status === 'pending'
                    ? <Badge className="bg-amber-100 text-amber-900">確認待ち</Badge>
                    : <Badge className="bg-red-100 text-red-800">差し戻し済み（再提出待ち）</Badge>}
                  <span className="text-xs text-muted-foreground">{new Date(item.created_at).toLocaleDateString('ja-JP')} 申込・{item.order_status}</span>
                </span>
                {item.status === 'pending' && (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {item.ai_summary ? `AI: ${item.ai_summary}` : 'AI の自動チェックの結果はまだありません'}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">行を押すと受付の詳細が開きます。「法人情報」の欄で登記簿を確認し、確認済みにするか差し戻してください。確認済みにするまで支払いできません。</p>
      </CardContent>
    </Card>
  )
}
