// 端末側で写真を縮小してから送る（スマホの写真は 1 枚数 MB あり、そのままだと送信が遅い）。
// 登記簿は小さい文字を読むので、長辺 2600px・JPEG 品質 0.88 までに留める。変換できない場合は元のファイルを返す。
export async function shrinkImageForUpload(file: File, maxEdge = 2600, quality = 0.88): Promise<Blob> {
  try {
    const url = URL.createObjectURL(file)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(new Error('load'))
        el.src = url
      })
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) return file
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
      return blob && blob.size < file.size ? blob : file
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return file
  }
}
