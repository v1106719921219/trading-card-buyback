import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { SignLiff } from '@/components/public/sign-liff'

export const dynamic = 'force-dynamic'

/**
 * LINEでの署名同意（docs/pos/design.md 3.1 節 5、2026-12-03 追加）。
 * 査定確定後にLINEへ送るリンク先。店舗専用の公式LINEのLIFFで開き、明細・合計を確認して署名する。
 */
export default async function SignPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  const params = await searchParams
  const orderNumber = params.order ?? ''
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) {
    return <SignUnavailable message="このページは利用できません" />
  }
  if (!tenant.line_liff_id || !tenant.line_channel_id || !tenant.line_login_channel_id) {
    return <SignUnavailable message="準備中です。店頭のスタッフにお伝えください" />
  }
  if (!orderNumber) {
    return <SignUnavailable message="受付番号が確認できませんでした" />
  }
  return <SignLiff liffId={tenant.line_liff_id} orderNumber={orderNumber} />
}

function SignUnavailable({ message }: { message: string }) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  )
}
