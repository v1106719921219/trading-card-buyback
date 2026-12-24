import pokemon from '@/data/single-series-catalog.json'
// 日本版ブースター発売日 https://www.onepiece-cardgame.com/products/?page=1&subcategory=boosters （全3ページ）
import boosters from '@/data/pos-onepiece-releases.json'
import { canonicalSingleSeriesCode, singleSeriesReleaseDate } from '@/lib/single-series'
import { normalizeSearchText } from '@/lib/product-display'
import { productTypeOrder } from '@/lib/pos-price-groups'
import { searchTerms } from '@/lib/pos-prices'

export type Release = { code: string; name: string; date: string }
export type ReleaseKey = {
  id: string; category_id: string | null; subcategory_id: string | null
  name: string; model_number: string | null; set_number: string | null
}
type Group = { name: string; ids: string[] }
type Series = Release & { token: string }
const pokemonByCode = new Map<string, Series>()
const packTitles = new Map<string, Series | null>()
for (const [raw, title] of Object.entries(pokemon)) {
  const code = canonicalSingleSeriesCode(raw)
  const date = singleSeriesReleaseDate(code)
  if (!date || /プロモーション|プロモカード/.test(title)) continue
  const name = title.match(/「(.+?)」/)?.[1] || title
  const token = normalizeSearchText(name)
  const series = { code, name, date, token }
  pokemonByCode.set(code, series)
  if (token.length < 4 || !/パック|ボックス|デッキ|セット/.test(title)) continue
  const previous = packTitles.get(token)
  // 同名再販など、シリーズ名だけで発売日が決まらない場合は型番が必要。
  packTitles.set(token, previous === null || (previous && previous.date !== date) ? null : series)
}
const packs = [...packTitles.values()].filter((p): p is Series => p !== null)
  .sort((a, b) => b.token.length - a.token.length)
const onePiece = Object.entries(boosters).map(([code, [name, date]]) =>
  ({ code, name, date, token: normalizeSearchText(name) })).sort((a,b) => b.token.length - a.token.length)

function identify(row: ReleaseKey, game: string, type: string): Series | undefined {
  if (/プロモ/.test(type) || /海外版|英語版|中国語版|韓国語版/.test(row.name)) return
  const raw = [row.set_number, row.model_number, row.name].join(' ').normalize('NFKC').toUpperCase()
  const packaged = /BOX|カートン|パック|ボックス/.test(type)
  if (/ワンピース|ONEPIECE/.test(game)) {
    const code = raw.match(/(?:^|[^A-Z0-9]|ONEPIECE)(OP|EB|PRB)[\s-]?(\d{2})(?![A-Z0-9])/)
    if (code && !/再録/.test(raw)) return onePiece.find(p => p.code === code[1] + '-' + code[2])
    if (packaged) {
      const text = normalizeSearchText(raw)
      return onePiece.find(p => text.includes(p.token))
    }
    return
  }
  if (!/ポケモン|ポケカ/.test(game)) return
  // 型番欄・角括弧内の収録記号を優先。短いカード名だけではシリーズを判定しない。
  const fields = [row.set_number, row.model_number, row.name].map(s => s?.normalize('NFKC').trim().toUpperCase())
  const marked = raw.match(/[[【(]([A-Z][A-Z0-9_+-]+)(?=[\s\]】)])/)
  for (const code of [fields[0]?.split(/\s/)[0], marked?.[1], fields[1]?.split(/\s/)[0], fields[2]?.split(/\s/)[0]]) {
    if (code && code.length > 1 && pokemonByCode.has(code)) return pokemonByCode.get(code)
  }
  if (!packaged) return
  const text = normalizeSearchText(raw)
  return packs.find(p => text.includes(p.token))
}

const compare = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' }).compare
export function releaseIndex(rows: ReleaseKey[], categories: { id: string; name: string }[], groups: Group[]) {
  const games = new Map(categories.map(c => [c.id, normalizeSearchText(c.name).toUpperCase()]))
  const types = new Map(groups.flatMap(g => g.ids.map(id => [id, g.name] as const)))
  return rows.map(row => {
    const game = games.get(row.category_id ?? '') ?? ''
    const type = types.get(row.subcategory_id ?? '') ?? ''
    const series = identify(row, game, type)
    const rank = productTypeOrder.indexOf(type)
    const number = row.model_number || row.name.match(/\d+\/\d+/)?.[0] || ''
    const search = normalizeSearchText([row.name, row.model_number, row.set_number, series?.name, series?.code].join(' '))
    return { row, series, search, game, type, rank: rank < 0 ? productTypeOrder.length : rank, number }
  })
}

export function releasePage(index: ReturnType<typeof releaseIndex>, filter: {
  q?: string; categoryId?: string | null; subcategoryIds?: string[] | 'unassigned'
  adjustedIds?: Set<string>; oldest: boolean; series: string; offset: number; limit: number
}) {
  const terms = searchTerms(filter.q).map(normalizeSearchText)
  const { subcategoryIds, adjustedIds } = filter
  const options = new Map<string, Release>()
  let unknown = false
  const matches = index.filter(({ row, series, search }) => {
    if (filter.categoryId && row.category_id !== filter.categoryId) return false
    if (subcategoryIds === 'unassigned' ? row.subcategory_id !== null :
      subcategoryIds && !subcategoryIds.includes(row.subcategory_id ?? '')) return false
    if (adjustedIds && !adjustedIds.has(row.id)) return false
    if (!terms.every(t => search.includes(t))) return false
    if (series) options.set(series.code, { code: series.code, name: series.name, date: series.date })
    else unknown = true
    return !filter.series || filter.series === (series?.code ?? 'unknown')
  })
  function byRelease(a?: Release, b?: Release) {
    if (!a || !b) return a ? -1 : b ? 1 : 0
    return (filter.oldest ? 1 : -1) * a.date.localeCompare(b.date) ||
      compare(a.name, b.name) || a.code.localeCompare(b.code)
  }
  matches.sort((a, b) => byRelease(a.series, b.series) || compare(a.game, b.game) ||
    a.rank - b.rank || compare(a.type, b.type) || compare(a.number, b.number) ||
    compare(a.row.name, b.row.name) || a.row.id.localeCompare(b.row.id))
  const page = matches.slice(filter.offset, filter.offset + filter.limit)
  return {
    ids: page.map(p => p.row.id),
    seriesById: Object.fromEntries(page.map(p => [p.row.id, p.series ? options.get(p.series.code)! : null])),
    options: [...options.values()].sort(byRelease), unknown, total: matches.length,
  }
}
