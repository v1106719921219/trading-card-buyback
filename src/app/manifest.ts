import type { MetadataRoute } from 'next'
import { getTenant } from '@/lib/tenant'
import { isStoreMode, POS_HOME } from '@/lib/store-mode'
import { resolveReceiptHeader } from '@/lib/pos-buyback'

/**
 * PWA マニフェスト。店舗テナントでは /pos を起点に全画面・横向きで開く（iPad のホーム画面に追加する用途）。
 * 通販テナントでも配信されるが、内容は従来のサイト名とトップページになる。
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const tenant = await getTenant()
  const store = isStoreMode(tenant?.mode)
  const siteName = tenant?.display_name ?? '買取スクエア'

  return {
    // 店舗では、設定の「店名（レシートの見出し）」をアプリ名にも使う（空欄ならテナントの表示名）
    name: store ? `${tenant ? resolveReceiptHeader(tenant).store_name : '店舗'} POS` : siteName,
    short_name: store ? 'POS' : (tenant?.name ?? '買取スクエア'),
    start_url: store ? POS_HOME : '/',
    scope: '/',
    display: 'standalone',
    orientation: store ? 'landscape' : 'any',
    background_color: '#ffffff',
    theme_color: tenant?.primary_color ?? '#2563eb',
    // 店舗では店舗用のロゴ（public/store/）を出す。通販のアイコンと見分けがつくようにするため
    icons: store
      ? [
          { src: '/store/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/store/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/store/apple-icon.png', sizes: '180x180', type: 'image/png' },
        ]
      : [
          { src: '/icon.png', sizes: '192x192', type: 'image/png' },
          { src: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
        ],
  }
}
