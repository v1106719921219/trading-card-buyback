type DisplayDocument = Document & {
  webkitFullscreenElement?: Element
  webkitFullscreenEnabled?: boolean
}

export function displayMode(doc: DisplayDocument = document) {
  if ((navigator as Navigator & { standalone?: boolean }).standalone ||
      window.matchMedia('(display-mode: standalone)').matches) return 'standalone'
  if (doc.fullscreenElement || doc.webkitFullscreenElement ||
      window.matchMedia('(display-mode: fullscreen)').matches) return 'fullscreen'
  return 'browser'
}

// Request synchronously from the tap, before any asynchronous work.
export async function enterFullscreen(doc: DisplayDocument = document) {
  const root = doc.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void }
  const webkit = doc.webkitFullscreenEnabled !== false && root.webkitRequestFullscreen
  if (root.requestFullscreen && doc.fullscreenEnabled !== false) {
    try {
      await root.requestFullscreen({ navigationUI: 'hide' })
      return
    } catch (error) {
      // Try the alternate API only if it is distinct and enabled.
      if (!webkit || webkit === root.requestFullscreen) throw error
    }
  }
  if (!webkit) throw Error('Fullscreen unavailable')
  await webkit.call(root)
}

// Never navigate to a scanned URL. Only accept a pairing invitation for this store.
export function displayInvite(raw: string, origin: string) {
  const prefix = origin + '/display#'
  if (!raw.startsWith(prefix)) return null
  const fragment = raw.slice(prefix.length)
  return /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{342}$/.test(fragment) ? fragment : null
}

// A swipe should stay within the nearest scrollable pane, including when
// the list is at its boundary. Short panes can sit inside a phone layout.
export function allowDisplayPan(target: Element, deltaY: number) {
  let pane = target.closest<HTMLElement>('[data-display-scroll]')
  while (pane) {
    const end = pane.scrollHeight - pane.clientHeight
    if (end > 0 && /^(auto|scroll)$/.test(getComputedStyle(pane).overflowY)) {
      return deltaY > 0 ? pane.scrollTop > 0 : deltaY < 0 && pane.scrollTop < end
    }
    pane = pane.parentElement?.closest<HTMLElement>('[data-display-scroll]') ?? null
  }
  return false
}

export function containDisplayScroll(root: HTMLElement) {
  const html = document.documentElement
  const previous = [html.style.overflow, html.style.overscrollBehavior, document.body.style.overscrollBehavior]
  html.style.overflow = 'hidden'
  html.style.overscrollBehavior = document.body.style.overscrollBehavior = 'none'
  let y = 0
  function begin(e: TouchEvent) {
    if (e.touches.length === 1) y = e.touches[0].clientY
  }
  function move(e: TouchEvent) {
    if (e.touches.length !== 1 || !(e.target instanceof Element)) return
    const delta = e.touches[0].clientY - y
    y = e.touches[0].clientY
    if (e.cancelable && delta && !allowDisplayPan(e.target, delta)) e.preventDefault()
  }
  root.addEventListener('touchstart', begin, { passive: true })
  root.addEventListener('touchmove', move, { passive: false })
  return () => {
    root.removeEventListener('touchstart', begin)
    root.removeEventListener('touchmove', move)
    html.style.overflow = previous[0]
    html.style.overscrollBehavior = previous[1]
    document.body.style.overscrollBehavior = previous[2]
  }
}
