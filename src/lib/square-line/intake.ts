import 'server-only'
import { readPayload, signPayload, decryptSecret } from '@/lib/signed-payload'
import type { CustomerInfoInput, CorporateInfoInput } from '@/lib/validators/order'
import { reference, branches, notice, yen, amount, type Item, type Branch } from './estimate'
import { itemCount, withDetails } from './receipt'

export type Application = {
  v: 1
  push: string
  line: string
  customer: CustomerInfoInput
  corporate?: CorporateInfoInput
  chibaAllowed: boolean
  submitted: string
  editUrl?: string
}
export function contact(id: string, raw: string) {
  const decoded = decryptSecret(raw, 'estimate:' + id)
  const valid = /^U[0-9a-f]{32}$/i
  if (valid.test(decoded)) return { push: decoded, application: null }
  const app: Application = JSON.parse(decoded)
  if (app.v !== 1 || !valid.test(app.line) || !valid.test(app.push) || !app.customer) throw Error('受付情報の形式が不正です')
  return { push: app.push, application: app }
}

export function intakeLink(id: string) {
  const token = signPayload('ks-intake-v1', { id }, 3600)
  return 'https://liff.line.me/2011335597-TeRNC7Jm?from=line&ks_start=' + token
}

export function intakeId(token: string) {
  if (typeof token !== 'string' || token.length > 512) return null
  const id = readPayload<{id:string}>(token,'ks-intake-v1')?.id
  return id && /^[a-f0-9-]{36}$/.test(id) ? id : null
}

export function editLink(id:string) {
  return 'https://liff.line.me/2011335597-TeRNC7Jm?ks_edit='+signPayload('ks-edit-v1',{id},7*86400)
}
export function editId(token:string) {
  if(typeof token!=='string'||token.length>512)return null
  const id=readPayload<{id:string}>(token,'ks-edit-v1')?.id
  return id && /^[a-f0-9-]{36}$/.test(id) ? id : null
}
export type Office = { name:string; address:string; postal_code:string; phone:string }
export function shippingTexts(id:string, order:string, place:Branch, office:Office, items:Item[], url=editLink(id)) {
  const header = [
    '【買取スクエア】お申し込みを承認しました。',
    '注文番号 ' + order + '　受付番号 ' + reference(id),
    itemCount(items) + '　買取予定額 ' + yen(amount(items)),
    '最終金額は検品後に確定します。',
    '',
    '■ 発送先（' + branches[place].name + '）',
    ...(place === 'chiba' ? ['買取・振込は千葉が担当します。', notice] : []),
    '〒' + office.postal_code.replace(/^〒/, ''),
    office.address, '買取スクエア 宛', '電話 ' + office.phone,
    '',
    '再申込は不要です。内容を変更する場合は再承認まで発送をお待ちください。',
    '▼ 申込内容を確認・変更する（発送前）',url,
    '▼ 追跡番号を登録する（発送後）',
    'https://liff.line.me/2011335597-TeRNC7Jm?view=orders',
    '▼ スタッフに相談する', 'https://line.me/R/oaMessage/%40215txiig/?'+encodeURIComponent('注文番号 '+order+' について相談です。'),
  ].join('\n')
  return withDetails(id,items,header+'\n\n■ 商品明細（単価 × 数量 ＝ 小計）')
}
