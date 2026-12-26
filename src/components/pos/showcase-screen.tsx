'use client'

import { memo, useCallback, useMemo, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, ChevronDown, Printer, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { filterCards, rrAndAbove, seriesLabel, sheets, type ShowcaseCard } from '@/lib/pos-showcase'
import { SINGLE_CARD_RARITIES } from '@/lib/single-card-rarity'
import { normalizeSearchText } from '@/lib/product-display'
import type { PostGame } from '@/lib/pos-x-post'
import { printImageTransform } from '@/lib/pos-showcase-image'
import './showcase.css'

const field = 'block mt-1 h-11 w-full rounded-lg border bg-background px-3 text-base font-normal'
const perPage = 36
const chip = 'inline-flex min-h-11 items-center gap-1 rounded-lg border bg-background px-3 aria-pressed:border-orange-600 aria-pressed:bg-orange-50 aria-pressed:text-orange-950'

export function ShowcaseScreen({ games, game, type, pokemon, cards }: {
  games: PostGame[]; game: PostGame; type: string; pokemon: boolean; cards: ShowcaseCard[]
}) {
  const router = useRouter()
  const [busy, navigate] = useTransition()
  const [ranks, setRanks] = useState<string[] | null>(null)
  const [boxes, setBoxes] = useState<string[]>([])
  const [boxSearch, setBoxSearch] = useState('')
  const [expand, setExpand] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [ids, setIds] = useState(new Set<string>())
  const [only, setOnly] = useState(false)
  const [preview, setPreview] = useState<ShowcaseCard[] | null>(null)
  const rarities = useMemo(() => {
    const values = new Set(cards.map(c => c.rarity))
    return [...new Set<string>([...SINGLE_CARD_RARITIES, ...values])].filter(r => values.has(r))
  }, [cards])
  const rr = useMemo(() => pokemon ? rrAndAbove(rarities) : [], [pokemon, rarities])
  const isRR = !!rr.length && ranks?.length === rr.length && rr.every(r => ranks.includes(r))
  function chooseRanks(next: string[]) {
    setRanks(next)
    setPage(0)
  }
  const seriesList = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of cards) {
      if (ranks === null || ranks.includes(c.rarity)) counts.set(c.series, (counts.get(c.series) ?? 0) + 1)
    }
    return Array.from(counts, ([code, count]) => ({ code, count, label: seriesLabel(code, pokemon) }))
  }, [cards, ranks, pokemon])
  const matches = seriesList.filter(s => normalizeSearchText(s.label).includes(normalizeSearchText(boxSearch)))
  function toggleFilter(list: string[], value: string, update: (next: string[]) => void) {
    update(list.includes(value) ? list.filter(v => v !== value) : [...list, value])
    setPage(0)
  }
  const chosen = useMemo(() => cards.filter(c => ids.has(c.id)), [cards, ids])
  const results = useMemo(() => filterCards(cards, ranks, boxes, query), [cards, ranks, boxes, query])
  const shown = only ? chosen : results
  const pages = Math.ceil(shown.length / perPage)
  const current = Math.max(0, Math.min(pages - 1, page))
  const all = shown.length > 0 && shown.every(c => ids.has(c.id))
  function change(cat: string, sub: string) {
    if (ids.size && !window.confirm('ゲーム・商品種別を変更すると選択を解除します。続けますか？')) return
    navigate(() => router.replace('/pos/prices/showcase?' + new URLSearchParams({ cat, sub })))
  }
  function toggle(rows: ShowcaseCard[], remove: boolean) {
    const next = new Set(ids)
    for (const c of rows) {
      if (remove) next.delete(c.id)
      else next.add(c.id)
    }
    setIds(next)
    if (!next.size) setOnly(false)
  }
  function openPreview(target: ShowcaseCard[]) {
    const stopped = target.filter(c => c.hidden)
    if (stopped.length && !window.confirm('通販で非掲載・受付停止中の商品が' + stopped.length + '点あります。店頭で買取可能なことを確認しましたか？')) return
    setPreview(target)
  }
  return <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
    <header className="flex flex-wrap items-center gap-3">
      <Link className="rounded-lg border px-3 py-2" href={'/pos/prices?' + new URLSearchParams({ cat: game.id, sub: type })}>← 価格表</Link>
      <h1 className="text-xl font-bold">買取強化中の札を印刷</h1>
      <p className="text-sm text-muted-foreground">A4縦・9面 ／ 63 × 88 mm ／ 価格表示なし</p>
    </header>
    <fieldset disabled={busy || !!preview} className="space-y-4">
      <div className="grid gap-3 rounded-xl border bg-muted/30 p-4 text-sm font-bold sm:grid-cols-2">
        <label>ゲーム<select className={field} value={game.id} onChange={e => change(e.target.value, '')}>
          {games.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label>商品種別<select className={field} value={type} onChange={e => change(game.id, e.target.value)}>
          {game.types.map(t => <option key={t}>{t}</option>)}</select></label>
        <fieldset className="col-span-full min-w-0 space-y-3" disabled={only}>
          <legend className="mb-2">レアリティ <span className="font-normal text-muted-foreground">複数選択可</span></legend>
          <div className="flex flex-wrap gap-2">
            {!!rr.length && <button type="button" className={chip} aria-pressed={isRR}
              onClick={() => chooseRanks(rr)}>RR以上</button>}
            <button type="button" className={chip} aria-pressed={ranks?.length === rarities.length}
              onClick={() => chooseRanks(rarities)}>全レアリティ</button>
            <button type="button" className="min-h-11 rounded-lg px-3 underline" onClick={() => chooseRanks([])}>すべて外す</button>
            <span className="self-center font-normal text-muted-foreground" role="status">
              {ranks === null ? '絞り込みなし' : ranks.length + '種類を選択中'}　{results.length}点・A4 {Math.ceil(results.length / 9)}枚
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {rarities.map(r => <button key={r} type="button" className={chip} aria-pressed={ranks?.includes(r) ?? false}
              onClick={() => toggleFilter(ranks ?? [], r, setRanks)}>{ranks?.includes(r) && <Check size={16} />}{r}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <button type="button" className="flex min-h-11 items-center gap-2 rounded-lg border bg-background px-3"
              aria-expanded={expand} onClick={() => setExpand(!expand)}>
              BOX（収録シリーズ）を選択 <ChevronDown size={18} className={expand ? 'rotate-180' : ''} />
            </button>
            {!boxes.length ? <span className="font-normal">すべてのBOX</span> : <>
              <span>{boxes.length}種を選択中</span>
              <button type="button" className="min-h-11 px-2 underline" onClick={() => { setBoxes([]); setPage(0) }}>BOXを全解除</button>
            </>}
          </div>
          {!!boxes.length && <div className="flex flex-wrap gap-2">
            {boxes.map(code => <button key={code} type="button" className={chip} aria-pressed="true"
              aria-label={seriesLabel(code, pokemon) + ' を外す'} onClick={() => toggleFilter(boxes, code, setBoxes)}>
              {seriesLabel(code, pokemon)}<X size={16} /></button>)}
          </div>}
          {expand && <div className="rounded-lg border bg-background p-3">
            <input type="search" className={field} placeholder="BOX名・収録記号で探す（例　M7）" aria-label="BOX名・収録記号"
              value={boxSearch} onChange={e => setBoxSearch(e.target.value)} />
            <div className="mt-2 grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2">
              {matches.map(s => <label key={s.code} className="flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1 font-normal">
                <input type="checkbox" className="size-5 shrink-0 accent-orange-600" checked={boxes.includes(s.code)}
                  onChange={() => toggleFilter(boxes, s.code, setBoxes)} />
                {s.label}<span className="ml-auto shrink-0 text-xs">{s.count}点</span>
              </label>)}
              {!matches.length && <p className="font-normal">該当するBOXがありません。</p>}
            </div>
            <Button type="button" variant="outline" className="mt-3 h-11 w-full" onClick={() => { setExpand(false); setBoxSearch('') }}>選択を完了</Button>
          </div>}
          <p className="font-normal text-muted-foreground">選択済みのレアリティをタップすると、その種類だけ外せます。</p>
        </fieldset>
        <label className="col-span-full">型番・カード名
          <input type="search" className={field} disabled={only} placeholder="例　M7 079/078、キュウコン" value={query}
            onChange={e => { setQuery(e.target.value); setPage(0) }} /></label>
      </div>
      {!only && ids.size > 0 && chosen.some(c => ranks !== null && !ranks.includes(c.rarity)) &&
        <p className="text-sm font-medium text-amber-800">選択中のカードには対象外のレアリティも含まれます。今の条件だけで印刷するには「検索結果だけを印刷」を使ってください。</p>}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background py-2">
        {!only && <Button className="h-11" disabled={!results.length} onClick={() => openPreview(results)}>
          <Printer />検索結果だけを印刷（{results.length}点）
        </Button>}
        <Button variant="outline" className="h-11" disabled={!shown.length} onClick={() => toggle(shown, all)}>
          {all ? '表示対象を解除' : '該当する全' + shown.length + '点を選択'}
        </Button>
        <Button variant="outline" className="h-11" disabled={!ids.size} onClick={() => { setPage(0); setOnly(!only) }}>
          {only ? '検索結果に戻る' : '選択中のみ'}
        </Button>
        <Button variant="ghost" className="h-11" disabled={!ids.size} onClick={() => toggle(chosen, true)}>全解除</Button>
        {!!ids.size && <Button className="ml-auto h-11" onClick={() => openPreview(chosen)}>
          <Printer />選択中を印刷（{ids.size}点・A4 {Math.ceil(ids.size / 9)}枚）
        </Button>}
      </div>
      {busy ? <p role="status">商品を読み込んでいます…</p> : !shown.length ? <p>{ranks?.length === 0 ? '印刷対象は0点です。レアリティを選んでください。' : '該当する商品がありません。検索条件を変更してください。'}</p> :
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{shown.length}件　{current + 1} / {pages} ページ</span>
            <Button variant="outline" disabled={!current} onClick={() => setPage(current - 1)}>前へ</Button>
            <Button variant="outline" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>次へ</Button>
            <span className="text-muted-foreground">絞り込みを変えても選択は残ります。</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
            {shown.slice(current * perPage, (current + 1) * perPage).map(c => <button key={c.id} type="button"
              aria-pressed={ids.has(c.id)} onClick={() => toggle([c], ids.has(c.id))}
              className="relative flex flex-col items-center gap-1 rounded-xl border-2 p-2 text-sm aria-pressed:border-orange-600 aria-pressed:bg-orange-50 aria-pressed:text-black">
              {ids.has(c.id) && <Check className="absolute right-2 top-2 rounded-full bg-orange-600 p-1 text-white" />}
              <Thumbnail card={c} />
              <span className="font-bold">{c.name}</span><span className="break-all text-xs">{c.code}</span>
              {c.hidden && <span className="text-xs text-amber-800">通販非掲載・店頭要確認</span>}
            </button>)}
          </div>
        </>}
    </fieldset>
    {preview && createPortal(<Preview fitCard={type.includes('シングル') || type.includes('プロモ')} cards={preview} close={() => setPreview(null)} />, document.body)}
  </div>
}

function Thumbnail({ card }: { card: ShowcaseCard }) {
  const [failed, fail] = useState(false)
  if (!card.image || failed) return <span className="grid h-32 place-items-center text-xs text-muted-foreground">画像なし</span>
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={card.image} alt="" className="h-32 w-full object-contain" loading="lazy" referrerPolicy="no-referrer" onError={() => fail(true)} />
}

function Preview({ cards, close, fitCard }: { cards: ShowcaseCard[]; close: () => void; fitCard: boolean }) {
  const [loaded, setLoaded] = useState(() => new Map(cards.filter(c => !c.image).map(c => [c.id, false])))
  const missing = cards.filter(c => loaded.get(c.id) === false)
  const ready = loaded.size === cards.length
  const pages = useMemo(() => sheets(cards), [cards])
  const finish = useCallback((id: string, ok: boolean) => {
    setLoaded(old => new Map(old).set(id, ok))
  }, [])
  function print() {
    if (missing.length && !window.confirm('写真のない' + missing.length + '点は、文字だけの札になります。印刷しますか？')) return
    window.print()
  }
  return <div className="showcase-preview" role="dialog" aria-modal="true" aria-label="印刷プレビュー">
    <style>{'@page { size: A4 portrait; margin: 0; }'}</style>
    <div className="showcase-controls sticky top-0 z-10 flex flex-wrap items-center justify-center gap-3 border-b bg-white p-3 text-sm">
      <Button variant="outline" className="h-11" onClick={close}>選び直す</Button>
      <span>A4縦・倍率100%・ヘッダーとフッターなし</span>
      <Button disabled={!ready} className="h-11" onClick={print}><Printer />{ready ? '印刷する（' + pages.length + '枚）' : '写真を確認中 ' + loaded.size + ' / ' + cards.length}</Button>
      {!!missing.length && <p className="w-full text-center font-bold text-red-700">写真なし {missing.length}点（文字札）　{missing.slice(0, 3).map(c => c.name + ' ' + c.code).join('、')}{missing.length > 3 && ' ほか'}</p>}
    </div>
    {pages.map((page, i) => <PrintSheet key={i} fitCard={fitCard} page={page} index={i} total={pages.length}
      failed={page.map(c => loaded.get(c.id) === false ? '1' : '0').join('')} finish={finish} />)}
  </div>
}

// 大量印刷で写真が1枚届くたびに全ページの画像と文字を描き直さない。
const PrintSheet = memo(function PrintSheet({ page, index, total, failed, finish, fitCard }: {
  fitCard: boolean
  page: ShowcaseCard[]; index: number; total: number; failed: string; finish: (id: string, ok: boolean) => void
}) {
  return <div className="showcase-sheet">
      <header><strong>買取強化中　｜　ショーケース差し込み札</strong><span>{index + 1} / {total}</span></header>
      <div className="showcase-grid">{page.map((c, slot) => <div key={c.id} className="showcase-slot">
        {c.image && failed[slot] === '0' ?
          <PrintPhoto src={c.image} fitCard={fitCard} onFinish={ok => finish(c.id, ok)} /> :
          <div className="showcase-text">{c.name}<br />{c.code}</div>}
        <svg viewBox="0 0 630 880" aria-label="買取強化中">
          <text transform="rotate(-26 315 430)" x="315" y="467" fontSize="118" fill="#db0012" stroke="white" strokeWidth="20"
            strokeLinejoin="round" paintOrder="stroke" fontWeight="900" textAnchor="middle">買取強化中</text>
          <text x="315" y="862" textAnchor="middle" fontWeight="700" fontSize={Math.min(26, 595 / (c.name.length + c.code.length * 0.6 + 1))}>{c.code}　{c.name}</text>
        </svg>
      </div>)}</div>
      <footer>A4・実際のサイズ（100%）で印刷　｜　仕上がり 63 × 88 mm　｜　薄い線に沿ってカット</footer>
  </div>
})

function PrintPhoto({ src, fitCard, onFinish }: { src: string; fitCard: boolean; onFinish: (ok: boolean) => void }) {
  const [retry, setRetry] = useState(false)
  const [transform, setTransform] = useState('')
  const anonymous = fitCard && !retry && src.startsWith('https://')
  return <div className="showcase-photo">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img key={String(retry)} alt="" referrerPolicy="no-referrer" crossOrigin={anonymous ? 'anonymous' : undefined}
      src={src} style={{ transform }} onLoad={e => {
        if (fitCard && !retry) setTransform(printImageTransform(e.currentTarget))
        onFinish(true)
      }} onError={() => {
        // 外部画像が画素の読み取りを許可しない場合も、従来どおり印刷できるようにする。
        if (anonymous) setRetry(true)
        else onFinish(false)
      }} />
  </div>
}
