import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { adsSchema, defaultAds, visibleAds } from '@/lib/pos-play-ads'

export const adsKey = (id: string) => 'pos-play-ads-v1:' + id

export async function readAds(id: string) {
  const { data, error } = await createAdminClient().from('app_settings').select('value,updated_at')
    .eq('tenant_id', id).eq('key', adsKey(id)).maybeSingle()
  if (error) return null
  if (!data) return { ads: defaultAds, version: null }
  if (!data.updated_at) return null
  try { return { ads: adsSchema.parse(JSON.parse(data.value)), version: String(data.updated_at) } }
  catch { return null }
}

// 停止中の原稿や保存用のバージョンは公開画面に渡さない。
export async function publishedAds(id: string) {
  const settings = await readAds(id)
  const fetchedAt = Date.now()
  return { ads: settings ? visibleAds(settings.ads, fetchedAt) : [], fetchedAt }
}
