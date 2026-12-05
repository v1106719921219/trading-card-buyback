'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireTenantId } from '@/lib/tenant'
import { requireRole } from '@/lib/security'
import { limitPublicRequest } from '@/lib/shared-rate-limit'
import { sanitizeImage } from '@/lib/safe-image'
import { createSignedUrl } from '@/lib/kyc/storage'
import { hasOrderAccess } from '@/lib/order-access'
import { verifyLineIdToken } from '@/lib/line-verify'
import { corporateInfoSchema } from '@/lib/validators/order'
import {
  MAX_BUSINESS_CARD_FILES, MAX_REGISTRY_FILE_BYTES, MAX_REGISTRY_FILES, MAX_REGISTRY_FILES_TOTAL,
  findApprovedCorporateRegistration, grantCorporateAccess, hasCorporateAccess,
  removeCorporateRegistryImage, uploadBusinessCardImage, uploadCorporateRegistryImage, type CorporateRegistrationStatus,
} from '@/lib/corporate'
import { runCorporateAiReviewAndApply, type CorporateAiReview } from '@/lib/corporate-ai-review'

// ============================================================================
// 公開側（申込フォーム・申込完了ページ）
// ============================================================================

/**
 * 法人申込を申込フォームに出すか。管理画面の設定（app_settings: corporate_apply_enabled = 'true'）で切り替える。
 * 設定が無い間は出さない。法人申込のテーブルが無い DB（未対応の環境）でも出さない。
 */
export async function getCorporateApplyEnabled(): Promise<boolean> {
  try {
    const tenantId = await requireTenantId()
    const db = createAdminClient()
    const probe = await db.from('corporate_registrations').select('id').eq('tenant_id', tenantId).limit(1)
    if (probe.error) return false
    const { data } = await db.from('app_settings').select('value').eq('tenant_id', tenantId).eq('key', 'corporate_apply_enabled').maybeSingle()
    return data?.value === 'true'
  } catch {
    return false
  }
}

/** 管理画面の設定: 法人申込の受付を切り替える（管理者のみ）。設定の行が無ければ作る */
export async function setCorporateApplyEnabled(enabled: boolean) {
  const { user, error } = await requireRole(['admin'])
  if (error || !user) return { error: error ?? '認証が必要です' }
  const db = createAdminClient()
  const probe = await db.from('corporate_registrations').select('id').eq('tenant_id', user.tenant_id).limit(1)
  if (probe.error) return { error: 'この環境は法人申込に対応していません' }
  const value = enabled ? 'true' : 'false'
  const updated = await db.from('app_settings').update({ value }).eq('tenant_id', user.tenant_id).eq('key', 'corporate_apply_enabled').select('key')
  if (updated.error) return { error: '設定の更新に失敗しました' }
  if (!updated.data?.length) {
    const inserted = await db.from('app_settings').insert({ key: 'corporate_apply_enabled', value, description: '法人申込の受付（通販買取の申込フォーム）', tenant_id: user.tenant_id })
    if (inserted.error) return { error: '設定の登録に失敗しました' }
  }
  return { success: true }
}

const corporateIdentitySchema = corporateInfoSchema.pick({ corporate_name: true, corporate_number: true, corporate_prefecture: true, corporate_address: true })

/** 同じ LINE 本人・同じ法人名・同じ住所で、登記簿が確認済みか（確認済みなら今回のアップロードは不要） */
export async function checkCorporateRegistration(lineIdToken: string, input: { corporate_name: string; corporate_prefecture: string; corporate_address: string }): Promise<boolean> {
  try {
    if (!lineIdToken || lineIdToken.length > 4000) return false
    const parsed = corporateIdentitySchema.omit({ corporate_number: true }).safeParse(input)
    if (!parsed.success) return false
    if (!await limitPublicRequest('corporate-check', 120, 3600)) return false
    const verified = await verifyLineIdToken(lineIdToken)
    if (!verified?.userId) return false
    const tenantId = await requireTenantId()
    return !!await findApprovedCorporateRegistration(createAdminClient(), tenantId, verified.userId, {
      corporate_name: parsed.data.corporate_name, prefecture: parsed.data.corporate_prefecture, address: parsed.data.corporate_address,
    })
  } catch {
    return false
  }
}

/** 登記簿の登録を作る（申込の確定前）。続けて uploadCorporateRegistryFile で画像を 1 枚ずつ送る */
export async function startCorporateRegistration(input: { corporate_name: string; corporate_number?: string; corporate_prefecture: string; corporate_address: string; line_id_token?: string }) {
  const parsed = corporateIdentitySchema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  let tenantId: string
  try { tenantId = await requireTenantId() } catch { return { error: 'テナント情報の取得に失敗しました' } }
  if (!await limitPublicRequest('corporate-start', 10, 3600)) return { error: '登記簿の送信回数が多すぎます。しばらくしてからお試しください' }

  let lineUserId: string | null = null
  if (input.line_id_token && input.line_id_token.length <= 4000) {
    lineUserId = (await verifyLineIdToken(input.line_id_token))?.userId ?? null
  }
  const { data, error } = await createAdminClient().from('corporate_registrations').insert({
    tenant_id: tenantId, line_user_id: lineUserId,
    corporate_name: parsed.data.corporate_name, corporate_number: parsed.data.corporate_number || null,
    prefecture: parsed.data.corporate_prefecture, address: parsed.data.corporate_address,
  }).select('id').single()
  if (error || !data) return { error: '登記簿の登録を開始できませんでした。時間をおいてお試しください' }
  await grantCorporateAccess(tenantId, data.id)
  return { id: data.id as string }
}

/**
 * 登記簿の画像を 1 枚保存する。
 * - 申込前: registration_id（作成した端末の Cookie で確認）
 * - 差し戻し後の再提出: order_number（注文の本人確認で確認。登録が差し戻しのときだけ）
 */
export async function uploadCorporateRegistryFile(formData: FormData) {
  let tenantId: string
  try { tenantId = await requireTenantId() } catch { return { error: 'テナント情報の取得に失敗しました' } }
  if (!await limitPublicRequest('corporate-upload', 60, 3600)) return { error: 'アップロード回数が多すぎます。しばらくしてからお試しください' }

  const registrationIdRaw = formData.get('registration_id')
  const orderNumber = formData.get('order_number')
  const idToken = formData.get('line_id_token')
  const file = formData.get('file')
  if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') return { error: '画像ファイルを選んでください' }
  const blob = file as Blob
  if (blob.size === 0) return { error: '画像ファイルが空です' }
  if (blob.size > MAX_REGISTRY_FILE_BYTES) return { error: 'ファイルサイズは1枚10MB以下にしてください' }

  const db = createAdminClient()
  let registration: { id: string; status: CorporateRegistrationStatus; reviewed_at: string | null } | null = null
  if (typeof registrationIdRaw === 'string' && z.uuid().safeParse(registrationIdRaw).success) {
    if (!await hasCorporateAccess(tenantId, registrationIdRaw)) return { error: '登記簿の操作権限がありません。最初からやり直してください' }
    const { data } = await db.from('corporate_registrations').select('id, status, reviewed_at').eq('id', registrationIdRaw).eq('tenant_id', tenantId).maybeSingle()
    if (!data || data.status !== 'draft') return { error: 'この登記簿は追加のアップロードを受け付けていません' }
    registration = data
  } else if (typeof orderNumber === 'string' && orderNumber) {
    if (!await hasOrderAccess(tenantId, orderNumber, typeof idToken === 'string' && idToken ? idToken : undefined)) return { error: '公式LINEの「査定状況」から本人確認してお開きください' }
    const { data: order } = await db.from('orders').select('corporate_registration_id').eq('tenant_id', tenantId).eq('order_number', orderNumber).maybeSingle()
    if (!order?.corporate_registration_id) return { error: '法人のお申し込みが見つかりません' }
    const { data } = await db.from('corporate_registrations').select('id, status, reviewed_at').eq('id', order.corporate_registration_id).eq('tenant_id', tenantId).maybeSingle()
    if (!data || data.status !== 'rejected') return { error: 'この登記簿は再提出を受け付けていません' }
    registration = data
  }
  if (!registration) return { error: '登記簿の登録を確認できませんでした' }

  const { data: existing } = await db.from('corporate_registration_files').select('uploaded_at').eq('tenant_id', tenantId).eq('registration_id', registration.id)
  const files = existing ?? []
  // 再提出では、差し戻し後に送った枚数だけを数える
  const current = registration.reviewed_at ? files.filter((f) => f.uploaded_at > registration!.reviewed_at!).length : files.length
  if (current >= MAX_REGISTRY_FILES) return { error: `登記簿の画像は${MAX_REGISTRY_FILES}枚までです` }
  if (files.length >= MAX_REGISTRY_FILES_TOTAL) return { error: '登記簿の画像が上限に達しました。公式LINEからお問い合わせください' }

  let buffer: Buffer
  try {
    buffer = await sanitizeImage(Buffer.from(await blob.arrayBuffer()), MAX_REGISTRY_FILE_BYTES)
  } catch (e) {
    return { error: e instanceof Error ? e.message : '画像を処理できませんでした' }
  }
  const { path, error: uploadError } = await uploadCorporateRegistryImage(tenantId, registration.id, buffer)
  if (uploadError) return { error: uploadError }
  const inserted = await db.from('corporate_registration_files').insert({ tenant_id: tenantId, registration_id: registration.id, storage_path: path })
  if (inserted.error) {
    // 行が残らないと画像を取り出せなくなるので、保存した画像も消して整合を保つ
    await removeCorporateRegistryImage(path)
    return { error: '登記簿の画像を登録できませんでした' }
  }
  return { success: true }
}

/** 申込完了ページ用: この注文の登記簿の状態（法人申込でなければ null） */
export async function getCorporateRegistryStatus(orderNumber: string, idToken?: string): Promise<{ status: CorporateRegistrationStatus; reject_reason: string | null } | null> {
  try {
    const tenantId = await requireTenantId()
    if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return null
    const db = createAdminClient()
    const { data: order, error } = await db.from('orders').select('corporate_registration_id').eq('tenant_id', tenantId).eq('order_number', orderNumber).maybeSingle()
    if (error || !order?.corporate_registration_id) return null
    const { data } = await db.from('corporate_registrations').select('status, reject_reason').eq('id', order.corporate_registration_id).eq('tenant_id', tenantId).maybeSingle()
    return data ? { status: data.status as CorporateRegistrationStatus, reject_reason: data.reject_reason } : null
  } catch {
    return null
  }
}

/** 差し戻された登記簿の再提出を確定する（新しい画像を送ったあとに呼ぶ）。状態を「確認待ち」に戻す */
export async function resubmitCorporateRegistry(orderNumber: string, idToken?: string) {
  let tenantId: string
  try { tenantId = await requireTenantId() } catch { return { error: 'テナント情報の取得に失敗しました' } }
  if (!await limitPublicRequest('corporate-resubmit', 10, 3600)) return { error: '送信回数が多すぎます。しばらくしてからお試しください' }
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return { error: '公式LINEの「査定状況」から本人確認してお開きください' }
  const db = createAdminClient()
  const { data: order } = await db.from('orders').select('corporate_registration_id').eq('tenant_id', tenantId).eq('order_number', orderNumber).maybeSingle()
  if (!order?.corporate_registration_id) return { error: '法人のお申し込みが見つかりません' }
  const { data: registration } = await db.from('corporate_registrations').select('id, status, reviewed_at').eq('id', order.corporate_registration_id).eq('tenant_id', tenantId).maybeSingle()
  if (!registration || registration.status !== 'rejected') return { error: 'この登記簿は再提出を受け付けていません' }
  const { count } = await db.from('corporate_registration_files').select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId).eq('registration_id', registration.id).gt('uploaded_at', registration.reviewed_at ?? '1970-01-01')
  if (!count) return { error: '新しい登記簿の画像をアップロードしてください' }
  const updated = await db.from('corporate_registrations').update({ status: 'pending', updated_at: new Date().toISOString() })
    .eq('id', registration.id).eq('tenant_id', tenantId).eq('status', 'rejected').select('id')
  if (updated.error || !updated.data?.length) return { error: '再提出を登録できませんでした。時間をおいてお試しください' }
  // 前回の AI の結果は差し戻し前の画像のものなので消し、再提出された画像で確認し直す
  const cleared = await db.from('corporate_registrations').update({ ai_review: null, ai_review_status: null, ai_reviewed_at: null }).eq('id', registration.id).eq('tenant_id', tenantId)
  if (cleared.error) console.error('[Corporate] AI の結果を消せませんでした:', cleared.error.message)
  const registrationId = registration.id
  after(async () => {
    await runCorporateAiReviewAndApply(tenantId, registrationId).catch((err) => console.error('[Corporate AI] バックグラウンド確認エラー:', err))
  })
  return { success: true }
}

/**
 * 従業員（担当者）の名刺を 1 枚保存する（任意）。申込の確定直後に、申込した端末から送る。
 * 法人申込で、申込者が従業員の注文だけ受け付ける。
 */
export async function uploadBusinessCard(formData: FormData) {
  let tenantId: string
  try { tenantId = await requireTenantId() } catch { return { error: 'テナント情報の取得に失敗しました' } }
  if (!await limitPublicRequest('corporate-card', 20, 3600)) return { error: 'アップロード回数が多すぎます。しばらくしてからお試しください' }

  const orderNumber = formData.get('order_number')
  const idToken = formData.get('line_id_token')
  const file = formData.get('file')
  if (typeof orderNumber !== 'string' || !orderNumber || orderNumber.length > 100) return { error: 'お申し込みを確認できませんでした' }
  if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') return { error: '画像ファイルを選んでください' }
  const blob = file as Blob
  if (blob.size === 0) return { error: '画像ファイルが空です' }
  if (blob.size > MAX_REGISTRY_FILE_BYTES) return { error: 'ファイルサイズは1枚10MB以下にしてください' }
  if (!await hasOrderAccess(tenantId, orderNumber, typeof idToken === 'string' && idToken ? idToken : undefined)) return { error: 'お申し込みを確認できませんでした' }

  const db = createAdminClient()
  const { data: order } = await db.from('orders').select('id, applicant_type, corporate_applicant_role').eq('tenant_id', tenantId).eq('order_number', orderNumber).maybeSingle()
  if (!order || order.applicant_type !== 'corporate' || order.corporate_applicant_role !== 'employee') return { error: '名刺を受け付けられないお申し込みです' }
  const { count, error: countError } = await db.from('order_business_cards').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('order_id', order.id)
  if (countError) return { error: '名刺を登録できませんでした' }
  if ((count ?? 0) >= MAX_BUSINESS_CARD_FILES) return { error: `名刺の写真は${MAX_BUSINESS_CARD_FILES}枚までです` }

  let buffer: Buffer
  try {
    buffer = await sanitizeImage(Buffer.from(await blob.arrayBuffer()), MAX_REGISTRY_FILE_BYTES)
  } catch (e) {
    return { error: e instanceof Error ? e.message : '画像を処理できませんでした' }
  }
  const { path, error: uploadError } = await uploadBusinessCardImage(tenantId, order.id, buffer)
  if (uploadError) return { error: uploadError }
  const inserted = await db.from('order_business_cards').insert({ tenant_id: tenantId, order_id: order.id, storage_path: path })
  if (inserted.error) {
    await removeCorporateRegistryImage(path)
    return { error: '名刺を登録できませんでした' }
  }
  return { success: true }
}

// ============================================================================
// 管理画面
// ============================================================================

export type OrderCorporateInfo = {
  registration_id: string
  status: CorporateRegistrationStatus
  reject_reason: string | null
  reviewed_at: string | null
  // この注文より前に確認済みになっていた登録（2 回目以降の申込）か
  reused: boolean
  files: { id: string; url: string; uploaded_at: string; after_review: boolean }[]
  // AI の自動チェックの結果（まだ無い・動かなかったときは null）
  ai: { status: 'auto_approved' | 'needs_review'; reviewed_at: string | null; review: CorporateAiReview } | null
  // 従業員（担当者）の名刺（任意）
  business_cards: { id: string; url: string }[]
}

export async function getOrderCorporateInfo(orderId: string): Promise<{ data?: OrderCorporateInfo | null; error?: string }> {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { error: error ?? '認証が必要です' }
  if (!z.uuid().safeParse(orderId).success) return { error: '注文を確認してください' }
  const db = createAdminClient()
  const { data: order } = await db.from('orders').select('corporate_registration_id, created_at').eq('id', orderId).eq('tenant_id', user.tenant_id).maybeSingle()
  if (!order?.corporate_registration_id) return { data: null }
  const { data: registration } = await db.from('corporate_registrations').select('id, status, reject_reason, reviewed_at')
    .eq('id', order.corporate_registration_id).eq('tenant_id', user.tenant_id).maybeSingle()
  if (!registration) return { error: '登記簿の登録を取得できませんでした' }
  const { data: rows, error: filesError } = await db.from('corporate_registration_files').select('id, storage_path, uploaded_at')
    .eq('tenant_id', user.tenant_id).eq('registration_id', registration.id).order('uploaded_at', { ascending: true })
  if (filesError) return { error: '登記簿の画像を取得できませんでした' }
  const files: OrderCorporateInfo['files'] = []
  for (const row of rows ?? []) {
    const url = await createSignedUrl(row.storage_path)
    if (url) files.push({ id: row.id, url, uploaded_at: row.uploaded_at, after_review: !!registration.reviewed_at && row.uploaded_at > registration.reviewed_at })
  }

  // AI の結果と名刺は後から足した項目。列・テーブルが無い環境でも法人情報そのものは表示できるよう、取れなければ無しとして扱う
  let ai: OrderCorporateInfo['ai'] = null
  const aiRow = await db.from('corporate_registrations').select('ai_review, ai_review_status, ai_reviewed_at').eq('id', registration.id).eq('tenant_id', user.tenant_id).maybeSingle()
  if (!aiRow.error && aiRow.data?.ai_review && aiRow.data.ai_review_status) {
    ai = { status: aiRow.data.ai_review_status, reviewed_at: aiRow.data.ai_reviewed_at, review: aiRow.data.ai_review as CorporateAiReview }
  }
  const business_cards: OrderCorporateInfo['business_cards'] = []
  const cardRows = await db.from('order_business_cards').select('id, storage_path').eq('tenant_id', user.tenant_id).eq('order_id', orderId).order('uploaded_at', { ascending: true })
  for (const row of cardRows.error ? [] : cardRows.data ?? []) {
    const url = await createSignedUrl(row.storage_path)
    if (url) business_cards.push({ id: row.id, url })
  }
  return {
    data: {
      ai, business_cards,
      registration_id: registration.id, status: registration.status as CorporateRegistrationStatus,
      reject_reason: registration.reject_reason, reviewed_at: registration.reviewed_at,
      reused: registration.status === 'approved' && !!registration.reviewed_at && registration.reviewed_at < order.created_at,
      files,
    },
  }
}

const reviewSchema = z.object({
  orderId: z.uuid(),
  approve: z.boolean(),
  reason: z.string().trim().max(500).optional(),
  // 登記簿との照合（法人名・住所・代表者・口座名義）にすべてチェックしたか
  allChecked: z.boolean(),
})

/** 登記簿を確認済みにする／差し戻す。確認済みにすると、この登記簿を使う注文が支払えるようになる */
export async function reviewCorporateRegistration(input: z.infer<typeof reviewSchema>) {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { error: error ?? '認証が必要です' }
  const parsed = reviewSchema.safeParse(input)
  if (!parsed.success) return { error: '入力内容を確認してください' }
  const v = parsed.data
  if (v.approve && !v.allChecked) return { error: '登記簿との照合をすべて確認してください' }
  if (!v.approve && !v.reason) return { error: '差し戻しの理由を入力してください' }
  const db = createAdminClient()
  const { data: order } = await db.from('orders').select('corporate_registration_id').eq('id', v.orderId).eq('tenant_id', user.tenant_id).maybeSingle()
  if (!order?.corporate_registration_id) return { error: '法人のお申し込みが見つかりません' }
  const result = await db.rpc('review_corporate_registration', {
    p_tenant: user.tenant_id, p_registration: order.corporate_registration_id, p_approve: v.approve, p_reason: v.approve ? null : v.reason, p_actor: user.id,
  })
  if (result.error) return { error: /[ぁ-んァ-ヶ一-龠]/.test(result.error.message) ? result.error.message : '登記簿の確認を登録できませんでした' }
  revalidatePath(`/admin/orders/${v.orderId}`)
  return { success: true }
}

export type CorporateRegistryQueueItem = {
  order_id: string
  order_number: string
  order_status: string
  created_at: string
  corporate_name: string
  customer_name: string
  applicant_role: 'representative' | 'employee'
  // pending: スタッフの確認待ち / rejected: 差し戻し済みでお客様の再提出待ち
  status: 'pending' | 'rejected'
  ai_summary: string | null
}

/**
 * 登記簿が未確認の法人申込（キャンセルを除く）。「本人確認」画面の確認待ち一覧と、左メニューの件数に使う。
 * 法人申込に未対応の環境では空を返す。
 */
export async function getCorporateRegistryQueue(): Promise<{ data: CorporateRegistryQueueItem[]; pending: number; error?: string }> {
  const { user, error } = await requireRole(['admin', 'manager', 'staff'])
  if (error || !user) return { data: [], pending: 0, error: error ?? '認証が必要です' }
  const db = createAdminClient()
  const { data: orders, error: ordersError } = await db.from('orders')
    .select('id, order_number, status, created_at, customer_name, corporate_name, corporate_applicant_role, corporate_registration_id')
    .eq('tenant_id', user.tenant_id).eq('applicant_type', 'corporate').is('corporate_verified_at', null).neq('status', 'キャンセル')
    .order('created_at', { ascending: false }).limit(200)
  if (ordersError || !orders?.length) return { data: [], pending: 0 }
  const ids = [...new Set(orders.map((o) => o.corporate_registration_id).filter((id): id is string => !!id))]
  const { data: registrations } = await db.from('corporate_registrations').select('id, status').eq('tenant_id', user.tenant_id).in('id', ids)
  const statusById = new Map((registrations ?? []).map((r) => [r.id, r.status as CorporateRegistrationStatus]))
  // AI の結果は後から足した列。取れなければ無しとして扱う
  const aiRows = await db.from('corporate_registrations').select('id, ai_review').eq('tenant_id', user.tenant_id).in('id', ids)
  const aiById = new Map((aiRows.error ? [] : aiRows.data ?? []).map((r) => [r.id, (r.ai_review as CorporateAiReview | null)?.summary ?? null]))

  const data: CorporateRegistryQueueItem[] = []
  for (const o of orders) {
    const status = statusById.get(o.corporate_registration_id)
    if (status !== 'pending' && status !== 'rejected') continue
    data.push({
      order_id: o.id, order_number: o.order_number, order_status: o.status, created_at: o.created_at,
      corporate_name: o.corporate_name ?? '', customer_name: o.customer_name ?? '',
      applicant_role: o.corporate_applicant_role === 'employee' ? 'employee' : 'representative',
      status, ai_summary: aiById.get(o.corporate_registration_id) ?? null,
    })
  }
  return { data, pending: data.filter((d) => d.status === 'pending').length }
}
