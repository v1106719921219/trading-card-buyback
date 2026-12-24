import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { resolveReceiptHeader } from '@/lib/pos-buyback'
import { CheckinLiff } from '@/components/public/checkin-liff'

export const dynamic = 'force-dynamic'

/**
 * LINE QR チェックイン（docs/pos/design.md 6.3 節）。
 * 店舗専用の公式LINEのQR（またはリッチメニュー）から開く LIFF ページ。店舗テナント以外、
 * LINEチャンネルが未設定の店舗では案内だけ出す。
 */
export default async function CheckinPage() {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) {
    return <CheckinUnavailable message="このページは利用できません" />
  }
  if (!tenant.line_liff_id || !tenant.line_channel_id || !tenant.line_login_channel_id) {
    return <CheckinUnavailable message="LINEチェックインは準備中です。受付はスタッフにお声がけください" />
  }
  const storeName = resolveReceiptHeader(tenant).store_name
  const friendUrl = tenant.slug === 'yamaguchi-cardshop' ? 'https://line.me/R/ti/p/%40818krzki' : undefined
  return <CheckinLiff friendUrl={friendUrl} historyEnabled={tenant.slug === 'yamaguchi-cardshop'} liffId={tenant.line_liff_id} storeName={storeName} waitingTicket={tenant.slug === 'yamaguchi-cardshop' && !!tenant.printer_address} />
}

function CheckinUnavailable({ message }: { message: string }) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  )
}
