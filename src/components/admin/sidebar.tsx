'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  FolderOpen,
  CreditCard,
  ShieldCheck,
  Undo2,
  Users,
  Settings,
  LogOut,
  Building2,
  Calendar,
  Menu,
  TrendingUp,
  ImageIcon,
  ClipboardList,
  IdCard,
  Sparkles,
  Store,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { getCorporateRegistryQueue } from '@/actions/corporate'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import type { Profile } from '@/types/database'

type NavItem = {
  href: string
  label: string
  icon: typeof LayoutDashboard
  adminOnly?: boolean
  /** 通販テナント専用。店舗モード（実店舗 POS）では隠す（配送・追跡・振込・eKYC・SNS 画像） */
  onlineOnly?: boolean
  /** 店舗モードでだけ出す */
  storeOnly?: boolean
}

const navItems: NavItem[] = [
  { href: '/pos', label: 'POS を開く', icon: Store, storeOnly: true },
  { href: '/admin', label: 'ダッシュボード', icon: LayoutDashboard },
  { href: '/admin/orders', label: '注文管理', icon: ShoppingCart },
  { href: '/admin/kyc', label: '本人確認', icon: IdCard, onlineOnly: true },
  { href: '/admin/offices', label: '事務所別管理', icon: Building2, onlineOnly: true },
  { href: '/admin/arrival-schedule', label: '到着予定', icon: Calendar, onlineOnly: true },
  { href: '/admin/products', label: '商品管理', icon: Package },
  { href: '/admin/price-comparison', label: '他社価格比較', icon: TrendingUp },
  { href: '/admin/box-price-comparison', label: 'BOX他社価格比較', icon: TrendingUp },
  { href: '/admin/products/price-history', label: '価格履歴', icon: TrendingUp },
  { href: '/admin/last-cost', label: '最終仕入原価', icon: ClipboardList },
  { href: '/admin/singles', label: 'シリーズ別シングル買取', icon: Sparkles },
  { href: '/admin/categories', label: 'カテゴリ管理', icon: FolderOpen },
  { href: '/admin/marketing/image', label: 'ポケモンBOX画像・投稿文', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/marketing/image-single', label: 'シングル画像・投稿文', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/marketing/image-special-box', label: 'スペシャルBOX画像・投稿文', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/marketing/image-onepiece', label: 'ワンピBOX画像・投稿文', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/marketing/image-onepiece-promo', label: 'ワンピプロモ画像・投稿文', icon: ImageIcon },
  { href: '/admin/marketing/image-psa10', label: 'PSA10買取画像', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/marketing/image-psa10-boost', label: 'PSA10強化画像', icon: ImageIcon, onlineOnly: true },
  { href: '/admin/payments', label: '振込管理', icon: CreditCard, onlineOnly: true },
  { href: '/admin/payment-verification', label: '振込確認', icon: ShieldCheck, onlineOnly: true },
  { href: '/admin/returns', label: '返品管理', icon: Undo2, onlineOnly: true },
  { href: '/admin/staff', label: 'スタッフ管理', icon: Users, adminOnly: true },
  { href: '/admin/settings', label: '設定', icon: Settings, adminOnly: true },
]

/** 役割と業態でメニューを絞る（純粋関数。テストから呼ぶ） */
export function visibleNavItems(items: NavItem[], role: string, storeMode: boolean): NavItem[] {
  return items.filter((item) => {
    if (item.adminOnly && role !== 'admin') return false
    if (item.onlineOnly && storeMode) return false
    if (item.storeOnly && !storeMode) return false
    return true
  })
}

function NavLinks({ profile, storeMode, onNavigate }: { profile: Profile; storeMode: boolean; onNavigate?: () => void }) {
  const pathname = usePathname()
  const [officeLinks, setOfficeLinks] = useState<{ id: string; name: string }[]>([])
  // 本人確認の審査待ち（撮影完了＝processing）件数。左タブにバッジ表示する
  const [pendingKyc, setPendingKyc] = useState(0)
  const [pendingRegistry, setPendingRegistry] = useState(0)

  useEffect(() => {
    const supabase = createClient()
    supabase
      .from('offices')
      .select('id, name')
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => {
        if (data) setOfficeLinks(data)
      })
  }, [])

  useEffect(() => {
    const supabase = createClient()
    const fetchPending = () => {
      supabase
        .from('kyc_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'processing')
        .then(({ count }) => setPendingKyc(count ?? 0))
      // 法人申込の登記簿の確認待ちも同じバッジに足す（確認の入口が「本人確認」画面のため）
      getCorporateRegistryQueue().then((r) => setPendingRegistry(r.pending)).catch(() => {})
    }
    fetchPending()
    // 1分ごとに更新（審査待ちの発生に気づけるように）
    const timer = setInterval(fetchPending, 60000)
    return () => clearInterval(timer)
  }, [pathname])

  const filteredItems = visibleNavItems(navItems, profile.role, storeMode)

  return (
    <nav className="flex-1 space-y-1 p-4 overflow-y-auto">
      {filteredItems.map((item) => {
        const isActive =
          pathname === item.href ||
          (pathname.startsWith(item.href + '/') &&
            // 前方一致は、より具体的なメニュー項目が存在しない場合のみ有効
            !navItems.some((other) => other.href !== item.href && other.href.startsWith(item.href + '/') && (pathname === other.href || pathname.startsWith(other.href + '/'))) &&
            // 事務所サブメニューが該当する場合は親をハイライトしない
            !(item.href === '/admin/offices' && officeLinks.some((o) => pathname.startsWith(`/admin/offices/${o.id}`))))
        return (
          <div key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              className={cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
              {item.href === '/admin/kyc' && pendingKyc + pendingRegistry > 0 && (
                <span className="ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-red-500 px-1.5 py-0.5 text-xs font-bold leading-none text-white">
                  {pendingKyc + pendingRegistry}
                </span>
              )}
            </Link>
            {item.href === '/admin/offices' &&
              officeLinks.map((office) => {
                const officeHref = `/admin/offices/${office.id}`
                const officeActive = pathname.startsWith(officeHref)
                return (
                  <Link
                    key={office.id}
                    href={officeHref}
                    onClick={onNavigate}
                    className={cn(
                      'flex items-center gap-3 rounded-md py-2 pl-10 pr-3 text-sm font-medium transition-colors',
                      officeActive
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    {office.name}
                  </Link>
                )
              })}
          </div>
        )
      })}
    </nav>
  )
}

function UserFooter({ profile, onLogout }: { profile: Profile; onLogout: () => void }) {
  return (
    <div className="border-t p-4">
      <div className="mb-2 px-3">
        <p className="text-sm font-medium">{profile.display_name}</p>
        <p className="text-xs text-muted-foreground">{profile.email}</p>
      </div>
      <Button
        variant="ghost"
        className="w-full justify-start gap-3 text-muted-foreground"
        onClick={onLogout}
      >
        <LogOut className="h-4 w-4" />
        ログアウト
      </Button>
    </div>
  )
}

export function AdminSidebar({ profile, storeMode = false }: { profile: Profile; storeMode?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)

  async function handleLogout() {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push('/login')
    router.refresh()
  }

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="fixed left-0 top-0 z-30 hidden md:flex h-screen w-64 flex-col border-r bg-card">
        <div className="flex h-16 items-center border-b px-6">
          <Link href="/admin" className="text-lg font-bold">
            買取スクエア
          </Link>
        </div>
        <NavLinks profile={profile} storeMode={storeMode} />
        <UserFooter profile={profile} onLogout={handleLogout} />
      </aside>

      {/* Mobile header + hamburger */}
      <div className="fixed top-0 left-0 right-0 z-30 flex md:hidden h-14 items-center border-b bg-card px-4 gap-3">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="shrink-0">
              <Menu className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 p-0 flex flex-col">
            <SheetHeader className="border-b px-6 py-4">
              <SheetTitle>買取スクエア</SheetTitle>
            </SheetHeader>
            <NavLinks profile={profile} storeMode={storeMode} onNavigate={() => setOpen(false)} />
            <UserFooter profile={profile} onLogout={handleLogout} />
          </SheetContent>
        </Sheet>
        <Link href="/admin" className="text-lg font-bold">
          買取スクエア
        </Link>
      </div>
    </>
  )
}
