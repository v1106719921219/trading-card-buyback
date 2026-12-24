import { tenantHosts } from '@/lib/tenant-slug'

// 既に発行済みの店舗控えを含む。3桁の受付番号は日ごとに重複するため使わない。
export function scannedTicket(value: string): string | null {
  // 英語配列のリーダーを日本語配列で受けると「:」が「+」になる場合がある。
  const text = value.normalize('NFKC').trim().toLowerCase().replace(/^https[+*]/, 'https:')
  // 受付票の QR は、従来の URL と店舗専用のドメインのどちらで発行されたものも読む
  const prefix = tenantHosts('yamaguchi-cardshop').map(host => 'https://' + host + '/pos/buy').find(p => text === p || text.startsWith(p + '/'))
  if (text === 'y00000000000' || text === prefix) return 'test'
  const barcode = /^y(20\d{6})(\d{3})$/.exec(text)
  if (barcode) return 'ST-' + barcode[1] + '-' + barcode[2]
  if (!prefix) return null
  const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(text.slice(prefix.length + 1))
  return match?.[1] ?? null
}
