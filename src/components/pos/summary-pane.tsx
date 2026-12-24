'use client'

import { Button } from '@/components/ui/button'
import { ArrowRight, X } from 'lucide-react'
import { PriceChange } from '@/components/pos/unit-price'
import { pricingFor, missingBase, formatYen, needsItemRank, sumAppraisal } from '@/lib/pos-buyback'
import type { ConditionRank, OrderItem } from '@/types/database'

/**
 * 査定明細（右側の固定パネル）。査定・提示の両方で使う。
 * onRemove を渡したときだけ削除ボタンを出す。
 */
export function SummaryPane({
  items,
  customerLabel,
  onRemove,
  onSelect,
  onUpdateItem,
  selectedId,
  busy,
  collecting = false,
  onGrade,
  ranks,
  onEditPrice,
}: {
  items: OrderItem[]
  customerLabel: string
  onRemove?: (itemId: string) => void
  onSelect?: (itemId: string) => void
  /** 数量・単価を表の中でそのまま直せるようにする（査定画面でだけ渡す。提示画面は読み取り専用のまま） */
  onUpdateItem?: (itemId: string, patch: { quantity?: number; unit_price?: number }) => void
  selectedId?: string | null
  busy?: boolean
  collecting?: boolean
  ranks?: ConditionRank[]
  onEditPrice?: (item: OrderItem, extra?: boolean) => void
  onGrade?: (id?: string) => void
}) {
  const { count, total } = sumAppraisal(items)
  const ungraded = onGrade ? items.filter(needsItemRank) : []
  return (
    <aside className="flex h-full flex-col rounded-2xl border bg-card">
      <div className="border-b px-4 py-3">
        <h2 className="font-bold">{collecting ? '登録した商品' : '査定明細'}</h2>
        <p className="text-xs text-muted-foreground">{customerLabel}</p>
        {onGrade && <Button type="button" disabled={busy} className="mt-3 h-12 w-full text-base" onClick={() => onGrade(ungraded[0]?.id)}>
          ② 状態ランクを入力{ungraded.length ? '（残り' + ungraded.length + '行）' : '・確認'} <ArrowRight />
        </Button>}
        {collecting && !onGrade && <p className="mt-2 text-xs text-muted-foreground">{items.length ? 'まとめ買取はランク入力不要です。' : '商品と枚数を追加すると、ここに「状態ランクを入力」が表示されます。'}</p>}
      </div>
      <div className="flex-1 overflow-y-auto">
        {items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">まだ明細がありません</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-normal">商品</th>
                <th className="px-2 py-2 text-right font-normal">数</th>
                <th className="px-2 py-2 text-right font-normal">{onEditPrice ? '受付単価' : '単価'}</th>
                <th className="px-3 py-2 text-right font-normal">金額</th>
                {onRemove ? <th className="w-8" /> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const deducted = !ranks && i.list_price != null && i.unit_price < i.list_price
                return (
                  <tr
                    key={i.id}
                    onClick={onSelect ? () => onSelect(i.id) : undefined}
                    className={[
                      'border-t align-top',
                      onSelect ? 'cursor-pointer hover:bg-muted/50' : '',
                      selectedId === i.id ? 'bg-amber-50' : '',
                    ].join(' ')}
                  >
                    <td className="px-3 py-2">
                      <div className="font-medium leading-tight">{i.product_name}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1 text-xs text-muted-foreground">
                        {onGrade && !i.price_band_id ? (
                          <button type="button" disabled={busy} onClick={() => onGrade(i.id)}
                            className="mt-1 inline-flex min-h-9 items-center gap-1 rounded-lg border border-primary px-2 font-semibold text-primary">
                            {i.condition_rank ? 'ランク ' + i.condition_rank + ' を変更' : 'ランクを入力'} <ArrowRight className="h-3 w-3" />
                          </button>
                        ) : i.condition_rank ? <span className="rounded bg-muted px-1.5">{i.condition_rank}</span> : null}
                        {i.price_band_id ? <span className="rounded bg-muted px-1.5">まとめ</span> : null}
                        {i.price_band_id && onEditPrice && <button type="button" className="rounded-lg border px-2 py-2 text-primary"
                          disabled={busy} onClick={() => onEditPrice(i, true)}>状態以外の調整</button>}
                        {ranks && <PriceChange item={i} ranks={ranks} />}
                        {deducted ? <span>価格表 {formatYen(i.list_price!)}</span> : null}
                        {i.deduction_reason ? <span>／ {i.deduction_reason}</span> : null}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {onUpdateItem ? (
                        <NumberCell
                          value={i.quantity}
                          disabled={busy}
                          className={collecting ? 'h-10 w-14 text-base' : 'w-12'}
                          min={1}
                          onCommit={(v) => onUpdateItem(i.id, { quantity: v })}
                        />
                      ) : (
                        i.quantity
                      )}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {onEditPrice && ranks ? (
                        <button type="button" disabled={busy} className="min-h-11 rounded-lg border px-1.5 text-primary"
                          id={'intake-price-' + i.id} onClick={() => onEditPrice(i)}>

                          {missingBase(i) ? '未入力' : formatYen(pricingFor(i, ranks).base)}
                          <span className="block whitespace-nowrap text-xs">単価変更</span>
                        </button>
                      ) : onUpdateItem && (!collecting || i.price_band_id) ? (
                        <NumberCell
                          value={i.unit_price}
                          disabled={busy}
                          className="w-20"
                          onCommit={(v) => onUpdateItem(i.id, { unit_price: v })}
                        />
                      ) : (
                        formatYen(i.unit_price)
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-medium">
                      {onEditPrice && i.condition_rank && <span className="block whitespace-nowrap text-xs text-muted-foreground">{formatYen(i.unit_price)} × {i.quantity}</span>}
                      {formatYen(i.unit_price * i.quantity)}
                    </td>
                    {onRemove ? (
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          aria-label="削除"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation()
                            onRemove(i.id)
                          }}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </td>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="flex items-end justify-between border-t px-4 py-3">
        <span className="text-sm text-muted-foreground">{collecting ? '仮合計' : '合計'} {count} 点</span>
        <span className="text-2xl font-bold tabular-nums">{formatYen(total)}</span>
      </div>
    </aside>
  )
}

/**
 * 表の中で直接直せる数値欄（数量・単価）。確定はフォーカスを外した時（Enterでも外れる）。
 * 保存に失敗したときはサーバーの値に戻るよう、行のkeyに現在値を含めて呼び出し側で再描画させる。
 */
function NumberCell({
  value,
  onCommit,
  disabled,
  className,
  min = 0,
}: {
  value: number
  onCommit: (value: number) => void
  disabled?: boolean
  className?: string
  min?: number
}) {
  return (
    <input
      key={value}
      type="text"
      inputMode="numeric"
      defaultValue={value}
      disabled={disabled}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onBlur={(e) => {
        const v = Number(e.target.value)
        e.target.value = String(value)
        if (Number.isSafeInteger(v) && v >= min && v !== value) onCommit(v)
      }}
      className={['rounded border bg-background px-1 py-0.5 text-right tabular-nums', className ?? ''].join(' ')}
    />
  )
}
