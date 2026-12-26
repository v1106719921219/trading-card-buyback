'use server'

import { consumeInvite } from '@/lib/pos-play-invite'
import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadBoard, saveBoard } from '@/lib/pos-play-board'
import { applyPlay, command, seatWaiting, type Board, type Command, type Snapshot } from '@/lib/pos-play'

type Result = { board: Snapshot; error?: never } | { board?: never; error: string }
const conflict = '別の端末で変更されました。更新して席を確認してください。'
const unavailable = '席の状態を確認できません。更新してから操作してください。'

async function staffView(tenantId: string, board: Board, version: string | null): Promise<Result> {
  const parties = [...board.active, ...board.waiting]
  const ids = parties.flatMap(p => p.representative ? [p.representative] : [])
  const names: Record<number, string> = {}
  if (ids.length) {
    const { data } = await createAdminClient().from('store_customers').select('id,name')
      .eq('tenant_id', tenantId).in('id', ids)
    for (const p of parties) {
      const row = data?.find(r => r.id === p.representative)
      if (row) names[p.no] = row.name
    }
  }
  return { board: { ...board, names, version, now: Date.now() } }
}

async function access(input?: { version: string | null; action: Command }): Promise<Result> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id)
    return { error: '山口店スタッフでログインしてください。' }

  const existing = await loadBoard(tenant.id)
  if (!existing) return { error: unavailable }
  const { board, version } = existing
  const now = Date.now()
  if (!input) return staffView(tenant.id, board, version)
  if (version !== input.version) return { error: conflict }
  const c = command.safeParse(input.action)
  if (!c.success) return { error: '人数・席と代表者のLINEチェックインをご確認ください。' }
  const next = applyPlay(board, c.data, now)
  if (!next) return { error: '受付番号・人数・空席を確認してください。' }

  if (c.data.kind === 'start') {
    const party = next.active[next.active.length - 1]
    const representative = party.representative ?? (c.data.invite &&
      await consumeInvite(tenant.id, user.id, c.data.invite, c.data.seats.length, c.data.no))
    if (!representative) return { error: '代表者のLINEチェックインをやり直してください。' }
    if ([...board.active, ...next.waiting].some(p => p.representative === representative))
      return { error: 'この代表者はすでに受付済みです。' }
    party.representative = representative
  }
  const advanced = seatWaiting(next, now)
  const saved = await saveBoard(tenant.id, version, advanced)
  if (!saved.version) return { error: saved.error ?? conflict }
  return staffView(tenant.id, advanced, saved.version)
}

export async function readPlayBoard() { return access() }
export async function changePlayBoard(version: string | null, action: Command) {
  return access({ version, action })
}
