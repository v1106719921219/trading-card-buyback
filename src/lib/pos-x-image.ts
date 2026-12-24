import { postPages, productLabel, type PostInfo, type PostProduct } from './pos-x-post'

function picture(src: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null)
  const path = /^https:\/\/(?:cdn\.snkrdunk\.com\/upload_bg_removed\/|www\.30th\.pokemon-card\.com\/images\/m6a\/cards\/)/i.test(src)
    ? '/api/catalog-image?url=' + encodeURIComponent(src) : src
  return new Promise(resolve => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.referrerPolicy = 'no-referrer'
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      img.onload = img.onerror = null
      resolve(ok && img.naturalWidth > 0 ? img : null)
    }
    const timer = setTimeout(() => finish(false), 8000)
    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    img.src = path
  })
}

const ink = '#202426', accent = '#f97526', paper = '#f4f2ec'

async function poster(info: PostInfo, items: PostProduct[], page: number, total: number, logo: HTMLImageElement | null,
  progress: (amount: number) => void, list: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = 1440
  canvas.height = 1800
  const c = canvas.getContext('2d')
  if (!c) throw Error('canvas')
  c.imageSmoothingQuality = 'high'
  const family = getComputedStyle(document.body).getPropertyValue('--font-noto-sans-jp') || '"Hiragino Sans", sans-serif'
  const font = (size: number, weight = 900) => weight + ' ' + size + 'px ' + family + ', sans-serif'
  function fill(x: number, y: number, w: number, h: number, color: string, r = 0) {
    c!.fillStyle = color
    if (r) {
      c!.beginPath()
      c!.roundRect(x, y, w, h, r)
      c!.fill()
    } else c!.fillRect(x, y, w, h)
  }
  function label(text: string, x: number, y: number, size: number, width: number, color = ink,
    align: CanvasTextAlign = 'left', weight = 900) {
    c!.font = font(size, weight)
    c!.textBaseline = 'middle'
    c!.textAlign = align
    c!.fillStyle = color
    c!.fillText(text, x, y, width)
  }
  fill(0, 0, 1440, 1800, paper)
  fill(0, 0, 1440, 150, '#fff')
  if (logo) c.drawImage(logo, 48, 18, 497, 114)
  else label('トレカLOBBY', 48, 72, 70, 500)
  label(info.date.replaceAll('-', '.'), 1150, 72, 50, 425, ink, 'right')
  fill(1192, 34, 200, 82, ink, 41)
  label(page + ' / ' + total, 1292, 71, 40, 160, '#fff', 'center')
  fill(0, 150, 1440, 216, ink)
  fill(0, 150, 17, 216, accent)
  label(info.game, 54, 201, 42, 800, '#ff9a58', 'left', 700)
  label(info.type, 48, 286, 94, 845, '#fff')
  fill(926, 198, 466, 120, accent, 15)
  label(info.heading, 1159, 254, 66, 414, ink, 'center')
  const n = items.length
  const cols = n === 1 ? 1 : n <= 4 ? 2 : n <= 12 ? 3 : 4
  const rows = Math.ceil(n / cols)
  const gap = 16, width = (1360 - (cols - 1) * gap) / cols, height = (1300 - (rows - 1) * gap) / rows
  const dense = rows === 5
  let missing = 0
  function tile(item: PostProduct, i: number, img: HTMLImageElement | null) {
    const row = Math.floor(i / cols)
    const rowCount = Math.min(n - row * cols, cols)
    const x = 40 + ((cols - rowCount) / 2 + i % cols) * (width + gap)
    const y = 397 + row * (height + gap)
    const cx = x + width / 2
    fill(x, y, width, height, '#fff', 20)
    const name = productLabel(item)
    const maxLines = dense ? 2 : rows >= 4 ? 3 : 4
    const textWidth = width - 28
    let size = Math.min(80, Math.floor(width / 11))
    let lines: string[] = []
    for (; size >= 20; size -= 2) {
      c!.font = font(size, 700)
      lines = ['']
      for (const token of name.match(/[a-zA-Z\d/_-]+|./gu) ?? []) {
        const tokens = c!.measureText(token).width > textWidth ? [...token] : [token]
        for (const ch of tokens) {
          if (c!.measureText(lines[lines.length - 1] + ch).width > textWidth && lines.length < maxLines) lines.push('')
          lines[lines.length - 1] += ch
        }
      }
      if (c!.measureText(lines[lines.length - 1]).width <= textWidth || size <= 21) break
    }
    const priceSize = Math.min(168, Math.floor(width * 0.155))
    const priceY = y + height - priceSize * 0.72
    const nameBottom = priceY - priceSize * 0.68
    const nameH = lines.length * size * 1.18
    const top = img ? nameBottom - nameH : y + (nameBottom - y - nameH) / 2
    if (img) {
      const boxH = top - y - 22
      const scale = Math.min((width - 40) / img.naturalWidth, boxH / img.naturalHeight)
      const w = img.naturalWidth * scale, h = img.naturalHeight * scale
      c!.drawImage(img, cx - w / 2, y + 13 + (boxH - h) / 2, w, h)
    } else {
      missing++
      fill(cx - width * 0.08, y + 15, width * 0.16, 6, accent, 3)
    }
    lines.forEach((line, j) => label(line.trim(), cx, top + (j + 0.46) * size * 1.18, size, textWidth, ink, 'center', 700))
    const value = item.price.toLocaleString('ja-JP')
    c!.font = font(priceSize)
    const unit = Math.round(priceSize * 0.57)
    const amountWidth = Math.min(textWidth - unit - 6, c!.measureText(value).width)
    const left = cx - (amountWidth + unit + 6) / 2
    label(value, left, priceY, priceSize, amountWidth, '#d94310')
    label('円', left + amountWidth + 6, priceY + priceSize * 0.14, unit, unit, '#d94310')
  }
  for (let i = 0; !list && i < n; i += 4) {
    const batch = items.slice(i, i + 4)
    const images = await Promise.all(batch.map(p => picture(p.image_url)))
    batch.forEach((item, j) => tile(item, i + j, images[j]))
    progress(batch.length)
  }
  if (list || missing === n) {
    if (list) progress(n)
    fill(0, 366, 1440, 1350, paper)
    const rowHeight = Math.min(278, 1300 / n)
    const start = 397 + (1300 - rowHeight * n) / 2
    const size = Math.min(62, Math.floor(rowHeight * 0.45))
    items.forEach((item, i) => {
      const y = start + rowHeight * i
      const center = y + rowHeight * 0.48
      const value = item.price.toLocaleString('ja-JP')
      fill(40, y, 1360, rowHeight - 4, i % 2 ? '#fffaf4' : '#fff', 8)
      fill(40, y, 10, rowHeight - 4, accent)
      label(String(i + 1).padStart(2, '0'), 116, center, Math.min(size, 40), 87, '#78736e', 'center', 700)
      label(productLabel(item), 185, center, size, 765, ink, 'left', 700)
      label(value, 1288, center, Math.floor(size * 1.34), 315, '#d94310', 'right')
      label('円', 1302, center + size * 0.13, Math.round(size * 0.8), 66, '#d94310')
    })
  }
  label('※商品の状態や在庫状況により、買取価格は変動します。', 720, 1745, 38, 1340, ink, 'center', 700)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95))
  canvas.width = canvas.height = 0
  if (!blob) throw Error('JPEG')
  return { blob, missing }
}

export async function buildImages(info: PostInfo, items: PostProduct[], compact: boolean, progress: (done: number) => void, list = false) {
  const pages = postPages(items, compact)
  const logo = await picture('/store/lobby-post-logo.svg')
  const family = getComputedStyle(document.body).getPropertyValue('--font-noto-sans-jp')
  if (family && document.fonts) {
    const text = info.game + info.type + info.heading + '円0123456789,./' + items.map(productLabel).join('')
    await Promise.all([700, 900].map(weight => document.fonts.load(weight + ' 36px ' + family, text).catch(() => [])))
  }
  const files: File[] = []
  let done = 0, missing = 0
  for (const [index, page] of pages.entries()) {
    const result = await poster(info, page, index + 1, pages.length, logo, count => progress(done += count), list)
    missing += result.missing
    const name = ['LOBBY', info.game, info.type, info.date, index + 1].join('_').replace(/[\\/:*?"<>|]/g, '-') + '.jpg'
    files.push(new File([result.blob], name, { type: 'image/jpeg' }))
  }
  return { files, missing }
}
