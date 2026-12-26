'use server'

import { consumeInvite } from '@/lib/pos-play-invite'
import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { applyPlay, boardSchema, command, emptyBoard, type Command, type Snapshot } from '@/lib/pos-play'

type Result = { board: Snapshot; error?: never } | { board?: never; error: string }
const conflict = '別の端末で変更されました。更新して席を確認してください。'
const unavailable = '席の状態を確認できません。更新してから操作してください。'

// 受付中の組だけを店舗ごとに１行で共有。書き込みは読み込んだ版に限る。
// app_settings.key の一意制約と trg_app_settings_updated_at を利用する。
async function access(input?: { version: string | null; action: Command }): Promise<Result> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id)
    return { error: '山口店スタッフでログインしてください。' }

  const db = createAdminClient()
  const key = 'pos-play-v1:' + tenant.id
  const { data, error } = await db.from('app_settings').select('value,updated_at')
    .eq('tenant_id', tenant.id).eq('key', key).maybeSingle()
  if (error || (data && !data.updated_at)) return { error: unavailable }
  let board = emptyBoard()
  if (data) {
    try { board = boardSchema.parse(JSON.parse(data.value)) }
    catch { return { error: unavailable } }
  }
  const version = data?.updated_at ?? null
  const now = Date.now()
  if (!input) return { board: { ...board, version, now } }
  if (version !== input.version) return { error: conflict }
  const c = command.safeParse(input.action)
  if (!c.success) return { error: '人数・席と代表者のLINEチェックインをご確認ください。' }
  const next = applyPlay(board, c.data, now)
  if (!next) return { error: '受付番号・人数・空席を確認してください。' }

  if (c.data.kind === 'start') {
    const representative = await consumeInvite(tenant.id, user.id, c.data.invite, c.data.seats.length, c.data.no)
    if (!representative) return { error: '代表者のLINEチェックインをやり直してください。' }
    next.active[next.active.length - 1].representative = representative
  }
  const value = JSON.stringify(next)
  const save = data
    ? db.from('app_settings').update({ value }).eq('tenant_id', tenant.id).eq('key', key).eq('updated_at', version)
    : db.from('app_settings').insert({ tenant_id: tenant.id, key, value, description: 'POS プレイ席・受付中の組' })
  const saved = await save.select('updated_at').maybeSingle()
  if (saved.error && saved.error.code !== '23505') return { error: unavailable }
  if (!saved.data?.updated_at) return { error: conflict }
  return { board: { ...next, version: saved.data.updated_at, now } }
}

export async function readPlayBoard() { return access() }
export async function changePlayBoard(version: string | null, action: Command) {
  return access({ version, action })
}
