import 'server-only'
import { z } from 'zod'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { verifyLiffIdToken } from '@/lib/line-store'
import { limitPublicRequest } from '@/lib/shared-rate-limit'

export async function verifyTransferOwner(token: string) {
  const tenant = await getTenant()
  if (!tenant || tenant.slug !== 'yamaguchi-cardshop' || !isStoreMode(tenant.mode) ||
      !tenant.line_liff_id || !tenant.line_channel_id || !tenant.line_login_channel_id ||
      !z.string().min(1).max(4000).safeParse(token).success || !await limitPublicRequest('pos-transfer', 100, 60)) return null
  const verified = await verifyLiffIdToken(token, tenant.line_login_channel_id)
  return verified?.userId ? { userId: verified.userId, tenant } : null
}
