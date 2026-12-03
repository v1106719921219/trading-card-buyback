/**
 * 店舗 POS の LINE 連携（docs/pos/design.md 6.3 節「決定済みでこれから作るもの」、2.3 節の高額承認）。
 * 店舗専用の公式 LINE（通販の買取 Bot とは別チャンネル）を使う。チャンネルの認証情報は
 * `tenants.line_channel_id` / `line_channel_secret` に持つ（通販側は env の固定チャンネルなので src/lib/line.ts のまま触らない）。
 */

import crypto from 'crypto'
import { signPayload, readPayload } from '@/lib/signed-payload'

export interface StoreLineChannel {
  line_channel_id?: string | null
  line_channel_secret?: string | null
}

// チャンネルごとにアクセストークンをキャッシュ（30 日有効・自動更新）。src/lib/line.ts と同じ方式
const tokenCache = new Map<string, { token: string; expiresAt: number }>()

async function getStoreChannelAccessToken(channel: StoreLineChannel): Promise<string | null> {
  const channelId = channel.line_channel_id
  const channelSecret = channel.line_channel_secret
  if (!channelId || !channelSecret) return null
  const cached = tokenCache.get(channelId)
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
  try {
    const res = await fetch('https://api.line.me/v2/oauth/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: channelId, client_secret: channelSecret }),
    })
    if (!res.ok) {
      console.error('店舗LINEトークン発行失敗:', res.status, await res.text())
      return null
    }
    const j = (await res.json()) as { access_token: string; expires_in: number }
    tokenCache.set(channelId, { token: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 })
    return j.access_token
  } catch (e) {
    console.error('店舗LINEトークン発行エラー:', e)
    return null
  }
}

/** 査定完了などの通知を店舗の公式LINEから送る。金額は入れない（2026-12-03 決定） */
export async function pushStoreMessage(channel: StoreLineChannel, lineUserId: string, text: string): Promise<{ success: boolean; error?: string }> {
  const accessToken = await getStoreChannelAccessToken(channel)
  if (!accessToken) return { success: false, error: '店舗のLINEチャンネルが設定されていません' }
  try {
    const res = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text }] }),
    })
    if (!res.ok) return { success: false, error: `LINE送信に失敗しました (${res.status})` }
    return { success: true }
  } catch {
    return { success: false, error: 'LINE送信に失敗しました（通信エラー）' }
  }
}

/**
 * LIFF の ID トークンを検証し、本人の LINE userId（sub）と表示名を取り出す。
 * サーバー側で https://api.line.me/oauth2/v2.1/verify を呼ぶ（公式の検証方法）。
 */
export async function verifyLiffIdToken(idToken: string, channelId: string): Promise<{ userId: string; name: string | null } | null> {
  if (!idToken || !channelId) return null
  try {
    const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
    })
    if (!res.ok) return null
    const j = (await res.json()) as { sub?: string; aud?: string; name?: string }
    if (!j.sub || j.aud !== channelId) return null
    return { userId: j.sub, name: j.name ?? null }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Webhook（店舗専用チャンネル。管理者のLINE連携・高額承認の返信を受け取る）
// ---------------------------------------------------------------------------

/** 店舗チャンネルの署名検証。通販側（src/lib/line.ts）は env の固定シークレットなので別関数にしている */
export function verifyStoreSignature(body: string, signature: string, channelSecret: string): boolean {
  if (!channelSecret || !signature) return false
  const hash = crypto.createHmac('SHA256', channelSecret).update(body).digest('base64')
  const a = Buffer.from(hash)
  const b = Buffer.from(signature)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function replyStoreMessage(channel: StoreLineChannel, replyToken: string, text: string): Promise<void> {
  const accessToken = await getStoreChannelAccessToken(channel)
  if (!accessToken) return
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
  }).catch(() => {})
}

// ---------------------------------------------------------------------------
// 管理者の LINE 連携（高額承認の通知先を登録する）
// ---------------------------------------------------------------------------

const ADMIN_LINK_PURPOSE = 'store-admin-link'

/** 設定タブで発行する、管理者が公式LINEに送るワンタイムコード（10 分有効） */
export function signAdminLinkToken(tenantId: string): string {
  return signPayload(ADMIN_LINK_PURPOSE, { tenantId }, 600)
}

export function verifyAdminLinkToken(token: string, tenantId: string): boolean {
  const payload = readPayload<{ tenantId: string }>(token, ADMIN_LINK_PURPOSE)
  return !!payload && payload.tenantId === tenantId
}

// ---------------------------------------------------------------------------
// 高額取引の遠隔承認
// ---------------------------------------------------------------------------

export interface HighValueApprovalRequest {
  storeName: string
  intakeNumber: string
  customerName: string
  amount: number
  itemCount: number
  orderId: string
}

/** 承認ボタン付きの通知を管理者のLINEへ送る。postback データは "hv-approve:<orderId>" */
export async function pushApprovalRequest(channel: StoreLineChannel, adminUserId: string, req: HighValueApprovalRequest): Promise<{ success: boolean; error?: string }> {
  const accessToken = await getStoreChannelAccessToken(channel)
  if (!accessToken) return { success: false, error: '店舗のLINEチャンネルが設定されていません' }
  const text = `【高額取引の承認依頼】\n${req.storeName}\n受付番号 ${req.intakeNumber}\n${req.customerName} 様 ・ ${req.itemCount} 点\n金額 ${req.amount.toLocaleString()} 円`
  try {
    const res = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        to: adminUserId,
        messages: [
          {
            type: 'template',
            altText: text,
            template: {
              type: 'buttons',
              text,
              actions: [{ type: 'postback', label: '承認する', data: `hv-approve:${req.orderId}`, displayText: '承認する' }],
            },
          },
        ],
      }),
    })
    if (!res.ok) return { success: false, error: `LINE送信に失敗しました (${res.status})` }
    return { success: true }
  } catch {
    return { success: false, error: 'LINE送信に失敗しました（通信エラー）' }
  }
}
