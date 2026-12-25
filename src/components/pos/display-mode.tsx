'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Maximize2, ScanLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { displayInvite, displayMode, enterFullscreen } from '@/lib/pos-display-mode'

function observeMode(update: () => void) {
  const media = window.matchMedia('(display-mode: fullscreen)')
  media.addEventListener('change', update)
  document.addEventListener('fullscreenchange', update)
  document.addEventListener('webkitfullscreenchange', update)
  return () => {
    media.removeEventListener('change', update)
    document.removeEventListener('fullscreenchange', update)
    document.removeEventListener('webkitfullscreenchange', update)
  }
}

export function useDisplayMode() {
  return useSyncExternalStore(observeMode, displayMode, () => 'loading' as const)
}

export function FullscreenButton({ welcome = false }: { welcome?: boolean }) {
  const [guide, setGuide] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function expand() {
    window.clearTimeout(timer.current)
    // Some versions of WebKit return void even when the request is ignored.
    timer.current = window.setTimeout(() => {
      if (displayMode() === 'browser') setGuide(true)
    }, 1500)
    void enterFullscreen().catch(() => setGuide(true))
  }
  return <>
    {welcome ? <button type="button" className="absolute inset-0 size-full cursor-pointer touch-manipulation appearance-none bg-transparent" onClick={expand}>
      <span className="absolute right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] flex items-center gap-2 rounded-full border border-black/15 bg-white/80 px-5 py-3 text-base font-semibold">
        <Maximize2 className="size-5" aria-hidden/>タップして全画面表示
      </span>
    </button> : <Button variant="outline" className="h-11 rounded-full bg-white/75 px-4" onClick={expand}>
      <Maximize2 aria-hidden/>全画面表示
    </Button>}
    <Dialog open={guide} onOpenChange={setGuide}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>アドレスバーとタブを非表示にするには</DialogTitle>
          <DialogDescription>全画面に切り替えられませんでした。iPadでは、次の手順で「お客様用画面」をアプリとして開けます。</DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-3 pl-5 leading-relaxed">
          <li>Safariでこのページの「共有」をタップし、「ホーム画面に追加」を選びます。見当たらない場合は「表示を増やす」をタップします。</li>
          <li>「Webアプリとして開く」があればオンにして「追加」を押します。</li>
          <li>ホーム画面の「お客様用画面」を開きます。接続待ちの場合は、画面内のボタンでレジの新しい接続用QRを読み取ってください。</li>
        </ol>
        <Button onClick={() => setGuide(false)}>閉じる</Button>
      </DialogContent>
    </Dialog>
  </>
}

// A Home Screen app may have its own storage. Keep pairing in this app instead
// of sending the invite back to the default browser through the iPad Camera.
export function DisplayPairCamera() {
  const [open, setOpen] = useState(false)
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button className="h-12 px-6 text-base" onClick={() => setOpen(true)}>
      <ScanLine aria-hidden/>接続用QRを読み取る
    </Button>
    {open && <DialogContent>
      <DialogHeader>
        <DialogTitle>レジに接続</DialogTitle>
        <DialogDescription>スタッフ用POSの「設定」に表示した接続用QRを枠内に入れてください。映像はこの端末内だけで処理します。</DialogDescription>
      </DialogHeader>
      <CameraPreview/>
      <Button variant="outline" onClick={() => setOpen(false)}>キャンセル</Button>
    </DialogContent>}
  </Dialog>
}

function CameraPreview() {
  const video = useRef<HTMLVideoElement>(null)
  const [message, setMessage] = useState('カメラを起動しています…')
  useEffect(() => {
    const player = video.current!
    let closed = false
    let stream: MediaStream | undefined
    let timer: number | undefined
    function stop() {
      closed = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach(track => track.stop())
      player.srcObject = null
    }
    function hide() {
      if (document.hidden) {
        stop()
        setMessage('カメラを停止しました。一度閉じて再度お試しください。')
      }
    }
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false,
        })
        if (closed) { stop(); return }
        player.srcObject = stream
        await player.play()
        const { default: jsQR } = await import('jsqr')
        if (closed) return
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw Error('canvas')
        setMessage('')
        function scan() {
          if (closed) return
          try {
            if (player.readyState >= 2 && player.videoWidth && player.videoHeight) {
              const scale = Math.min(1, 1100 / Math.max(player.videoWidth, player.videoHeight))
              const w = canvas.width = Math.round(player.videoWidth * scale)
              const h = canvas.height = Math.round(player.videoHeight * scale)
              ctx!.drawImage(player, 0, 0, w, h)
              const qr = jsQR(ctx!.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })
              if (qr) {
                const fragment = displayInvite(qr.data, location.origin)
                if (fragment) {
                  stop()
                  history.replaceState(history.state, '', '/display#' + fragment)
                  location.reload()
                  return
                }
                setMessage('この店舗の接続用QRを読み取ってください。')
              }
            }
            timer = window.setTimeout(scan, 300)
          } catch {
            stop()
            setMessage('QRを読み取れませんでした。一度閉じて再度お試しください。')
          }
        }
        scan()
      } catch {
        if (!closed) setMessage('カメラを起動できません。iPadでカメラの使用を許可し、一度閉じて再度お試しください。')
        stop()
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', stop)
    void start()
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [])
  return <>
    <video ref={video} autoPlay muted playsInline className="max-h-[45dvh] w-full rounded-xl bg-black object-contain"/>
    {message && <p role="status" className="text-sm">{message}</p>}
  </>
}
