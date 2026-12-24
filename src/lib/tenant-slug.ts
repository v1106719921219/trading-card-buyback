/**
 * 店舗専用のドメイン（kaitorisquare.com の下ではないもの）。ホスト名 → テナントの slug。
 * live は「このドメインで実際に開けるようになったか」。false の間は、開かれたら店舗として扱うだけで、
 * こちらから発行する URL（受付票の QR・チェックイン・キオスク登録）は従来の URL のままにする。
 * DNS と Vercel の設定が終わって開けるのを確認してから true にする。
 */
const CUSTOM_DOMAINS = new Map<string, { slug: string; live: boolean }>([
  ['pos.torecalobby.com', { slug: 'yamaguchi-cardshop', live: false }],
])

function rootDomain(): string {
  return (process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'kaitorisquare.com').toLowerCase().split(':')[0]
}

/** テナントの画面を開く URL の先頭（https://ホスト名）。店舗専用のドメインが使えるテナントではそちらを返す */
export function tenantOrigin(slug: string): string {
  for (const [host, entry] of CUSTOM_DOMAINS) if (entry.slug === slug && entry.live) return 'https://' + host
  return 'https://' + slug + '.' + rootDomain()
}

/** テナントの画面として開けるホスト名のすべて（従来の URL と店舗専用のドメイン）。発行済みの QR を読むときに使う */
export function tenantHosts(slug: string): string[] {
  const hosts = [slug + '.' + rootDomain()]
  for (const [host, entry] of CUSTOM_DOMAINS) if (entry.slug === slug) hosts.push(host)
  return hosts
}

/** Resolve from a platform-routed host, never from x-tenant-slug supplied by a client. */
export function resolveTenantSlug(host: string, url?: URL): string {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || ''
  const fallback = siteUrl.includes('chiba.') ? 'chiba' : (process.env.DEFAULT_TENANT_SLUG || 'quadra')
  const hostname = host.toLowerCase().split(':')[0]
  if (process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(hostname)) return url?.searchParams.get('tenant') || fallback
  const custom = CUSTOM_DOMAINS.get(hostname)
  if (custom) return custom.slug
  const root = rootDomain()
  if (hostname === 'www.' + root) return fallback
  if (hostname.endsWith('.' + root)) {
    const slug = hostname.slice(0, -(root.length + 1))
    if (/^[a-z0-9-]+$/.test(slug)) return slug
  }
  return fallback
}
