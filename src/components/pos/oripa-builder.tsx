'use client'

import { saleRoundingLabel, enteredSale, type StorePricing } from '@/lib/pos-prices'
import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Minus, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { createOripa, searchOripaStock, suggestOripa } from '@/actions/pos-oripa'
import { formatYen } from '@/lib/pos-buyback'
import {
  addOripaLine,
  normalTierCount,
  oripaLineKey,
  oripaTierTargets,
  setOripaLineQuantity,
  summarizeOripa,
  toOripaLinePayload,
  validateOripaPlan,
  type OripaLine,
  type OripaPlan,
  type OripaStockUnit,
} from '@/lib/pos-oripa'

interface TierForm {
  key: string
  name: string
  count: string
  unitValue: string
}

const digits = (s: string) => s.replace(/[^\d]/g, '')
const toInt = (s: string) => (s.trim() === '' ? NaN : Number(s))

/**
 * オリパを作る画面。
 * 左で条件（口数・1 口の値段・還元率・等級と本数）を入れて「候補を出す」と、店頭の在庫から中身の候補が出る。
 * 候補は外す・足す・点数を変えることができ、すべての等級が本数ちょうどになったら確定できる。
 * 確定するまで在庫は動かない（候補は画面の中だけ。画面を閉じると消える）。
 */
export function OripaBuilder({ pricing }: { pricing: StorePricing }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [name, setName] = useState('')
  const [slots, setSlots] = useState('100')
  const [unitPrice, setUnitPrice] = useState('1000')
  const [rate, setRate] = useState('80')
  const [note, setNote] = useState('')
  const [tiers, setTiers] = useState<TierForm[]>([
    { key: 't1', name: '1 等', count: '1', unitValue: '' },
    { key: 't2', name: '2 等', count: '5', unitValue: '' },
    { key: 'normal', name: '通常枠', count: '', unitValue: '' },
  ])
  const [lines, setLines] = useState<OripaLine[]>([])
  const [bands, setBands] = useState<OripaStockUnit[]>([])
  const [suggested, setSuggested] = useState(false)
  const [addTier, setAddTier] = useState(0)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<OripaStockUnit[] | null>(null)
  // 確定 1 回につき 1 つの ID。通信の再送があっても二重に作らない
  const [oripaId] = useState(() => crypto.randomUUID())

  const plan: OripaPlan = useMemo(() => {
    const s = toInt(slots)
    const parsed = tiers.map((t) => ({ name: t.name, count: toInt(t.count), unitValue: t.unitValue.trim() === '' ? null : Number(t.unitValue) }))
    // 最後の等級（通常枠）の本数は、口数からほかの本数を引いた残り
    if (parsed.length > 0) parsed[parsed.length - 1] = { ...parsed[parsed.length - 1], count: normalTierCount(s, parsed), unitValue: null }
    return { slots: s, unitPrice: enteredSale(toInt(unitPrice), pricing), ratePercent: rate.trim() === '' ? NaN : Number(rate), tiers: parsed }
  }, [slots, unitPrice, rate, tiers, pricing])
  const planError = validateOripaPlan(plan)
  const summary = summarizeOripa(plan, lines)
  const targets = planError ? [] : oripaTierTargets(plan)
  const total = Number.isFinite(summary.total) ? summary.total : 0

  function changeTier(index: number, patch: Partial<TierForm>) {
    setTiers((list) => list.map((t, i) => (i === index ? { ...t, ...patch } : t)))
  }

  /** 等級の数が変わると中身の割り当てがずれるので、候補は消す */
  function addTierRow() {
    setTiers((list) => {
      const prizes = list.length - 1
      return [...list.slice(0, prizes), { key: crypto.randomUUID(), name: `${prizes + 1} 等`, count: '1', unitValue: '' }, list[prizes]]
    })
    setLines([])
    setSuggested(false)
  }

  function removeTierRow(index: number) {
    setTiers((list) => list.filter((_, i) => i !== index))
    setLines([])
    setSuggested(false)
    setAddTier(0)
  }

  function suggest() {
    if (planError) return toast.error(planError)
    if (lines.length > 0 && !confirm('いまの中身を消して、候補を出し直しますか？')) return
    startTransition(async () => {
      const res = await suggestOripa(plan)
      if (res.error || !res.lines) {
        toast.error(res.error ?? '候補を出せませんでした')
        return
      }
      setLines(res.lines)
      setBands(res.bands ?? [])
      setSuggested(true)
      const short = (res.shortages ?? []).reduce((s, n) => s + Math.max(0, n), 0)
      if (short > 0) toast.warning(`在庫が足りず、${short} 口ぶんは埋められませんでした。口数を減らすか、手で足してください`)
      else toast.success('候補を出しました。内容を確かめてから確定してください')
      if (res.truncated) toast.message('在庫が多いため、売価の高い順に 10,000 件までを候補にしました')
    })
  }

  function put(unit: OripaStockUnit, tierIndex: number) {
    const res = addOripaLine(lines, { tierIndex, kind: unit.kind, id: unit.id, name: unit.name, detail: unit.detail, unitValue: unit.price, unitCost: unit.cost, quantity: 1, available: unit.available })
    if ('error' in res) return toast.error(res.error)
    setLines(res.lines)
  }

  function changeQty(key: string, quantity: number) {
    const res = setOripaLineQuantity(lines, key, quantity)
    if ('error' in res) return toast.error(res.error)
    setLines(res.lines)
  }

  function search() {
    const q = query.trim()
    if (!q) return
    startTransition(async () => {
      const res = await searchOripaStock(q)
      if (res.error) {
        toast.error(res.error)
        return
      }
      setHits(res.items ?? [])
    })
  }

  function confirmCreate() {
    if (planError) return toast.error(planError)
    if (!name.trim()) return toast.error('オリパの名前を入力してください')
    if (!summary.complete) return toast.error('本数と中身の点数が合っていない等級があります')
    if (!confirm(`「${name.trim()}」を確定しますか？\n\n${plan.slots} 口 × ${formatYen(plan.unitPrice)} = ${formatYen(summary.total)}\n中身の合計 ${formatYen(summary.contentValue)}（還元率 ${summary.actualRate}%）\n\n確定すると中身の在庫を押さえ、店頭では売れなくなります。`)) return
    startTransition(async () => {
      const res = await createOripa({ oripaId, name, note, plan, lines: toOripaLinePayload(lines) })
      if (res.error || !res.oripaId) {
        toast.error(res.error ?? 'オリパを確定できませんでした')
        return
      }
      toast.success('オリパを確定しました。販売画面から 1 口ずつ売れます')
      router.push(`/pos/oripa/${res.oripaId}`)
    })
  }

  return (
    <div className="flex flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-bold">オリパを作る</h1>
        <Link href="/pos/oripa" className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
          一覧へ戻る
        </Link>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="space-y-4 rounded-2xl border bg-card p-4">
          <h2 className="font-bold">1. 条件を入れる</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-sm sm:col-span-2 lg:col-span-4">
              <span className="text-muted-foreground">オリパの名前</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="例: 年末 1,000 円オリパ" className="mt-1 h-11" />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">口数</span>
              <Input value={slots} onChange={(e) => setSlots(digits(e.target.value))} inputMode="numeric" className="mt-1 h-11 text-right tabular-nums" />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">1 口の値段（税込・円）</span>
              <Input value={unitPrice} onChange={(e) => setUnitPrice(digits(e.target.value))} inputMode="numeric" className="mt-1 h-11 text-right tabular-nums" />
              {pricing.enforceSaleUnit && <span className="text-xs text-muted-foreground">
                {saleRoundingLabel}
                {Number.isFinite(plan.unitPrice) && <b> 1口 {formatYen(plan.unitPrice)}</b>}
              </span>}
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">還元率（%）</span>
              <Input value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" className="mt-1 h-11 text-right tabular-nums" />
            </label>
            <div className="text-sm">
              <span className="text-muted-foreground">総額（口数 × 1 口の値段）</span>
              <div className="mt-1 flex h-11 items-center justify-end rounded-md bg-muted/50 px-3 text-lg font-bold tabular-nums">{formatYen(total)}</div>
            </div>
            <label className="block text-sm sm:col-span-2 lg:col-span-4">
              <span className="text-muted-foreground">補足（任意。社内用のメモ）</span>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} className="mt-1" />
            </label>
          </div>

          <div>
            <h3 className="text-sm font-bold">等級と本数</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              目安額は 1 本あたりの店頭売価です。空欄ならおまかせで決めます。いちばん下の通常枠は、口数からほかの本数を引いた残りになります。
            </p>
            <div className="mt-2 space-y-2">
              {tiers.map((t, i) => {
                const isNormal = i === tiers.length - 1
                return (
                  <div key={t.key} className="flex flex-wrap items-end gap-2">
                    <label className="block text-xs text-muted-foreground">
                      等級の名前
                      <Input value={t.name} onChange={(e) => changeTier(i, { name: e.target.value })} maxLength={40} className="mt-1 h-10 w-32 text-sm text-foreground" />
                    </label>
                    <label className="block text-xs text-muted-foreground">
                      本数
                      {isNormal ? (
                        <div className="mt-1 flex h-10 w-24 items-center justify-end rounded-md bg-muted/50 px-3 text-sm tabular-nums text-foreground">{Number.isFinite(plan.tiers[i]?.count) ? plan.tiers[i].count : '—'}</div>
                      ) : (
                        <Input value={t.count} onChange={(e) => changeTier(i, { count: digits(e.target.value) })} inputMode="numeric" className="mt-1 h-10 w-24 text-right text-sm tabular-nums text-foreground" />
                      )}
                    </label>
                    {isNormal ? (
                      <span className="pb-2 text-xs text-muted-foreground">残りの額に合うように、安い在庫と価格帯のカードで埋めます</span>
                    ) : (
                      <>
                        <label className="block text-xs text-muted-foreground">
                          1 本の目安額（円）
                          <Input
                            value={t.unitValue}
                            onChange={(e) => changeTier(i, { unitValue: digits(e.target.value) })}
                            inputMode="numeric"
                            placeholder={targets[i] !== null && targets[i] !== undefined ? `おまかせ（約 ${formatYen(targets[i] as number)}）` : 'おまかせ'}
                            className="mt-1 h-10 w-48 text-right text-sm tabular-nums text-foreground"
                          />
                        </label>
                        <Button type="button" variant="ghost" size="icon" className="h-10 w-10 text-muted-foreground" onClick={() => removeTierRow(i)} aria-label={`${t.name} を消す`}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={addTierRow} disabled={tiers.length >= 20}>
              <Plus className="mr-1 h-4 w-4" />
              等級を足す
            </Button>
          </div>

          {planError ? <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{planError}</p> : null}
          <Button type="button" onClick={suggest} disabled={pending || !!planError} className="h-12 px-6">
            {suggested ? '候補を出し直す' : '在庫から候補を出す'}
          </Button>
        </section>

        <aside className="h-fit space-y-2 rounded-2xl border bg-card p-4 xl:sticky xl:top-4">
          <h2 className="font-bold">いまの中身</h2>
          <dl className="space-y-1 text-sm">
            <Row label="総額" value={formatYen(total)} />
            <Row label="中身の目標額" value={planError ? '—' : formatYen(summary.targetValue)} />
            <Row label="中身の合計（店頭売価）" value={formatYen(summary.contentValue)} strong />
            <Row label="実際の還元率" value={total > 0 ? `${summary.actualRate}%` : '—'} strong />
            <Row label="仕入れ値の合計" value={formatYen(summary.contentCost)} />
            <Row label="完売したときの粗利" value={total > 0 ? formatYen(summary.profit) : '—'} />
          </dl>
          <ul className="space-y-1 border-t pt-2 text-sm">
            {plan.tiers.map((t, i) => {
              const ok = summary.filled[i] === t.count
              return (
                <li key={tiers[i].key} className="flex justify-between">
                  <span>{t.name || '（名前なし）'}</span>
                  <span className={`tabular-nums ${ok ? '' : 'font-bold text-red-600'}`}>
                    {summary.filled[i]} / {Number.isFinite(t.count) ? t.count : '—'} 本
                  </span>
                </li>
              )
            })}
          </ul>
          <Button type="button" onClick={confirmCreate} disabled={pending || !!planError || !summary.complete || lines.length === 0} className="h-12 w-full">
            この内容で確定する
          </Button>
          <p className="text-xs text-muted-foreground">確定すると中身の在庫を押さえ、販売画面にこのオリパのボタンが出ます。</p>
        </aside>
      </div>

      {suggested || lines.length > 0 ? (
        <section className="space-y-4 rounded-2xl border bg-card p-4">
          <h2 className="font-bold">2. 中身を確かめる・入れ替える</h2>

          <div className="rounded-xl border p-3">
            <h3 className="text-sm font-bold">手で足す</h3>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="block text-xs text-muted-foreground">
                足す先の等級
                <select value={addTier} onChange={(e) => setAddTier(Number(e.target.value))} className="mt-1 block h-10 rounded-md border bg-background px-2 text-sm text-foreground">
                  {plan.tiers.map((t, i) => (
                    <option key={tiers[i].key} value={i}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} placeholder="ラベルをスキャン、または商品名・型番で検索" className="h-10 pl-9" />
              </div>
              <Button type="button" variant="outline" onClick={search} disabled={pending} className="h-10">
                探す
              </Button>
            </div>
            {hits ? (
              hits.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">該当する店頭の在庫がありません。</p>
              ) : (
                <ul className="mt-2 max-h-64 divide-y overflow-y-auto rounded-lg border">
                  {hits.map((h) => (
                    <li key={h.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{h.name}</div>
                        <div className="truncate text-xs text-muted-foreground">{[h.detail, `在庫 ${h.available}`].filter(Boolean).join(' ・ ')}</div>
                      </div>
                      <span className="whitespace-nowrap font-bold tabular-nums">{formatYen(h.price)}</span>
                      <Button type="button" size="sm" variant="outline" onClick={() => put(h, addTier)}>
                        足す
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
            {bands.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">価格帯のカードを 1 枚足す:</span>
                {bands.map((b) => (
                  <Button key={b.id} type="button" size="sm" variant="outline" onClick={() => put(b, addTier)}>
                    {b.name}（{formatYen(b.price)}・在庫 {b.available}）
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          {plan.tiers.map((t, i) => {
            const tierLines = lines.filter((l) => l.tierIndex === i)
            const value = tierLines.reduce((s, l) => s + l.unitValue * l.quantity, 0)
            const ok = summary.filled[i] === t.count
            return (
              <div key={tiers[i].key}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b pb-1">
                  <h3 className="font-bold">{t.name}</h3>
                  <span className={`text-sm tabular-nums ${ok ? 'text-muted-foreground' : 'font-bold text-red-600'}`}>
                    {summary.filled[i]} / {Number.isFinite(t.count) ? t.count : '—'} 本{ok ? '' : summary.filled[i] < t.count ? `（あと ${t.count - summary.filled[i]} 点足りません）` : `（${summary.filled[i] - t.count} 点多い）`}
                  </span>
                  <span className="ml-auto text-sm tabular-nums text-muted-foreground">合計 {formatYen(value)}</span>
                </div>
                {tierLines.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">まだ中身がありません。</p>
                ) : (
                  <ul className="divide-y">
                    {tierLines.map((l) => {
                      const key = oripaLineKey(l)
                      return (
                        <li key={key} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{l.name}</div>
                            <div className="truncate text-xs text-muted-foreground">{[l.detail, `仕入 ${formatYen(l.unitCost)}`, `在庫 ${l.available}`].filter(Boolean).join(' ・ ')}</div>
                          </div>
                          <span className="whitespace-nowrap tabular-nums">{formatYen(l.unitValue)}</span>
                          <div className="flex items-center gap-1">
                            <Button type="button" variant="outline" size="icon" className="h-9 w-9" onClick={() => changeQty(key, l.quantity - 1)} aria-label="1 減らす">
                              <Minus className="h-4 w-4" />
                            </Button>
                            <Input
                              value={l.quantity}
                              onChange={(e) => {
                                const n = Number(e.target.value)
                                if (e.target.value !== '' && Number.isInteger(n) && n > 0) changeQty(key, n)
                              }}
                              inputMode="numeric"
                              className="h-9 w-16 text-center tabular-nums"
                              aria-label="点数"
                            />
                            <Button type="button" variant="outline" size="icon" className="h-9 w-9" onClick={() => changeQty(key, l.quantity + 1)} aria-label="1 増やす">
                              <Plus className="h-4 w-4" />
                            </Button>
                          </div>
                          <span className="w-24 whitespace-nowrap text-right font-bold tabular-nums">{formatYen(l.unitValue * l.quantity)}</span>
                          <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground" onClick={() => changeQty(key, 0)} aria-label="外す">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )
          })}
        </section>
      ) : null}
    </div>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-lg font-bold' : ''}`}>{value}</dd>
    </div>
  )
}
