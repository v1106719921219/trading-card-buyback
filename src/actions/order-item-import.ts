'use server'

import Anthropic from '@anthropic-ai/sdk'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireRole } from '@/lib/security'

/**
 * 注文の詳細画面で、LINE のやりとりを貼り付けて明細をまとめて登録する。
 *
 * 持ち込み買取では、商品・数量・価格を LINE で決めてから管理画面に入れている。
 * 1 件ずつ商品を探して足し、価格表の単価を合意した単価に直す手間をなくすためのもの。
 *
 * - AI は「商品の表記・数量・単価」を読み取るだけ。どの商品かはスタッフが画面で確認して決める
 * - スタッフが選んだ「略称 → 商品」は覚えておき、次回から自動で当てる（product_aliases）
 * - 商品マスタに無い商品・まとめ売りの書き方は、商品を選ばずに LINE の表記のまま登録できる（商品マスタには結び付かない）
 * - 単価は LINE で合意した値をそのまま入れる（価格表と違ってよい）
 */

const EDITABLE_STATUSES = ['承認待ち', '申込', '発送済']
const MAX_TEXT = 20_000
const MAX_LINES = 200

export interface ParsedChatLine {
  /** やりとりに書かれていた商品の表記（略称のまま） */
  name: string
  quantity: number
  /** やりとりに書かれていた単価。書かれていなければ null */
  unit_price: number | null
  /** 商品名の検索に使えそうな語（AI が補ったもの） */
  keywords: string[]
  /** 覚えている略称に一致した商品 */
  alias_product_id: string | null
  /** 商品マスタから探した候補（覚えている略称に一致したときは、その商品だけ） */
  candidates: ProductCandidate[]
}

/** 画面の商品選択と同じ項目 */
export interface ProductCandidate {
  id: string
  name: string
  model_number: string | null
  set_number: string | null
  price: number
}

const CANDIDATE_COLUMNS = 'id, name, model_number, set_number, price'
const CANDIDATE_LIMIT = 30

/** ilike の検索語として安全な形にする（% と _ は文字として扱う） */
function likeTerm(value: string): string | null {
  const t = value.normalize('NFKC').trim().replace(/[\\%_]/g, (c) => '\\' + c)
  return t.length >= 2 ? `%${t}%` : null
}

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'quantity', 'unit_price', 'keywords'],
        properties: {
          name: { type: 'string', description: 'やりとりに書かれている商品の表記（略称のまま）。書かれていなければ空文字' },
          quantity: { type: 'integer', description: '数量' },
          unit_price: { type: 'integer', description: '1 点あたりの単価（円）。書かれていなければ 0' },
          keywords: { type: 'array', items: { type: 'string' }, description: '正式な商品名に含まれていそうな語。最大 3 つ' },
        },
      },
    },
  },
} as const

/** 略称の表記ゆれを吸収する（全角・半角、大文字・小文字、空白の違いを無視） */
function normalizeAlias(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s　]/g, '').slice(0, 100)
}

async function loadEditableOrder(orderId: string) {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { error: error ?? '権限がありません' } as const
  const supabase = await createClient()
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, tenant_id')
    .eq('id', orderId)
    .eq('tenant_id', user.tenant_id)
    .maybeSingle()
  if (!order) return { error: '注文が見つかりません' } as const
  return { user, supabase, order } as const
}

/** 貼り付けられたやりとりから、商品の表記・数量・単価を読み取る（登録はしない） */
export async function parseChatForOrderItems(orderId: string, text: string): Promise<{ lines?: ParsedChatLine[]; error?: string; truncated?: boolean }> {
  const ctx = await loadEditableOrder(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return { error: 'AI機能が設定されていません' }
  const body = (text ?? '').trim()
  if (!body) return { error: 'やりとりを貼り付けてください' }
  if (body.length > MAX_TEXT) return { error: `文章が長すぎます（${MAX_TEXT.toLocaleString()}文字まで）。日付ごとに分けて貼り付けてください` }

  let raw = ''
  let truncated = false
  try {
    const client = new Anthropic({ apiKey })
    const response = await client.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 8192,
      output_config: { format: { type: 'json_schema', schema: RESULT_SCHEMA } },
      messages: [{
        role: 'user',
        content: `トレーディングカード買取店とお客様の LINE のやりとりから、買い取る商品の行だけを読み取ってください。

## やりとり
${body}

## ルール
- 商品 1 行につき 1 件返してください。書かれている順番のまま返します。
- name は、やりとりに書かれている表記をそのまま入れます（略称を正式名に直さない）。商品名が書かれていない行は空文字にします。
- 「100X8600=860,000」「2300X4=9200」のように、数量と単価の順番は行によって入れ替わります。「=」のあとの小計があれば、数量×単価が小計と一致する向きにしてください。小計がなければ、金額らしい大きいほうを単価にします。
- 単価が書かれていなければ unit_price は 0 にします。数量が書かれていなければ 1 にします。
- 「残りの分」「繰り越し」「合計」「現金○円」「振込」などは支払いや残額の行なので、商品として返しません。
- 「昨日の夜の分」のように、前のやりとりですでに出た商品をもう一度書いているだけの行も、書かれていればそのまま 1 件として返します（重複の判断はスタッフが行います）。
- 同じ商品でも単価が違えば別の行にします。
- keywords には、正式な商品名に含まれていそうな語を最大 3 つ入れます。「シュリなし」は「シュリンク無し」、「シュリ付き」「シュリbox」は BOX の商品、のように店の言い回しを補ってください。分からなければ name をそのまま 1 つ入れます。`,
      }],
    })
    const content = response.content.find((b) => b.type === 'text')
    raw = content && content.type === 'text' ? content.text : ''
    truncated = response.stop_reason === 'max_tokens'
  } catch (e) {
    console.error('[parseChatForOrderItems] AI 呼び出しエラー:', e)
    return { error: '読み取りに失敗しました。少し待ってからもう一度お試しください' }
  }

  let items: { name?: unknown; quantity?: unknown; unit_price?: unknown; keywords?: unknown }[] = []
  try {
    items = (JSON.parse(raw) as { items?: typeof items }).items ?? []
  } catch {
    return { error: '読み取り結果を解釈できませんでした。文章を短く分けてお試しください' }
  }

  const lines: ParsedChatLine[] = []
  for (const item of items.slice(0, MAX_LINES)) {
    const quantity = Number(item.quantity)
    const price = Number(item.unit_price)
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99_999) continue
    lines.push({
      name: typeof item.name === 'string' ? item.name.trim().slice(0, 200) : '',
      quantity,
      unit_price: Number.isSafeInteger(price) && price > 0 && price <= 100_000_000 ? price : null,
      keywords: Array.isArray(item.keywords) ? item.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim().slice(0, 50)).slice(0, 3) : [],
      alias_product_id: null,
      candidates: [],
    })
  }
  if (lines.length === 0) return { error: '商品の行を読み取れませんでした。商品・数量・価格が書かれた部分を貼り付けてください' }

  // 覚えている略称を当てる（表が未作成の環境では何もしない）
  const aliases = [...new Set(lines.map((l) => normalizeAlias(l.name)).filter(Boolean))]
  if (aliases.length > 0) {
    const { data } = await createAdminClient()
      .from('product_aliases')
      .select('alias, product_id')
      .eq('tenant_id', ctx.order.tenant_id)
      .in('alias', aliases)
    const byAlias = new Map((data ?? []).map((a) => [a.alias as string, a.product_id as string]))
    for (const line of lines) line.alias_product_id = byAlias.get(normalizeAlias(line.name)) ?? null
  }

  // 候補の商品をサーバー側で探す。商品は数万件あり、画面で全件を読み込むのを待つと数分かかるため
  const { supabase, order } = ctx
  const search = async (terms: string[]): Promise<ProductCandidate[]> => {
    let query = supabase.from('products').select(CANDIDATE_COLUMNS).eq('tenant_id', order.tenant_id).eq('is_active', true)
    for (const t of terms) query = query.ilike('name', t)
    const { data } = await query.order('name').limit(CANDIDATE_LIMIT)
    return (data ?? []) as ProductCandidate[]
  }
  const aliasIds = [...new Set(lines.map((l) => l.alias_product_id).filter((id): id is string => !!id))]
  const aliasProducts = new Map<string, ProductCandidate>()
  if (aliasIds.length > 0) {
    const { data } = await supabase.from('products').select(CANDIDATE_COLUMNS).eq('tenant_id', order.tenant_id).in('id', aliasIds)
    for (const p of (data ?? []) as ProductCandidate[]) aliasProducts.set(p.id, p)
  }
  // 同じ表記の行は 1 回だけ探す
  const cache = new Map<string, Promise<ProductCandidate[]>>()
  const findCandidates = (line: ParsedChatLine) => {
    const key = JSON.stringify([line.name, line.keywords])
    let found = cache.get(key)
    if (!found) {
      found = (async () => {
        // 表記を含む商品 → 検索語をすべて含む商品 → 検索語のどれかを含む商品、の順で最初に見つかった組
        const nameTerm = likeTerm(line.name)
        if (nameTerm) {
          const byName = await search([nameTerm])
          if (byName.length > 0) return byName
        }
        const keys = [...new Set(line.keywords.map(likeTerm).filter((t): t is string => !!t))]
        if (keys.length > 1) {
          const all = await search(keys)
          if (all.length > 0) return all
        }
        const any = (await Promise.all(keys.map((k) => search([k])))).flat()
        return [...new Map(any.map((p) => [p.id, p])).values()].slice(0, CANDIDATE_LIMIT)
      })().catch(() => [])
      cache.set(key, found)
    }
    return found
  }
  await Promise.all(lines.map(async (line) => {
    const aliasProduct = line.alias_product_id ? aliasProducts.get(line.alias_product_id) : undefined
    if (aliasProduct) line.candidates = [aliasProduct]
    else {
      // 覚えていた商品が削除されていたら、略称は使わない
      line.alias_product_id = null
      line.candidates = await findCandidates(line)
    }
  }))

  return { lines, truncated }
}

// 'use server' のファイルからは関数しか出せないので、画面側（chat-items-import.tsx）にも同じ値を持つ
const FREE_NAME_MAX = 200

export interface ImportItemInput {
  /** 商品マスタの商品。null なら name を商品名にして、商品マスタに結び付けずに登録する */
  product_id: string | null
  /** product_id が null のときの商品名（LINE の表記のまま、または手直ししたもの） */
  name?: string
  quantity: number
  unit_price: number
  /** やりとりでの表記。remember が true のとき、この表記と商品の対応を覚える */
  alias?: string
}

/** 確認済みの行をまとめて明細に登録する。貼り付けたやりとりは注文に記録として残す */
export async function registerImportedOrderItems(orderId: string, items: ImportItemInput[], chatText: string, remember: boolean) {
  const ctx = await loadEditableOrder(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const { user, supabase, order } = ctx
  if (!EDITABLE_STATUSES.includes(order.status)) return { error: '承認待ち・申込・発送済の注文のみ、商品をまとめて登録できます' }
  if (!Array.isArray(items) || items.length === 0) return { error: '登録する商品を選択してください' }
  if (items.length > MAX_LINES) return { error: `一度に登録できるのは${MAX_LINES}行までです` }
  for (const it of items) {
    if (it?.product_id === null) {
      const name = typeof it.name === 'string' ? it.name.trim() : ''
      if (!name) return { error: '商品名が空の行があります' }
      if (name.length > FREE_NAME_MAX) return { error: `商品名は${FREE_NAME_MAX}文字までにしてください` }
    } else if (typeof it?.product_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(it.product_id)) return { error: '商品を選んでいない行があります' }
    if (!Number.isSafeInteger(it.quantity) || it.quantity < 1 || it.quantity > 99_999) return { error: '数量を確認してください' }
    if (!Number.isSafeInteger(it.unit_price) || it.unit_price < 0 || it.unit_price > 100_000_000) return { error: '単価を確認してください' }
  }

  // 商品名はフォームから受け取らず、商品マスタの名前を使う
  // （商品を選ばない行だけは、LINE の表記をスタッフが確認した商品名として使う）
  const ids = [...new Set(items.map((i) => i.product_id).filter((id): id is string => !!id))]
  const nameById = new Map<string, string>()
  if (ids.length > 0) {
    const { data: products, error: productError } = await supabase
      .from('products')
      .select('id, name')
      .eq('tenant_id', order.tenant_id)
      .in('id', ids)
    if (productError) return { error: '商品を確認できませんでした。もう一度お試しください' }
    for (const p of products ?? []) nameById.set(p.id as string, p.name as string)
    if (nameById.size !== ids.length) return { error: '商品マスタに無い商品が含まれています。選び直してください' }
  }

  const { error: insertError } = await supabase.from('order_items').insert(
    items.map((it) => ({
      order_id: order.id,
      tenant_id: order.tenant_id,
      product_id: it.product_id,
      product_name: it.product_id ? nameById.get(it.product_id)! : it.name!.trim(),
      unit_price: it.unit_price,
      quantity: it.quantity,
    }))
  )
  if (insertError) return { error: `商品の登録に失敗しました: ${insertError.message}` }

  // 合計金額を再計算（既存の商品追加と同じ扱い）
  const { data: orderItems } = await supabase.from('order_items').select('unit_price, quantity').eq('order_id', order.id)
  if (orderItems) {
    const total_amount = orderItems.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
    await supabase.from('orders').update({ total_amount }).eq('id', order.id)
  }

  // ここから先は記録用。失敗しても商品の登録は成功のままにする
  // 持ち込み申込（商品なしで受付）の「商品未入力」を外す
  await supabase.from('orders').update({ items_pending: false }).eq('id', order.id).eq('items_pending', true)

  // 貼り付けたやりとりを注文に残す（何をいくらで合意したかをあとで確認できるように）
  const note = (chatText ?? '').trim().slice(0, MAX_TEXT)
  if (note) {
    const { data: current } = await supabase.from('orders').select('line_chat_note').eq('id', order.id).maybeSingle()
    if (current) {
      const stamp = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      const previous = typeof current.line_chat_note === 'string' && current.line_chat_note ? current.line_chat_note + '\n\n' : ''
      await supabase.from('orders').update({ line_chat_note: (previous + `【${stamp} 登録分】\n` + note).slice(-MAX_TEXT * 3) }).eq('id', order.id)
    }
  }

  // スタッフが選んだ「略称 → 商品」を覚える
  if (remember) {
    const rows = new Map<string, { tenant_id: string; alias: string; product_id: string; created_by: string; updated_at: string }>()
    for (const it of items) {
      // 商品を選ばなかった行は、覚える対応がない
      if (!it.product_id) continue
      const alias = normalizeAlias(it.alias ?? '')
      // 正式名そのままの表記は覚える必要がない
      if (!alias || alias === normalizeAlias(nameById.get(it.product_id) ?? '')) continue
      rows.set(alias, { tenant_id: order.tenant_id, alias, product_id: it.product_id, created_by: user.id, updated_at: new Date().toISOString() })
    }
    if (rows.size > 0) {
      const { error: aliasError } = await createAdminClient().from('product_aliases').upsert([...rows.values()], { onConflict: 'tenant_id,alias' })
      if (aliasError) console.error('[registerImportedOrderItems] 略称を保存できませんでした:', aliasError)
    }
  }

  revalidatePath(`/admin/orders/${order.id}`)
  return { success: true, count: items.length }
}

/** 明細の行を消す（仮の商品や、入れ間違えた行の取り消し用）。検品前の注文に限る */
export async function deleteOrderItem(orderId: string, itemId: string) {
  const ctx = await loadEditableOrder(orderId)
  if ('error' in ctx) return { error: ctx.error }
  const { supabase, order } = ctx
  if (!EDITABLE_STATUSES.includes(order.status)) return { error: '承認待ち・申込・発送済の注文のみ、商品を削除できます' }

  const { data: deleted, error } = await supabase
    .from('order_items')
    .delete()
    .eq('id', itemId)
    .eq('order_id', order.id)
    .is('inspected_quantity', null)
    .select('id')
  // 支払記録がある注文で合計が支払済額を下回る場合などは、DB のルールで止まる
  if (error) return { error: `商品を削除できませんでした: ${error.message}` }
  if (!deleted || deleted.length === 0) return { error: '商品を削除できませんでした（検品済みの行、または権限がありません）' }

  const { data: orderItems } = await supabase.from('order_items').select('unit_price, quantity').eq('order_id', order.id)
  if (orderItems) {
    const total_amount = orderItems.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
    await supabase.from('orders').update({ total_amount }).eq('id', order.id)
  }
  revalidatePath(`/admin/orders/${order.id}`)
  return { success: true }
}
