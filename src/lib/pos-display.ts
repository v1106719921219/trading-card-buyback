import type { OrderItem } from '@/types/database'
import { intakeNumberFromOrderNumber } from './pos-buyback'

export type DisplayLine = { name: string; price: number; qty: number; rank?: string | null }
export type DisplayBill = {
  mode: 'sale' | 'price' | 'buy' | 'sign' | 'zeroSign' | 'pay'
  lines: DisplayLine[]
  total: number
  number?: string
  tax?: number
  tendered?: number
  method?: 'cash' | 'bank_transfer'
  request?: string
  received?: boolean
  invoice?: string
}
type BuyItem = Pick<OrderItem, 'product_name' | 'condition_rank' | 'quantity' | 'unit_price'>
export function buyDisplay(number: string, items: BuyItem[], amount?: number): DisplayBill {
  // The printed quote is the customer's itemization. Do not broadcast the lines.
  return { mode: 'buy', number: intakeNumberFromOrderNumber(number), lines: [],
    total: amount ?? items.reduce((n,i) => n + i.quantity * i.unit_price, 0) }
}

// The staff client and server compare the signed revision. These IDs do not go to the second screen.
export function signedRevision(order: {updated_at: string}, identity: {id: string}, items: OrderItem[]) {
  return JSON.stringify([order.updated_at, identity.id, items.map(i =>
    [i.id, i.product_name, i.quantity, i.unit_price, i.condition_rank, i.deduction_reason])])
}

export type ScreenMessage =
  | { kind: 'ready'; view: string }
  | { kind: 'signature'; view: string; request: string; png: string }
  | { kind: 'show'; view: string; bill: DisplayBill | null }
  | { kind: 'unlink' }

export function matchesSignature(msg: ScreenMessage, activeView: string, bill: DisplayBill | null) {
  return msg.kind === 'signature' && !!activeView && msg.view === activeView && (bill?.mode === 'sign' || bill?.mode === 'zeroSign')
    && !!bill.request && !bill.received && msg.request === bill.request && typeof msg.png === 'string'
    && msg.png.length <= 700022 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]{489,}$/.test(msg.png)
}
