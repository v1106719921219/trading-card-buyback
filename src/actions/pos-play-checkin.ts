'use server'

import { z } from 'zod'
import { createHash } from 'node:crypto'
import { applyPlay, capacity, joinPlay, playView, seatWaiting, type PlayView } from '@/lib/pos-play'
import { loadBoard, saveBoard } from '@/lib/pos-play-board'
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

async function identify(input: z.input<typeof login>, fixed: boolean) {
  const tenant = await getTenant()
  const parsed = login.safeParse(input)
  if (!parsed.success || tenant?.slug !== 'yamaguchi-cardshop' || !isStoreMode(tenant.mode) ||
      !tenant.line_login_channel_id || !tenant.line_liff_id || !tenant.line_channel_id) return { error: retry }
  const { id, idToken, accessToken } = parsed.data
  if (fixed && await readDoor(tenant.id) !== id) return { error: '店頭のプレイ席QRを読み直してください。' }
  const verified = await verifyLiffIdToken(idToken, tenant.line_login_channel_id)
  if (!verified?.userId) return { error: retry }
  const friend = await storeFriendship(tenant.line_login_channel_id, verified.userId, accessToken)
  if (friend !== 'friend') return { error: friend === 'missing' ? '店舗公式LINEの友だち追加をお願いします。' : retry, friend }
  const { data, error } = await createAdminClient().from('store_customers').select('id,name,address,updated_at')
    .eq('tenant_id', tenant.id).eq('line_user_id', verified.userId).maybeSingle()
  if (error) return { error: failed }
  return { tenantId: tenant.id, lineId: verified.userId, prior: data }
}

async function verifiedVisitor(input: z.input<typeof login>) {
  const auth = await identify(input, false)
  if (!auth.tenantId) return { error: auth.error, friend: auth.friend }
  const saved = await readInvite(auth.tenantId, input.id)
  if (!saved || saved.info.customer || saved.info.saving) return { error: expired }
  return { ...auth, saved }
}

// 同じLINEからの初回同時送信も、店舗ごとに同じ主キーで一度だけ登録する。
function visitorId(tenantId: string, lineId: string) {
  const bytes = createHash('sha256').update('play:' + tenantId + ':' + lineId).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function saveVisitor(auth: { tenantId: string; lineId: string; prior: {
  id: string; updated_at: string; name: string; address: string | null
} | null }, name: string, address: string) {
  const { tenantId, lineId, prior } = auth
  if (prior && name === prior.name && address === prior.address) return prior.id
  const customers = createAdminClient().from('store_customers')
  const result = prior
    ? await customers.update({ name, address }).eq('tenant_id', tenantId).eq('id', prior.id)
        .eq('line_user_id', lineId).eq('updated_at', prior.updated_at).select('id').maybeSingle()
    : await customers.insert({ id: visitorId(tenantId, lineId), tenant_id: tenantId, line_user_id: lineId, name, address }).select('id').maybeSingle()
  return result.error || !result.data?.id ? null : String(result.data.id)
}

export async function playProfile(input: z.input<typeof login>) {
  const result = await verifiedVisitor(input)
  if (!('saved' in result)) return { error: result.error, friend: result.friend }
  return { name: String(result.prior?.name ?? ''), address: String(result.prior?.address ?? ''), size: result.saved.info.size }
}

// LINEの本人にのみ前回の登録を提示。買取受付や購入履歴は作らない。
export async function checkInForPlay(input: z.input<typeof details>) {
  const parsed = details.safeParse(input)
  if (!parsed.success) return { error: '代表者の氏名と住所を入力してください。' }
  const auth = await verifiedVisitor(parsed.data)
  if (!('saved' in auth)) return { error: auth.error, friend: auth.friend }
  const { saved, tenantId } = auth
  if (saved.info.expires <= Date.now()) return { error: expired }
  const db = createAdminClient()
  const updateInvite = (version: string, value: object) => db.from('app_settings').update({ value: JSON.stringify(value) })
    .eq('tenant_id', tenantId).eq('key', saved.key).eq('updated_at', version).select('updated_at').maybeSingle()
  const lock = await updateInvite(saved.version, { ...saved.info, saving: true })
  if (lock.error || !lock.data?.updated_at) return { error: expired }
  const { name, address } = parsed.data
  const customer = await saveVisitor(auth, name, address)
  if (!customer) {
    await updateInvite(lock.data.updated_at, saved.info)
    return { error: failed }
  }
  const done = await updateInvite(lock.data.updated_at, { ...saved.info, customer })
  if (done.error || !done.data) return { error: failed }
  return { ok: true }
}

const doorKey = (tenantId: string) => 'pos-play-door:' + tenantId
async function readDoor(tenantId: string) {
  const { data, error } = await createAdminClient().from('app_settings').select('value')
    .eq('tenant_id', tenantId).eq('key', doorKey(tenantId)).maybeSingle()
  return !error && data && z.uuid().safeParse(data.value).success ? String(data.value) : null
}

// 固定QRは店舗単位。スタッフの一時受付QRと別のキーで管理する。
export async function playDoorUrl() {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id ||
      !tenant.line_liff_id || !tenant.line_login_channel_id || !tenant.line_channel_id) return { error: unavailable }
  let id = await readDoor(tenant.id)
  if (!id) {
    const { error } = await createAdminClient().from('app_settings').insert({
      tenant_id: tenant.id, key: doorKey(tenant.id), value: crypto.randomUUID(), description: 'プレイ席・店頭固定QR',
    })
    if (error && error.code !== '23505') return { error: unavailable }
    id = await readDoor(tenant.id)
  }
  if (!id) return { error: unavailable }
  return { url: 'https://liff.line.me/' + tenant.line_liff_id + '?play=self-' + id }
}

const selfRequest = login.extend({
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('open') }),
    z.object({ kind: z.literal('status') }),
    z.object({ kind: z.literal('join'), size: z.number().int().min(1).max(capacity),
      profile: details.pick({ name: true, address: true }).optional() }),
    z.object({ kind: z.literal('cancel'), no: z.number().int().positive() }),
  ]),
})
type SelfResult = { error: string; friend?: string } |
  { view: PlayView; profile?: { name: string; address: string } }

export async function selfPlay(input: z.input<typeof selfRequest>): Promise<SelfResult> {
  const parsed = selfRequest.safeParse(input)
  if (!parsed.success) return { error: '人数・氏名・住所をご確認ください。' }
  const auth = await identify(parsed.data, true)
  if (!auth.tenantId) return { error: auth.error || retry, friend: auth.friend }
  const { tenantId, prior } = auth
  const { action } = parsed.data
  let customer: string | undefined = prior?.id
  for (let attempt = 0; attempt < 4; attempt++) {
    const saved = await loadBoard(tenantId)
    if (!saved) return { error: '席の状態を取得できません。もう一度お試しください。' }
    const { board, version } = saved
    const view = playView(board, customer)
    if (action.kind === 'open') {
      if (view.own) return { view }
      return { view, profile: { name: prior?.name ?? '', address: prior?.address ?? '' } }
    }
    if (action.kind === 'status') return { view }
    let next
    const now = Date.now()
    if (action.kind === 'cancel') {
      if (view.own?.kind !== 'waiting' || view.own.no !== action.no) return { view }
      const changed = applyPlay(board, action, now)
      if (!changed) return { error: failed }
      next = seatWaiting(changed, now)
    } else {
      if (view.own) return { view }
      if (attempt === 0 && action.profile) {
        customer = await saveVisitor(auth, action.profile.name, action.profile.address) ?? undefined
      } else if (!action.profile && (!prior?.name?.trim() || !prior?.address?.trim())) {
        return { error: '代表者の氏名と住所を入力してください。' }
      }
      if (!customer) return { error: failed }
      next = joinPlay(board, action.size, customer, now)
      if (!next) return { error: '順番待ちが上限に達しました。スタッフにお声がけください。' }
    }
    const result = await saveBoard(tenantId, version, next)
    if (result.version) return { view: playView(next, customer) }
  }
  return { error: '受付が混み合っています。店頭のQRから受付状況をご確認ください。' }
}
