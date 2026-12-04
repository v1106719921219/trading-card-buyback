// PSA10買取率（2026-12-04）：相場の93%固定（100円単位切り上げ）。boost特別枠は廃止し全品一律。
export function calculatePsa10BuybackPrice(marketPrice: number): number {
  return Math.ceil(marketPrice * 93 / 10000) * 100
}
