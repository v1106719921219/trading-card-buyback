import { readCard } from '@/actions/pos-card-scan'
import { z } from 'zod'

// 認識だけを並行処理する。明細の変更は従来のサーバーアクションに限定する。
export async function POST(request: Request) {
  const headers = request.headers
  if (headers.get('origin') !== new URL(request.url).origin) return new Response(null, { status: 403 })
  const order = z.uuid().safeParse(headers.get('x-pos-order'))
  const maxBytes = 1350000 // base64 で最大 1,800,000 文字
  if (!order.success || headers.get('content-type') !== 'image/jpeg' || !request.body) {
    return new Response(null, { status: 400 })
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return new Response(null, { status: 413 })
    }
    chunks.push(value)
  }
  // readCard がスタッフ権限・店舗・受付・利用上限を確認し、画像を再エンコードする。
  const result = await readCard(order.data, Buffer.concat(chunks).toString('base64'))
  return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
}
