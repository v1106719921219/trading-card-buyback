'use client'

import { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

const WIDTH = 1440
const HEIGHT = 2510
export const PORTRAIT_PAGE_LIMIT = 24

export function splitPriceSheets<T>(items: T[], limit = PORTRAIT_PAGE_LIMIT): T[][] {
  const count = Math.ceil(items.length / limit)
  return Array.from({ length: count }, (_, i) =>
    items.slice(Math.ceil(i * items.length / count), Math.ceil((i + 1) * items.length / count)))
}

type Product = { id: string; name: string; image_url: string | null; price: number }
type Props<T extends Product> = {
  pages: { products: T[]; label?: string }[]
  title: string
  brand: string
  onDownloadingChange?: (busy: boolean) => void
  zoomed?: boolean
  footer?: string
  detail?: (product: T) => string | undefined
  renderImage?: (product: T) => React.ReactNode
}

export function PortraitPriceSheets<T extends Product>({ pages, title, brand, footer, detail, renderImage, zoomed, onDownloadingChange }: Props<T>) {
  const canvases = useRef(new Map<number, HTMLDivElement>())
  const [downloading, setDownloading] = useState(false)
  const date = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' }).format(new Date())
  async function download() {
    if (downloading || !pages.length) return
    setDownloading(true)
    onDownloadingChange?.(true)
    try {
      const nodes = pages.map((_, index) => {
        const node = canvases.current.get(index)
        if (!node) throw Error('プレビューを取得できません')
        return node
      })
      await document.fonts.ready
      const { getFontEmbedCSS, toPng } = await import('html-to-image')
      const options = { includeQueryParams: true, pixelRatio: 1, fontEmbedCSS: await getFontEmbedCSS(nodes[0]) }
      const zip = nodes.length > 1 ? new (await import('jszip')).default() : null
      const filename = title + '_' + date.replaceAll('/', '')
      const pageName = (i: number) => [filename, pages[i].label?.replaceAll('/', '-'), nodes.length > 1 ? i + 1 : ''].filter(Boolean).join('_')
      const link = document.createElement('a')
      for (const [index, node] of nodes.entries()) {
        await Promise.all(Array.from(node.querySelectorAll('img'), img => img.decode()))
        const png = await toPng(node, options)
        if (zip) zip.file(pageName(index) + '.png', png.split(',')[1], { base64: true })
        else link.href = png
      }
      if (zip) link.href = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }))
      link.download = zip ? filename + '.zip' : pageName(0) + '.png'
      link.click()
      if (zip) window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
    } catch {
      toast.error('画像を保存できませんでした。商品画像の読み込みをご確認ください。')
    } finally {
      setDownloading(false)
      onDownloadingChange?.(false)
    }
  }

  const maxCount = Math.max(1, ...pages.map(p => p.products.length))
  const { canvasHeight } = sheetLayout(maxCount)
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">プレビュー（{WIDTH}×{canvasHeight}）{pages.length > 1 && ` — 全${pages.length}枚`}</p>
      <Button disabled={downloading || !pages.length} onClick={download} size="sm"><Download />{downloading ? '生成中…' : pages.length > 1 ? `全${pages.length}枚をZIPで保存` : 'PNGを保存'}</Button>
    </div>
    {pages.map((page, index) => <section key={index} className="space-y-2">
      <p className="text-xs text-muted-foreground">{index + 1} / {pages.length}枚目　{page.label}（{page.products.length}商品）</p>
      <PortraitPricePage products={page.products} label={page.label} title={title} brand={brand}
        footer={footer} detail={detail} renderImage={renderImage} layoutCount={maxCount}
        pageNumber={index + 1} pageCount={pages.length} zoomed={zoomed}
        canvasRef={node => { if (node) canvases.current.set(index, node); else canvases.current.delete(index) }} />
    </section>)}
  </div>
}

function sheetLayout(count: number) {
  const columns = count <= 4 ? 2 : count <= 12 ? 3 : 4
  const rows = Math.max(2, Math.ceil(count / columns))
  return { columns, rows, canvasHeight: HEIGHT + Math.max(0, rows - 6) * 377 }
}

type PageProps<T extends Product> = Omit<Props<T>, 'pages' | 'onDownloadingChange'> & {
  products: T[]
  label?: string
  layoutCount: number
  pageNumber: number
  pageCount: number
  canvasRef: (node: HTMLDivElement | null) => void
}

export function PortraitPricePage<T extends Product>({ products, title, brand, footer, detail, renderImage,
  layoutCount, label, pageNumber, pageCount, canvasRef, zoomed }: PageProps<T>) {
  const viewport = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.35)
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / WIDTH)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const { columns, rows, canvasHeight } = sheetLayout(layoutCount)
  const previewScale = zoomed ? 1 : scale
  const date = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo' }).format(new Date())
  return (
    <div ref={viewport} className="overflow-auto rounded-lg border" style={{ maxHeight: zoomed ? '75vh' : undefined }}>
      <div className="relative overflow-hidden" style={{ width: WIDTH * previewScale, height: canvasHeight * previewScale }}>
        <div style={{ position: 'absolute', inset: '0 auto auto 0', transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
          <div ref={canvasRef}
            style={{ width: WIDTH, height: canvasHeight, display: 'flex', flexDirection: 'column', background: '#fff9ef', color: '#191e2a', fontFamily: '"Noto Sans JP", sans-serif' }}>
            <header style={{ height: 160, flexShrink: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 64px', background: '#191e2a', borderBottom: '8px solid #ffb14e', color: 'white' }}>
              <div><div style={{ fontSize: 30, color: '#ffb14e' }}>{brand}{label && '　／　' + label}</div>
                <div style={{ fontSize: 60, lineHeight: 1.18, fontWeight: 900 }}>{title}</div></div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="買取スクエア" style={{ width: 112, height: 112, objectFit: 'contain', background: 'white', borderRadius: 16 }} />
            </header>
            <div style={{ flex: 1, minHeight: 0, padding: '20px 58px', display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`, gap: 12 }}>
              {products.map(p => <div key={p.id} style={{ background: 'white', border: '2px solid #e9d7bd', borderRadius: 16, padding: '12px 12px 9px', display: 'flex', flexDirection: 'column', textAlign: 'center', minHeight: 0 }}>
                <div style={{ minHeight: 0, flex: 1, padding: 5 }}>
                  {renderImage ? renderImage(p) : p.image_url &&
                    // eslint-disable-next-line @next/next/no-img-element
                    <img crossOrigin="anonymous" src={p.image_url} alt={p.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
                </div>
                <div style={{ fontSize: p.name.length > 30 ? 21 : 26, lineHeight: 1.18, overflowWrap: 'anywhere', fontWeight: 800, marginTop: 5 }}>{p.name}</div>
                <div style={{ fontSize: 36, color: '#aa4108', fontWeight: 900, lineHeight: 1.18 }}>¥{p.price.toLocaleString('ja-JP')}</div>
                {detail?.(p) && <div style={{ fontSize: 21, lineHeight: 1.22, color: '#5a4c40' }}>{detail(p)}</div>}
              </div>)}
            </div>
            <footer style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center', background: '#191e2a', color: 'white', padding: '15px 58px', fontSize: 23 }}>
              <span>{footer ?? '買取価格・受付状況は公式LINEへ'}</span><span>{date}　{pageNumber}/{pageCount}</span>
            </footer>
          </div>
        </div>
      </div>
    </div>
  )
}
