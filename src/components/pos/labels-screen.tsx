'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { code128Bars } from '@/lib/code128'
import { formatYen } from '@/lib/pos-buyback'
import { LABEL_SIZE_PRESETS, NAME_LINE_HEIGHT, labelBarcodeLayout, labelConditionText, labelFontSizes, labelNameText, labelPriceSize, parseLabelSize, type LabelSize } from '@/lib/pos-labels'

export interface LabelItem {
  id: string
  name: string
  model_number: string | null
  condition_rank: string | null
  psa_cert_number: string | null
  barcode: string
  sale_price: number | null
  quantity: number
}

const STORAGE_KEY = 'pos-label-size'

/**
 * 在庫ラベルの印刷（docs/pos/design.md 6.2 節）。
 * ブラウザの印刷で出す。用紙サイズは端末ごとに覚える（プリンタの機種が決まったら合わせる）。
 */
export function LabelsScreen({ items, loadError, selected, q, max, fromPending = false, trial = false }: { items: LabelItem[]; loadError: string | null; selected: boolean; q: string; max: number; fromPending?: boolean; /** 試し印刷（/label-test）。見本を出すだけで、在庫への戻り先は出さない */ trial?: boolean }) {
  const [size, setSize] = useState<LabelSize>(LABEL_SIZE_PRESETS[0].size)
  const [perUnit, setPerUnit] = useState(fromPending)
  const [showPrice, setShowPrice] = useState(true)

  // 前回の用紙サイズを端末から読む
  useEffect(() => {
    const saved = parseLabelSize(window.localStorage.getItem(STORAGE_KEY))
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 端末に保存した設定の読み込み（初回だけ）
    if (saved) setSize(saved)
  }, [])
  function changeSize(next: LabelSize) {
    setSize(next)
    window.localStorage.setItem(STORAGE_KEY, `${next.width}x${next.height}`)
  }

  // 数量分を刷るときは同じラベルを枚数ぶん並べる
  const labels = useMemo(() => items.flatMap((item) => Array.from({ length: perUnit ? Math.min(Math.max(item.quantity, 1), 100) : 1 }, (_, i) => ({ item, key: `${item.id}:${i}` }))), [items, perUnit])
  const presetKey = LABEL_SIZE_PRESETS.find((p) => p.size.width === size.width && p.size.height === size.height)?.key ?? 'custom'

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 print:m-0 print:max-w-none print:gap-0 print:p-0">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        {trial ? null : (
          <Link href={fromPending ? '/pos/stock?tab=pending' : '/pos/stock?tab=store'} className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
            <ArrowLeft className="h-4 w-4" />
            {fromPending ? '振分待ち' : '在庫'}
          </Link>
        )}
        <h1 className="text-lg font-bold">{trial ? 'ラベルの試し印刷' : 'ラベル印刷'}</h1>
        <span className="text-sm text-muted-foreground">
          {trial ? `見本のラベル ${labels.length} 枚（実際の在庫ではありません）` : `${selected ? '選んだ在庫' : q ? `店頭在庫「${q}」` : '店頭在庫（新しい順）'} ${items.length} 件 / ラベル ${labels.length} 枚`}
        </span>
        <Button type="button" onClick={() => window.print()} disabled={labels.length === 0} className="ml-auto h-11">
          <Printer className="h-4 w-4" />
          印刷する
        </Button>
      </div>

      {fromPending && <p className="rounded-xl bg-muted px-4 py-3 text-sm print:hidden">
        店頭販売に登録済みです。枚数と売価を確認して「印刷する」を押してください。再印刷は「店頭在庫」からできます。
      </p>}
      <section className="flex flex-wrap items-end gap-3 rounded-2xl border bg-card p-4 print:hidden">
        <label className="text-xs text-muted-foreground">
          用紙サイズ
          <select
            value={presetKey}
            onChange={(e) => {
              const preset = LABEL_SIZE_PRESETS.find((p) => p.key === e.target.value)
              if (preset) changeSize(preset.size)
            }}
            className="mt-1 block h-10 rounded-md border bg-background px-2 text-sm text-foreground"
          >
            {LABEL_SIZE_PRESETS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
            {presetKey === 'custom' ? <option value="custom">その他</option> : null}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          幅（mm）
          <Input value={String(size.width)} onChange={(e) => { const s = parseLabelSize(`${e.target.value}x${size.height}`); if (s) changeSize(s) }} inputMode="numeric" className="mt-1 h-10 w-20 text-right text-foreground" />
        </label>
        <label className="text-xs text-muted-foreground">
          高さ（mm）
          <Input value={String(size.height)} onChange={(e) => { const s = parseLabelSize(`${size.width}x${e.target.value}`); if (s) changeSize(s) }} inputMode="numeric" className="mt-1 h-10 w-20 text-right text-foreground" />
        </label>
        <label className="flex h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} className="h-5 w-5" />
          売価を印字する
        </label>
        <label className={trial ? 'hidden' : 'flex h-10 items-center gap-2 text-sm'}>
          <input type="checkbox" checked={perUnit} onChange={(e) => setPerUnit(e.target.checked)} className="h-5 w-5" />
          数量の枚数ぶん印刷する
        </label>
        <p className="w-full text-xs text-muted-foreground">
          印刷画面では、用紙サイズをこのラベルと同じにして、余白「なし」、倍率 100% にしてください。売価を変えたらラベルを刷り直します。
          {items.length >= max ? ` 一度に出せるのは ${max} 件までです。` : ''}
        </p>
      </section>

      {loadError ? <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 print:hidden">{loadError}</p> : null}
      {labels.length === 0 && !loadError ? <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground print:hidden">印刷する在庫がありません。</p> : null}

      <div className="pos-label-sheet flex flex-wrap gap-3 print:block print:gap-0">
        {labels.map(({ item, key }) => (
          <Label key={key} item={item} size={size} showPrice={showPrice} />
        ))}
      </div>

      <style>{`
        @media print {
          @page { size: ${size.width}mm ${size.height}mm; margin: 0; }
          html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
          nav[aria-label="POS メニュー"] { display: none !important; }
          .min-h-screen { min-height: 0 !important; padding: 0 !important; }
          .pos-label { border: 0 !important; border-radius: 0 !important; box-shadow: none !important; break-after: page; page-break-after: always; break-inside: avoid; }
          .pos-label:last-child { break-after: auto; page-break-after: auto; }
        }
      `}</style>
    </div>
  )
}

/**
 * ラベル 1 枚。上から、バーコード → 商品名（型番）と右どなりに状態 → 在庫の番号 → 税込の売価（2026-12-26 に並びを変更）。
 * バーコードの高さは 2026-12-26 に 1/3 へ。バーコードの下は折り返し用にあけ、残りを商品名の行数に回し、売価は下端に置く。
 * バーコードを上端に置くのは、値札として貼ったときにレジで読み取りやすくするため。
 */
function Label({ item, size, showPrice }: { item: LabelItem; size: LabelSize; showPrice: boolean }) {
  const code = code128Bars(item.barcode)
  const font = labelFontSizes(size)
  const condition = labelConditionText(item.condition_rank)
  const withPrice = showPrice && item.sale_price !== null
  const layout = labelBarcodeLayout(size, withPrice)
  return (
    <div
      className="pos-label flex flex-col overflow-hidden rounded border bg-white text-black shadow-sm"
      style={{ width: `${size.width}mm`, height: `${size.height}mm`, padding: `${font.padding}mm ${font.paddingX}mm`, boxSizing: 'border-box', fontFamily: 'system-ui, -apple-system, "Hiragino Sans", sans-serif' }}
    >
      {/* 文字は印字できない左右の帯（3mm）の内側。バーコードは白い余白を帯に重ねて、棒の幅を保つ */}
      <div style={{ flex: `0 0 ${layout.barcodeHeight}mm`, minHeight: 0, display: 'flex', marginInline: `${font.barcodeInset - font.paddingX}mm` }}>
        {code ? (
          // 余白（左右 10 モジュール）つき。棒の幅はそのまま、高さだけ低くしている。にじまないよう輪郭をくっきり出す
          <svg viewBox={`0 0 ${code.width} 10`} preserveAspectRatio="none" shapeRendering="crispEdges" style={{ width: '100%', height: '100%' }} role="img" aria-label={`バーコード ${item.barcode}`}>
            {code.bars.map((b) => (
              <rect key={b.x} x={b.x} y={0} width={b.width} height={10} fill="#000" />
            ))}
          </svg>
        ) : null}
      </div>
      {/* 商品名の右どなりに状態。名前が 2 行以上でも、状態は 1 行目の高さに置く */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '1mm', marginTop: `${0.4 + layout.foldGap}mm` }}>
        <div style={{ flex: '1 1 0', minWidth: 0, fontSize: `${font.name}mm`, lineHeight: NAME_LINE_HEIGHT, fontWeight: 700, maxHeight: `${font.name * NAME_LINE_HEIGHT * layout.nameLines}mm`, overflow: 'hidden', overflowWrap: 'anywhere' }}>{labelNameText(item, font.showDetail)}</div>
        {condition ? <span style={{ flex: '0 0 auto', fontSize: `${font.detail + 0.4}mm`, lineHeight: `${font.name * NAME_LINE_HEIGHT}mm`, fontWeight: 700, whiteSpace: 'nowrap' }}>{condition}</span> : null}
      </div>
      {/* 在庫の番号（バーコードと同じ内容。読み取れないときに手で打つ）は商品名の下 */}
      <div style={{ marginTop: '0.3mm', fontSize: `${font.detail}mm`, lineHeight: 1.2, whiteSpace: 'nowrap', fontFamily: 'ui-monospace, Menlo, monospace', letterSpacing: '0.05em' }}>{item.barcode}</div>
      {withPrice ? (
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '1mm', marginTop: 'auto', paddingTop: '0.6mm', whiteSpace: 'nowrap' }}>
          <span style={{ fontSize: `${font.name}mm`, fontWeight: 700, lineHeight: 1 }}>税込</span>
          <span style={{ fontSize: `${labelPriceSize(font, formatYen(item.sale_price!))}mm`, fontWeight: 800, lineHeight: 1 }}>{formatYen(item.sale_price!)}</span>
        </div>
      ) : null}
    </div>
  )
}
