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
  if (root.requestFullscreen && doc.fullscreenEnabled !== false) {
    await root.requestFullscreen({ navigationUI: 'hide' })
  } else if (root.webkitRequestFullscreen && doc.webkitFullscreenEnabled !== false) {
    await root.webkitRequestFullscreen()
  } else {
    throw Error('Fullscreen unavailable')
  }
}

// Never navigate to a scanned URL. Only accept a pairing invitation for this store.
export function displayInvite(raw: string, origin: string) {
  const prefix = origin + '/display#'
  if (!raw.startsWith(prefix)) return null
  const fragment = raw.slice(prefix.length)
  return /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{342}$/.test(fragment) ? fragment : null
}
