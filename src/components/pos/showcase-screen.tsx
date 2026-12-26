'use client'

import { useMemo, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { filterCards, seriesLabel, sheets, type ShowcaseCard } from '@/lib/pos-showcase'
import { SINGLE_CARD_RARITIES } from '@/lib/single-card-rarity'
import type { PostGame } from '@/lib/pos-x-post'
import './showcase.css'

const field = 'block mt-1 h-11 w-full rounded-lg border bg-background px-3 text-base font-normal'
const perPage = 36

export function ShowcaseScreen({ games, game, type, pokemon, cards }: {
  games: PostGame[]; game: PostGame; type: string; pokemon: boolean; cards: ShowcaseCard[]
}) {
  const router = useRouter()
  const [busy, navigate] = useTransition()
  const [rarity, setRarity] = useState('')
  const [series, setSeries] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [ids, setIds] = useState(new Set<string>())
  const [only, setOnly] = useState(false)
  const [preview, setPreview] = useState(false)
  const rarities = useMemo(() => {
    const values = new Set(cards.map(c => c.rarity))
    return [...new Set<string>([...SINGLE_CARD_RARITIES, ...values])].filter(r => values.has(r))
  }, [cards])
  const seriesList = useMemo(() => [...new Set(cards.filter(c => !rarity || c.rarity === rarity).map(c => c.series))], [cards, rarity])
  const chosen = useMemo(() => cards.filter(c => ids.has(c.id)), [cards, ids])
  const results = useMemo(() => filterCards(cards, rarity, series, query), [cards, rarity, series, query])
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
  function openPreview() {
    const stopped = chosen.filter(c => c.hidden)
    if (stopped.length && !window.confirm('通販で非掲載・受付停止中の商品が' + stopped.length + '点あります。店頭で買取可能なことを確認しましたか？')) return
    setPreview(true)
  }
  return <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
    <header className="flex flex-wrap items-center gap-3">
      <Link className="rounded-lg border px-3 py-2" href={'/pos/prices?' + new URLSearchParams({ cat: game.id, sub: type })}>← 価格表</Link>
      <h1 className="text-xl font-bold">買取強化中の札を印刷</h1>
      <p className="text-sm text-muted-foreground">A4縦・9面 ／ 63 × 88 mm ／ 価格表示なし</p>
    </header>
    <fieldset disabled={busy || preview} className="space-y-4">
      <div className="grid gap-3 rounded-xl border bg-muted/30 p-4 text-sm font-bold sm:grid-cols-2 lg:grid-cols-4">
        <label>ゲーム<select className={field} value={game.id} onChange={e => change(e.target.value, '')}>
          {games.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label>商品種別<select className={field} value={type} onChange={e => change(game.id, e.target.value)}>
          {game.types.map(t => <option key={t}>{t}</option>)}</select></label>
        <label>レアリティ<select className={field} disabled={only} value={rarity} onChange={e => { setRarity(e.target.value); setSeries(''); setPage(0) }}>
          <option value="">すべて</option>{rarities.map(r => <option key={r}>{r}</option>)}</select></label>
        <label>収録シリーズ<select className={field} disabled={only} value={series} onChange={e => { setSeries(e.target.value); setPage(0) }}>
          <option value="">すべて</option>{seriesList.map(s => <option key={s} value={s}>{seriesLabel(s, pokemon)}</option>)}</select></label>
        <label className="col-span-full">型番・カード名
          <input type="search" className={field} disabled={only} placeholder="例　M7 079/078、キュウコン" value={query}
            onChange={e => { setQuery(e.target.value); setPage(0) }} /></label>
      </div>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background py-2">
        <Button variant="outline" className="h-11" disabled={!shown.length} onClick={() => toggle(shown, all)}>
          {all ? '表示対象を解除' : '該当する全' + shown.length + '点を選択'}
        </Button>
        <Button variant="outline" className="h-11" disabled={!ids.size} onClick={() => { setPage(0); setOnly(!only) }}>
          {only ? '検索結果に戻る' : '選択中のみ'}
        </Button>
        <Button variant="ghost" className="h-11" disabled={!ids.size} onClick={() => toggle(chosen, true)}>全解除</Button>
        <Button className="ml-auto h-11" disabled={!ids.size} onClick={openPreview}>
          <Printer />印刷プレビュー（{ids.size}点・A4 {Math.ceil(ids.size / 9)}枚）
        </Button>
      </div>
      {busy ? <p role="status">商品を読み込んでいます…</p> : !shown.length ? <p>該当する商品がありません。検索条件を変更してください。</p> :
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
    {preview && createPortal(<Preview cards={chosen} close={() => setPreview(false)} />, document.body)}
  </div>
}

function Thumbnail({ card }: { card: ShowcaseCard }) {
  const [failed, fail] = useState(false)
  if (!card.image || failed) return <span className="grid h-32 place-items-center text-xs text-muted-foreground">画像なし</span>
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={card.image} alt="" className="h-32 w-full object-contain" loading="lazy" referrerPolicy="no-referrer" onError={() => fail(true)} />
}

function Preview({ cards, close }: { cards: ShowcaseCard[]; close: () => void }) {
  const [loaded, setLoaded] = useState(() => new Map(cards.filter(c => !c.image).map(c => [c.id, false])))
  const missing = cards.filter(c => loaded.get(c.id) === false)
  const ready = loaded.size === cards.length
  const pages = sheets(cards)
  function finish(id: string, ok: boolean) {
    setLoaded(old => new Map(old).set(id, ok))
  }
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
    {pages.map((page, i) => <div key={i} className="showcase-sheet">
      <header><strong>買取強化中　｜　ショーケース差し込み札</strong><span>{i + 1} / {pages.length}</span></header>
      <div className="showcase-grid">{page.map(c => <div key={c.id} className="showcase-slot">
        {c.image && loaded.get(c.id) !== false ?
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.image} referrerPolicy="no-referrer" alt="" onLoad={() => finish(c.id, true)} onError={() => finish(c.id, false)} /> :
          <div className="showcase-text">{c.name}<br />{c.code}</div>}
        <svg viewBox="0 0 630 880" aria-label="買取強化中">
          <text transform="rotate(-26 315 430)" x="315" y="467" fontSize="118" fill="#db0012" stroke="white" strokeWidth="20"
            strokeLinejoin="round" paintOrder="stroke" fontWeight="900" textAnchor="middle">買取強化中</text>
          <text x="315" y="862" textAnchor="middle" fontWeight="700" fontSize={Math.min(26, 595 / (c.name.length + c.code.length * 0.6 + 1))}>{c.code}　{c.name}</text>
        </svg>
      </div>)}</div>
      <footer>A4・実際のサイズ（100%）で印刷　｜　仕上がり 63 × 88 mm　｜　薄い線に沿ってカット</footer>
    </div>)}
  </div>
}
