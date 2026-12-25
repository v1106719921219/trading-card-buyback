import type { Metadata, Viewport } from 'next'
import { notFound } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { resolveReceiptHeader } from '@/lib/pos-buyback'
import { CustomerDisplay } from '@/components/pos/customer-display'

export const dynamic = 'force-dynamic'
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#f7f5f0' }
export const metadata: Metadata = {manifest:'/customer-display.webmanifest',title:'お客様用画面',robots:{index:false,follow:false},appleWebApp:{capable:true,statusBarStyle:'black-translucent',title:'お客様用画面'}}

export default async function DisplayPage() {
  const tenant=await getTenant()
  if (!tenant || tenant.slug!=='yamaguchi-cardshop' || tenant.mode!=='store') notFound()
  if ((tenant.customer_price_display ?? 'ipad')!=='ipad') return <main className="p-8">レジの設定でお客様用iPadの表示を有効にしてください。</main>
  return <CustomerDisplay store={resolveReceiptHeader(tenant).store_name}/>
}
