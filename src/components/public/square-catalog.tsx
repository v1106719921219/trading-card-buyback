'use client'

import { useEffect, useState } from 'react'
import { ArrowDownUp, Check, ChevronDown, ImageIcon, Plus, Search, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { CelebrationCover, CelebrationDetail, isCelebrationBundle } from './celebration-promos'
import { Header } from './header'
import { Footer } from './footer'
import { usePublicCatalog, type ProductItem } from './use-public-catalog'
import { BulkEstimate } from './bulk-estimate'
import { LineEstimate, type Estimate } from './line-estimate'
import { departments, departmentOf, pickupSections, type Department } from '@/lib/square-picks'
import { matchesProductSearch, splitProductCode } from '@/lib/product-display'

import { promoArt, sealedLabel } from '@/lib/promo-art'
import { alignPhoto } from '@/lib/square-photo'


const storageKey = 'square.postal.estimate.v1'
const pageSize = 40
const yen = (price: number) => price.toLocaleString('ja-JP') + '円'

function Photo({ product, detail = false }: { product: ProductItem; detail?: boolean }) {
  const [plain, setPlain] = useState('')
  const [broken, setBroken] = useState('')
  if (!product.image_url || broken === product.image_url) {
    return <span className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-400"><ImageIcon size={27} />画像準備中</span>
  }
  const url = product.image_url
  // The private preview and catalog may have different origins. Request CORS
  // before drawing any remote thumbnail, then fall back to display-only if denied.
  const anonymous = !detail && plain !== url && /^https?:\/\//i.test(url)
  // eslint-disable-next-line @next/next/no-img-element
  return <img key={url+String(anonymous)} crossOrigin={anonymous ? 'anonymous' : undefined}
    src={url} loading="lazy" decoding="async" alt={product.name}
    className="block h-full w-full object-contain object-center"
    onLoad={detail ? undefined : e=>alignPhoto(e.currentTarget)}
    onError={()=>anonymous ? setPlain(url) : setBroken(url)} />
}

export function ProductPhoto({product, showPromoArt = true}: {product: ProductItem; showPromoArt?: boolean}) {
  const [failedArt, setFailedArt] = useState('')
  const art = showPromoArt && promoArt(product)
  if (isCelebrationBundle(product)) return <CelebrationCover />
  return <span data-product-photo="" className="relative block aspect-square w-full shrink-0 overflow-hidden bg-white">
    <span className="absolute inset-[7%] block overflow-hidden">
      {art && failedArt !== art ?
        // eslint-disable-next-line @next/next/no-img-element
        <img className="block h-full w-full object-contain object-center" src={art}
          alt={product.name + 'の絵柄見本'} loading="lazy" referrerPolicy="no-referrer"
          onError={()=>setFailedArt(art)}/> : <Photo product={product}/>}
    </span>
  </span>
}

type Section = 'pickup' | 'all' | Department
const sections = ['pickup', ...departments, 'all'] as const

type Picker = {
  prices: Map<string,number>
  quantities: Map<string,number>
  update: (id:string,quantity:number)=>void
  close: ()=>void
}

export function SquareCatalog({ picker, initialSection = 'pickup', showPromoArt = true }: {picker?:Picker; initialSection?: Section; showPromoArt?: boolean}) {

  const { products: allProducts, categories, preview, setPreview, failed, retry, loading } = usePublicCatalog()
  const products = picker ? allProducts.filter(p=>picker.prices.get(p.id)===p.price) : allProducts
  const [search, setSearch] = useState('')
  const [cat, setCat] = useState('all')
  const [section, setSection] = useState<Section>(initialSection)
  const [order, setOrder] = useState('default')
  const [limit, setLimit] = useState(pageSize)
  const [selected, setSelected] = useState<Estimate>({})
  const [restored, setRestored] = useState(false)
  const [open, setOpen] = useState(false)
  const count = Object.keys(selected).length
  useEffect(() => {
    if(picker)return
    const frame = window.requestAnimationFrame(() => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) || '{}')
        const rows: Estimate = {}
        for (const [id, row] of Object.entries(saved as Estimate).slice(0, 500)) {
          if (/^[a-f0-9-]{36}$/i.test(id) && typeof row?.name === 'string' && Number.isSafeInteger(row.price)
            && Number.isInteger(row.qty) && row.qty > 0 && row.qty <= 9999) rows[id] = row
        }
        setSelected(rows)
      } catch { /* Private browsing can disable storage. */ }
      setRestored(true)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [picker])
  useEffect(() => {
    if (!picker && restored) {
      try { sessionStorage.setItem(storageKey, JSON.stringify(selected)) } catch { /* Session only. */ }
    }
  }, [restored, selected, picker])

  function update(id: string, qty: number) {
    const product = products.find(p => p.id === id)
    setSelected(prev => {
      const next = { ...prev }
      if (qty === 0) delete next[id]
      else if (product && Number.isInteger(qty) && qty > 0 && qty <= product.max_quantity &&
        (prev[id] || Object.keys(prev).length < 500)) {
        next[id] = { name: product.name, qty, price: prev[id]?.price ?? product.price }
      }
      return next
    })
  }
  const tabs = categories.filter(c => products.some(p => p.category_id === c.id))
  const results = products.filter(p => (cat === 'all' || cat === p.category_id) &&
    (section === 'pickup' || section === 'all' || section === departmentOf(p)) &&
    matchesProductSearch({ ...p, name: [p.name, p.subcategory?.name, p.category?.name].join(' ') }, search))
  const picks = section === 'pickup' && !search.trim() ? pickupSections(results) : []
  const overview = picks.length > 0
  if (order === 'default') results.sort((a,b) => Number(!!b.featured) - Number(!!a.featured))
  if (order === 'high') results.sort((a, b) => b.price - a.price)
  if (order === 'low') results.sort((a, b) => a.price - b.price)
  if (order === 'name') results.sort((a, b) => a.name.localeCompare(b.name, 'ja'))
  function selectSection(id: Section) {
    setSection(id)
    if (id === 'pickup') setSearch('')
    setLimit(pageSize)
    setOrder('default')
    window.scrollTo(0,0)
  }
  function add(product: ProductItem) {
    setPreview(null)
    if (selected[product.id]) setOpen(true)
    else update(product.id, 1)
  }
  function addButton(p: ProductItem) {
    if(picker){
      const qty=picker.quantities.get(p.id)??0
      const full=!qty && picker.quantities.size>=500
      const change=(n:number)=>{picker.update(p.id,n);setPreview(null)}
      return qty ? <div className="flex min-h-10 items-center justify-between rounded-lg bg-zinc-900 text-sm font-bold text-white">
        <button type="button" className="h-10 w-10" aria-label={p.name+'を減らす'} onClick={()=>change(qty-1)}>−</button>
        <span aria-live="polite">{qty}点</span>
        <button type="button" className="h-10 w-10 disabled:opacity-40" aria-label={p.name+'を増やす'} disabled={qty>=p.max_quantity} onClick={()=>change(qty+1)}>＋</button>
      </div> : <button type="button" className="min-h-10 w-full rounded-lg border text-sm font-bold" disabled={full} aria-label={p.name+'を明細に追加'} onClick={()=>change(1)}>{full?'500種類まで':'＋ 明細に追加'}</button>
    }
    const active = selected[p.id]
    return <button type="button" aria-label={p.name + (active ? 'の申込数量を変更' : 'を申し込みに追加')}
      disabled={!active && count >= 500}
      onClick={() => add(p)}
      className={'flex min-h-10 w-full items-center justify-center gap-1 rounded-lg border text-[13px] font-bold transition disabled:opacity-50 ' +
        (active ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-800 hover:border-orange-500 hover:text-orange-700')}>
      {active ? <><Check size={16} />{active.qty}点　数量変更</> : count >= 500 ? '申込は500種類まで' : <><Plus size={16} />申し込みに追加</>}
    </button>
  }
  function renderGrid(items: ProductItem[]) {
    return <div className="grid grid-cols-2 gap-x-3 gap-y-7 sm:grid-cols-3 sm:gap-x-6 lg:grid-cols-4">
          {items.map(p => {
            const {name,code} = splitProductCode(p)
            return <article key={p.id} data-price-product={p.id} className="flex min-w-0 flex-col border-b border-zinc-200 bg-white pb-4">
              <button type="button" className="flex w-full min-w-0 flex-1 flex-col text-left" onClick={() => setPreview(p)} aria-label={p.name+'の詳細を見る'}>
                <ProductPhoto product={p} showPromoArt={showPromoArt}/>
                <span className="mt-3 flex w-full flex-wrap items-center gap-1 text-[11px] font-semibold text-zinc-500">
                  {p.subcategory?.name ?? p.category.name}
                  {showPromoArt && sealedLabel(p) && <span className="rounded-sm bg-orange-50 px-1.5 py-0.5 font-bold text-orange-700">{sealedLabel(p)}</span>}
                  {isCelebrationBundle(p) && <span className="rounded-sm bg-orange-50 px-1.5 py-0.5 font-bold text-orange-700">全9種・計27枚</span>}
                  {p.featured && <span className="rounded-sm bg-orange-50 px-1.5 py-0.5 font-bold text-orange-700">買取強化中</span>}
                </span>
                <span className="mt-1 text-sm leading-snug font-bold wrap-anywhere">{name}</span>
                {code && <span className="mt-1 text-xs text-zinc-500 wrap-anywhere">{code}</span>}
              </button>
              <div className="my-2.5 text-lg font-black tracking-tight text-[#c74b00] tabular-nums sm:text-xl">{yen(p.price)}</div>
              {addButton(p)}
            </article>
          })}
        </div>
  }
  return <div className="min-h-screen bg-white text-zinc-900">
    {!picker && <Header />}
    <main className="mx-auto max-w-6xl px-4 pt-5 pb-12 sm:px-5 sm:pt-8">
      <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{picker?'商品を追加する':'買取価格を探す'}<span className="text-orange-500">.</span></h1>
      <p className="mt-2 text-sm leading-relaxed">{picker?'商品を選ぶと編集中の明細に反映されます。ここでは送信されません。':'商品を選び、数量を確認して公式LINEからお申し込みください。'}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <div className="relative min-w-48 flex-1">
          <Search size={18} className="absolute top-1/2 left-3 -translate-y-1/2 text-zinc-500" />
          <input aria-label="商品名・型番で検索" placeholder="商品名・型番などで検索" value={search}
            onChange={e => {setSearch(e.target.value); setLimit(pageSize)}}
            className="h-11 w-full rounded-lg border border-zinc-300 bg-white px-10 text-base outline-orange-500" />
          {search && <button aria-label="検索をクリア" className="absolute top-1/2 right-1 -translate-y-1/2 p-2" onClick={() => setSearch('')}><X size={19} /></button>}
        </div>
        <label className="relative w-full sm:w-56">
          <select aria-label="タイトル" className="h-11 w-full appearance-none truncate rounded-lg border border-zinc-300 bg-white pr-7 pl-3 text-sm"
            value={cat} onChange={e => { setCat(e.target.value); setLimit(pageSize) }}>
            <option value="all">すべてのタイトル</option>
            {tabs.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            {cat !== 'all' && !tabs.some(c=>c.id === cat) && <option value={cat}>受付終了</option>}
          </select><ChevronDown className="pointer-events-none absolute top-3 right-2" size={15} />
        </label>
        {!picker && <BulkEstimate products={products} selected={selected} disabled={!restored||loading||failed||!products.length}
          add={next=>{setSelected(next);setOpen(true)}} />}
      </div>
      <nav aria-label="商品区分" className="mt-3 flex flex-wrap gap-x-4 border-b border-zinc-200 sm:gap-x-7">
        {sections.map(id => <button key={id} aria-pressed={id === section} onClick={()=>selectSection(id)}
          className="border-b-2 border-transparent py-3 text-[13px] font-semibold text-zinc-500 hover:text-zinc-900 aria-pressed:border-orange-500 aria-pressed:text-zinc-900 sm:text-sm">
          {id === 'pickup' ? 'ピックアップ' : id === 'all' ? '全商品' : id}
        </button>)}
      </nav>
      {!overview && <div className="my-4 flex items-center justify-between gap-2 text-[13px]">
        <span aria-live="polite">{loading || failed ? '' : (search.trim() ? '検索結果　' : '') + results.length.toLocaleString('ja-JP') + '件'}</span>
        <label className="relative">
          <ArrowDownUp size={15} className="pointer-events-none absolute top-3 left-2"/>
          <select aria-label="並び替え" className="h-10 appearance-none rounded-lg border border-zinc-200 bg-white pr-3 pl-7"
            value={order} onChange={e => {setOrder(e.target.value); setLimit(pageSize)}}>
            <option value="default">買取強化順</option><option value="high">価格が高い順</option><option value="low">価格が安い順</option><option value="name">商品名順</option>
          </select>
        </label>
      </div>}
      {loading ? <p className="py-12 text-center" role="status">買取価格を確認しています…</p>
        : failed ? <div className="py-12 text-center" role="alert">価格を取得できませんでした。<button className="ml-2 underline" onClick={retry}>再読み込み</button></div>
        : !results.length ? <div className="p-8 text-center">
          <p>{products.length ? '条件に合う商品がありません。' : '現在、受付中の商品はありません。'}</p>
          {products.length > 0 && <button className="mt-3 underline" onClick={() => {setSearch('');setCat('all');selectSection('all')}}>絞り込みを解除</button>}
        </div> : overview ? picks.map(group => <section key={group.title} className="mt-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-black sm:text-xl">{group.title}
              <span className="text-xs font-semibold text-orange-700">{group.featured ? '本日の買取強化' : '買取価格上位'}</span>
            </h2>
            <button onClick={()=>selectSection(group.title)} className="py-1 text-xs font-semibold text-zinc-600 hover:underline">すべて見る（{group.count}） ›</button>
          </div>
          {renderGrid(group.rows)}
        </section>) : <>
        {renderGrid(results.slice(0,limit))}
        {limit < results.length && <button className="mx-auto mt-6 block rounded-xl border bg-white px-10 py-3 font-bold" onClick={() => setLimit(n=>n+pageSize)}>さらに表示（残り{results.length-limit}件）</button>}
      </>}
      <p className="mt-7 text-xs leading-relaxed text-zinc-600">表示価格は買取予定額です。実際の買取金額は検品後に確定します。発送先の案内が届くまで、発送はお待ちください。</p>
    </main>
    <Dialog open={!!preview} onOpenChange={v=>{if (!v) setPreview(null)}}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        {preview && <>
          <DialogTitle className="pr-5 leading-relaxed wrap-anywhere">{preview.name}</DialogTitle>
          <DialogDescription>{[preview.category.name,preview.subcategory?.name,splitProductCode(preview).code].filter(Boolean).join(' / ')}</DialogDescription>
          {showPromoArt && promoArt(preview) && <p className="text-sm font-semibold">未開封品が対象です。外袋と同封内容をご確認ください。</p>}
          {isCelebrationBundle(preview) ? <CelebrationDetail/> : <div className="mx-auto aspect-square w-full max-w-[min(38dvh,340px)] overflow-hidden bg-white"><Photo product={preview} detail/></div>}
          <p className="text-xl font-black">買取価格　{yen(preview.price)}</p>
          {preview.max_quantity === 1 && <p className="text-sm">この商品はお一人様1枚までです。</p>}
          {addButton(preview)}
        </>}
      </DialogContent>
    </Dialog>
    {picker ? <div className="sticky bottom-0 z-10 border-t bg-white p-3">
      <button type="button" className="mx-auto block w-full max-w-md rounded-xl bg-emerald-700 p-4 font-bold text-white" onClick={picker.close}>
        明細に戻る（{picker.quantities.size}種類・計{Array.from(picker.quantities.values()).reduce((sum,n)=>sum+n,0)}点）
      </button>
    </div> : <>
    <LineEstimate selected={selected} products={products} update={update} open={open} setOpen={setOpen} unavailable={loading || failed} />
    <div className={count ? 'pb-44 sm:pb-24' : 'pb-6 sm:pb-0'}><Footer /></div></>}
  </div>
}
