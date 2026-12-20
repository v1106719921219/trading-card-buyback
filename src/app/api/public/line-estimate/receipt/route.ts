import { readPayload } from '@/lib/signed-payload'
import { quadra } from '@/lib/square-line/estimate'
import { available, sessions, since } from '@/lib/square-line/inbox'
import { receiptText } from '@/lib/square-line/receipt'

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('t') || ''
  const payload = token.length <= 512 && readPayload<{ id: string }>(token, 'line-estimate-receipt')
  const headers = { 'Cache-Control': 'private, no-store', 'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' }
  const unavailable = () => new Response('明細を表示できません。有効期限をご確認ください。', { status: 404, headers })
  if (!payload || !payload.id || !await available()) return unavailable()
  const { data } = await sessions().select('parsed_items,state').eq('tenant_id', quadra)
    .eq('id', payload.id).like('line_user_id','ks:%').gt('updated_at', since(48)).maybeSingle()
  if (!data || ['ks_new','ks_draft','ks_repeat','ks_repeat_chiba'].includes(data.state)) return unavailable()
  return new Response(receiptText(payload.id, data.parsed_items), { headers })
}
