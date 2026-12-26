import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { boardSchema, emptyBoard, type Board } from '@/lib/pos-play'

const boardKey = (tenantId: string) => 'pos-play-v1:' + tenantId

// 店頭・LINEのどちらからでも同じ版を読み、版が変わっていたら上書きしない。
export async function loadBoard(tenantId: string) {
  const { data, error } = await createAdminClient().from('app_settings').select('value,updated_at')
    .eq('tenant_id', tenantId).eq('key', boardKey(tenantId)).maybeSingle()
  if (error || (data && !data.updated_at)) return null
  try {
    const board = data ? boardSchema.parse(JSON.parse(data.value)) : emptyBoard()
    return { board, version: (data?.updated_at ?? null) as string | null }
  } catch { return null }
}

export async function saveBoard(tenantId: string, version: string | null, board: Board) {
  const db = createAdminClient()
  const key = boardKey(tenantId)
  const value = JSON.stringify(boardSchema.parse(board))
  const save = version
    ? db.from('app_settings').update({ value }).eq('tenant_id', tenantId).eq('key', key).eq('updated_at', version)
    : db.from('app_settings').insert({ tenant_id: tenantId, key, value, description: 'POS プレイ席・受付中の組' })
  const saved = await save.select('updated_at').maybeSingle()
  if (saved.error && saved.error.code !== '23505') return { error: '席の状態を保存できません。更新してください。' }
  if (!saved.data?.updated_at) return { error: '席の状況が変わりました。空席を確認してください。' }
  return { version: String(saved.data.updated_at) }
}
