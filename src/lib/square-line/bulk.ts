import { normalizeSearchText, splitProductCode } from '@/lib/product-display'
import type { ProductItem } from '@/components/public/use-public-catalog'
import type { Estimate } from '@/components/public/line-estimate'

export type BulkRow = { source: string; name: string; qty: number; ids: string[]; id: string; ai?: string }
const norm = (s: string) => normalizeSearchText(s).replace(/ボックス/g, 'box').replace(/[［］【】[\]]/g, '')

export function itemLabel(p: ProductItem) {
  const { name, code } = splitProductCode(p)
  return [p.subcategory?.name, name, code].filter(Boolean).join('　')
}

export function parseRows(input: string, products: ProductItem[]): BulkRow[] {
  const catalog = products.map(p => {
    const { name, code } = splitProductCode(p)
    const sub = p.subcategory?.name || ''
    const box = /BOX|ボックス/i.test(sub)
    const variants = [p.name, name, name+code, code+name, sub+name, name+sub, itemLabel(p)]
    if (box) variants.push(name+'BOX', 'BOX'+name)
    return { id:p.id, names:variants.map(norm), box, search:norm(itemLabel(p)) }
  })
  const titles = new Set(catalog.flatMap(p=>p.names))
  return input.normalize('NFKC').replace(/(\d),(?=\d{3}(?:箱|枚|個|点|BOX|\s|$))/gi,'$1')
    .replace(/(\d+\s*(?:箱|枚|個|点|BOX))\s+(?=[^\d\s])/gi,'$1\n')
    .split(/[\n、,;]+/).map(s=>s.trim().replace(/^[・●▪-]\s*/, '')).filter(Boolean)
    .map(source=>{
      // A bare trailing number must have a separator. Never read the 10 of PSA10 as a quantity.
      const line = source.replace(/\s+/g,' ')
      const match = line.length<=160 && line.match(/^(.*?)(?:\s*[×*✕:=]\s*|\s+[xX]\s*|\s+|(?=\d+\s*(?:箱|枚|個|点|BOX)$))(\d+)\s*(箱|枚|個|点|BOX)?$/i)
      const name = (match ? match[1] : line).trim().replace(/を$/, '').trim()
      const unit = match ? match[3] || '' : ''
      const raw = norm(name)
      // Counts inside a published title describe the contents of a set, not the customer's quantity.
      const extraCount = /\d+\s*(?:箱|枚|個|点)/.test(name) && !titles.has(raw)
      const bad = !name || extraCount || /[.\-+×*:/]$|円|¥|@|https?:|\d{7,}/i.test(name)
      const qty = match && !bad ? Number(match[2]) : 0
      const terms = name.split(/\s+/).map(norm).filter(Boolean)
      if(!qty || qty>9999) return {source,name,qty,ids:[],id:''}
      const hits = catalog.filter(p=> (!/箱|box/i.test(unit) || p.box) && (unit!=='枚'||!p.box) &&
        (p.names.includes(raw) || (terms.length && terms.every(t=>p.search.includes(t)))))
      const exact = hits.filter(p=>p.names.includes(raw))
      const ids = hits.map(p=>p.id)
      // A literal card title may also have graded or variant versions.
      const id = exact.length===1 && (hits.length===1 || (exact[0].box && hits.filter(p=>p.box).length===1)) ? exact[0].id : ''
      return {source, name, qty, ids, id}
    })
}

export function combineRows(rows: BulkRow[], products: ProductItem[], existing: Estimate) {
  const catalog = new Map(products.map(p=>[p.id,p]))
  const next = {...existing}
  let total = 0, count = 0
  let error = ''
  for(const row of rows) {
    const p = catalog.get(row.id)
    if (!p || !row.ids.includes(row.id) || !Number.isSafeInteger(row.qty) || row.qty<1) {
      error ||= '未確認の商品名・数量があります。'
      continue
    }
    const qty = (next[p.id]?.qty || 0) + row.qty
    if(qty>p.max_quantity) error = p.name+'は選択済みの分と合わせて'+p.max_quantity+'点までです。'
    next[p.id] = {name:p.name,qty,price:p.price}
    total += p.price*row.qty
    count += row.qty
  }
  if (Object.keys(next).length>500) error = '一度に申し込めるのは500種類までです。'
  return {next,total,count,error}
}
