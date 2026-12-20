'use client'
import { ParcelTracking } from '@/components/public/parcel-tracking'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Header } from '@/components/public/header'
import { Footer } from '@/components/public/footer'
import { Package, CheckCircle2 } from 'lucide-react'
import { initLiff } from '@/lib/liff-client'
import { getMyOrdersByIdToken, submitTrackingByIdToken } from '@/actions/orders'

interface MyOrder {
  order_number: string
  status: string
  tracking_number: string | null
  created_at: string
  _db?: string
}

export default function TrackPage() {
  const [loading, setLoading] = useState(true)
  const [inLine, setInLine] = useState(true)
  const [idToken, setIdToken] = useState<string | null>(null)
  const [pending, setPending] = useState<MyOrder[]>([])
  async function loadPending(token: string) {
    const data = (await getMyOrdersByIdToken(token)) as MyOrder[]
    const shipment = new URLSearchParams(window.location.search).get('shipment')
    setPending(data.filter(o => (o.status === '申込' || o.status === '発送済') &&
      (!shipment || shipment === o._db + '-' + o.order_number)))
  }

  useEffect(() => {
    const u = new URLSearchParams(window.location.search).get('u')
    if (u) {
      setIdToken(u)
      loadPending(u).finally(() => setLoading(false))
      return
    }
    initLiff().then(async (state) => {
      if (!state.inLiff || !state.idToken) {
        setInLine(false)
        setLoading(false)
        return
      }
      setIdToken(state.idToken)
      await loadPending(state.idToken)
      setLoading(false)
    })
  }, [])

  return (
    <div className="min-h-screen bg-muted/50">
      <Header />
      <div className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="mb-1 text-xl font-bold">追跡番号のご登録</h1>
        <p className="mb-6 text-sm text-muted-foreground">
          商品を発送されたら、お問い合わせ番号（追跡番号）をご登録ください。
        </p>

        {loading ? (
          <div className="space-y-3">
            {[0].map((i) => (
              <Card key={i}>
                <CardContent className="animate-pulse space-y-3 py-4">
                  <div className="h-4 w-40 rounded bg-gray-200" />
                  <div className="h-9 w-full rounded bg-gray-200" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : !inLine ? (
          <Card>
            <CardContent className="space-y-3 py-8 text-center">
              <p className="text-sm text-muted-foreground">
                このページは公式LINEのメニューから開いてください。
              </p>
              <Link href="/tracking">
                <Button variant="outline">注文番号で登録する</Button>
              </Link>
            </CardContent>
          </Card>
        ) : pending.length === 0 ? (
          <Card>
            <CardContent className="space-y-3 py-8 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-green-500" />
              <p className="text-sm text-muted-foreground">
                現在、追跡番号を登録できる注文はありません。査定状況をご確認ください。
              </p>
              <Link href="/my-orders">
                <Button variant="outline">査定状況を見る</Button>
              </Link>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {pending.map((o) => (
              <Card key={`${o._db ?? 't'}-${o.order_number}`}>
                <CardContent className="space-y-2 py-4">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-mono text-sm">
                      <Package className="h-4 w-4 text-muted-foreground" />
                      {o.order_number}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(o.created_at).toLocaleDateString('ja-JP')} 申込
                    </span>
                  </div>
                  <ParcelTracking existing={o.tracking_number} status={o.status}
                      save={value => submitTrackingByIdToken(idToken!, o.order_number, value, o._db)}
                      onSaved={value => setPending(current => current.map(row => row._db === o._db && row.order_number === o.order_number
                        ? { ...row, tracking_number: value, status: '発送済', editUrl: null } : row))} />
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
      <Footer />
    </div>
  )
}
