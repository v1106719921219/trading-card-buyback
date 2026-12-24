import type { CatalogProduct } from './pos-catalog'

export const maxProducts = 80
export type PostProduct = Pick<CatalogProduct, 'id' | 'name' | 'model_number' | 'set_number' | 'image_url' | 'price' | 'hidden_online'>
export type PostGame = { id: string; name: string; types: string[] }
export type PostInfo = { game: string; type: string; date: string; heading: string }
export const priceText = (value: number) => value.toLocaleString('ja-JP') + '円'

export function productLabel(p: PostProduct) {
  const title = p.name.replace(/\s+/g, ' ').trim()
  const present = title.normalize('NFKC').toUpperCase()
  const codes = [...new Set([p.set_number, p.model_number].map(c => c?.trim() ?? '').filter(Boolean))]
  const missing = codes.filter(code => !present.includes(code.normalize('NFKC').toUpperCase()) &&
    !codes.some(other => other !== code && other.includes(code)))
  return [title, ...missing].join(' ')
}

// Oversized lists switch to a summary, keeping the same prices and order in the attached pages.
export function postLength(text: string) {
  return Array.from(text.normalize('NFC').replace(/https?:\/\/[^\s]+/g, 'x'.repeat(23)))
    .reduce((n, c) => n + (c.codePointAt(0)! <= 0x10ff ? 1 : 2), 0)
}

export function makePost(info: PostInfo, items: PostProduct[]) {
  const { game, type, date, heading } = info
  const tag = game.includes('ポケモン') ? '#ポケカ' : game.includes('ワンピース') ? '#ワンピカード' : ''
  const start = '【トレカLOBBY｜' + heading + '】\n' + game + ' ' + type + '（' + date.slice(5).replace('-', '/') + '）'
  const end = '店頭でお待ちしています！\n※状態や在庫状況により価格は変動します。\n\n' + [tag, '#トレカLOBBY', '#買取'].filter(Boolean).join(' ')
  const lines = items.map(p => productLabel(p) + '　' + priceText(p.price))
  const full = [start, lines.join('\n'), end].join('\n\n')
  if (postLength(full) <= 276) return full
  const summary = '全' + items.length + '点の買取価格は画像をご覧ください。'
  const picks: string[] = []
  for (const line of lines.slice(0, 3)) {
    if (postLength([start, [...picks, line, summary].join('\n'), end].join('\n\n')) > 276) break
    picks.push(line)
  }
  return [start, [...picks, summary].join('\n'), end].join('\n\n')
}

// Keep the final image close in density to the preceding ones.
export function postPages<T>(items: T[], compact: boolean) {
  if (!items.length) return []
  const count = Math.ceil(items.length / (compact || items.length > 48 ? 20 : 12))
  const size = Math.ceil(items.length / count)
  return Array.from({ length: count }, (_, i) => items.slice(i * size, (i + 1) * size))
}

export function mergeSelection(current: PostProduct[], rows: PostProduct[]) {
  const unique = new Map(current.map(p => [p.id, p]))
  for (const row of rows) {
    if (row.price > 0 && unique.size < maxProducts && !unique.has(row.id)) unique.set(row.id, row)
  }
  return [...unique.values()]
}
