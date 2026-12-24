import type { StoreProductHit } from '@/actions/pos-buyback'

export type Reading = { name: string; set: string; number: string; rarity: string; clear: boolean }
export const batchSize = 20
const normalize = (s: string) => s.normalize('NFKC').toUpperCase().replace(/[‐‑–−]/g, '-').trim()
export function cardQuery(reading: Reading) {
  const number = normalize(reading.number).replace(/\s/g, '')
  return /^[A-Z0-9/-]{3,25}$/.test(number) && /\d/.test(number) ? number : ''
}

// 型番の部分一致、同型番の別仕様、鑑定品や不鮮明な写真を自動選択しない。
export function suggestCard(reading: Reading, hits: StoreProductHit[]) {
  const code = cardQuery(reading)
  const name = normalize(reading.name).replace(/\s/g, '')
  const set = normalize(reading.set)
  const rarity = normalize(reading.rarity)
  if (!reading.clear || name.length < 2 || !code || !/[/-]/.test(code) ||
      hits.filter(h => h.kind === 'store').length >= 20 || hits.filter(h => h.kind === 'catalog').length >= 50) return null
  const matches = hits.filter(h => {
    const text = normalize([h.name, h.model_number, h.set_number].join(' '))
    const tokens = text.split(/[^A-Z0-9/-]+/)
    return tokens.includes(code) && (!set || tokens.includes(set) || code.startsWith(set + '-')) &&
      normalize(h.name).replace(/\s/g, '').startsWith(name) &&
      !/PSA|BGS|CGC|BOX|鑑定|未開封|セット|カートン|パック|パラレル|ミラー|海外版|英語版/.test(text)
  })
  if (matches.length !== 1) return null
  const hit = matches[0]
  if (rarity && !normalize(hit.name).split(/[^A-Z0-9]+/).includes(rarity)) return null
  return hit
}
