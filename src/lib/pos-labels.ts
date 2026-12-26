/**
 * 在庫ラベルの用紙サイズと文字の大きさ（docs/pos/design.md 6.2 節）。純粋な計算。
 * プリンタの機種が決まる前でも刷れるよう、サイズは端末ごとに選べる。
 */

export interface LabelSize {
  /** mm */
  width: number
  height: number
}

export const LABEL_SIZE_PRESETS: { key: string; label: string; size: LabelSize }[] = [
  // 店舗（山口）の QL-820NWBc に入っているのは DK-1215（幅 29mm のロールで 1 枚の長さ 42mm）。横長に使うので 42 × 29
  { key: '42x29', label: '42 × 29 mm（ブラザー DK-1215）', size: { width: 42, height: 29 } },
  { key: '62x29', label: '62 × 29 mm（ブラザー DK-1209 など）', size: { width: 62, height: 29 } },
  { key: '50x30', label: '50 × 30 mm', size: { width: 50, height: 30 } },
  { key: '40x30', label: '40 × 30 mm', size: { width: 40, height: 30 } },
  { key: '60x40', label: '60 × 40 mm', size: { width: 60, height: 40 } },
]

/** 「幅x高さ」（mm）を読む。20〜110 mm の整数だけ受け付ける */
export function parseLabelSize(raw: string | null | undefined): LabelSize | null {
  const m = /^(\d{1,3})x(\d{1,3})$/.exec((raw ?? '').normalize('NFKC').trim())
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  if (width < 20 || width > 110 || height < 15 || height > 110) return null
  return { width, height }
}

/** バーコード 1 モジュールの幅（mm）。在庫の番号は 101 モジュール + 左右の余白 20 */
export function barcodeModuleWidth(size: LabelSize, padding: number, modules = 121): number {
  return (size.width - padding * 2) / modules
}

/**
 * ラベルの左右の端で、プリンタが印字できない帯（mm）。
 * ブラザー QL の型抜きラベル（DK-1215・DK-1209 など）は送り方向の前後 3mm が印字されない。
 * 2026-12-20 の店舗での試し印刷で、左右 3mm の文字（「税込」の 1 文字目、売価の最後の桁、状態）が欠けた。
 */
export const LABEL_EDGE_UNPRINTABLE = 3

/**
 * ラベルの大きさに合わせた文字の大きさ（mm）。小さいラベルでは商品名の後ろの補足（型番・PSA 番号）を省く。
 * paddingX は文字を置く左右の余白で、印字できない帯より内側にする。
 * barcodeInset はバーコードの絵の左右の余白。絵の両端 10 モジュールは白い余白なので、印字できない帯に重ねて棒の幅を保つ。
 * 幅が狭くて棒が帯にかかるときは、バーコードも文字と同じ余白まで下げる。
 */
export function labelFontSizes(size: LabelSize): { padding: number; paddingX: number; barcodeInset: number; name: number; nameLines: number; detail: number; price: number; priceLong: number; showDetail: boolean } {
  const small = size.height < 25
  const tall = size.height >= 35
  const padding = size.width < 45 ? 1.5 : 2
  const paddingX = LABEL_EDGE_UNPRINTABLE + 0.5
  const firstBar = padding + 10 * barcodeModuleWidth(size, padding)
  return {
    padding,
    paddingX,
    barcodeInset: firstBar >= paddingX ? padding : paddingX,
    // 2026-12-26 に商品名を 1 割ほど大きくした（2.8 → 3.1 など）
    name: tall ? 3.8 : small ? 2.7 : 3.1,
    nameLines: small ? 1 : 2,
    detail: tall ? 2.4 : 2,
    // 2026-12-26 に売価を 1 割強大きくした（4.4 → 5.0 など）。100 万円以上は横に収まらないので元の大きさ（priceLong）で出す
    price: tall ? 6.2 : small ? 4 : 5,
    priceLong: tall ? 5.5 : small ? 3.6 : 4.4,
    showDetail: !small,
  }
}

/** 商品名の行の高さ（文字の大きさに対する倍率）。文字を大きくしても行数を保てるよう、少し詰めている */
export const NAME_LINE_HEIGHT = 1.1

/**
 * バーコードの高さの、ラベルの高さに対する割合。42 × 29 mm で 3.6mm。
 * 2026-12-26 に、縦いっぱいに伸ばしていたとき（約 11mm）の約 1/3 にした。幅は読み取りのため変えない。
 * 文字の大きさを変えてもバーコードの高さが変わらないよう、ラベルの高さだけから決める。
 */
export const BARCODE_HEIGHT_RATIO = 1 / 8
/** バーコードの高さの下限（mm）。これより低いとスキャナの線を当てにくい */
export const BARCODE_MIN_HEIGHT = 3
/** バーコードの下にあける幅（mm）。ここで折り返して貼るので、折り目が棒や文字にかからないようにする（2026-12-26） */
export const BARCODE_FOLD_GAP = 3

/**
 * バーコードの高さ（mm）と、商品名に使える行数。
 * バーコードを低くして空いた縦の分は、まず折り返し用のすき間（foldGap）に、残りを商品名の行数に回す。
 * 高さが足りないラベルでは、商品名の行数を保つためにすき間を狭める。
 */
export function labelBarcodeLayout(size: LabelSize, withPrice: boolean): { barcodeHeight: number; foldGap: number; nameLines: number } {
  const f = labelFontSizes(size)
  const lineHeight = f.name * NAME_LINE_HEIGHT
  // 商品名の上の余白 0.4、番号の行（上の余白 0.3 + 文字）、売価の行（上の余白 0.6 + 文字）
  const fixed = f.padding * 2 + 0.4 + (0.3 + f.detail * 1.2) + (withPrice ? 0.6 + f.price : 0)
  const room = Math.max(0, size.height - fixed - lineHeight * f.nameLines)
  const barcodeHeight = Math.round(Math.min(room, Math.max(BARCODE_MIN_HEIGHT, size.height * BARCODE_HEIGHT_RATIO)) * 10) / 10
  const foldGap = Math.round(Math.min(BARCODE_FOLD_GAP, Math.max(0, size.height - fixed - barcodeHeight - lineHeight * f.nameLines)) * 10) / 10
  // 行を増やすのは 0.3mm の余裕があるときだけ（ぎりぎりだと、最後の行が売価の行に押されて半分欠ける）
  const nameLines = Math.max(f.nameLines, Math.floor((size.height - fixed - barcodeHeight - foldGap - 0.3) / lineHeight))
  return { barcodeHeight, foldGap, nameLines }
}

/** 商品名の行。型番と PSA 番号をかっこで後ろに付ける（「メガルカリオex (M1L 088/063 SAR)」）。名前に型番が入っていれば重ねない */
export function labelNameText(item: { name: string; model_number: string | null; psa_cert_number: string | null }, withDetail = true): string {
  const name = item.name.trim()
  if (!withDetail) return name
  const model = item.model_number?.trim()
  const extra = [model && !name.includes(model) ? model : null, item.psa_cert_number ? `PSA ${item.psa_cert_number.trim()}` : null].filter(Boolean)
  return extra.length > 0 ? `${name} (${extra.join(' ')})` : name
}

/** 売価の文字の大きさ（mm）。「¥1,234,560」のように 9 文字以上（100 万円以上）は、横幅に収めるため元の大きさにする */
export function labelPriceSize(font: { price: number; priceLong: number }, priceText: string): number {
  return priceText.length > 8 ? font.priceLong : font.price
}

/** 商品名の右どなりに出す状態（「状態B」）。ランクが無い在庫（PSA 品・まとめ品など）は出さない */
export function labelConditionText(conditionRank: string | null | undefined): string | null {
  const rank = conditionRank?.trim()
  return rank ? `状態${rank}` : null
}
