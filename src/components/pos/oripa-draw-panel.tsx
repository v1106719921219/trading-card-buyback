'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { ScanLine, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { findOripaPrizeByBarcode, listOripaPrizes, markOripaDraw } from '@/actions/pos-oripa'
import { formatYen } from '@/lib/pos-buyback'
import type { OripaPrize } from '@/lib/pos-oripa'

/**
 * 当たりが「出た」の記録（販売画面の中に出す。スタッフも使える）。
 * やり方は 2 つ: 一覧の「出た」を押す／当たりのカードに貼ったままの在庫ラベルを読む。
 * 記録は任意で、付けなくても販売や在庫は止まらない。残り当たりの表示と、月末の在庫金額の見積もりに使う。
 */
export function OripaDrawPanel({ onClose }: { onClose: () => void }) {
  const [pending, startTransition] = useTransition()
  const [prizes, setPrizes] = useState<OripaPrize[] | null>(null)
  const [code, setCode] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  function reload() {
    startTransition(async () => {
      const res = await listOripaPrizes()
      if (res.error) {
        toast.error(res.error)
        return
      }
      setPrizes(res.prizes ?? [])
    })
  }

  useEffect(() => {
    let alive = true
    listOripaPrizes().then((res) => {
      if (!alive) return
      if (res.error) toast.error(res.error)
      else setPrizes(res.prizes ?? [])
    })
    return () => {
      alive = false
    }
  }, [])

  function mark(itemId: string, delta: 1 | -1, method: 'button' | 'scan') {
    startTransition(async () => {
      const res = await markOripaDraw({ itemId, delta, method })
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success(delta === 1 ? `${res.tierName}「${res.name}」を出た当たりとして記録しました` : `「${res.name}」の記録を 1 点取り消しました`)
      const next = await listOripaPrizes()
      if (!next.error) setPrizes(next.prizes ?? [])
    })
  }

  function scan() {
    const q = code.trim()
    if (!q) return
    startTransition(async () => {
      const res = await findOripaPrizeByBarcode(q)
      setCode('')
      inputRef.current?.focus()
      if (res.error) {
        toast.error(res.error)
        return
      }
      if (!res.prize) {
        toast.error('このラベルは、販売中のオリパの中身ではありません')
        return
      }
      if (res.prize.drawn >= res.prize.quantity) {
        toast.error(`「${res.prize.name}」はすでに出た記録があります`)
        return
      }
      mark(res.prize.itemId, 1, 'scan')
    })
  }

  const groups = new Map<string, { name: string; prizes: OripaPrize[] }>()
  for (const p of prizes ?? []) {
    const g = groups.get(p.oripaId) ?? { name: p.oripaName, prizes: [] }
    g.prizes.push(p)
    groups.set(p.oripaId, g)
  }

  return (
    <div className="rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-bold">当たりを記録</h3>
        <Button type="button" variant="ghost" size="sm" onClick={reload} disabled={pending}>
          更新
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          閉じる
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">お客様が当たりを引いたら、下の「出た」を押すか、カードの在庫ラベルを読んでください。</p>

      <div className="mt-3 flex gap-2">
        <div className="relative flex-1">
          <ScanLine className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={inputRef}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && scan()}
            placeholder="当たりのカードのラベルを読む"
            className="h-11 pl-10"
          />
        </div>
        <Button type="button" variant="outline" onClick={scan} disabled={pending} className="h-11">
          記録
        </Button>
      </div>

      {prizes === null ? (
        <p className="mt-3 text-sm text-muted-foreground">読み込み中…</p>
      ) : groups.size === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">販売中のオリパに、記録する当たり（通常枠以外）はありません。</p>
      ) : (
        [...groups.entries()].map(([id, g]) => {
          const left = g.prizes.reduce((s, p) => s + (p.quantity - p.drawn), 0)
          return (
            <div key={id} className="mt-4">
              <div className="flex items-baseline justify-between border-b pb-1">
                <h4 className="font-bold">{g.name}</h4>
                <span className="text-sm text-muted-foreground">当たり 残り {left} 本</span>
              </div>
              <ul className="divide-y">
                {g.prizes.map((p) => {
                  const done = p.drawn >= p.quantity
                  return (
                    <li key={p.itemId} className={`flex flex-wrap items-center gap-2 py-2 text-sm ${done ? 'text-muted-foreground' : ''}`}>
                      <span className="w-14 shrink-0 rounded bg-muted px-1.5 py-0.5 text-center text-xs">{p.tierName}</span>
                      <div className="min-w-0 flex-1">
                        <div className={`truncate font-medium ${done ? 'line-through' : ''}`}>{p.name}</div>
                        <div className="text-xs text-muted-foreground">
                          店頭売価 {formatYen(p.unitValue)} ・ 出た {p.drawn} / {p.quantity}
                        </div>
                      </div>
                      {p.drawn > 0 ? (
                        <Button type="button" variant="ghost" size="sm" onClick={() => mark(p.itemId, -1, 'button')} disabled={pending} aria-label={`${p.name} の記録を 1 点取り消す`}>
                          <Undo2 className="mr-1 h-4 w-4" />
                          取消
                        </Button>
                      ) : null}
                      <Button type="button" size="sm" onClick={() => mark(p.itemId, 1, 'button')} disabled={pending || done} className="h-10 px-5">
                        {done ? '記録済み' : '出た'}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })
      )}
    </div>
  )
}
