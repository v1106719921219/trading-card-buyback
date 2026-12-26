// 札 63×88mm のうち、上下の余白と型番欄を除いた写真枠は幅98%、高さ93%。
const photoAspect = (88 * 0.93) / (63 * 0.98)

function hasInk(pixels: Uint8ClampedArray, i: number) {
  return pixels[i + 3] >= 40 && Math.min(pixels[i], pixels[i+1], pixels[i+2]) < 243
}

export function cardTransform(pixels: Uint8ClampedArray, w: number, h: number) {
  if (Math.min(w, h) < 32 || pixels.length !== w * h * 4) return ''
  // 箔押しエラー品などで、カードの上に独立した横長の拡大見本がある場合。
  // 幅広い帯・白い間隔・縦長のカード本体が揃った場合だけ下段を採用する。
  let start = 0
  if (w > h) {
    let first = -1, last = -1, widest = 0
    for (let y = 0; y < h * 0.4; y++) {
      let count = 0
      for (let x = 0; x < w; x++) {
        if (hasInk(pixels, (y * w + x) * 4)) count++
      }
      if (count < w * 0.04) continue
      if (last !== -1 && y - last >= 3) {
        const bandHeight = last - first + 1
        if (bandHeight >= h * 0.08 && bandHeight <= h * 0.25 &&
            widest > w * 0.55 && widest > 3 * bandHeight && count < widest * 0.7) start = y
        break
      }
      if (first === -1) first = y
      last = y
      widest = Math.max(widest, count)
    }
  }
  let left = w, top = h, right = -1, bottom = -1
  const columns = new Uint16Array(w)
  for (let y = start; y < h; y++) {
    let count = 0
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (!hasInk(pixels, i)) continue
      count++
      columns[x]++
    }
    if (count >= w * 0.04) {
      top = Math.min(top, y)
      bottom = y
    }
  }
  for (let x = 0; x < w; x++) {
    if (columns[x] >= h * 0.04) {
      left = Math.min(left, x)
      right = x
    }
  }
  const width = right - left + 1, height = bottom - top + 1
  // 横向き・複数枚・背景付きなどカードの輪郭が明確でないときは元の全体を表示する。
  if (height < h * 0.55 || width / height < 0.64 || width / height > 0.79) return ''
  // 写真枠の幅を1としたときの1画素の長さ。object-fit: contain の倍率を差し引く。
  const original = Math.min(1 / w, photoAspect / h)
  const fitted = Math.min(1 / (width + 2), photoAspect / (height + 2))
  if (fitted <= original) return ''
  const dx = (w - left - right - 1) * 50 * fitted
  const dy = (h - top - bottom - 1) * 50 * fitted / photoAspect
  return 'translate(' + dx + '%, ' + dy + '%) scale(' + fitted / original + ')'
}

export function printImageTransform(img: HTMLImageElement) {
  if (!img.naturalWidth || !img.naturalHeight) return ''
  // 横長の台紙でも縦横比を保って輪郭を測る。印刷には原画像をそのまま使う。
  const ratio = Math.min(1, 192 / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.round(img.naturalWidth * ratio)
  const h = Math.round(img.naturalHeight * ratio)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.drawImage(img, 0, 0, w, h)
    return cardTransform(ctx.getImageData(0, 0, w, h).data, w, h)
  } catch {
    return ''
  }
}
