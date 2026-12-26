'use server'

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/admin'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { verifyLiffIdToken } from '@/lib/line-store'
import { storeFriendship } from '@/lib/pos-line-friendship'
import { requirePosUser } from '@/lib/pos-auth'
import { invitePrefix, inviteKey, inviteTTL, partyInfo, readInvite } from '@/lib/pos-play-invite'

const unavailable = 'プレイ席のQRを発行できません。店舗のLINE設定をご確認ください。'
const expired = 'QRの有効期限が切れたか、すでに使用されています。新しいQRを発行してください。'

export async function issuePlayInvite(input: z.input<typeof partyInfo>, previous?: string) {
  const { user, tenant } = await requirePosUser()
  const parsed = partyInfo.safeParse(input)
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id || !parsed.success ||
      !tenant.line_liff_id || !tenant.line_login_channel_id || !tenant.line_channel_id) return { error: unavailable }
  const db = createAdminClient()
  if (previous) {
    const old = await readInvite(tenant.id, previous)
    if (old && old.info.staff === user.id) {
      const invalidated = await db.from('app_settings').delete().eq('tenant_id', tenant.id)
        .eq('key', old.key).eq('updated_at', old.version).select('key').maybeSingle()
      if (invalidated.error || !invalidated.data) return { error: '受付状態が変わりました。再発行してください。' }
    }
  }
  const id = crypto.randomUUID()
  const now = Date.now()
  const info = { ...parsed.data, staff: user.id, expires: now + inviteTTL }
  await db.from('app_settings').delete().eq('tenant_id', tenant.id).like('key', invitePrefix(tenant.id) + '%')
    .lt('updated_at', new Date(now - inviteTTL).toISOString())
  const { error } = await db.from('app_settings').insert({
    tenant_id: tenant.id, key: inviteKey(tenant.id, id), value: JSON.stringify(info), description: 'プレイ席・一時受付',
  })
  if (error) return { error: unavailable }
  return { id, url: 'https://liff.line.me/' + tenant.line_liff_id + '?play=' + id }
}

export async function playInviteStatus(id: string) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) return { error: unavailable }
  const saved = await readInvite(tenant.id, id)
  if (!saved || saved.info.staff !== user.id) return { error: expired }
  if (!saved.info.customer) return { name: null }
  const { data } = await createAdminClient().from('store_customers').select('name')
    .eq('tenant_id', tenant.id).eq('id', saved.info.customer).maybeSingle()
  return data?.name ? { name: String(data.name), remainingMs: Math.max(0, saved.info.expires - Date.now()) } : { error: '登録情報を確認できません。' }
}

const login = z.object({
  id: z.uuid(), idToken: z.string().min(1).max(4000), accessToken: z.string().min(1).max(4096),
})
const details = login.extend({
  name: z.string().trim().min(1).max(100), address: z.string().trim().min(1).max(300),
})
const failed = '登録情報を確認できません。スタッフにお声がけください。'
const retry = 'LINEからプレイ席のQRを読み直してください。'

async function verifiedVisitor(input: z.input<typeof login>) {
  const tenant = await getTenant()
  const parsed = login.safeParse(input)
  if (!parsed.success || tenant?.slug !== 'yamaguchi-cardshop' || !isStoreMode(tenant.mode) ||
      !tenant.line_login_channel_id || !tenant.line_liff_id || !tenant.line_channel_id) return { error: retry }
  const { id, idToken, accessToken } = parsed.data
  const saved = await readInvite(tenant.id, id)
  if (!saved || saved.info.customer || saved.info.saving) return { error: expired }
  const verified = await verifyLiffIdToken(idToken, tenant.line_login_channel_id)
  if (!verified?.userId) return { error: retry }
  const friend = await storeFriendship(tenant.line_login_channel_id, verified.userId, accessToken)
  if (friend !== 'friend') return { error: friend === 'missing' ? '店舗公式LINEの友だち追加をお願いします。' : retry, friend }
  const { data, error } = await createAdminClient().from('store_customers').select('id,name,address,updated_at')
    .eq('tenant_id', tenant.id).eq('line_user_id', verified.userId).maybeSingle()
  if (error) return { error: failed }
  return { saved, tenantId: tenant.id, lineId: verified.userId, prior: data }
}

export async function playProfile(input: z.input<typeof login>) {
  const result = await verifiedVisitor(input)
  if (!result.saved) return { error: result.error, friend: result.friend }
  return { name: String(result.prior?.name ?? ''), address: String(result.prior?.address ?? ''), size: result.saved.info.size }
}

// LINEの本人にのみ前回の登録を提示。買取受付や購入履歴は作らない。
export async function checkInForPlay(input: z.input<typeof details>) {
  const parsed = details.safeParse(input)
  if (!parsed.success) return { error: '代表者の氏名と住所を入力してください。' }
  const auth = await verifiedVisitor(parsed.data)
  if (!auth.saved) return { error: auth.error, friend: auth.friend }
  const { saved, tenantId, lineId, prior } = auth
  if (saved.info.expires <= Date.now()) return { error: expired }
  const db = createAdminClient()
  const updateInvite = (version: string, value: object) => db.from('app_settings').update({ value: JSON.stringify(value) })
    .eq('tenant_id', tenantId).eq('key', saved.key).eq('updated_at', version).select('updated_at').maybeSingle()
  const lock = await updateInvite(saved.version, { ...saved.info, saving: true })
  if (lock.error || !lock.data?.updated_at) return { error: expired }
  const { name, address } = parsed.data
  const customers = db.from('store_customers')
  const result = prior
    ? await customers.update({ name, address }).eq('tenant_id', tenantId).eq('id', prior.id)
        .eq('line_user_id', lineId).eq('updated_at', prior.updated_at).select('id').maybeSingle()
    : await customers.insert({ tenant_id: tenantId, line_user_id: lineId, name, address }).select('id').maybeSingle()
  if (result.error || !result.data?.id) {
    await updateInvite(lock.data.updated_at, saved.info)
    return { error: failed }
  }
  const done = await updateInvite(lock.data.updated_at, { ...saved.info, customer: result.data.id })
  if (done.error || !done.data) return { error: failed }
  return { ok: true }
}
