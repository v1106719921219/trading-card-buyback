// The same centered portrait area is shown in the finder and copied to the JPEG.
export const gridWidth = 36
export const gridHeight = 50
export const sampleInterval = 80

// 比較用の縮小画像だけを補正する。位置は最初のフレームから最大1マス。
// 前フレームとだけ比べると、移動中でも少しずつずれて撮影されてしまう。
function stable(frame: Uint8Array, anchor: Uint8Array, exposure: number) {
  const shift = Math.max(-10, Math.min(10, exposure))
  const limit = (gridWidth - 2) * (gridHeight - 2) * 9
  for (const dy of [0, -1, 1]) {
    for (const dx of [0, -1, 1]) {
      const offset = dy * gridWidth + dx
      let drift = 0
      for (let y = 1; y < gridHeight - 1 && drift <= limit; y++) {
        for (let x = 1; x < gridWidth - 1; x++) {
          const i = y * gridWidth + x
          drift += Math.abs(frame[i] - anchor[i + offset] - shift)
        }
      }
      if (drift <= limit) return true
    }
  }
  return false
}

export function cameraCrop(width: number, height: number, zoom: number) {
  const h = Math.floor(Math.min(height, width * 88 / 63) / zoom)
  const w = Math.floor(h * 63 / 88)
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), w, h }
}

export type CapturePhase = 'setup' | 'empty' | 'align' | 'steady' | 'capture' | 'remove'

// Compare against the empty mat, not the last card. Two identical cards must
// register separately, but a moving hand or a stationary card must not repeat.
export class CardDetector {
  private mat?: Uint8Array
  private anchor?: Uint8Array
  private anchorMean = 0
  private stillFrames = 0
  private stillSince = 0
  private lastSample = 0
  private emptyFrames = 0
  private locked = false

  calibrate(frame: Uint8Array) {
    this.mat = frame.slice()
    this.locked = false
    this.emptyFrames = 0
    this.anchor = undefined
  }

  lock() {
    this.locked = true
    this.anchor = undefined
    this.emptyFrames = 0
  }

  sample(frame: Uint8Array, now: number, paused = false): CapturePhase {
    if (!this.mat) return 'setup'
    let changed = 0, sum = 0, squares = 0
    const quarters = [0,0,0,0]
    for (let i = 0; i < frame.length; i++) {
      const v = frame[i]
      if (Math.abs(v - this.mat[i]) > 32) {
        changed++
        quarters[(i >= frame.length / 2 ? 2 : 0) + (i % gridWidth >= gridWidth / 2 ? 1 : 0)]++
      }
      sum += v
      squares += v * v
    }
    const n = frame.length
    const texture = squares / n - (sum / n) ** 2
    const empty = changed < n * 0.09
    if (this.locked) {
      this.emptyFrames = empty ? this.emptyFrames + 1 : 0
      if (this.emptyFrames < 2) return 'remove'
      this.locked = false
    }
    // 処理待ちでもマットに戻ったことは検知し、次のカードの撮影だけ保留する。
    if (paused || empty || changed < n * 0.33 || quarters.some(v => v < n * 0.04) || texture < 225) {
      this.anchor = undefined
      return empty ? 'empty' : 'align'
    }
    const gap = now - this.lastSample
    this.lastSample = now
    if (!this.anchor || gap > sampleInterval * 3 || !stable(frame, this.anchor, sum / n - this.anchorMean)) {
      this.anchor = frame.slice()
      this.anchorMean = sum / n
      this.stillSince = now
      this.stillFrames = 0
    }
    if (++this.stillFrames < 4 || now - this.stillSince < 210) return 'steady'
    this.lock()
    return 'capture'
  }
}
