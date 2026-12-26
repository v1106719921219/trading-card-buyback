'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolveOperatorName } from '@/lib/pos-operator'
import { arPrice, type ArStock } from '@/lib/pos-ar'
import { arColumns, arId, arKey, arManifest, arNotes, parseArFile } from '@/lib/pos-ar-server'

const path = '/pos/stock/ar'
const denied = '山口店のスタッフでログインしてください。'

export async function importArBatch(raw: string) {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) return { error: denied }
  if (!parseArFile(raw)) return { error: '今回のAR専用ファイルを選んでください。' }
  const { error } = await createAdminClient().from('app_settings').insert({
    tenant_id: tenant.id, key: arKey(tenant.id), value: raw.trim(), description: '店舗AR・検品前の仕入れ明細',
  })
  if (error && error.code !== '23505') return { error: '取り込みできませんでした。回線を確認してください。' }
  revalidatePath(path)
  return { error: null }
}

const selections = z.array(z.object({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  grade: z.enum(['A', 'B', 'C', 'D']),
}).strict()).min(1).max(100)

export async function saveArGrades(input: z.input<typeof selections>): Promise<{ error: string } | { rows: ArStock[] }> {
  const { user, tenant } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id) return { error: denied }
  const result = selections.safeParse(input)
  if (!result.success) return { error: '入力は1〜100枚ずつ確定してください。' }
  const picks = new Map(result.data.map(row => [row.id, row.grade]))
  if (picks.size !== result.data.length) return { error: '同じ在庫番号が重複しています。' }
  const cards = await arManifest(tenant.id)
  if (!cards) return { error: '仕入れ明細を先に取り込んでください。' }
  if (cards.some(card => (!Number.isSafeInteger(card.base) || card.base <= 0) &&
    card.units.some(unit => picks.has(arId(tenant.id, unit))))) return { error: '通販販売価格を確認してから登録してください。' }
  const rows = cards.flatMap(card => card.units.flatMap(unit => {
    const id = arId(tenant.id, unit)
    const grade = picks.get(id)
    if (!grade) return []
    return [{
      id, tenant_id: tenant.id, source: 'manual', created_by: user.id, notes: arNotes(unit),
      name: card.name + ' AR', model_number: card.code + ' ' + card.num,
      quantity: 1, cost: unit.cost, allocation: 'store', condition_rank: grade, sale_price: arPrice(card.base, grade),
    }]
  }))
  if (rows.length !== picks.size) return { error: '仕入れ明細と一致しません。画面を更新してください。' }

  const db = createAdminClient()
  const operator = await resolveOperatorName(tenant.id, user.display_name)
  // One INSERT for the whole selection. A concurrent confirmation never overwrites other grades or restores sold stock.
  const { error } = await db.from('inventory_items').insert(rows)
  if (error && error.code !== '23505') return { error: '登録できませんでした。在庫を確認して再試行してください。' }
  const { data, error: readError } = await db.from('inventory_items')
    .select('id, created_by, created_at, notes, condition_rank')
    .eq('tenant_id', tenant.id).eq('source', 'manual').in('id', [...picks.keys()])
  if (readError || !data) return { error: '入庫結果を確認できません。同じ選択で再試行してください。' }
  const expected = new Map(rows.map(r => [r.id, r.notes]))
  const valid = data.filter(row => expected.get(row.id) === row.notes)
  if (valid.length) {
    // Retry after a dropped response can complete the audit record without a second receipt.
    const movement = await db.from('inventory_movements').upsert(valid.map(row => ({
      id: row.id, tenant_id: tenant.id, inventory_item_id: row.id, kind: 'in', quantity: 1,
      reason: 'AR 状態確定・メルカリ仕入れ', created_by: row.created_by, created_at: row.created_at,
      created_by_name: row.created_by === user.id ? operator : null,
    })), { onConflict: 'id', ignoreDuplicates: true })
    if (movement.error) return { error: '入庫済みですが履歴の保存に失敗しました。同じ選択で再試行してください。' }
  }
  for (const p of [path, '/pos/stock', '/pos/sell', '/pos/status', '/pos/analytics']) revalidatePath(p)
  if (valid.length !== rows.length || valid.some(row => picks.get(row.id) !== row.condition_rank))
    return { error: '別の登録と重複しました。画面を更新して確定済みの状態を確認してください。' }
  const saved = await db.from('inventory_items').select(arColumns).eq('tenant_id', tenant.id).in('id', [...picks.keys()])
  if (saved.error || saved.data?.length !== rows.length) return { error: '入庫済みです。画面を更新してください。' }
  return { rows: saved.data }
}
