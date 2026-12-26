import type { InventoryItem } from '@/types/database'
import { formatDateTimeJst, intakeNumberFromOrderNumber } from './pos-buyback'

export type StockItem = InventoryItem & {
  receipt?: { order_number: string; created_at: string } | null
  lineTime?: string
  retailPrice?: number | null
}

export function receiptDigits(value: string) {
  return value.normalize('NFKC').replace(/[^0-9]/g, '').slice(0, 8)
}

export function receiptGroups(items: StockItem[]) {
  const byOrder = new Map<string, StockItem[]>()
  for (const item of items) {
    // 日をまたぐと同じ番号が再利用される。注文のない在庫も誤ってまとめない。
    const key = item.source_order_id ?? item.id
    if (!byOrder.has(key)) byOrder.set(key, [])
    byOrder.get(key)!.push(item)
  }
  return Array.from(byOrder, ([key, rows]) => {
    const first = rows[0]
    const order = first.receipt
    const date = order?.created_at ?? first.created_at
    return {
      key,
      title: order ? '受付番号 ' + intakeNumberFromOrderNumber(order.order_number) : '受付番号なし',
      time: formatDateTimeJst(date),
      rows: rows.sort((a, b) => (a.lineTime ?? a.created_at).localeCompare(b.lineTime ?? b.created_at)),
      quantity: rows.reduce((total, i) => total + i.quantity, 0),
      cost: rows.reduce((total, i) => total + i.quantity * i.cost, 0),
    }
  }).sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title))
}

export type ReceiptGroup = ReturnType<typeof receiptGroups>[number]
export const MAX_RECEIPT_LINES = 200
export const MAX_RECEIPT_BATCH = 25
