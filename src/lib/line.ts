import { signPayload, readPayload } from '@/lib/signed-payload'
import crypto from 'crypto'
import type { ParsedItem } from '@/lib/line-session'

interface LineMessage {
  type: string
  text?: string
  altText?: string
  template?: {
    type: string
    text: string
    actions: LineAction[]
  }
}

interface LineAction {
  type: string
  label: string
  data?: string
  uri?: string
}

// チャンネルアクセストークンをChannel ID＋Secretから発行してキャッシュする（30日有効・自動更新）
// LINE Developersにログインできなくても、Channel ID＋Secretさえあれば送信できる
let tokenCache: { token: string; expiresAt: number } | null = null
export async function getChannelAccessToken(signal?: AbortSignal): Promise<string | null> {
  const channelId = process.env.LINE_CHANNEL_ID
  const channelSecret = process.env.LINE_CHANNEL_SECRET

  // Channel ID＋Secretがあれば動的発行（推奨）
  if (channelId && channelSecret) {
    if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.token
    try {
      const res = await fetch('https://api.line.me/v2/oauth/accessToken', {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: channelId,
          client_secret: channelSecret,
        }),
      })
      if (!res.ok) {
        console.error('LINEトークン発行失敗:', res.status, await res.text())
        return process.env.LINE_CHANNEL_ACCESS_TOKEN ?? null
      }
      const j = (await res.json()) as { access_token: string; expires_in: number }
      tokenCache = { token: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 }
      return j.access_token
    } catch (e) {
      console.error('LINEトークン発行エラー:', e)
      return process.env.LINE_CHANNEL_ACCESS_TOKEN ?? null
    }
  }

  // 後方互換: 固定トークンが設定されていればそれを使う
  return process.env.LINE_CHANNEL_ACCESS_TOKEN ?? null
}

export async function replyMessage(replyToken: string, messages: LineMessage[]): Promise<void> {
  const channelAccessToken = await getChannelAccessToken()
  if (!channelAccessToken) {
    console.error('LINEチャンネルアクセストークンを取得できません')
    return
  }

  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({ replyToken, messages }),
  })

  if (!res.ok) {
    const body = await res.text()
    console.error('LINE reply failed:', res.status, body)
  }
}

export async function sendTextMessage(replyToken: string, text: string): Promise<void> {
  await replyMessage(replyToken, [{ type: 'text', text }])
}

// Pushメッセージ送信（replyTokenなしで任意のタイミングで送信）
export async function pushTextMessage(lineUserId: string, text: string): Promise<{ success: boolean; error?: string }> {
  const channelAccessToken = await getChannelAccessToken()
  if (!channelAccessToken) {
    return { success: false, error: 'LINEチャンネルアクセストークンを取得できません' }
  }

  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${channelAccessToken}`,
    },
    body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text }] }),
  })

  if (!res.ok) {
    const body = await res.text()
    console.error('LINE push failed:', res.status, body)
    return { success: false, error: `LINE送信に失敗しました (${res.status})` }
  }
  return { success: true }
}

// 手動でLINEトークを探す際に使う表示名を取得（ブロック・未フレンドだと404で取得できない）
export async function getLineProfile(lineUserId: string, options?: { token: string; signal: AbortSignal }): Promise<{ displayName: string } | null> {
  const channelAccessToken = options?.token ?? await getChannelAccessToken()
  if (!channelAccessToken) return null

  const res = await fetch(`https://api.line.me/v2/bot/profile/${lineUserId}`, {
    cache: 'no-store', signal: options?.signal,
    headers: { Authorization: `Bearer ${channelAccessToken}` },
  })
  if (!res.ok) return null
  const body = (await res.json()) as { displayName?: string }
  return body.displayName ? { displayName: body.displayName } : null
}

// LINE userIdをURLに安全に埋め込むための署名付きトークン
// 用途・テナント・有効期限を署名対象に含める。
export function signLineUserId(lineUserId: string, tenantId: string): string {
  return signPayload('line-user', { userId: lineUserId, tenantId }, 3600)
}
export function verifyLineUserToken(token: string, tenantId: string): string | null {
  const payload = readPayload<{ userId: string; tenantId: string }>(token, 'line-user')
  if (!payload || payload.tenantId !== tenantId || typeof payload.userId !== 'string') return null
  return payload.userId
}
export function signOrderNumber(orderNumber: string, tenantId: string): string {
  return signPayload('line-order', { orderNumber, tenantId }, 600)
}
export function verifyOrderToken(token: string, tenantId: string): string | null {
  const payload = readPayload<{ orderNumber: string; tenantId: string }>(token, 'line-order')
  return payload?.tenantId === tenantId && typeof payload.orderNumber === 'string' ? payload.orderNumber : null
}

export async function sendConfirmationMessage(
  replyToken: string,
  items: ParsedItem[],
  totalAmount: number
): Promise<void> {
  const itemLines = items
    .map((item) => `${item.product_name} x${item.quantity} = ${(item.unit_price * item.quantity).toLocaleString()}円`)
    .join('\n')

  // テンプレートメッセージのtextは最大240文字
  const summaryText = truncateText(
    `${itemLines}\n\n合計: ${totalAmount.toLocaleString()}円`,
    240
  )

  await replyMessage(replyToken, [
    {
      type: 'template',
      altText: `買取予定額　${totalAmount.toLocaleString()}円\n${itemLines}\n\nこの内容で申込フォームに進みますか？`,
      template: {
        type: 'confirm',
        text: summaryText,
        actions: [
          {
            type: 'postback',
            label: '申込フォームへ進む',
            data: 'confirm',
          },
          {
            type: 'postback',
            label: 'キャンセル',
            data: 'cancel',
          },
        ],
      },
    },
  ])
}

export function verifySignature(body: string, signature: string): boolean {
  const channelSecret = process.env.LINE_CHANNEL_SECRET
  if (!channelSecret) return false

  const hash = crypto
    .createHmac('SHA256', channelSecret)
    .update(body)
    .digest('base64')

  const a = Buffer.from(hash); const b = Buffer.from(signature)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength - 3) + '...'
}
