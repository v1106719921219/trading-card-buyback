import { after } from 'next/server'
import { NextRequest, NextResponse } from 'next/server'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { createAdminClient } from '@/lib/supabase/admin'
import { replyStoreMessage, verifyAdminLinkToken, verifyStoreSignature, type StoreLineChannel } from '@/lib/line-store'
import { intakeNumberFromOrderNumber } from '@/lib/pos-buyback'

interface LineWebhookEvent {
  type: string
  webhookEventId?: string
  replyToken?: string
  source?: { userId?: string }
  message?: { type: string; text?: string }
  postback?: { data?: string }
}

/**
 * 店舗専用の公式LINEのWebhook（docs/pos/design.md 6.3 節、2.3 節の高額承認）。
 * 通販側（src/app/api/line/webhook）とは別チャンネル・別エンドポイント。LINE は即座に 200 を返す必要がある。
 */
export async function POST(request: NextRequest) {
  const body = await request.text()
  const signature = request.headers.get('x-line-signature') || ''

  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode) || !tenant.line_channel_secret) {
    return NextResponse.json({ error: 'Tenant unavailable' }, { status: 503 })
  }
  if (!verifyStoreSignature(body, signature, tenant.line_channel_secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  const parsed = JSON.parse(body)
  const events = parsed.events || []
  after(() => processEvents(events, tenant.id, { line_channel_id: tenant.line_channel_id, line_channel_secret: tenant.line_channel_secret }))
  return NextResponse.json({ status: 'ok' })
}

async function processEvents(events: LineWebhookEvent[], tenantId: string, channel: StoreLineChannel) {
  for (const event of events) {
    try {
      if (typeof event.webhookEventId !== 'string' || event.webhookEventId.length > 200) continue
      const { error: duplicate } = await createAdminClient().from('line_webhook_events').insert({ tenant_id: tenantId, event_id: event.webhookEventId })
      if (duplicate) continue
      if (event.type === 'message' && event.message?.type === 'text') {
        await handleTextMessage(event, tenantId, channel)
      } else if (event.type === 'postback') {
        await handlePostback(event, tenantId, channel)
      }
    } catch (err) {
      console.error('店舗LINE Webhook処理エラー:', err)
    }
  }
}

/** 「承認者登録 <コード>」を受け取ったら、その人を高額承認の通知先として登録する */
async function handleTextMessage(event: LineWebhookEvent, tenantId: string, channel: StoreLineChannel) {
  const lineUserId = event.source?.userId
  const replyToken = event.replyToken
  const text: string = event.message?.text ?? ''
  if (!lineUserId || !replyToken) return

  const m = text.match(/承認者登録[\s:：]*(\S+)/)
  if (!m) return
  if (!verifyAdminLinkToken(m[1], tenantId)) {
    await replyStoreMessage(channel, replyToken, 'コードが無効か期限切れです。設定タブでもう一度コードを発行してください')
    return
  }
  await createAdminClient().from('tenants').update({ line_admin_user_id: lineUserId }).eq('id', tenantId).eq('mode', 'store')
  await replyStoreMessage(channel, replyToken, '承認者として登録しました。高額取引があるとここに通知します')
}

/** 「承認する」ボタンの返信（postback data: "hv-approve:<orderId>"）を受けて支払いを承認済みにする */
async function handlePostback(event: LineWebhookEvent, tenantId: string, channel: StoreLineChannel) {
  const lineUserId = event.source?.userId
  const replyToken = event.replyToken
  const data: string = event.postback?.data ?? ''
  if (!lineUserId || !replyToken) return

  const m = data.match(/^hv-approve:([0-9a-f-]{36})$/)
  if (!m) return
  const orderId = m[1]

  const admin = createAdminClient()
  const { data: tenantRow } = await admin.from('tenants').select('line_admin_user_id').eq('id', tenantId).single()
  if (!tenantRow?.line_admin_user_id || tenantRow.line_admin_user_id !== lineUserId) {
    await replyStoreMessage(channel, replyToken, '承認者として登録されていないため、承認できませんでした')
    return
  }

  const { data: order } = await admin.from('orders').select('order_number, high_value_approval_status').eq('tenant_id', tenantId).eq('id', orderId).single()
  if (!order) {
    await replyStoreMessage(channel, replyToken, '対象の受付が見つかりませんでした')
    return
  }
  if (order.high_value_approval_status === 'approved') {
    await replyStoreMessage(channel, replyToken, `受付 ${intakeNumberFromOrderNumber(order.order_number)} はすでに承認済みです`)
    return
  }
  const { error: updateError } = await admin
    .from('orders')
    .update({ high_value_approval_status: 'approved', high_value_approved_at: new Date().toISOString(), high_value_approved_by: 'LINE承認' })
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    .eq('high_value_approval_status', 'pending')
  if (updateError) {
    await replyStoreMessage(channel, replyToken, '承認を記録できませんでした。もう一度お試しください')
    return
  }
  await replyStoreMessage(channel, replyToken, `受付 ${intakeNumberFromOrderNumber(order.order_number)} を承認しました。店舗の支払い画面で記録できます`)
  // 店頭の画面は定期更新（10秒）で気づくので、ここからのpushは不要
}
