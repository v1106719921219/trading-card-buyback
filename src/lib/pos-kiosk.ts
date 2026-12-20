import 'server-only'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'

/**
 * 店頭の受付用の端末の登録（docs/pos/design.md 6.4 節）。
 *
 * 受付用の端末は POS にログインさせない（お客様が触るので、ほかの POS 画面へ行けないようにする）。
 * 代わりに、設定タブで発行した合言葉つきのリンクを端末で 1 回開いてもらい、合言葉をクッキーに持たせる。
 * DB には合言葉のハッシュだけを置く（tenants.kiosk_token_hash）。発行し直すと、前の端末は使えなくなる。
 */

export const KIOSK_COOKIE = 'pos-kiosk'
const MAX_AGE = 365 * 24 * 60 * 60

export function newKioskKey(): string {
  return randomBytes(32).toString('base64url')
}

export function hashKioskKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

export function kioskKeyMatches(key: string | null | undefined, hash: string | null | undefined): boolean {
  if (!key || !hash || key.length > 200 || !/^[a-f0-9]{64}$/.test(hash)) return false
  return timingSafeEqual(Buffer.from(hashKioskKey(key), 'hex'), Buffer.from(hash, 'hex'))
}

export const kioskCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: MAX_AGE,
}

/** いまの端末が、この店舗の受付用の端末として登録されているか */
export async function isRegisteredKiosk(tenant: { kiosk_token_hash?: string | null }): Promise<boolean> {
  return kioskKeyMatches((await cookies()).get(KIOSK_COOKIE)?.value, tenant.kiosk_token_hash)
}
