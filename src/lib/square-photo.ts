// A display transform only. Never rewrite product photos or trim the scan of a PSA label.
export function photoFit(pixels: Uint8ClampedArray, size: number) {
  let left=size, top=size, right=-1, bottom=-1
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const index=4*(y*size+x)
    if (pixels[index+3] <= 6 || Math.min(pixels[index],pixels[index+1],pixels[index+2]) >= 248) continue
    left=Math.min(left,x)
    right=Math.max(right,x)
    top=Math.min(top,y)
    bottom=Math.max(bottom,y)
  }
  if (right < left || bottom < top) return ''
  const extent = Math.max(right-left+1,bottom-top+1)
  if (extent < size * .21) return ''
  const scale = Math.min(2.2, size/(extent+4))
  if (scale <= 1.02) return ''
  const x = (size-left-right-1)*50*scale/size
  const y = (size-top-bottom-1)*50*scale/size
  return 'translate(' + x + '%, ' + y + '%) scale(' + scale + ')'
}

export function alignPhoto(photo: HTMLImageElement) {
  photo.style.transform = ''
  if (!photo.naturalWidth || !photo.naturalHeight) return
  const size = 192
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', {willReadFrequently:true})
  if (!ctx) return
  const factor = size / Math.max(photo.naturalWidth,photo.naturalHeight)
  const w=photo.naturalWidth*factor, h=photo.naturalHeight*factor
  try {
    ctx.drawImage(photo,(size-w)/2,(size-h)/2,w,h)
    photo.style.transform = photoFit(ctx.getImageData(0,0,size,size).data,size)
  } catch { /* Cross-origin photos without pixel access use the same centered contain box. */ }
}
