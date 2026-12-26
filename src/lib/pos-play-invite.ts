import 'server-only'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { capacity } from '@/lib/pos-play'

export const invitePrefix = (tenantId: string) => 'pos-play-invite:' + tenantId + ':'
export const inviteKey = (tenantId: string, id: string) => invitePrefix(tenantId) + id
export const inviteTTL = 10 * 60 * 1000
export const partyInfo = z.object({
  size: z.number().int().min(1).max(capacity),
  no: z.number().int().positive().optional(),
})
const record = partyInfo.extend({
  staff: z.string().min(1), expires: z.number().int().positive(),
  customer: z.uuid().optional(), saving: z.boolean().optional(),
})

export async function readInvite(tenantId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return null
  const key = inviteKey(tenantId, id)
  const { data, error } = await createAdminClient().from('app_settings').select('value,updated_at')
    .eq('tenant_id', tenantId).eq('key', key).maybeSingle()
  if (error || !data?.updated_at) return null
  try {
    const info = record.parse(JSON.parse(data.value))
    if (info.expires <= Date.now()) return null
    return { key, info, version: data.updated_at }
  } catch { return null }
}

// 一度使った受付は別の組に流用できない。席・人数・版を確認した後、開始時にのみ消費する。
export async function consumeInvite(tenantId: string, staff: string, id: string, size: number, no?: number) {
  const saved = await readInvite(tenantId, id)
  if (!saved || saved.info.staff !== staff || !saved.info.customer ||
      saved.info.size !== size || saved.info.no !== no) return null
  const { data, error } = await createAdminClient().from('app_settings').delete()
    .eq('tenant_id', tenantId).eq('key', saved.key).eq('updated_at', saved.version).select('key').maybeSingle()
  return !error && data ? saved.info.customer : null
}
