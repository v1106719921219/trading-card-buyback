'use server'

import { requireRole } from '@/lib/security'
import { signWalkInToken, WALK_IN_DEFAULT_VALID_DAYS, WALK_IN_MAX_VALID_DAYS } from '@/lib/walk-in'

/** 持ち込み買取用（商品なしで申込できる）リンクのトークンを発行する。LINE でお客様に送る。 */
export async function createWalkInApplyLink(validDays?: number) {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { error: error ?? '権限がありません' }
  const days = Math.min(Math.max(Math.floor(validDays ?? WALK_IN_DEFAULT_VALID_DAYS), 1), WALK_IN_MAX_VALID_DAYS)
  return {
    token: signWalkInToken(user.tenant_id, days),
    expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(),
  }
}
