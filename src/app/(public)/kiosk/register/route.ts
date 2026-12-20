import { NextResponse, type NextRequest } from 'next/server'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { KIOSK_COOKIE, kioskCookieOptions, kioskKeyMatches } from '@/lib/pos-kiosk'

export const dynamic = 'force-dynamic'

/**
 * 受付用の端末の登録。設定タブで発行したリンク（/kiosk/register?key=...）を端末で開くと、
 * 合言葉をクッキーに入れて受付の画面（/kiosk）へ送る。合言葉が違えばクッキーは入れない。
 */
export async function GET(request: NextRequest) {
  const key = request.nextUrl.searchParams.get('key') ?? ''
  const tenant = await getTenant()
  const response = NextResponse.redirect(new URL('/kiosk', request.url))
  if (tenant && isStoreMode(tenant.mode) && kioskKeyMatches(key, tenant.kiosk_token_hash)) {
    response.cookies.set(KIOSK_COOKIE, key, kioskCookieOptions)
  }
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.set('Cache-Control', 'no-store')
  return response
}
