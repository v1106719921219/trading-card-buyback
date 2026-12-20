import 'server-only'
import { signPayload } from '@/lib/signed-payload'
import { amount, reference, yen, type Item } from './estimate'

const clean = (s: string) => s.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ').trim()

export function detailRows(items: Item[]) {
  return items.map((item, index) => {
    let title = clean(item.name)
    for (const part of [item.set, item.model]) {
      const extra = clean(part || '')
      if (extra && !title.toLowerCase().includes(extra.toLowerCase())) title += ' ' + extra
    }
    const sub = clean(item.sub || '')
    if (sub && !title.includes(sub)) title = '【' + sub + '】' + title
    return (index + 1) + '. ' + title + '\n' +
      yen(item.price) + ' × ' + item.qty + '点 ＝ ' + yen(item.price * item.qty)
  })
}

export const itemCount = (items: Item[]) =>
  new Set(items.map(i=>i.id)).size + '種類・計' + items.reduce((n, i) => n + i.qty, 0) + '点'
const total = (items: Item[]) => itemCount(items) + '\n買取予定額 ' + yen(amount(items))

// Budget the encoded LINE link, not the Japanese character count. Leave room for the QR prefix.
export function requestText(code: string, items: Item[]) {
  const rows = detailRows(items)
  const header = '査定申込\n見積番号 ' + code
  const footer = total(items)
  const full = [header, ...rows, footer].join('\n\n')
  if (encodeURIComponent(full).length <= 1350) return full
  let text = ''
  for (let n = 0; n < rows.length; n++) {
    const more = 'ほか' + (rows.length - n) + '種類（全明細は受付後に返信）'
    const candidate = [header, ...rows.slice(0, n), more, footer].join('\n\n')
    if (encodeURIComponent(candidate).length > 1350) break
    text = candidate
  }
  return text
}

export function receiptText(id: string, items: Item[]) {
  return ['受付番号 ' + reference(id), ...detailRows(items), total(items)].join('\n\n')
}

export function receiptLink(id:string) {
  return 'https://kaitorisquare.com/api/public/line-estimate/receipt?t=' + signPayload('line-estimate-receipt', { id }, 24 * 3600)
}

export function replyTexts(id: string, items: Item[], link?:string) {
  const ref = '受付番号 ' + reference(id)
  const intro = link ? '【買取スクエア】お見積もりを受け取りました。\n' + ref +
    '\n\n▼ お客様情報を確認して申し込む（1時間有効）\n' + link +
    '\n商品・数量は入力済みです。ご本人専用のためリンクは共有しないでください。' : '【買取スクエア】査定のご依頼を受け付けました。\n' + ref
  const note = link ? 'まだ申込は完了していません。上のリンクから申込を確定し、発送先の案内が届くまでお待ちください。' : '買取価格と受付はまだ確定していません。スタッフが内容を確認し、このLINEでご案内します。承認後の申込手続きが完了するまで発送はお待ちください。'
  const footer = '\n\n' + total(items) + '\n\n' + note
  return withDetails(id,items,intro,footer)
}

export function withDetails(id:string,items:Item[],intro:string,footer='') {
  const ref='受付番号 '+reference(id)
  const pages = [intro]
  for (const row of detailRows(items)) {
    if (pages.at(-1)!.length + row.length + 2 + footer.length > 4900) {
      if (pages.length === 5 || row.length > 4400) {
        // A read-only, short-lived link for unusually large lists. Never look up details by short code.
        return [intro + footer + '\n\n全商品の明細を見る（24時間有効）\n' + receiptLink(id)]
      }
      pages.push(ref + '　明細の続き')
    }
    pages[pages.length - 1] += '\n\n' + row
  }
  pages[pages.length - 1] += footer
  return pages
}
