import { yamaguchiSale } from '@/lib/pos-prices'

export const arRates = { A: 95, B: 85, C: 75, D: 50 } as const
export type ArGrade = keyof typeof arRates
export type ArUnit = { lot: string; day: string; line: number; cost: number }
export type ArCard = {
  code: string; num: string; name: string; series: string; base: number
  units: ArUnit[]
}
export type ArStock = {
  id: string; barcode: string; condition_rank: string | null; sale_price: number | null
  status: string; allocation: string; quantity: number
}
export type ArDisplay = Omit<ArCard, 'units'> & {
  units: (Omit<ArUnit, 'lot'> & { suffix: string; id: string; stock: ArStock | null })[]
}

export function arPrice(base: number, grade: ArGrade) {
  return yamaguchiSale(base * arRates[grade] / 100, base)
}

export function arMatch(card: ArDisplay, query: string) {
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s-]/g, '')
  const text = compact([card.code, card.num, card.name, card.series].join(' '))
  return query.normalize('NFKC').trim().split(/\s+/).every(term =>
    text.includes(compact(term)) || card.units.some(unit => unit.stock?.barcode.toLowerCase() === term.toLowerCase()))
}

export function arCanPrint(stock: ArStock | null): boolean {
  return !!stock && stock.status === 'in_stock' && stock.allocation === 'store'
    && stock.quantity > 0 && !!stock.sale_price && !!stock.condition_rank
}
