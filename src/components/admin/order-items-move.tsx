'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRightLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { findMoveTarget, getOrderItemMoves, moveOrderItems, type MoveTarget, type OrderItemMove } from '@/actions/order-item-move'

/**
 * 注文の詳細画面の「別の注文へ移す」。
 * 友達の分や、別の口座で受け取りたい分を、その人（その口座）の注文へ移す。
 * 移す先は、あらかじめ申込フォーム（持ち込み用リンクなど）で作っておいた注文を、注文番号で指定する。
 */

interface Item {
  id: string
  product_name: string
  unit_price: number
  quantity: number
  inspected_quantity: number | null
}

const toInt = (value: string) => {
  const n = Number(value.normalize('NFKC').replace(/[,，\s]/g, ''))
  return Number.isSafeInteger(n) ? n : NaN
}

interface Props {
  orderId: string
  /** この注文の注文番号。先頭の文字（BB- など）を、移す先の入力欄にあらかじめ付ける */
  orderNumber: string
  items: Item[]
  onClose: () => void
  onMoved: () => void
}

export function OrderItemsMove({ orderId, orderNumber, items, onClose, onMoved }: Props) {
  // 注文番号の先頭（例: BB-1234 の「BB-」）。番号だけ入力すればよいようにする
  const prefix = orderNumber.match(/^(.*?)\d+$/)?.[1] ?? ''
  // 番号だけなら先頭の文字を付ける。先頭から全部入力・貼り付けされたときは、そのまま使う
  const fullNumber = (value: string) => {
    const v = value.normalize('NFKC').trim()
    return /^\d+$/.test(v) ? prefix + v : v
  }
  const [number, setNumber] = useState('')
  const [target, setTarget] = useState<MoveTarget | null>(null)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  // 行ごとの「移す数量」。キーがある行だけ移す
  const [picked, setPicked] = useState<Record<string, string>>({})
  const movable = items.filter((i) => i.inspected_quantity == null)

  async function handleFind() {
    if (searching || !number.trim()) return
    setSearching(true)
    try {
      const result = await findMoveTarget(orderId, fullNumber(number))
      if (result.error || !result.target) {
        setTarget(null)
        toast.error(result.error ?? '注文を確認できませんでした')
        return
      }
      setTarget(result.target)
    } catch {
      toast.error('注文を確認できませんでした。もう一度お試しください')
    } finally {
      setSearching(false)
    }
  }

  const selected = movable.filter((i) => i.id in picked)
  const invalid = selected.filter((i) => !(toInt(picked[i.id]) >= 1 && toInt(picked[i.id]) <= i.quantity))
  const total = selected.reduce((sum, i) => {
    const q = toInt(picked[i.id])
    return sum + (Number.isNaN(q) ? 0 : q * i.unit_price)
  }, 0)
  const canSave = !!target && selected.length > 0 && invalid.length === 0 && !saving

  async function handleMove() {
    if (!canSave || !target) return
    if (!window.confirm(`${selected.length}行（${total.toLocaleString()}円分）を ${target.order_number}（${target.customer_name} 様）へ移します。よろしいですか？`)) return
    setSaving(true)
    try {
      const result = await moveOrderItems(orderId, target.id, selected.map((i) => ({ id: i.id, quantity: toInt(picked[i.id]) })))
      if (result.error) {
        toast.error(result.error)
        return
      }
      toast.success(`${selected.length}行を ${target.order_number} へ移しました`)
      onMoved()
    } catch {
      toast.error('結果を確認できませんでした。画面を再読み込みして、両方の注文の明細を確認してください')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-3">
      <p className="text-sm font-medium flex items-center gap-2"><ArrowRightLeft className="h-4 w-4 text-primary" />明細を別の注文へ移す</p>
      <p className="text-xs text-muted-foreground">一緒に持ち込まれた別の方の分や、別の口座で受け取る分を、その方（その口座）の注文へ移します。移す先の注文は、先に申込フォームを入力してもらって作っておきます。</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex items-center gap-1">
          {prefix && <span className="text-sm font-medium">{prefix}</span>}
          <Input
            className="sm:w-40"
            inputMode="numeric"
            value={number}
            onChange={(e) => { setNumber(e.target.value); setTarget(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter') handleFind() }}
            placeholder={prefix ? '番号（例: 1234）' : '移す先の注文番号'}
            disabled={saving}
            aria-label="移す先の注文番号"
          />
        </div>
        <Button variant="outline" size="sm" onClick={handleFind} disabled={searching || saving || !number.trim()}>{searching ? '確認中...' : '注文を確認'}</Button>
      </div>
      {target && (
        <div className="rounded-md border bg-background p-3 text-sm">
          <p className="font-medium">移す先：{target.order_number}　{target.customer_name} 様</p>
          <p className="text-xs text-muted-foreground">{target.status}・いまの明細 {target.item_count} 行・合計 {target.total_amount.toLocaleString()}円</p>
          <p className="mt-1 text-xs text-amber-800">申込者のお名前が、移す分の持ち主と合っているか確認してください。</p>
        </div>
      )}
      {target && (
        <>
          <div className="space-y-1">
            {movable.map((i) => {
              const on = i.id in picked
              return (
                <div key={i.id} className="flex flex-col gap-1 rounded-md border bg-background p-2 text-sm sm:flex-row sm:items-center">
                  <label className="flex flex-1 items-center gap-2">
                    <Checkbox
                      checked={on}
                      disabled={saving}
                      onCheckedChange={(v) => setPicked((prev) => {
                        const next = { ...prev }
                        if (v === true) next[i.id] = String(i.quantity)
                        else delete next[i.id]
                        return next
                      })}
                    />
                    <span>{i.product_name}</span>
                    <span className="text-xs text-muted-foreground">{i.unit_price.toLocaleString()}円 × {i.quantity}</span>
                  </label>
                  {on && (
                    <div className="flex items-center gap-1">
                      <span className="text-xs">移す数量</span>
                      <Input
                        className={`w-20 text-right ${toInt(picked[i.id]) >= 1 && toInt(picked[i.id]) <= i.quantity ? '' : 'border-red-400'}`}
                        inputMode="numeric"
                        value={picked[i.id]}
                        onChange={(e) => setPicked((prev) => ({ ...prev, [i.id]: e.target.value }))}
                        onFocus={(e) => e.target.select()}
                        disabled={saving}
                        aria-label="移す数量"
                      />
                      <span className="text-xs text-muted-foreground">/ {i.quantity}</span>
                    </div>
                  )}
                </div>
              )
            })}
            {movable.length === 0 && <p className="text-sm text-muted-foreground">移せる行がありません。</p>}
          </div>
          {invalid.length > 0 && <p className="text-xs text-red-700">移す数量は、1 以上・元の数量以下で入力してください。</p>}
          <p className="text-sm font-bold text-right">移す {selected.length} 行の合計：{total.toLocaleString()}円</p>
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>閉じる</Button>
        <Button size="sm" onClick={handleMove} disabled={!canSave}>{saving ? '移しています...' : '選んだ行を移す'}</Button>
      </div>
    </div>
  )
}

/** この注文から移した明細・この注文へ移ってきた明細の記録 */
export function OrderItemMoveHistory({ orderId, refreshKey }: { orderId: string; refreshKey: string }) {
  const [moves, setMoves] = useState<OrderItemMove[]>([])
  useEffect(() => {
    let active = true
    getOrderItemMoves(orderId).then((r) => { if (active) setMoves(r.moves ?? []) }).catch(() => {})
    return () => { active = false }
  }, [orderId, refreshKey])
  if (moves.length === 0) return null
  return (
    <details className="mt-4 rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">明細を移した記録（{moves.length} 件）</summary>
      <ul className="mt-2 space-y-1 text-xs">
        {moves.map((m) => {
          const out = m.source_order_id === orderId
          const otherId = out ? m.target_order_id : m.source_order_id
          const otherNumber = out ? m.target_order_number : m.source_order_number
          return (
            <li key={m.id}>
              {new Date(m.moved_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              {otherId ? <Link className="underline" href={`/admin/orders/${otherId}`}>{otherNumber}</Link> : otherNumber}
              {out ? ' へ移した' : ' から移ってきた'}：{m.product_name}　{m.unit_price.toLocaleString()}円 × {m.quantity}
            </li>
          )
        })}
      </ul>
    </details>
  )
}
