// 既に発行済みの店舗控えを含む。3桁の受付番号は日ごとに重複するため使わない。
export function scannedTicket(value: string): string | null {
  // 英語配列のリーダーを日本語配列で受けると「:」が「+」になる場合がある。
  const text = value.normalize('NFKC').trim().toLowerCase().replace(/^https[+*]/, 'https:')
  if (text === 'y00000000000' || text === 'https://yamaguchi-cardshop.kaitorisquare.com/pos/buy') return 'test'
  const barcode = /^y(20\d{6})(\d{3})$/.exec(text)
  if (barcode) return 'ST-' + barcode[1] + '-' + barcode[2]
  const match = /^https:\/\/yamaguchi-cardshop\.kaitorisquare\.com\/pos\/buy\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(text)
  return match?.[1] ?? null
}
