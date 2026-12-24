type Subcategory = { id: string; category_id: string; name: string }

export const productTypeOrder = [
  'シュリンク付きBOX', 'シュリンクなしBOX', 'BOX', 'スペシャルBOX', 'カートン', 'パック',
  'シングルカード', 'プロモカード', 'PSA10', 'PSA9', '鑑定品',
]

function displayName(raw: string) {
  const label = raw.normalize('NFKC').trim().replace(/\s+/g, '')
    .replace(/ボックス|box/gi, 'BOX').replace(/^PSA(\d+)$/i, 'PSA$1')
  if (/^シュリンク(付き?|あり|有り?)BOX$/.test(label)) return 'シュリンク付きBOX'
  if (/^シュリンク(無し?|なし)BOX$/.test(label)) return 'シュリンクなしBOX'
  if (/^(ポケモン)?シングル(カード)?$/.test(label)) return 'シングルカード'
  if (/^プロモ(カード)?$/.test(label)) return 'プロモカード'
  return label
}

// 全ゲームでは同じ種別をまとめ、ゲーム指定時はそのカテゴリのIDだけを検索する。
export function priceGroups(subs: Subcategory[], categoryId: string) {
  const groups = new Map<string, string[]>()
  for (const sub of subs) {
    if (categoryId && sub.category_id !== categoryId) continue
    const name = displayName(sub.name)
    if (!name) continue
    const ids = groups.get(name) ?? []
    ids.push(sub.id)
    groups.set(name, ids)
  }
  const priority = (name: string) => productTypeOrder.includes(name) ? productTypeOrder.indexOf(name) : productTypeOrder.length
  return Array.from(groups, ([name, ids]) => ({ name, ids }))
    .sort((a, b) => priority(a.name) - priority(b.name))
}
