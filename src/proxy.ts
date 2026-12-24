import { NextRequest, NextResponse } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'
import { rateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { resolveTenantSlug } from '@/lib/tenant-slug'
import { getTenantMode } from '@/lib/tenant-mode'
import { isStoreHiddenPath, POS_HOME } from '@/lib/store-mode'

/**
 * 店舗テナントで差し替えるアイコン（ブラウザのタブ・ホーム画面）。
 * アプリ全体のアイコン（src/app の favicon.ico / icon.png / apple-icon.png）は通販のロゴなので、
 * 店舗のドメインで開いたときだけ、同じ URL で店舗のロゴ（public/store/）を返す。
 */
const STORE_ICON_REWRITES: Record<string, string> = {
  '/favicon.ico': '/store/favicon.ico',
  '/icon.png': '/store/tab-icon.png',
  '/apple-icon.png': '/store/apple-icon.png',
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // アイコンは画像を返すだけなので、通信回数の制限やセッション更新は通さない
  const storeIcon = STORE_ICON_REWRITES[pathname]
  if (storeIcon) {
    const slug = resolveTenantSlug(request.headers.get('host') || '', request.nextUrl)
    if ((await getTenantMode(slug)) === 'store') {
      return NextResponse.rewrite(new URL(storeIcon, request.url))
    }
    return NextResponse.next()
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? 'unknown'

  // ============================================================================
  // 1. Rate Limiting
  // ============================================================================

  // ログインページへのブルートフォース対策
  if (pathname === '/login' && request.method === 'POST') {
    const result = rateLimit(`login:${ip}`, RATE_LIMITS.login)
    if (!result.success) {
      return new NextResponse(
        JSON.stringify({ error: 'リクエストが多すぎます。しばらくしてからお試しください' }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(Math.ceil((result.resetAt - Date.now()) / 1000)),
          },
        }
      )
    }
  }

  // /apply のPOSTには本人確認照会・入力補助・完了画面の操作も含まれる。
  // ここでは短時間の大量通信だけを制限し、申込確定の5回/10分はcreateOrder内で数える。
  if (pathname.startsWith('/apply') && request.method === 'POST') {
    const result = rateLimit(`apply-transport:${ip}`, RATE_LIMITS.api)
    if (!result.success) {
      return new NextResponse(
        JSON.stringify({ error: '通信回数が多すぎます。1分ほど待ってからお試しください' }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(Math.ceil((result.resetAt - Date.now()) / 1000)),
          },
        }
      )
    }
  }

  // ============================================================================
  // 2. テナントSlug解決（サブドメインから）
  // ============================================================================

  const hostname = request.headers.get('host') || ''
  const tenantSlug = resolveTenantSlug(hostname, request.nextUrl)

  // リクエストヘッダーに付与（Server Components / Server Actions で headers() 経由で参照可能）
  if (tenantSlug) {
    request.headers.set('x-tenant-slug', tenantSlug)
  }
  request.headers.set('x-real-ip', ip)

  // 店舗テナント（mode = 'store'）では通販の公開ページと管理画面（/admin）を出さず、POS の入口 /pos へ送る。
  // 通販テナントや、mode 列がまだ無い DB では getTenantMode が 'store' を返さないので何もしない。
  if (isStoreHiddenPath(pathname) && (await getTenantMode(tenantSlug)) === 'store') {
    const url = request.nextUrl.clone()
    url.pathname = POS_HOME
    url.search = ''
    return NextResponse.redirect(url)
  }

  // ============================================================================
  // 3. セッション更新（Supabase Auth）
  // ============================================================================

  const response = await updateSession(request)

  // レスポンスヘッダーにも付与（ブラウザ側での参照用）
  if (tenantSlug) {
    response.headers.set('x-tenant-slug', tenantSlug)
  }
  // Do not echo the caller's IP address into responses.

  // ============================================================================
  // 4. セキュリティヘッダー付与
  // ============================================================================

  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  // camera=(self): eKYC撮影で自オリジンのgetUserMediaを使うため。()にすると自サイトでもカメラが拒否される
  response.headers.set(
    'Permissions-Policy',
    'camera=(self), microphone=(), geolocation=()'
  )
  
  // 本番環境のみHSTSを設定
  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    )
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    // 店舗テナントで差し替えるアイコン（上の除外に当たるので、個別に対象へ入れる）
    '/favicon.ico',
    '/icon.png',
    '/apple-icon.png',
  ],
}