export type PriceHistoryPoint = { product_id: string; old_price: number; new_price: number; changed_at: string }
/** 商品名・型番の全角文字とスラッシュ前後の空白を揃える。 */
export function normalizeSearchText(s: string) {
  return s.normalize('NFKC').toLowerCase().replace(/[⁄∕]/g, '/')
    .replace(/\s*\/\s*/g, '/').replace(/[\u200B\uFEFF]/g, '').trim()
}

export function indexHistoryProduct<T extends { name: string; model_number: string | null; set_number: string | null }>(p: T) {
  const name = normalizeSearchText(p.name)
  const set = normalizeSearchText(p.set_number ?? '')
  const model = normalizeSearchText(p.model_number ?? '')
  const codes = [set, model].filter(Boolean)
  const codeLabel = codes.filter((code, i) => !name.includes(code) &&
    !codes.some((other, j) => i !== j && other.includes(code) && (other !== code || j < i)))
    .map(code => code === set ? p.set_number : p.model_number).join(' ')
  return { ...p, codeLabel, searchKey: [name, set, model].join(' ') }
}

export function historySearch(query: string) {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean)
  return (product: { searchKey: string }) => terms.every(term => product.searchKey.includes(term))
}

// 別の型番の価格を混ぜない。該当なしの場合だけ、再検索用の候補を返す。
export function shorterCardQuery(query: string) {
  const text = normalizeSearchText(query)
  return /^\d{1,4}\/\d{2,4}$/.test(text) ? text.slice(0, -1) : ''
}

export function jstDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
/** Latest change before the next JST midnight; before the first change use its old price. */
export function pricesAtJstDate(products: { id: string; price: number }[], history: PriceHistoryPoint[], date: string) {
  const end = Date.parse(`${date}T00:00:00+09:00`) + 86400000
  if (!Number.isFinite(end)) throw Error('日付を確認してください')
  const first = new Map<string, PriceHistoryPoint>(), latest = new Map<string, PriceHistoryPoint>()
  for (const h of history) {
    const time = Date.parse(h.changed_at)
    if (!Number.isFinite(time)) continue
    const f = first.get(h.product_id), l = latest.get(h.product_id)
    if (!f || time < Date.parse(f.changed_at)) first.set(h.product_id, h)
    if (time < end && (!l || time > Date.parse(l.changed_at))) latest.set(h.product_id, h)
  }
  return new Map(products.map(p => [p.id, latest.get(p.id)?.new_price ?? first.get(p.id)?.old_price ?? p.price]))
}
