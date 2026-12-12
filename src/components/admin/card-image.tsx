'use client'
import { useEffect, useRef, useState } from 'react'
import { promoImageFrame } from '@/lib/promo-image-framing'
import { cardImageBounds } from '@/lib/card-image-bounds'

/** Fit the card itself, rather than the source image's surrounding blank space. */
export function CardImage({ src, alt, frame, onError, loading, fitProduct = false }: { fitProduct?: boolean; src: string; alt: string; onError?: () => void; loading?: 'lazy' | 'eager'; frame?: { left: number; top: number; width: number; height: number } }) {
  const container = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [bounds, setBounds] = useState<{ src: string; left: number; top: number; width: number; height: number; naturalWidth: number; naturalHeight: number } | null>(null)
  useEffect(() => {
    const node = container.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const b = bounds?.src === src ? bounds : null
  const scale = b && size.width && size.height ? Math.min(size.width / b.width, size.height / b.height) : 0
  return <div ref={container} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={src} alt={alt} crossOrigin="anonymous" loading={loading} decoding="async" onError={onError} onLoad={event => {
      const img = event.currentTarget
      try {
        if (frame) {
          setBounds({ src, left: frame.left * img.naturalWidth, top: frame.top * img.naturalHeight, width: frame.width * img.naturalWidth, height: frame.height * img.naturalHeight, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight })
          return
        }
        const canvas = document.createElement('canvas')
        const sampleScale = fitProduct ? Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight)) : 1
        canvas.width = Math.max(1, Math.round(img.naturalWidth * sampleScale))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * sampleScale))
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const found = cardImageBounds(canvas.width, canvas.height, ctx.getImageData(0, 0, canvas.width, canvas.height).data, fitProduct)
        setBounds({ ...found, src, naturalWidth: canvas.width, naturalHeight: canvas.height })
      } catch { /* Unsupported CORS sources retain their original contain layout. */ }
    }} style={b && scale ? {
      position: 'absolute', maxWidth: 'none', width: b.naturalWidth * scale, height: b.naturalHeight * scale,
      clipPath: frame ? `inset(${frame.top * 100}% ${(1 - frame.left - frame.width) * 100}% ${(1 - frame.top - frame.height) * 100}% ${frame.left * 100}%)` : undefined,
      left: (size.width - b.width * scale) / 2 - b.left * scale,
      top: (size.height - b.height * scale) / 2 - b.top * scale,
    } : { width: '100%', height: '100%', objectFit: 'contain', visibility: frame ? 'hidden' : undefined }} />
  </div>
}

export function PromoProductImage({ product, alt = product.name, loading }: {
  product: { id: string; name: string; image_url: string | null }
  alt?: string
  loading?: 'lazy' | 'eager'
}) {
  if (!product.image_url) return null
  return <CardImage key={product.image_url} src={product.image_url} alt={alt} loading={loading} frame={promoImageFrame(product)} fitProduct />
}
