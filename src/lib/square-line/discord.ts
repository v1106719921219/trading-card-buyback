import 'server-only'
import { suppressTracing } from '@sentry/nextjs'
import { getChannelAccessToken, getLineProfile } from '@/lib/line'
import { detailRows, itemCount, receiptText } from './receipt'
import { amount, reference, yen, type Item } from './estimate'

const approvals = 'https://kaitorisquare.com/admin/orders#line-estimates'

async function displayName(uid: string) {
  const signal = AbortSignal.timeout(3000)
  const token = await getChannelAccessToken(signal).catch(() => null)
  if (!token) return '未取得'
  const profile = await getLineProfile(uid, { token, signal }).catch(() => null)
  // Keep customer text inside one inline-code span, even for names containing Markdown.
  return profile?.displayName?.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ')
    .replaceAll('`', '｀').replaceAll('@', '＠').trim().slice(0, 100) || '未取得'
}

export async function notifyPendingEstimate(id: string, uid: string, items: Item[]) {
  const hook = process.env.DISCORD_LINE_ESTIMATE_WEBHOOK_URL?.trim()
  if (process.env.VERCEL_ENV !== 'production' || !hook) return
  if (!/^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{16,22}\/[\w-]{40,}$/.test(hook)) {
    console.error('LINE査定のDiscord通知先が無効です')
    return
  }
  const ref = reference(id)
  try {
    const name = await displayName(uid)
    const header = [
      '🟠 **LINE査定｜承認待ち**',
      'LINE名　`' + name + '`',
      '受付番号　**' + ref + '**',
      '商品　' + itemCount(items),
      '買取予定額　**' + yen(amount(items)) + '**',
      '[承認画面を開く](<' + approvals + '>)',
    ].join('\n')
    const rows = detailRows(items).map(row => row.replaceAll('`', '｀').replaceAll('@', '＠'))
    const details = (lines: string[]) => header + '\n```\n' + lines.join('\n') + '\n```'
    let content = details(rows)
    const attach = content.length > 1950
    if (attach) {
      const preview = rows.slice(0, 5)
      while (preview.length && details(preview).length > 1750) preview.pop()
      content = (preview.length ? details(preview) : header) + '\n全' + items.length + '種類の明細は添付ファイルをご確認ください。'
    }
    const payload = JSON.stringify({ content, allowed_mentions: { parse: [] } })
    // One post per receipt, including a complete plain text file for large carts.
    const requestBody = () => {
      if (!attach) return { body: payload, headers: { 'Content-Type': 'application/json' } }
      const body = new FormData()
      body.set('payload_json', payload)
      body.set('files[0]', new Blob([receiptText(id, items)], { type: 'text/plain;charset=utf-8' }), 'estimate-' + ref + '.txt')
      return { body }
    }
    // The URL contains a credential. Never log it or the Discord response body.
    const post = () => suppressTracing(() => fetch(hook + '?wait=true', {
      method: 'POST', ...requestBody(), redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }))
    let result = await post()
    // Retry only a confirmed rate limit, never an ambiguous delivery.
    if (result.status === 429) {
      const delay = Number(result.headers.get('Retry-After'))
      if (delay > 0 && delay <= 3) {
        await new Promise(resolve => setTimeout(resolve, Math.ceil(delay * 1000)))
        result = await post()
      }
    }
    if (!result.ok) console.error('LINE査定のDiscord通知失敗', ref, result.status)
  } catch {
    console.error('LINE査定のDiscord通知エラー', ref)
  }
}
