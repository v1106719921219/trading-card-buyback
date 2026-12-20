import type { Metadata } from 'next'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { resolveReceiptHeader } from '@/lib/pos-buyback'
import { isRegisteredKiosk } from '@/lib/pos-kiosk'
import { KioskCheckin } from '@/components/public/kiosk-checkin'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: '買取の受付', robots: { index: false, follow: false } }

/**
 * 店頭の受付用の端末（docs/pos/design.md 6.4 節）。
 * LINE を使わないお客様が、店頭のタブレットで本人情報を自分で入力して受付を作る。
 * 設定タブで発行したリンクで登録した端末でだけ開ける。POS にはログインしない。
 */
export default async function KioskPage() {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) return <Unavailable message="このページは利用できません" />
  if (!(await isRegisteredKiosk(tenant))) {
    return <Unavailable message="この端末は受付用として登録されていません。POS の設定タブで登録用のリンクを発行し、この端末で開いてください。" />
  }
  return <KioskCheckin storeName={resolveReceiptHeader(tenant).store_name} />
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  )
}
