import 'server-only'
import { signPayload, readPayload } from '@/lib/signed-payload'

/**
 * 持ち込み買取用の申込リンク（/apply?walkin=）。
 *
 * 通常の申込は商品を 1 つ以上選ばないと送信できないが、持ち込みは来店時にスタッフが商品を確認するため、
 * お客様には本人情報だけ入力してもらう。誰でも商品なしで申込できると空の申込が増えるので、
 * スタッフが発行した署名付きリンクを持っている人だけに限る。
 */
const PURPOSE = 'walk-in-apply'
export const WALK_IN_DEFAULT_VALID_DAYS = 7
export const WALK_IN_MAX_VALID_DAYS = 30

export function signWalkInToken(tenantId: string, validDays: number) {
  return signPayload(PURPOSE, { tenant_id: tenantId }, validDays * 24 * 60 * 60)
}

export function isValidWalkInToken(token: string | null | undefined, tenantId: string): boolean {
  if (!token) return false
  const payload = readPayload<{ tenant_id: string }>(token, PURPOSE)
  return !!payload && payload.tenant_id === tenantId
}
