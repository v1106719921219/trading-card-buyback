// 正方形の物撮り画像に含まれる白・透明の余白だけを印刷時に除く。
// 札 63×88mm のうち、上下の余白と型番欄を除いた写真枠は幅98%、高さ93%。
const photoAspect = (88 * 0.93) / (63 * 0.98)

export function cardTransform(pixels: Uint8ClampedArray, side: number) {
  if (side < 32 || pixels.length !== side * side * 4) return ''
  let left = side, top = side, right = -1, bottom = -1
  const columns = new Uint16Array(side)
  const threshold = side * 0.04
  for (let y = 0; y < side; y++) {
    let count = 0
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4
      if (pixels[i + 3] < 40 || Math.min(pixels[i], pixels[i+1], pixels[i+2]) >= 243) continue
      count++
      columns[x]++
    }
    if (count >= threshold) {
      top = Math.min(top, y)
      bottom = y
    }
  }
  for (let x = 0; x < side; x++) {
    if (columns[x] >= threshold) {
      left = Math.min(left, x)
      right = x
    }
  }
  const width = right - left + 1, height = bottom - top + 1
  // 横長・複数枚・背景付きなどカードの輪郭が明確でないときは元の全体を表示する。
  if (height < side * 0.55 || width / height < 0.64 || width / height > 0.79) return ''
  const scale = Math.min(side / (width + 2), side * photoAspect / (height + 2))
  const dx = (side - left - right - 1) * 50 * scale / side
  const dy = (side - top - bottom - 1) * 50 * scale / (side * photoAspect)
  return 'translate(' + dx + '%, ' + dy + '%) scale(' + scale + ')'
}

export function printImageTransform(img: HTMLImageElement) {
  if (!img.naturalWidth || img.naturalWidth !== img.naturalHeight) return ''
  const side = 192
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = side
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.drawImage(img, 0, 0, side, side)
    return cardTransform(ctx.getImageData(0, 0, side, side).data, side)
  } catch {
    return ''
  }
}
