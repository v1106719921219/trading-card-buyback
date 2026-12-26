'use client'

import { useEffect, useRef, useState } from 'react'
import { Camera, Check, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cameraCrop, CardDetector, gridHeight, gridWidth, sampleInterval, type CapturePhase } from '@/lib/pos-fixed-camera'
import { batchSize } from '@/lib/pos-card-scan'

const prompts: Record<CapturePhase, string> = {
  setup: '枠内に黒いマットだけを映してください',
  empty: 'カードを縦向きに1枚置いてください',
  align: 'カードを枠いっぱいに合わせてください',
  steady: '手ぶれを確認中。枠に合っていれば「今すぐ撮影」',
  capture: '撮影しました。カードを外してください',
  remove: '撮影済み。いったん黒いマットだけを映してください',
}

type Props = {
  count: number
  onCapture: (jpeg: string, auto: boolean) => void
  onFinish: () => void
} & (
  | { live: true; paused: boolean; processing: boolean; children: React.ReactNode }
  | { live?: false; last?: string; onUndo: () => void }
)

export function FixedCamera(props: Props) {
  const { count, onCapture, onFinish, live } = props
  const [auto, setAuto] = useState(false)
  const processing = live && props.processing
  const paused = live && (props.paused || (processing && !auto))
  const video = useRef<HTMLVideoElement>(null)
  const controls = useRef<{ calibrate: () => void; shoot: () => void } | null>(null)
  const [device, setDevice] = useState('')
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [zoom, setZoom] = useState(1)
  const [phase, setPhase] = useState<CapturePhase>('setup')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const full = !live && count >= batchSize
  const options = useRef({ zoom, onCapture, paused })
  useEffect(() => { options.current = { zoom, onCapture, paused } }, [zoom, onCapture, paused])

  useEffect(() => {
    if (full) return
    const player = video.current!
    let stream: MediaStream | undefined
    let timer: number | undefined
    let closed = false
    function stop() {
      closed = true
      window.clearInterval(timer)
      controls.current = null
      stream?.getTracks().forEach(track => track.stop())
      player.srcObject = null
    }
    function fail(message: string) {
      if (closed) return
      stop()
      setReady(false)
      setError(message)
    }
    function hide() {
      if (document.hidden) fail('撮影を停止しました。再開するときはマットを確認してください。')
    }
    function leave() { fail('カメラが停止しました。') }
    async function setup() {
      try {
        if (document.hidden || !navigator.mediaDevices?.getUserMedia) return fail('カメラを利用できません。SafariでPOSを開いてください。')
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false, video: {
            ...(device ? { deviceId: { exact: device } } : { facingMode: { ideal: 'environment' } }),
            width: { ideal: 2560 }, height: { ideal: 1920 },
          },
        })
        if (closed) { stream.getTracks().forEach(t => t.stop()); return }
        player.srcObject = stream
        const track = stream.getVideoTracks()[0]
        track.addEventListener('ended', leave)
        await player.play()
        if (closed) return
        void navigator.mediaDevices.enumerateDevices?.().then(list => {
          if (!closed) setCameras(list.filter(x => x.kind === 'videoinput'))
        }).catch(() => {})
        const sample = document.createElement('canvas')
        sample.width = gridWidth
        sample.height = gridHeight
        const ctx = sample.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw Error('canvas')
        const detector = new CardDetector()
        let enabled = false
        let lastWidth = 0, lastHeight = 0
        const available = () => !closed && !document.hidden && player.readyState >= 2 && player.videoWidth > 0 && player.videoHeight > 0
        const frame = () => {
          const {x,y,w,h} = cameraCrop(player.videoWidth, player.videoHeight, options.current.zoom)
          ctx.drawImage(player, x, y, w, h, 0, 0, gridWidth, gridHeight)
          const pixels = ctx.getImageData(0, 0, gridWidth, gridHeight).data
          const gray = new Uint8Array(gridWidth * gridHeight)
          for (let i = 0; i < gray.length; i++) gray[i] = (pixels[i*4] + 2*pixels[i*4+1] + pixels[i*4+2]) >> 2
          return gray
        }
        let locked = false
        function shoot() {
          if (!available() || locked || options.current.paused) return
          const {x,y,w,h} = cameraCrop(player.videoWidth, player.videoHeight, options.current.zoom)
          const canvas = document.createElement('canvas')
          canvas.height = Math.min(1500, h)
          canvas.width = Math.round(canvas.height * w / h)
          const capture = canvas.getContext('2d')
          if (!capture) return fail('撮影できませんでした。カメラを開き直してください。')
          capture.drawImage(player, x, y, w, h, 0, 0, canvas.width, canvas.height)
          let jpeg = canvas.toDataURL('image/jpeg', 0.93).split(',')[1]
          if (jpeg?.length > 1800000) jpeg = canvas.toDataURL('image/jpeg', 0.8).split(',')[1]
          if (!jpeg || jpeg.length > 1800000) return fail('画像を作成できませんでした。撮り直してください。')
          detector.lock()
          locked = enabled
          setPhase(enabled ? 'capture' : 'setup')
          options.current.onCapture(jpeg, enabled)
        }
        controls.current = {
          calibrate() {
            if (!available()) return
            enabled = !enabled
            locked = false
            if (enabled) detector.calibrate(frame())
            setAuto(enabled)
            setPhase(enabled ? 'empty' : 'setup')
          },
          shoot,
        }
        timer = window.setInterval(() => {
          if (!available()) return
          if (lastWidth && (lastWidth !== player.videoWidth || lastHeight !== player.videoHeight)) {
            enabled = locked = false
            setAuto(false)
            setPhase('setup')
          }
          lastWidth = player.videoWidth
          lastHeight = player.videoHeight
          if (!enabled) return
          try {
            const next = detector.sample(frame(), performance.now(), options.current.paused)
            if (next === 'capture') shoot()
            else {
              locked = next === 'remove'
              setPhase(next)
            }
          } catch { fail('映像が途切れました。カメラを開き直してください。') }
        }, sampleInterval)
        setReady(true)
        setAuto(false)
        setPhase('setup')
        setError('')
      } catch {
        fail('カメラを開けません。カメラの使用を許可し、他のアプリで使用中の場合は閉じてください。')
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', leave)
    void setup()
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', leave)
      stop()
    }
  }, [device, attempt, full])

  function restart(id: string) {
    setDevice(id)
    setReady(false)
    setAuto(false)
    setError('')
    setAttempt(n => n + 1)
  }
  return <section className="grid min-h-0 gap-4 overflow-y-auto sm:grid-cols-[minmax(0,1fr)_minmax(17rem,1fr)]">
    <div className="flex items-center justify-center rounded-xl bg-stone-950 p-2">
      <div className="relative aspect-[63/88] w-full max-w-[39dvh] overflow-hidden rounded-lg border-2 border-white/80">
        <video ref={video} autoPlay playsInline muted className="absolute inset-0 size-full object-cover" style={{transform:'scale(' + zoom + ')'}} />
        {full && <p className="absolute inset-0 grid place-items-center bg-stone-900 text-white">20枚撮影済み</p>}
        <div className="pointer-events-none absolute inset-[4%] rounded-lg border border-dashed border-white/70"/>
      </div>
    </div>
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-lg tabular-nums">{live ? '明細に追加　' + count + '枚' : '撮影済み　' + count + ' / ' + batchSize + ' 枚'}</strong>
        {auto && !full && ready && <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm text-emerald-900">{paused ? '撮影待機中' : '自動撮影中'}</span>}
      </div>
      <p className="text-sm font-medium" role="status">{full ? '上限に達しました。画像を確認してください。' : error || (!ready ? 'カメラを起動しています…' : paused && phase !== 'capture' && phase !== 'remove' ? '処理中は次のカードを撮影しません' : phase === 'empty' && (processing || count > 0) ? '次のカードを置けます' : prompts[phase])}</p>
      {live && props.children}
      {paused && auto && ready && <Button className="min-h-11" variant="outline" onClick={() => controls.current?.calibrate()}>自動撮影を停止</Button>}
      {!full && !paused && <>
        {!auto && cameras.length > 1 && <select className="min-h-10 w-full rounded-lg border px-2" aria-label="カメラを選択" value={device} onChange={e => restart(e.target.value)}>
          <option value="">自動選択（背面優先）</option>
          {cameras.filter(c => c.deviceId).map((c,i) => <option key={c.deviceId} value={c.deviceId}>{c.label || 'カメラ ' + (i+1)}</option>)}
        </select>}
        {error ? <Button variant="outline" onClick={() => restart(device)}>カメラを開き直す</Button> : <>
          {!auto && <label className="flex items-center gap-3 text-sm">撮影倍率
            <input className="min-w-0 flex-1" type="range" min="1" max="3" step="0.1" value={zoom} onChange={e => setZoom(Number(e.target.value))} />{zoom.toFixed(1)}倍
          </label>}
          {live && !auto && <p className="text-xs leading-relaxed text-muted-foreground">枠内の静止画をAnthropicに送信します（1枚ごとに有料、同時に最大2枚）。カード表面だけを映し、手や身分証は入れないでください。</p>}
          <Button className="min-h-12" variant={auto ? 'default' : 'outline'} disabled={!ready || (auto && (phase === 'remove' || phase === 'capture' || phase === 'empty'))} onClick={() => controls.current?.shoot()}>
            <Camera />{auto ? '今すぐ撮影' : live ? 'この1枚だけ撮影して認識' : '手動で1枚撮る'}
          </Button>
          <Button className="min-h-11" disabled={!ready} variant={auto ? 'outline' : 'default'} onClick={() => controls.current?.calibrate()}>
            {auto ? '自動撮影を停止' : live ? 'マットを記憶して自動スキャン開始' : 'マットを記憶して自動撮影'}
          </Button>
        </>}
      </>}
      {!live && props.last && <div className="flex items-center justify-between gap-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={'data:image/jpeg;base64,'+props.last} className="h-20 w-14 object-contain" alt="直前の画像"/>
        <Button size="sm" variant="ghost" onClick={props.onUndo}><Undo2 />最後の1枚を除外</Button>
      </div>}
      {!paused && !processing && <Button className="mt-auto min-h-12" variant={count ? 'default' : 'outline'} onClick={onFinish}>
        <Check />{live ? 'スキャンを終了して明細へ' : count ? '撮影を終えて画像を確認' : 'カメラを閉じて画像を選択'}
      </Button>}
    </div>
  </section>
}
