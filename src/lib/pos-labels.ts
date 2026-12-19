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

/** ラベルの大きさに合わせた文字の大きさ（mm）。小さいラベルでは商品名の後ろの補足（型番・PSA 番号）を省く */
export function labelFontSizes(size: LabelSize): { padding: number; name: number; nameLines: number; detail: number; price: number; showDetail: boolean } {
  const small = size.height < 25
  const tall = size.height >= 35
  return {
    padding: size.width < 45 ? 1.5 : 2,
    name: tall ? 3.4 : small ? 2.4 : 2.8,
    nameLines: small ? 1 : 2,
    detail: tall ? 2.4 : 2,
    price: tall ? 5.5 : small ? 3.6 : 4.4,
    showDetail: !small,
  }
}

/** 商品名の行。型番と PSA 番号をかっこで後ろに付ける（「メガルカリオex (M1L 088/063 SAR)」）。名前に型番が入っていれば重ねない */
export function labelNameText(item: { name: string; model_number: string | null; psa_cert_number: string | null }, withDetail = true): string {
  const name = item.name.trim()
  if (!withDetail) return name
  const model = item.model_number?.trim()
  const extra = [model && !name.includes(model) ? model : null, item.psa_cert_number ? `PSA ${item.psa_cert_number.trim()}` : null].filter(Boolean)
  return extra.length > 0 ? `${name} (${extra.join(' ')})` : name
}

/** バーコードの番号の右に出す状態（「状態B」）。ランクが無い在庫（PSA 品・まとめ品など）は出さない */
export function labelConditionText(conditionRank: string | null | undefined): string | null {
  const rank = conditionRank?.trim()
  return rank ? `状態${rank}` : null
}
