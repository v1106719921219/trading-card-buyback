export const departments = ['ボックス', 'シングル', 'プロモ', 'スペシャルボックス', 'PSA'] as const
export type Department = typeof departments[number]
export const picksPerGroup = 4

type Item = {id: string; name: string; price: number; subcategory?: {name:string} | null; subcategory_id?: string | null; featured?: boolean}

export function departmentOf(item: Item): Department | null {
  const normalize = (text: string) => text.normalize('NFKC').toUpperCase().replace(/\s+/g, '')
  const sub = normalize(item.subcategory?.name || '')
  const name = normalize(item.name)
  // A graded promo belongs to PSA, and a special box belongs only to its own section.
  if (/PSA|鑑定品/.test(sub)) return 'PSA'
  if (/スペシャル|SPECIAL/.test(sub) && /BOX|ボックス/.test(sub)) return 'スペシャルボックス'
  if (/プロモ|PROMO/.test(sub)) return 'プロモ'
  if (/シングル|単品カード|30TH/.test(sub) && !/BOX|ボックス/.test(sub) ||
    item.subcategory_id === 'ca8f802a-52f1-495a-ab49-158063b00d64') return 'シングル'
  if (/BOX|ボックス|カートン|シュリンク/.test(sub)) return 'ボックス'
  if (/PSA(?:10|[1-9])(?:$|[^0-9])/.test(name)) return 'PSA'
  if (/(スペシャル|SPECIAL)(BOX|ボックス)/.test(name)) return 'スペシャルボックス'
  if (/プロモ|PROMO/.test(name)) return 'プロモ'
  if (/BOX|ボックス|カートン/.test(name)) return 'ボックス'
  return null
}

export function pickupSections<T extends Item>(products: T[]) {
  return departments.map(title => {
    const all = products.filter(p => departmentOf(p) === title)
    const picks = all.filter(p => p.featured)
    const rows = picks.length ? picks : all.slice().sort((a,b) => b.price - a.price)
    return { title, count: all.length, featured: !!picks.length, rows: rows.slice(0,picksPerGroup) }
  }).filter(section => section.count > 0)
}

export function japanDay(date = new Date()) {
  return date.toLocaleDateString('sv-SE', { timeZone:'Asia/Tokyo' })
}

export const pickKey = (tenantId: string) => 'square_daily_picks_' + tenantId

export function todaysPicks(value: string | undefined, day: string) {
  try {
    const saved = JSON.parse(value || '{}')
    if (saved?.day === day && Array.isArray(saved.ids)) return new Set<string>(saved.ids)
  } catch { /* Ignore malformed settings rather than publishing unverified picks. */ }
  return new Set<string>()
}
