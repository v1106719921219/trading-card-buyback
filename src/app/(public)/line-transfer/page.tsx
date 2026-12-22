import { notFound } from 'next/navigation'
import { getTenant } from '@/lib/tenant'
import { quadra } from '@/lib/square-line/estimate'
import { transferChannel, transferLiff } from '@/lib/square-line/transfer-config'
import { TransferForm } from './transfer-form'

export const dynamic='force-dynamic'
export const metadata={title:'登録情報の引き継ぎ｜買取スクエア',robots:{index:false,follow:false},referrer:'no-referrer' as const}

export default async function TransferPage() {
  const tenant=await getTenant()
  if (tenant?.id!==quadra || tenant.slug!=='quadra' || tenant.mode==='store' ||
    process.env.DISABLE_LINE_TRANSFER==='true' || !transferLiff.startsWith(transferChannel+'-')) notFound()
  return <TransferForm />
}
