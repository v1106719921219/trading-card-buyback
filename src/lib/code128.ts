/**
 * Code 128 のバーコードを作る（在庫ラベル用。docs/pos/design.md 6.2 節）。外部ライブラリなしの純粋な計算。
 * 文字はコード B、4 桁以上つづく偶数個の数字はコード C（2 桁を 1 つにまとめる）で短くする。
 * 在庫の番号（S + 8 桁）は「S」をコード B、数字 8 桁をコード C にして 101 モジュールになる。
 */

// 各シンボルの「黒・白・黒・白・黒・白」の幅（モジュール数）。106 は終了シンボル（7 本）
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]

const START_B = 104
const START_C = 105
const CODE_B = 100
const CODE_C = 99
const STOP = 106

/** 位置 i から数字が何文字つづくか */
function digitRun(text: string, i: number): number {
  let n = 0
  while (i + n < text.length && text[i + n] >= '0' && text[i + n] <= '9') n++
  return n
}

/**
 * 文字列を Code 128 のシンボル値の並びにする（開始・チェック・終了つき）。
 * 使えるのは ASCII の 0x20〜0x7E。それ以外が入っていれば null。
 */
export function code128Values(text: string): number[] | null {
  if (!text || text.length > 80) return null
  for (const ch of text) {
    const c = ch.charCodeAt(0)
    if (ch.length !== 1 || c < 32 || c > 126) return null
  }
  const values: number[] = []
  let set: 'B' | 'C' | null = null
  const switchToB = () => {
    if (set === 'B') return
    values.push(set === null ? START_B : CODE_B)
    set = 'B'
  }
  let i = 0
  while (i < text.length) {
    const run = digitRun(text, i)
    if (set === 'C') {
      if (run >= 2) {
        values.push(Number(text.slice(i, i + 2)))
        i += 2
        continue
      }
    } else if (run >= 4) {
      // 数字が奇数個なら、先頭の 1 桁をコード B で出して残りを偶数にそろえる
      if (run % 2 === 1) {
        switchToB()
        values.push(text.charCodeAt(i) - 32)
        i++
      }
      values.push(set === null ? START_C : CODE_C)
      set = 'C'
      continue
    }
    switchToB()
    values.push(text.charCodeAt(i) - 32)
    i++
  }
  let sum = values[0]
  for (let k = 1; k < values.length; k++) sum += values[k] * k
  values.push(sum % 103)
  values.push(STOP)
  return values
}

/** シンボル値の並びを、黒 = '1'・白 = '0' のモジュール列にする */
export function code128Modules(text: string): string | null {
  const values = code128Values(text)
  if (!values) return null
  let out = ''
  for (const v of values) {
    const widths = PATTERNS[v]
    for (let k = 0; k < widths.length; k++) out += (k % 2 === 0 ? '1' : '0').repeat(Number(widths[k]))
  }
  return out
}

export interface BarcodeBar {
  /** 左端からの位置（モジュール数。左右の余白 10 を含む） */
  x: number
  width: number
}

/** 余白（左右 10 モジュール）を含む全体の幅 */
export const QUIET_ZONE = 10

/** SVG に描くための黒い棒の一覧と、余白を含む全体の幅 */
export function code128Bars(text: string): { bars: BarcodeBar[]; width: number } | null {
  const modules = code128Modules(text)
  if (!modules) return null
  const bars: BarcodeBar[] = []
  let i = 0
  while (i < modules.length) {
    if (modules[i] === '1') {
      let w = 1
      while (i + w < modules.length && modules[i + w] === '1') w++
      bars.push({ x: QUIET_ZONE + i, width: w })
      i += w
    } else {
      i++
    }
  }
  return { bars, width: modules.length + QUIET_ZONE * 2 }
}
