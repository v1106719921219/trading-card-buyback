/**
 * 店舗の価格の決め方（docs/pos/design.md 6.1・6.3 節）。DB にもリクエストにも依存しない純粋な計算。
 *
 * - 買取価格 = 通販の買取価格 × 率 を、端数の単位で切り捨て（既定: 95%、10 円単位）
 * - 売価 = 仕入単価 × 上乗せ率 を、端数の単位で切り上げ（既定: +10%、10 円単位）
 * - 商品ごとに調整した買取価格があれば、率の計算より優先する
 */

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string }

export const ROUND_UNITS = [1, 10, 50, 100] as const
export type RoundUnit = (typeof ROUND_UNITS)[number]

export interface StorePricing {
  /** 買取率（0.95 = 通販の 95%） */
  buyRate: number
  buyRoundUnit: number
  /** 売価の上乗せ率（1.10 = 仕入単価の +10%） */
  saleMarkupRate: number
  saleRoundUnit: number
  enforceSaleUnit?: boolean
}

export const DEFAULT_STORE_PRICING: StorePricing = { buyRate: 0.95, buyRoundUnit: 10, saleMarkupRate: 1.1, saleRoundUnit: 10 }

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'string' ? Number(v) : (v as number)
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}
const unit = (v: unknown, fallback: number): number => {
  const n = num(v)
  return n !== null && (ROUND_UNITS as readonly number[]).includes(n) ? n : fallback
}

/** テナントの設定から価格の決め方を読む。移行前（列が無い）でも既定値で動く */
export function pricingFromTenant(tenant: {
  slug?: string
  store_price_rate?: number | string | null
  store_buy_round_unit?: number | null
  store_sale_markup_rate?: number | string | null
  store_sale_round_unit?: number | null
} | null | undefined): StorePricing {
  const buyRate = num(tenant?.store_price_rate)
  const markup = num(tenant?.store_sale_markup_rate)
  return {
    buyRate: buyRate !== null && buyRate > 0 && buyRate <= 2 ? buyRate : 1,
    buyRoundUnit: unit(tenant?.store_buy_round_unit, DEFAULT_STORE_PRICING.buyRoundUnit),
    saleMarkupRate: markup !== null && markup >= 1 && markup <= 5 ? markup : DEFAULT_STORE_PRICING.saleMarkupRate,
    ...(tenant?.slug === 'yamaguchi-cardshop' ? { enforceSaleUnit: true } : {}),
    saleRoundUnit: unit(tenant?.store_sale_round_unit, DEFAULT_STORE_PRICING.saleRoundUnit),
  }
}

/** 率は 1 万分率の整数にして掛ける（0.95 × 16000 のような小数の誤差を出さない） */
const basisPoints = (rate: number) => Math.round(rate * 10000)

/** 通販の買取価格から店舗の買取価格（切り捨て） */
export function storeBuyPrice(onlinePrice: number | null | undefined, pricing: StorePricing): number {
  const price = num(onlinePrice)
  if (price === null || price <= 0) return 0
  const u = pricing.buyRoundUnit
  return Math.floor((Math.trunc(price) * basisPoints(pricing.buyRate)) / (10000 * u)) * u
}

/** 税込の単価を切り上げた後、確認できた通販販売価格を上限にする。 */
export function roundedSale(price: number, step: number, retail?: number | null): number {
  const rounded = Math.ceil(price / step) * step
  return retail != null && Number.isSafeInteger(retail) && retail > 0 ? Math.min(rounded, retail) : rounded
}

export const saleRoundingLabel = '1,000円未満は10円単位、1,000円以上は100円単位で切り上げ'

export function yamaguchiSale(price: number, retail?: number | null) {
  return roundedSale(price, price < 1000 ? 10 : 100, retail)
}

export function enteredSale(price: number, pricing: StorePricing, retail?: number | null): number {
  if (!pricing.enforceSaleUnit || !Number.isSafeInteger(price) || price < 0 || price > 100_000_000) return price
  return yamaguchiSale(price, retail)
}

/** 仕入単価から売価の初期値（切り上げ）。仕入単価が 0 以下なら null（手で入れる） */
export function storeSalePrice(cost: number | null | undefined, pricing: StorePricing): number | null {
  const c = num(cost)
  if (c === null || c <= 0) return null
  const raw = Math.trunc(c) * basisPoints(pricing.saleMarkupRate) / 10000
  return pricing.enforceSaleUnit ? yamaguchiSale(raw) : roundedSale(raw, pricing.saleRoundUnit)
}

export interface ResolvedBuyPrice {
  /** 査定で使う店舗の買取価格 */
  price: number
  /** 率で計算した価格（調整を外したときの値） */
  auto: number
  /** 商品ごとに調整済みか */
  adjusted: boolean
}

/** 調整があればそれを、なければ率の計算を使う */
export function resolveBuyPrice(onlinePrice: number | null | undefined, override: number | null | undefined, pricing: StorePricing): ResolvedBuyPrice {
  const auto = storeBuyPrice(onlinePrice, pricing)
  const o = num(override)
  if (o !== null && o >= 0) return { price: Math.trunc(o), auto, adjusted: true }
  return { price: auto, auto, adjusted: false }
}

// ---------------------------------------------------------------------------
// 入力の検証
// ---------------------------------------------------------------------------

const clean = (s: unknown) => (typeof s === 'string' ? s.normalize('NFKC').trim().replace(/[,円%％\s]/g, '') : '')

export interface StorePricingInput {
  /** 画面では % で入力する（95 = 通販の 95%） */
  buy_rate_percent: string
  buy_round_unit: string
  /** 仕入単価への上乗せ %（10 = +10%） */
  sale_markup_percent: string
  sale_round_unit: string
}

export function validateStorePricing(input: StorePricingInput): Validation<StorePricing> {
  const percent = /^\d+(\.\d{1,2})?$/
  const rateRaw = clean(input.buy_rate_percent)
  const rate = Number(rateRaw)
  if (!percent.test(rateRaw) || rate < 1 || rate > 200) return { ok: false, error: '買取率は 1〜200（%、小数第 2 位まで）で入力してください' }
  const markupRaw = clean(input.sale_markup_percent)
  const markup = Number(markupRaw)
  if (!percent.test(markupRaw) || markup > 400) return { ok: false, error: '売価の上乗せは 0〜400（%、小数第 2 位まで）で入力してください' }
  const buyUnit = Number(clean(input.buy_round_unit))
  const saleUnit = Number(clean(input.sale_round_unit))
  if (!(ROUND_UNITS as readonly number[]).includes(buyUnit) || !(ROUND_UNITS as readonly number[]).includes(saleUnit)) return { ok: false, error: '端数の単位は 1・10・50・100 円から選んでください' }
  return {
    ok: true,
    value: {
      buyRate: Math.round(rate * 100) / 10000,
      buyRoundUnit: buyUnit,
      saleMarkupRate: Math.round((100 + markup) * 100) / 10000,
      saleRoundUnit: saleUnit,
    },
  }
}

/** 設定を画面の入力値に戻す */
export function pricingToInput(pricing: StorePricing): StorePricingInput {
  const pct = (n: number) => String(Math.round(n * 10000) / 100)
  return {
    buy_rate_percent: pct(pricing.buyRate),
    buy_round_unit: String(pricing.buyRoundUnit),
    sale_markup_percent: String(Math.round((pricing.saleMarkupRate - 1) * 10000) / 100),
    sale_round_unit: String(pricing.saleRoundUnit),
  }
}

/** 商品ごとの買取価格の入力（円、0 以上の整数） */
export function validateBuyPriceOverride(raw: string | number): Validation<number> {
  const s = typeof raw === 'number' ? String(raw) : clean(raw)
  if (s === '' || !/^\d+$/.test(s)) return { ok: false, error: '買取価格は 0 以上の整数（円）で入力してください' }
  const n = Number(s)
  if (!Number.isSafeInteger(n) || n > 100_000_000) return { ok: false, error: '買取価格が大きすぎます' }
  return { ok: true, value: n }
}

/** 検索語: 全角・半角をそろえ、空白で区切り、PostgREST の区切り文字を落とす（最大 5 語） */
export function searchTerms(query: string | null | undefined): string[] {
  return (query ?? '')
    .normalize('NFKC')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[,%()."'\\*]/g, ''))
    .filter(Boolean)
    .slice(0, 5)
}

/** 価格の決め方を 1 行で説明する（価格表・設定の見出し用） */
export function describePricing(pricing: StorePricing): string {
  const pct = (n: number) => `${Math.round(n * 10000) / 100}%`
  return `買取 = 通販の ${pct(pricing.buyRate)}（${pricing.buyRoundUnit} 円単位で切り捨て）／売価 = 仕入単価の +${pct(pricing.saleMarkupRate - 1)}（${pricing.enforceSaleUnit ? saleRoundingLabel : pricing.saleRoundUnit + ' 円単位で切り上げ'}）`
}
