import type { Metadata, Viewport } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { logout } from '@/actions/auth'
import { createClient } from '@/lib/supabase/server'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { WaitingTickets } from '@/components/pos/waiting-tickets'
import { DisplayBridge } from '@/components/pos/display-bridge'
import { PosShell } from '@/components/pos/pos-shell'
import { getCurrentOperatorName } from '@/lib/pos-operator'
import { countHeldRequests } from '@/lib/pos-catalog'
import { resolveReceiptHeader } from '@/lib/pos-buyback'
import type { Profile } from '@/types/database'

// iPad のホーム画面に追加したときに全画面で起動する（docs/pos/design.md 2.1 節）
export const metadata: Metadata = {
  title: '店舗 POS',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'POS' },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
}

export default async function PosLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login?redirect=/pos')

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile || profile.is_active === false) {
    return (
      <main className="p-8">
        <p>このアカウントは利用できません。管理者にお問い合わせください。</p>
        <form action={logout}><button type="submit" className="mt-4 underline">ログアウト</button></form>
      </main>
    )
  }

  // 管理画面と同じく、manager / admin は二段階認証済みのセッションでだけ使える（現金支払いの記録に必要）
  if (['admin', 'manager'].includes(profile.role)) {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    if (error || data?.currentLevel !== 'aal2') redirect('/account-security')
  }

  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) {
    return (
      <main className="min-h-screen flex items-center justify-center p-8">
        <div className="max-w-md space-y-4 text-center">
          <h1 className="text-xl font-bold">この店舗では POS は有効になっていません</h1>
          <p className="text-sm text-muted-foreground">
            POS は実店舗テナント（業態: 実店舗 POS）でだけ使えます。通販テナントでは管理画面をお使いください。
          </p>
          <Link href="/admin" className="inline-block underline">管理画面へ</Link>
        </div>
      </main>
    )
  }

  const operatorName = await getCurrentOperatorName(tenant.id)
  // 名前確認待ちの在庫（支払い済みの買取から出た、確認前の追加申請）の件数を、左メニューの「在庫」に出す（承認できる admin / manager にだけ）
  const heldRequests = ['admin', 'manager'].includes(profile.role) ? await countHeldRequests(tenant.id) : 0
  return (
    <PosShell
      profile={profile as Profile}
      playEnabled={tenant.slug === 'yamaguchi-cardshop'}
      transfersEnabled={tenant.slug === 'yamaguchi-cardshop'}
      tenantName={resolveReceiptHeader(tenant).store_name}
      operatorName={operatorName}
      badges={{ '/pos/stock': heldRequests }}
    >
      {tenant.slug === 'yamaguchi-cardshop' ? (
        <DisplayBridge enabled={(tenant.customer_price_display ?? 'ipad') === 'ipad'}>
          <WaitingTickets address={tenant.printer_address ?? null}>{children}</WaitingTickets>
        </DisplayBridge>
      ) : children}
    </PosShell>
  )
}
