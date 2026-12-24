'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { postProducts } from '@/actions/pos-x-post'
import { buildImages } from '@/lib/pos-x-image'
import { makePost, maxProducts, mergeSelection, postLength, postPages, priceText, productLabel,
  type PostGame, type PostProduct } from '@/lib/pos-x-post'

type Result = Awaited<ReturnType<typeof postProducts>>
type Preview = { files: File[]; missing: number; urls: string[]; original: string }

export function XPostScreen({ games, initialGame, initialType }: { games: PostGame[]; initialGame: string; initialType: string }) {
  const [filter, setFilter] = useState({ game: initialGame, type: initialType, q: '', page: 1 })
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [selected, select] = useState<PostProduct[]>([])
  const [list, setList] = useState(false)
  const [compact, setCompact] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [text, setText] = useState('')
  const top = useRef<HTMLDivElement>(null)
  const urls = useRef<string[]>([])
  const active = useRef(false)
  const game = games.find(g => g.id === filter.game)!
  const pages = postPages(selected, compact)
  const chosen = new Set(selected.map(p => p.id))
  const busy = progress !== null

  useEffect(() => {
    active.current = true
    const list = urls.current
    return () => {
      active.current = false
      list.splice(0).forEach(url => URL.revokeObjectURL(url))
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    postProducts(filter).then(r => { if (!cancelled) setResult(r) })
      .catch(() => { if (!cancelled) setResult({ error: '価格表を読み込めませんでした。' }) })
    return () => { cancelled = true }
  }, [filter])

  function load(next: typeof filter) {
    setResult(null)
    setFilter(next)
    top.current?.scrollIntoView()
  }

  function category(id: string, type: string) {
    if (id === game.id && type === filter.type) return
    if (selected.length && !window.confirm('カテゴリを切り替えると選択中の' + selected.length + '点が解除されます。切り替えますか？')) return
    select([])
    setQuery('')
    load({ game: id, type, page: 1, q: '' })
  }

  function toggle(p: PostProduct) {
    if (chosen.has(p.id)) select(selected.filter(s => s.id !== p.id))
    else if (chosen.size >= maxProducts) toast.error('選択できるのは80点までです')
    else select(mergeSelection(selected, [p]))
  }

  async function create() {
    if (busy || !selected.length) return
    setProgress(0)
    try {
      const data = await postProducts({ game: game.id, type: filter.type, ids: selected.map(p => p.id) })
      if (!active.current) return
      if ('error' in data) {
        toast.error(data.error)
        load({ ...filter })
        return
      }
      const changed = data.items.filter((p, i) => selected[i].price !== p.price || productLabel(selected[i]) !== productLabel(p))
      select(data.items)
      if (changed.length) {
        const report = changed.slice(0, 5).map(p => productLabel(p) + '　' + priceText(p.price)).join('\n')
        if (!window.confirm(changed.length + '点の価格または商品名が変わりました。\n' + report + '\n最新の内容で作成しますか？')) {
          load({ ...filter })
          return
        }
      }
      const stopped = data.items.filter(p => p.hidden_online)
      if (stopped.length && !window.confirm('通販で非掲載の' + stopped.length + '点を含みます。店頭で買取可能なことを確認しましたか？\n' +
        stopped.map(productLabel).join('\n'))) return
      const info = { game: data.game, type: data.type, date: data.date, heading: '店頭買取価格' }
      const images = await buildImages(info, data.items, compact, setProgress, list)
      if (!active.current) return
      const original = makePost(info, data.items)
      for (const file of images.files) urls.current.push(URL.createObjectURL(file))
      setText(original)
      setPreview({ ...images, original, urls: [...urls.current] })
      top.current?.scrollIntoView()
    } catch {
      toast.error('作成できませんでした。接続を確認するか、商品数を減らしてお試しください。')
    } finally { setProgress(null) }
  }

  const length = postLength(text)
  const valid = !!text.trim() && length <= 280
  const back = '/pos/prices?' + new URLSearchParams({ cat: game.id, sub: filter.type })
  const available = result && 'items' in result ? result.items.filter(p => !p.hidden_online && p.price > 0 && !chosen.has(p.id)) : []
  return <div ref={top} className="mx-auto w-full max-w-6xl space-y-4 p-4">
    <header className="flex flex-wrap items-center gap-4">
      <Link className="rounded-lg border px-3 py-2 text-sm" href={back}>← 価格表</Link>
      <h1 className="text-xl font-bold">X投稿を作成</h1>
      <span className="text-sm text-muted-foreground">{game.name} ／ {filter.type}</span>
    </header>
    {preview ? <div className="grid items-start gap-5 md:grid-cols-2">
      <section className="space-y-3">
        <h2 className="font-bold">① 画像を保存（{preview.files.length}枚）</h2>
        {!!preview.missing && <p role="status" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">{preview.missing}点は写真を取得できなかったため、商品名と金額で掲載しています。</p>}
        {preview.files.map((file, i) => <figure key={file.name} className="space-y-2 pb-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview.urls[i]} className="w-full rounded-lg border" alt={filter.type + ' 店頭買取価格 ' + (i + 1) + '枚目'} />
          <Button asChild variant="outline" className="h-11 w-full"><a href={preview.urls[i]} download={file.name}>画像を保存（{i + 1} / {preview.files.length}）</a></Button>
        </figure>)}
      </section>
      <section className="space-y-3 md:sticky md:top-4">
        <label htmlFor="post" className="font-bold">② 投稿文を確認</label>
        <textarea id="post" className="mt-2 block min-h-64 w-full rounded-lg border bg-card p-3" rows={11} value={text} onChange={e => setText(e.target.value)} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={valid ? 'text-sm' : 'text-sm text-destructive'}>文字数の目安 {length} / 280</span>
          <Button variant="ghost" onClick={() => setText(preview.original)}>元の文に戻す</Button>
          <Button variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(text); toast.success('投稿文をコピーしました') }
            catch { (document.getElementById('post') as HTMLTextAreaElement)?.select(); toast.info('選択した文をコピーしてください') }
          }}>投稿文をコピー</Button>
        </div>
        <h2 className="font-bold">③ Xで画像を添付して投稿</h2>
        <p className="text-sm">Xに引き継がれるのは投稿文のみです。保存した画像{preview.files.length}枚を添付して、店舗アカウントと金額を確認してください。</p>
        {valid ? <Button asChild className="h-12 w-full bg-black text-white hover:bg-neutral-800">
          <a target="_blank" rel="noopener noreferrer" href={'https://twitter.com/intent/tweet?text=' + encodeURIComponent(text)}>Xの投稿画面を開く ↗</a></Button>
          : <p role="alert">投稿文を1〜280の範囲に調整してください。</p>}
        {navigator.canShare?.({ files: preview.files }) && valid && <Button variant="outline" className="h-11 w-full"
          onClick={async () => {
            try { await navigator.share({ files: preview.files, text }) }
            catch (e) { if ((e as Error).name !== 'AbortError') toast.error('画像を保存してXで添付してください') }
          }}>画像と投稿文を共有…</Button>}
        <Button variant="outline" className="h-11 w-full" onClick={() => {
          urls.current.splice(0).forEach(url => URL.revokeObjectURL(url))
          setPreview(null)
          load({ ...filter })
        }}>← 商品を選び直す</Button>
      </section>
    </div> : <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2"><span className="w-20 text-sm font-bold">ゲーム</span>
          {games.map(g => <Button key={g.id} variant={game.id === g.id ? 'default' : 'outline'} aria-pressed={game.id === g.id}
            className="h-11" onClick={() => category(g.id, g.types[0])}>{g.name}</Button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2"><span className="w-20 text-sm font-bold">商品種別</span>
          {game.types.map(t => <Button key={t} variant={t === filter.type ? 'default' : 'outline'} aria-pressed={t === filter.type}
            className="h-11" onClick={() => category(game.id, t)}>{t}</Button>)}
        </div>
      </div>
      <div className="grid items-start gap-4 min-[850px]:grid-cols-[1fr_340px]">
        <aside className="space-y-3 rounded-xl border bg-card p-4 shadow-sm min-[850px]:sticky min-[850px]:top-3 min-[850px]:z-10 min-[850px]:order-last">
          <div className="flex items-center justify-between">
            <strong>選択中 {selected.length} / {maxProducts}点</strong>
            <Button variant="ghost" disabled={!selected.length} onClick={() => { if (window.confirm('選択をすべて解除しますか？')) select([]) }}>すべて解除</Button>
          </div>
          {!!selected.length && <details>
            <summary className="cursor-pointer text-sm">掲載順を確認・商品を外す</summary>
            <ol className="max-h-48 overflow-auto text-sm">{selected.map((p, index) => <li key={p.id} className="flex items-center justify-between gap-1 border-b py-1">
              <span>{index + 1}. {productLabel(p)}　{priceText(p.price)}</span>
              <Button variant="ghost" aria-label={p.name + 'を外す'} onClick={() => toggle(p)}>×</Button>
            </li>)}</ol>
          </details>}
          <div className="flex gap-2">
            <Button className="h-11 flex-1" variant={!list ? 'default' : 'outline'} aria-pressed={!list} onClick={() => setList(false)}>写真付き</Button>
            <Button className="h-11 flex-1" variant={list ? 'default' : 'outline'} aria-pressed={list} onClick={() => setList(true)}>価格表のみ</Button>
          </div>
          <label className="flex items-center gap-2 text-sm">画像の配置
            <select className="h-10 rounded-md border px-2" value={compact || selected.length > 48 ? '20' : '12'}
              disabled={selected.length > 48} onChange={e => setCompact(e.target.value === '20')}>
              <option value="12">大きめ（最大12点）</option><option value="20">一覧（最大20点）</option>
            </select>
          </label>
          <Button disabled={busy || !selected.length} className="h-12 w-full text-base" onClick={create}>
            {busy ? '作成中 ' + progress + ' / ' + selected.length : '画像' + (pages.length ? pages.length + '枚' : '') + 'と投稿文を作成'}
          </Button>
          <p className="text-xs text-muted-foreground">選択順で最大4枚に分けます。49点以上は一覧に切り替わります。自動投稿はされません。</p>
        </aside>
        <section className="min-w-0 space-y-3">
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); load({ ...filter, q: query.trim().normalize('NFKC'), page: 1 }) }}>
            <Input type="search" value={query} maxLength={50} className="h-11" aria-label="商品名・型番" placeholder="商品名・型番で検索" onChange={e => setQuery(e.target.value)} />
            <Button type="submit" className="h-11">検索</Button>
          </form>
          {!result ? <p role="status">価格表を読み込み中…</p> : 'error' in result ?
            <p role="alert">{result.error} <Button variant="outline" onClick={() => load({ ...filter })}>再読み込み</Button></p> : <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm">全{result.total}点 ／ 発売日が新しい順</span>
                <Button variant="outline" disabled={!available.length || chosen.size >= maxProducts} className="h-11"
                  onClick={() => select(mergeSelection(selected, available))}>このページをまとめて選択（{Math.min(available.length, maxProducts - chosen.size)}点）</Button>
              </div>
              <p className="text-xs text-muted-foreground">金額は店頭買取価格です。まとめて選択では通販非掲載品と0円の商品を除きます。</p>
              <div className="divide-y rounded-xl border bg-card">
                {result.items.map(p => <label key={p.id} className={'flex min-h-16 items-center gap-3 p-3 ' + (chosen.has(p.id) ? 'bg-primary/10 ' : '') + (p.price > 0 ? 'cursor-pointer' : 'opacity-50')}>
                  <input type="checkbox" checked={chosen.has(p.id)} disabled={p.price <= 0 && !chosen.has(p.id)} onChange={() => toggle(p)} className="size-5 shrink-0 accent-primary" />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.image_url && <img alt="" loading="lazy" className="size-12 object-contain" referrerPolicy="no-referrer" src={p.image_url} />}
                  <span className="min-w-0 flex-1 break-words text-sm">{productLabel(p)}{p.hidden_online && <span className="ml-2 text-xs text-amber-800">通販非掲載</span>}</span>
                  <strong className="tabular-nums">{priceText(p.price)}</strong>
                </label>)}
                {!result.items.length && <p className="p-4">該当する商品はありません。</p>}
              </div>
              <div className="flex items-center justify-between gap-3">
                <Button variant="outline" disabled={filter.page === 1} onClick={() => load({ ...filter, page: filter.page - 1 })}>前へ</Button>
                <span>{filter.page}ページ</span>
                <Button variant="outline" disabled={!result.more} onClick={() => load({ ...filter, page: filter.page + 1 })}>次へ</Button>
              </div>
            </>}
        </section>
      </div>
    </fieldset>}
  </div>
}
