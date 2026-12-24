'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

// iPad・タッチ対応の手書き署名キャンバス。署名の有無と画像(dataURL)を親に渡す。
export function SignaturePad({ onChange, disabled, compact = false }: { compact?: boolean; onChange: (dataUrl: string | null) => void; disabled?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const dirty = useRef(false)
  // 直前の点を覚えておき、中点を使って曲線でつなぐ（指で描いたときのカクカクしたガタつきを防ぐ）
  const last = useRef<{ x: number; y: number } | null>(null)
  const [hasInk, setHasInk] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const rect = canvas.getBoundingClientRect()
    canvas.width = rect.width * ratio
    canvas.height = rect.height * ratio
    const ctx = canvas.getContext('2d')!
    ctx.scale(ratio, ratio)
    // 指は細い線だと書きづらい（かすれて見える）ので、太め・滑らかな線にする
    ctx.lineWidth = 3.5
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#1a1a1a'
  }, [])

  function pos(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect()
    // 回転やツールバーの開閉後も、描画済みの画像を保ったまま座標を合わせる。
    const canvas = canvasRef.current!
    const scale = canvas.getContext('2d')!.getTransform().a
    return {
      x: (e.clientX - rect.left - canvas.clientLeft) * canvas.width / (canvas.clientWidth * scale),
      y: (e.clientY - rect.top - canvas.clientTop) * canvas.height / (canvas.clientHeight * scale),
    }
  }

  function start(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return
    e.preventDefault()
    canvasRef.current?.setPointerCapture(e.pointerId)
    drawing.current = true
    const ctx = canvasRef.current!.getContext('2d')!
    const { x, y } = pos(e)
    last.current = { x, y }
    ctx.beginPath()
    ctx.moveTo(x, y)
    // 1点だけ（タップしただけ）でも点が残るように、ごく短い線を描いておく
    ctx.lineTo(x + 0.1, y + 0.1)
    ctx.stroke()
    dirty.current = true
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || disabled) return
    e.preventDefault()
    const ctx = canvasRef.current!.getContext('2d')!
    const { x, y } = pos(e)
    const prev = last.current ?? { x, y }
    // 直前の点と今の点の中点まで、前の点を制御点にした曲線で結ぶ（指の動きが粗くても滑らかな線になる）
    const mid = { x: (prev.x + x) / 2, y: (prev.y + y) / 2 }
    ctx.quadraticCurveTo(prev.x, prev.y, mid.x, mid.y)
    ctx.stroke()
    last.current = { x, y }
    dirty.current = true
  }

  function end() {
    if (!drawing.current) return
    drawing.current = false
    last.current = null
    if (dirty.current) {
      setHasInk(true)
      onChange(canvasRef.current!.toDataURL('image/png'))
    }
  }

  function clear() {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
    dirty.current = false
    last.current = null
    setHasInk(false)
    onChange(null)
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        // 指で名前を書くには縦の余白が要るので、以前より高くしてある（h-40 → h-56）
        className={(compact ? 'h-[clamp(8rem,calc(100dvh-23rem),16rem)]' : 'h-56') + ' block w-full touch-none rounded-md border-2 border-dashed border-gray-400 bg-white'}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={end}
      />
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{hasInk ? '署名を受け付けました' : '枠内に指またはペンでご署名ください'}</p>
        <Button type="button" variant="outline" size="sm" onClick={clear} disabled={disabled || !hasInk}>書き直す</Button>
      </div>
    </div>
  )
}
