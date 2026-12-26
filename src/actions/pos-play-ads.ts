'use server'

import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { adsKey } from '@/lib/pos-play-ads-server'
import { adsSchema, type Ads } from '@/lib/pos-play-ads'

export async function savePlayAds(version: string | null, input: Ads) {
  const { tenant, user } = await requirePosUser(['admin','manager'])
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id)
    return { error: '山口店の管理者・マネージャーのみ変更できます。' }
  const parsed = adsSchema.safeParse(input)
  if (!parsed.success) return { error: '見出し・本文と掲載期限を確認してください。' }
  const value = JSON.stringify(parsed.data)
  const key = adsKey(tenant.id)
  const table = createAdminClient().from('app_settings')
  const save = version === null
    ? table.insert({ key, tenant_id: tenant.id, value, description: 'プレイ席モニター公開文' })
    : table.update({ value }).eq('tenant_id', tenant.id).eq('key', key).eq('updated_at', version)
  const { error, data } = await save.select('updated_at').maybeSingle()
  if (error || !data?.updated_at) return { error: '保存できません。画面を再読み込みして最新の内容を確認してください。' }
  return { version: String(data.updated_at) }
}
