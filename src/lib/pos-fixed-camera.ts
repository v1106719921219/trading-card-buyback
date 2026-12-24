// The same centered portrait area is shown in the finder and copied to the JPEG.
export const gridWidth = 36
export const gridHeight = 50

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
  private stillSince = 0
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
    let changed = 0, drift = 0, sum = 0, squares = 0
    const quarters = [0,0,0,0]
    for (let i = 0; i < frame.length; i++) {
      const v = frame[i]
      if (Math.abs(v - this.mat[i]) > 32) {
        changed++
        quarters[(i >= frame.length / 2 ? 2 : 0) + (i % gridWidth >= gridWidth / 2 ? 1 : 0)]++
      }
      if (this.anchor) drift += Math.abs(v - this.anchor[i])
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
    if (!this.anchor || drift / n > 6) {
      this.anchor = frame.slice()
      this.stillSince = now
    }
    if (now - this.stillSince < 700) return 'steady'
    this.lock()
    return 'capture'
  }
}
