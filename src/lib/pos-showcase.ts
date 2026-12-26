import { SINGLE_CARD_RARITIES, singleCardRarity, UNKNOWN_RARITY } from '@/lib/single-card-rarity'
import { compareSingleSeries, singleSeriesCode, singleSeriesName } from '@/lib/single-series'
import { normalizeSearchText, splitProductCode } from '@/lib/product-display'

type Product = {
  id: string; name: string; set_number: string | null; model_number: string | null
  image_url: string | null; show_in_price_list: boolean | null; auto_closed_at: string | null
}

export function showcaseCard(row: Product, pokemon: boolean) {
  const { name, code } = splitProductCode(row)
  const title = name.normalize('NFKC').toUpperCase()
  const known = singleCardRarity(name)
  // 別タイトルの表記や【AR】も拾う。AR と SAR、VSTAR は混ぜない。
  const other = title.match(/【([A-Z]{1,6}[+★]*)】|(?:^|\s)(SEC|SP|L|UC|DON!!|PR|PROMO|K|H|A|S-P|RRR|SR|R|C)(?=\s|$)/)
  const rarity = known === UNKNOWN_RARITY ? other?.[1] || other?.[2] || '未判定' : known
  const pack = code.normalize('NFKC').toUpperCase().match(/^(OP|PRB|EB|ST)[- ]?(\d{2})(?!\d)/)
  const series = pokemon ? singleSeriesCode(row) : pack ? pack[1] + '-' + pack[2] : row.set_number?.split(/\s/)[0] || 'OTHER'
  const image = row.image_url?.trim()
  return {
    id: row.id, name, code, rarity, series,
    image: image && /^(https:\/\/|\/(?!\/))/i.test(image) ? image : null,
    hidden: row.show_in_price_list === false || row.auto_closed_at !== null,
  }
}
export type ShowcaseCard = ReturnType<typeof showcaseCard>
export const seriesLabel = (code: string, pokemon: boolean) =>
  code === 'OTHER' ? 'シリーズ未設定' : pokemon && singleSeriesName(code) !== code ? code + '　' + singleSeriesName(code) : code

const compare = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' }).compare
export function sortShowcase(cards: ShowcaseCard[], pokemon: boolean) {
  return cards.sort((a, b) => (a.series === b.series ? 0 : pokemon ? compareSingleSeries(a.series,b.series) : compare(b.series,a.series))
    || compare(a.code,b.code) || compare(a.name,b.name) || compare(a.id,b.id))
}

// 店舗価格表の並びで RR までを一括指定。特殊な分類・未判定は個別追加できる。
export function rrAndAbove(available: readonly string[]) {
  const end = SINGLE_CARD_RARITIES.indexOf('RR')
  return SINGLE_CARD_RARITIES.slice(0, end + 1).filter(r => available.includes(r))
}

// null は絞り込み前、空配列はスタッフがすべて外した状態。
export function filterCards(cards: ShowcaseCard[], rarities: readonly string[] | null, series: readonly string[], query: string) {
  const ranks = new Set(rarities)
  const boxes = new Set(series)
  const terms = query.normalize('NFKC').trim().split(/\s+/).filter(Boolean).map(normalizeSearchText)
  return cards.filter(c => (rarities === null || ranks.has(c.rarity)) && (!boxes.size || boxes.has(c.series)) &&
    (!terms.length || terms.every(t => normalizeSearchText(c.code + ' ' + c.name).includes(t))))
}

export function sheets(cards: ShowcaseCard[]) {
  return Array.from({ length: Math.ceil(cards.length / 9) }, (_, i) => cards.slice(i * 9, i * 9 + 9))
}
