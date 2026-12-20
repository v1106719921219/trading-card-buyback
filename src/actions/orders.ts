'use server'

import { approvalAfterCutoff } from '@/lib/kyc/reverification'
import { findApprovedKyc, recordSharedApproval, getKycReverificationCutoff } from '@/lib/kyc/shared-approval'

import { isIndividual30thPikachu } from '@/lib/30th-pikachu'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient, createChibaAdminClient } from '@/lib/supabase/admin'
import { createOrderSchema, type CreateOrderInput, type OrderItemInput } from '@/lib/validators/order'
import { isValidWalkInToken } from '@/lib/walk-in'
import { STATUS_TRANSITIONS } from '@/lib/constants'
import type { OrderStatus, BuybackType } from '@/types/database'
import { appendOrderToSheet } from '@/lib/google-sheets'
import { getCurrentUser } from '@/actions/auth'
import { requireTenantId } from '@/lib/tenant'
import { requireRole, assertBelongsToTenant, sanitizeError } from '@/lib/security'
import { verifyLineUserToken } from '@/lib/line'
import { limitPublicRequest } from '@/lib/shared-rate-limit'
import { verifyOrderQuote } from '@/lib/order-quote'
import { hasKycAccess } from '@/lib/kyc/access'
import { verifyLineIdToken } from '@/lib/line-verify'
import { assertOrderAccessConfigured, grantOrderAccess, hasOrderAccess } from '@/lib/order-access'
import { findApprovedCorporateRegistration, hasCorporateAccess, sameCorporate } from '@/lib/corporate'
import { runCorporateAiReviewAndApply } from '@/lib/corporate-ai-review'


export async function createOrder(input: CreateOrderInput) {
  const parsed = createOrderSchema.safeParse(input)
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message }
  }

  // テナントID取得（公開申込フォームからのリクエスト）
  let tenantId: string
  try {
    tenantId = await requireTenantId()
  } catch (e) {
    console.error('[createOrder] テナント取得エラー:', e)
    return { error: `テナント情報の取得に失敗しました: ${e instanceof Error ? e.message : '不明'}` }
  }

  // 照会や入力補助のServer Actionを数えず、実際の申込確定だけに短期制限を適用する。
  if (!await limitPublicRequest('order-submit', 5, 600)) return { error: '申込の送信回数が多すぎます。10分ほど待ってからお試しください' }
  if (!await limitPublicRequest('order-create', 30, 3600)) return { error: '申込回数が多すぎます。しばらくしてからお試しください' }

  // Fail before writing an order if the signing secret is missing.
  assertOrderAccessConfigured()

  // Use admin client for public form submission (bypasses RLS)
  const supabase = createAdminClient()

  try {

  const { customer, office_id, shipped_date, buyback_type, line_user_token, line_id_token, kyc_request_id, defer_kyc } = parsed.data

  // 持ち込み買取: スタッフが発行した署名付きリンクからの申込だけ、商品なしで受け付ける（明細は来店後にスタッフが入力）
  const walkIn = isValidWalkInToken(parsed.data.walk_in_token, tenantId)
  if (parsed.data.walk_in_token && !walkIn) return { error: '持ち込み用リンクの有効期限が切れています。公式LINEで新しいリンクをお受け取りください' }

  // 持ち込みではフォームから送られた商品は使わない（下書きの復元などで紛れ込んでも無視する）
  const { items, priceDate: price_date, priceLockedAt }: { items: OrderItemInput[]; priceDate: string | null; priceLockedAt: string | null } = walkIn
    ? { items: [], priceDate: null, priceLockedAt: null }
    : verifyOrderQuote(tenantId, parsed.data.quote_token, parsed.data.items)
  const { data: validOffice } = await supabase.from('offices').select('id').eq('id', office_id).eq('tenant_id', tenantId).eq('is_active', true).maybeSingle()
  if (!validOffice) return { error: '発送先の事務所を確認してください' }
  const ids = [...new Set(items.map(i => i.product_id))]
  // Only the server-signed quote created from a valid backdated link can preserve
  // historical availability. Normal forms must still pass today's visibility gate.
  let availabilityQuery = supabase.from('products').select('id, name, subcategory_id').eq('tenant_id', tenantId).eq('is_active', true).in('id', ids)
  if (!priceLockedAt) availabilityQuery = availabilityQuery.eq('show_in_price_list', true)
  const { data: available } = await availabilityQuery
  if (!available || available.length !== ids.length || available.some(isIndividual30thPikachu)) return { error: '受付停止中の商品が含まれています。申込内容をご確認ください' }

  // PSA10シングルはお一人様1枚まで（申込1件で自動締切とセットの運用）
  const { data: psaSubs } = await supabase.from('subcategories').select('id').eq('name', 'PSA10')
  const psaSubIds = (psaSubs ?? []).map((s) => s.id)
  let psa10ProductIds = new Set<string>()
  if (psaSubIds.length > 0) {
    const { data: psaProds } = await supabase.from('products').select('id').in('id', ids).in('subcategory_id', psaSubIds)
    psa10ProductIds = new Set((psaProds ?? []).map((p) => p.id))
    const qtyByProduct = new Map<string, number>()
    for (const it of items) {
      if (psa10ProductIds.has(it.product_id)) qtyByProduct.set(it.product_id, (qtyByProduct.get(it.product_id) ?? 0) + it.quantity)
    }
    const over = [...qtyByProduct.entries()].find(([, qty]) => qty > 1)
    if (over) {
      const name = items.find((i) => i.product_id === over[0])?.product_name ?? ''
      return { error: `PSA10商品はお一人様1枚までです（${name}）` }
    }
  }

  if (buyback_type === 'ar_quality') {
    const { data: setting } = await supabase.from('app_settings').select('value').eq('tenant_id', tenantId).eq('key', 'ar_quality_enabled').maybeSingle()
    if (setting?.value !== 'true') return { error: '美品査定は現在受付していません' }
  }

  // LINE userIdの復元（改ざん・なりすまし防止のためサーバー側で検証）
  // 優先: LIFF（LINEアプリ内で開いた申込）のIDトークン → 次点: Botの署名トークン
  let lineUserId: string | null = null
  if (line_id_token) {
    const verified = await verifyLineIdToken(line_id_token)
    lineUserId = verified?.userId ?? null
  }
  if (!lineUserId && line_user_token) {
    lineUserId = verifyLineUserToken(line_user_token, tenantId)
  }

  // Calculate total
  const total_amount = items.reduce(
    (sum, item) => sum + item.unit_price * item.quantity,
    0
  )

  // 重複チェック: 2分以内の連打による二重申込を防ぐ。LINE本人＋同じ合計金額のときだけ重複扱い。
  // （別内容の正当な2件目＝金額が違うものは通す。LINE未連携は判定キーが無いのでスキップ）
  if (lineUserId) {
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString()
    const { data: existingOrder } = await supabase
      .from('orders')
      .select('order_number')
      .eq('tenant_id', tenantId)
      .eq('line_user_id', lineUserId)
      .eq('total_amount', total_amount)
      .in('status', ['申込', '承認待ち'])
      .gte('created_at', twoMinutesAgo)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (existingOrder) {
      await grantOrderAccess(tenantId, existingOrder.order_number)
      return { success: true, order_number: existingOrder.order_number, office_id }
    }
  }

  // PayPay銀行の表記を統一
  const bankName = customer.bank_name === 'PayPay銀行' ? 'PayPay銀行（ペイペイ銀行）' : customer.bank_name

  // 本人確認: メール照合は廃止。「同じLINE本人（line_user_id一致）＋承認済みeKYC＋氏名一致」のみ自動パス
  let kycRequestId: string | null = null
  let identityVerifiedAt: string | null = null
  let identityMethod: string = customer.customer_identity_method || ''
  const normalize = (s: string | null | undefined) => (s ?? '').replace(/[\s　]/g, '')
  // 本人確認方法はフォームでは選ばず、eKYC撮影で選んだ書類種別を注文に反映する
  const DOC_LABELS: Record<string, string> = {
    driving_license: '運転免許証',
    my_number_card: 'マイナンバーカード',
    passport: 'パスポート',
    residence_card: '在留カード',
    health_insurance: '保険証',
  }

  if (lineUserId) {
    try {
      const approved = await findApprovedKyc(supabase, tenantId, lineUserId, customer.customer_name)
      if (approved) {
        kycRequestId = await recordSharedApproval(supabase, tenantId, lineUserId, approved)
        identityVerifiedAt = new Date().toISOString()
        identityMethod = DOC_LABELS[approved.id_document_type] ?? '本人確認済み'
      }
    } catch {
      if (!defer_kyc) return { error: '本人確認済み情報の照合に失敗しました。時間をおいて再度お試しください。' }
    }
  }

  // 展開フラグON時: 本人確認はeKYC必須。申込直前に撮影したeKYC（kyc_request_id）を紐付ける
  // （自動パス済みの場合はkycRequestIdが入っているのでスキップ）
  let deferredKyc = false
  let pendingKycId: string | null = null
  if (!kycRequestId) {
    const { data: rolloutSetting } = await supabase
      .from('app_settings')
      .select('value')
      .eq('tenant_id', tenantId)
      .eq('key', 'ekyc_rollout_enabled')
      .maybeSingle()

    if (rolloutSetting?.value === 'true' || defer_kyc) {
      // 撮影済みeKYCを探す。①フォームから直接渡されたID ②同じLINE本人(line_user_id)＋氏名一致
      // 状態は processing（審査待ち）／approved（承認済み）のいずれも「撮影完了」として受け付ける
      let matched: { id: string; status: string; docType?: string } | null = null
      let reverifyCutoff: string | null = null
      let reverifyUnavailable = false
      if (lineUserId) {
        try { reverifyCutoff = await getKycReverificationCutoff(supabase, tenantId, lineUserId, customer.customer_name) }
        catch { reverifyUnavailable = true }
      }
      if (kyc_request_id && !reverifyUnavailable) {
        const { data: submitted } = await supabase
          .from('kyc_requests')
          .select('id, status, id_document_type, customer_name, line_user_id, ocr_result, created_at')
          .eq('tenant_id', tenantId)
          .eq('id', kyc_request_id)
          .maybeSingle()
        if (!lineUserId && submitted?.line_user_id && await hasKycAccess(tenantId, submitted.id)) {
          try { reverifyCutoff = await getKycReverificationCutoff(supabase, tenantId, submitted.line_user_id, customer.customer_name) }
          catch { reverifyUnavailable = true }
        }
        // 撮影後に氏名を変更した等の食い違いを防ぐため、氏名一致も確認する
        if (
          submitted && !reverifyUnavailable && approvalAfterCutoff(submitted.created_at, reverifyCutoff) && !submitted.ocr_result?.shared_approval &&
          ((lineUserId && submitted.line_user_id === lineUserId) || await hasKycAccess(tenantId, submitted.id)) &&
          ['processing', 'approved'].includes(submitted.status) &&
          normalize(submitted.customer_name) === normalize(customer.customer_name)
        ) {
          matched = { id: submitted.id, status: submitted.status, docType: submitted.id_document_type }
        }
      }
      if (!matched && lineUserId && !reverifyUnavailable) {
        const { data: subs } = await supabase
          .from('kyc_requests')
          .select('id, status, customer_name, id_document_type, created_at')
          .eq('tenant_id', tenantId)
          .eq('line_user_id', lineUserId)
          .in('status', ['processing', 'approved'])
          .is('ocr_result->shared_approval', null)
          .order('created_at', { ascending: false })
          .limit(10)
        const m = (subs ?? []).find(
          (k) => normalize(k.customer_name) === normalize(customer.customer_name) && approvalAfterCutoff(k.created_at, reverifyCutoff)
        )
        if (m) matched = { id: m.id, status: m.status, docType: m.id_document_type }
      }
      if (!matched && !defer_kyc) {
        return {
          error: '本人確認書類の撮影が完了していません。確認画面の「本人確認」から撮影を完了してください',
        }
      }
      if (!matched) {
        deferredKyc = true
        identityMethod = '本人確認待ち'
      } else {
        pendingKycId = matched.id
        // 撮影で選んだ書類種別を本人確認方法として記録
        if (matched.docType && DOC_LABELS[matched.docType]) {
          identityMethod = DOC_LABELS[matched.docType]
        }
        // 既に承認済みなら本人確認済み日時も記録
        if (matched.status === 'approved') {
          identityVerifiedAt = new Date().toISOString()
        }
      }
    }
  }

  // LINE経由（LIFF/Botでline_user_idが紐付いた本人）は承認不要ですぐ「申込」。
  // LINE経由でない（未連携＝Web直接や勝手な申込）は「承認待ち」にしてスタッフが承認する
  const isLineVerified = !!lineUserId

  // 法人申込: 登記簿の登録を決める。今回アップロードした登録（draft）か、同じ LINE 本人・同じ法人で確認済みの登録を使う。
  // 個人の申込では法人用の列を一切送らない（法人申込に未対応の DB でも個人の申込が今までどおり通るようにするため）
  const corporate = parsed.data.corporate
  let corporateFields: Record<string, string | null> = {}
  let corporateDraftId: string | null = null
  if (corporate) {
    const identity = { corporate_name: corporate.corporate_name, prefecture: corporate.corporate_prefecture, address: corporate.corporate_address }
    let registrationId: string
    let verifiedAt: string | null = null
    if (corporate.registration_id) {
      if (!await hasCorporateAccess(tenantId, corporate.registration_id)) return { error: '登記簿の確認に失敗しました。登記簿をもう一度アップロードしてください' }
      const { data: registration } = await supabase.from('corporate_registrations').select('id, status, corporate_name, prefecture, address')
        .eq('id', corporate.registration_id).eq('tenant_id', tenantId).maybeSingle()
      if (!registration || registration.status !== 'draft' || !sameCorporate(registration, identity)) return { error: '法人情報が変更されています。登記簿をもう一度アップロードしてください' }
      const { count } = await supabase.from('corporate_registration_files').select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId).eq('registration_id', registration.id)
      if (!count) return { error: '登記簿（履歴事項全部証明書）の画像をアップロードしてください' }
      registrationId = registration.id
      corporateDraftId = registration.id
    } else {
      const approved = lineUserId ? await findApprovedCorporateRegistration(supabase, tenantId, lineUserId, identity) : null
      if (!approved) return { error: '登記簿（履歴事項全部証明書）の画像をアップロードしてください' }
      registrationId = approved.id
      verifiedAt = new Date().toISOString()
    }
    corporateFields = {
      applicant_type: 'corporate',
      corporate_registration_id: registrationId,
      corporate_name: corporate.corporate_name,
      corporate_number: corporate.corporate_number || null,
      corporate_prefecture: corporate.corporate_prefecture,
      corporate_address: corporate.corporate_address,
      corporate_applicant_role: corporate.applicant_role,
      ...(verifiedAt ? { corporate_verified_at: verifiedAt } : {}),
    }
  }

  // Create order
  const { data: order, error: orderError } = await supabase
    .from('orders')
    .insert({
      status: isLineVerified ? '申込' : '承認待ち',
      customer_name: customer.customer_name,
      customer_line_name: customer.customer_line_name || null,
      customer_email: customer.customer_email || null,
      customer_phone: customer.customer_phone || null,
      customer_birth_date: customer.customer_birth_date,
      customer_occupation: customer.customer_occupation,
      customer_prefecture: customer.customer_prefecture,
      customer_address: customer.customer_address || null,
      customer_not_invoice_issuer: customer.customer_not_invoice_issuer,
      invoice_issuer_number: customer.invoice_issuer_number || null,
      customer_identity_method: identityMethod,
      kyc_deferred: deferredKyc,
      // eKYC未導入のDB（千葉）にはカラムが無いため、eKYCが関与する場合のみ含める
      ...(kycRequestId || pendingKycId
        ? {
            kyc_request_id: kycRequestId ?? pendingKycId,
            ...(identityVerifiedAt ? { identity_verified_at: identityVerifiedAt } : {}),
          }
        : {}),
      bank_name: bankName,
      bank_branch: customer.bank_branch,
      bank_account_type: customer.bank_account_type,
      bank_account_number: customer.bank_account_number,
      bank_account_holder: customer.bank_account_holder,
      total_amount,
      customer_id: null,
      office_id,
      shipped_date: shipped_date || null,
      price_date: price_date ?? null,
      buyback_type: buyback_type ?? 'minimum_guarantee',
      line_user_id: lineUserId,
      tenant_id: tenantId,
      ...corporateFields,
      // 持ち込み: 明細は未入力、支払方法（現金・振込・併用）は来店時に決めるので「未定」で受け付ける。
      // 通常の申込ではこれらの列を送らない（既定値のまま）
      ...(walkIn ? { items_pending: true, planned_payment_method: 'undecided', planned_payment_note: '持ち込み申込（支払方法は来店時に決定）' } : {}),
    })
    .select('id, order_number')
    .single()

  if (orderError) {
    return { error: `注文の作成に失敗しました: ${orderError.message}` }
  }

  // Create order items
  const orderItems = items.map((item) => ({
    order_id: order.id,
    product_id: item.product_id,
    product_name: item.product_name,
    unit_price: item.unit_price,
    quantity: item.quantity,
    tenant_id: tenantId,
  }))

  // 持ち込み（商品なし）のときは明細を作らない
  const { error: itemsError } = orderItems.length > 0
    ? await supabase.from('order_items').insert(orderItems)
    : { error: null }

  if (itemsError) {
    // Rollback order
    await supabase.from('orders').delete().eq('id', order.id)
    return { error: `注文明細の作成に失敗しました: ${itemsError.message}` }
  }

  // 今回アップロードされた登記簿を「確認待ち」にする（ここまでは draft で、注文に紐付いて初めて確認の対象になる）
  if (corporateDraftId) {
    const { error: registrationError } = await supabase.from('corporate_registrations')
      .update({ status: 'pending', updated_at: new Date().toISOString(), ...(lineUserId ? { line_user_id: lineUserId } : {}) })
      .eq('id', corporateDraftId).eq('tenant_id', tenantId).eq('status', 'draft')
    if (registrationError) console.error('[createOrder] 登記簿を確認待ちにできませんでした:', registrationError)
    else {
      // 登記簿の AI 自動チェック（応答を返したあとに実行。すべて一致すれば自動で確認済み、それ以外はスタッフの確認待ち）
      const registrationId = corporateDraftId
      after(async () => {
        await runCorporateAiReviewAndApply(tenantId, registrationId).catch((err) => console.error('[Corporate AI] バックグラウンド確認エラー:', err))
      })
    }
  }

  // PSA10シングルは1枚でも申込が入ったら自動締切（価格表から外して以降の申込を止める）。
  // auto_closed_atを立てておくことで、毎朝の一括表示でも復活しない（解除は商品ごとの表示切替）。
  try {
    if (psa10ProductIds.size > 0) {
      await supabase
        .from('products')
        .update({ show_in_price_list: false, auto_closed_at: new Date().toISOString() })
        .in('id', [...psa10ProductIds])
        .eq('tenant_id', tenantId)
    }
  } catch (e) {
    // 締切処理の失敗で注文自体は失敗させない
    console.error('[createOrder] PSA10自動締切に失敗:', e)
  }

  // 申込前に提出されたeKYCを注文に紐付け（承認時に本人確認済みが自動反映される）
  if (pendingKycId) {
    const { data: linkedKyc } = await supabase
      .from('kyc_requests')
      .update({ order_id: order.id })
      .eq('id', pendingKycId)
      .select('status')
      .single()
    // フォーム入力中にAI審査が承認まで進んでいた場合はこの時点で確認済みにする
    if (linkedKyc?.status === 'approved') {
      await supabase
        .from('orders')
        .update({ identity_verified_at: new Date().toISOString() })
        .eq('id', order.id)
    }
  }

  // お客様連絡はLINEに一本化（メールは全廃）。
  // 申込完了メッセージは、完了画面の「進捗を受け取る」ボタン→本物アカウントへの連携時に
  // webhookから送信する（createOrder時点のlineUserIdはLIFF・別プロバイダーで本物アカウントに届かないため）。

  // Google Sheets backup
  try {
    const { data: office } = await supabase
      .from('offices')
      .select('name')
      .eq('id', office_id)
      .single()

    await appendOrderToSheet({
      order_number: order.order_number,
      customer_name: customer.customer_name,
      customer_line_name: customer.customer_line_name || null,
      customer_email: customer.customer_email || '',
      customer_phone: customer.customer_phone || null,
      customer_birth_date: customer.customer_birth_date,
      customer_occupation: customer.customer_occupation,
      customer_prefecture: customer.customer_prefecture,
      customer_address: customer.customer_address || null,
      customer_not_invoice_issuer: customer.customer_not_invoice_issuer,
      invoice_issuer_number: customer.invoice_issuer_number || null,
      customer_identity_method: identityMethod,
      bank_name: customer.bank_name,
      bank_branch: customer.bank_branch,
      bank_account_type: customer.bank_account_type,
      bank_account_number: customer.bank_account_number,
      bank_account_holder: customer.bank_account_holder,
      total_amount,
      corporate: corporate ? { name: corporate.corporate_name, number: corporate.corporate_number || null, role: corporate.applicant_role } : null,
      office_name: office?.name || '',
      shipped_date: shipped_date || null,
      items: items.map((i) => ({
        product_name: i.product_name,
        unit_price: i.unit_price,
        quantity: i.quantity,
      })),
    })
  } catch (err) {
    console.error('[createOrder] Google Sheets backup error:', err)
  }

  await grantOrderAccess(tenantId, order.order_number)
  return { success: true, order_number: order.order_number, office_id, walk_in: walkIn }
  } catch (err) {
    console.error('[createOrder] エラー:', err)
    return { error: '申込の送信中にエラーが発生しました。少し待ってからもう一度お試しください' }
  }
}

export async function getOrders(
  status?: string,
  search?: string,
  page: number = 1,
  limit: number = 20
) {
  const supabase = await createClient()
  const offset = (page - 1) * limit

  let query = supabase
    .from('orders')
    .select('*, order_items(*)', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (status && status !== 'all') {
    query = query.eq('status', status)
  }

  if (search) {
    query = query.or(
      `order_number.ilike.%${search}%,customer_name.ilike.%${search}%`
    )
  }

  const { data, error, count } = await query
  if (error) throw new Error(error.message)
  return { orders: data, total: count || 0 }
}

export async function getOrder(id: string) {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('orders')
    .select('*, order_items(*), assignee:profiles!orders_assigned_to_fkey(*)')
    .eq('id', id)
    .single()

  if (error) throw new Error(error.message)
  return data
}

export async function getOrderStatusHistory(orderId: string) {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('order_status_history')
    .select('*, changer:profiles(*)')
    .eq('order_id', orderId)
    .order('changed_at', { ascending: true })

  if (error) throw new Error(error.message)
  return data
}

export async function updateOrderStatus(
  orderId: string,
  newStatus: OrderStatus,
  note?: string
) {
  const supabase = await createClient()

  // Get current order
  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('status')
    .eq('id', orderId)
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  // Validate transition
  const currentStatus = order.status as OrderStatus
  const allowedTransitions = STATUS_TRANSITIONS[currentStatus]
  if (!allowedTransitions.includes(newStatus)) {
    return { error: `${currentStatus}から${newStatus}への変更はできません` }
  }

  const { error } = await supabase
    .from('orders')
    .update({ status: newStatus })
    .eq('id', orderId)

  if (error) return { error: error.message }

  revalidatePath(`/admin/orders/${orderId}`)
  revalidatePath('/admin/orders')
  revalidatePath('/admin')
  return { success: true }
}

export async function approveOrder(orderId: string) {
  const supabase = await createClient()

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, status, customer_email, order_number, office_id, line_push_user_id, total_amount,tenant_id,line_user_id')
    .eq('id', orderId)
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  if(await squareOrder(order))return {error:'注文管理のLINE査定一覧から変更内容を確認してください。'}
  if (order.status !== '承認待ち') {
    return { error: 'この注文は承認待ちではありません' }
  }

  const { error } = await supabase
    .from('orders')
    .update({ status: '申込' })
    .eq('id', orderId)

  if (error) return { error: error.message }

  // 承認時のお客様への自動通知は廃止（査定状況のリッチメニューから確認してもらう）

  revalidatePath(`/admin/orders/${orderId}`)
  revalidatePath('/admin/orders')
  return { success: true }
}

// LIFF（LINEアプリ内）用: IDトークンを検証して本人の注文一覧＋ステータスを返す
// 完了画面用: LINE連携リンク（公式LINEを開き「連携 <署名トークン>」を定型文として送れる）
// お客様が送信すると、Webhookがその注文にLINE IDを紐付ける（自動返信はしない）
export async function getLineLinkUrl(orderNumber: string): Promise<string | null> {
  const tenantId = await requireTenantId()
  if (!await hasOrderAccess(tenantId, orderNumber)) return null
  const { signOrderNumber } = await import('@/lib/line')
  const { OFFICIAL_LINE_BASIC_ID } = await import('@/lib/constants')
  const token = signOrderNumber(orderNumber, tenantId)
  if (!token) return null
  const text = `連携 ${token}`
  return `https://line.me/R/oaMessage/${OFFICIAL_LINE_BASIC_ID}/?${encodeURIComponent(text)}`
}

// 検品完了時に減額があれば、LINE連携済みのお客様へ自動通知する（減額なし・未連携は何もしない）
// 減額時のお客様への自動通知は廃止（査定状況のリッチメニューから確認してもらう）。
// 呼び出し元を残したまま無効化しておく
export async function notifyReductionLine(_orderId: string) {
  return
}

// 手入力LINE連絡を素早く送れるよう、お客様のLINE表示名を返す（未連携・取得不可はnull）
export async function getOrderLineDisplayName(orderId: string): Promise<string | null> {
  const supabase = await createClient()
  const { data: order } = await supabase
    .from('orders')
    .select('line_push_user_id')
    .eq('id', orderId)
    .single()
  if (!order?.line_push_user_id) return null

  const { getLineProfile } = await import('@/lib/line')
  const profile = await getLineProfile(order.line_push_user_id)
  return profile?.displayName ?? null
}

// 本人のLINE IDを特定する（自前の署名トークン u= か、LIFFのIDトークンのどちらでも可）
async function resolveLineUserId(token: string): Promise<string | null> {
  const { verifyLineUserToken } = await import('@/lib/line')
  const own = verifyLineUserToken(token, await requireTenantId())
  if (own) return own
  const { verifyLineIdToken } = await import('@/lib/line-verify')
  const v = await verifyLineIdToken(token)
  return v?.userId ?? null
}

// 出所DB（東京/千葉）に応じたクライアントを返す。同じLINEアカウントで両拠点を受けるため横断する
function clientForDb(db?: string) {
  if (db === 'chiba') {
    const c = createChibaAdminClient()
    if (c) return c
  }
  return createAdminClient()
}

// For cross-provider LINE intake both IDs are set. Scope the guard to the postal tenants.
async function squareOrder(o:{tenant_id:string;line_user_id?:string|null;line_push_user_id?:string|null}){
  if(!o.line_user_id||!o.line_push_user_id)return false
  const {quadra,chiba}=await import('@/lib/square-line/estimate')
  return o.tenant_id===quadra||o.tenant_id===chiba
}
const editGuidance='公式LINEの「申込内容を確認・変更する」から変更申請してください。発送後はスタッフにご相談ください。'

export async function getMyOrdersByIdToken(idToken: string) {
  const userId = await resolveLineUserId(idToken)
  if (!userId) return []

  const cols =
    'id, tenant_id, line_push_user_id, order_number, status, total_amount, inspected_total_amount, inspection_discount, reduction_decision, tracking_number, office_id, created_at, paid_at, payment_method, payment_date, paid_amount, kyc_deferred, identity_verified_at, order_items(product_name, quantity, unit_price)'
  const fetchFrom = async (
    client: ReturnType<typeof createAdminClient>,
    db: 'tokyo' | 'chiba'
  ) => {
    try {
      const { data } = await client
        .from('orders')
        .select(cols)
        .eq('line_user_id', userId)
        .order('created_at', { ascending: false })
        .limit(50)
      const {editLink}=await import('@/lib/square-line/intake')
      return Promise.all((data ?? []).map(async ({id,tenant_id,line_push_user_id,...o})=>{
        const managed=await squareOrder({tenant_id,line_user_id:userId,line_push_user_id})
        return {...o,_db:db,managed,editUrl:managed&&o.status==='申込'&&!o.tracking_number?editLink(id):null}
      }))
    } catch {
      return []
    }
  }

  // 東京DB＋千葉DBを横断して本人の注文をまとめる（LINE本人IDは同一プロバイダーで共通）
  const primaryDb = process.env.NEXT_PUBLIC_SUPABASE_URL?.includes('fqbtulaerxrnekbkjlhu') ? 'chiba' : 'tokyo'
  const results = [...(await fetchFrom(createAdminClient(), primaryDb))]
  const chiba = createChibaAdminClient()
  if (chiba) results.push(...(await fetchFrom(chiba, 'chiba')))
  results.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  return results
}

// LIFF（LINEアプリ内）用: IDトークンで本人確認し、自分の注文の査定結果PDFを取得
/**
 * 査定結果PDFを開くための署名付きURL（パス部分）を返す。
 * LINEアプリ内ブラウザはblob URLの新規ウィンドウを開けず、
 * サーバー応答を待ってからwindow.openするとポップアップとしても弾かれるため、
 * 実URLへ遷移させる方式にしている。
 */
export async function createMyInspectionPdfLink(
  idToken: string,
  orderNumber: string,
  db?: string
) {
  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }

  const supabase = clientForDb(db)
  const { data: order } = await supabase
    .from('orders')
    .select('order_number, status')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  if (!['検品完了', '振込済', '振込確認済'].includes(order.status)) {
    return { error: '査定結果は検品完了後にご覧いただけます' }
  }

  const { createInspectionPdfToken } = await import('@/lib/pdf-link')
  const token = createInspectionPdfToken({ o: order.order_number, u: userId, db })
  return { path: `/api/my-orders/inspection-pdf?t=${encodeURIComponent(token)}` }
}

export async function getMyInspectionPdf(idToken: string, orderNumber: string, db?: string) {
  const { generateInspectionPdf } = await import('@/lib/pdf')
  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }

  const supabase = clientForDb(db)
  const { data: order } = await supabase
    .from('orders')
    .select('*, order_items(*)')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  // 査定結果は検品完了以降のみ
  if (!['検品完了', '振込済', '振込確認済'].includes(order.status)) {
    return { error: '査定結果は検品完了後にダウンロードできます' }
  }

  const pdfBuffer = await generateInspectionPdf(order, order.order_items ?? [])
  return {
    data: pdfBuffer.toString('base64'),
    filename: `査定結果_${order.order_number}.pdf`,
  }
}

// LIFF（LINEアプリ内）用: IDトークンで本人確認し、自分の注文に追跡番号を登録
export async function submitTrackingByIdToken(
  idToken: string,
  orderNumber: string,
  trackingNumber: string,
  db?: string
) {
  if (!orderNumber || !trackingNumber.trim()) {
    return { error: '追跡番号を入力してください' }
  }
  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }

  const supabase = clientForDb(db)
  // 本人のLINEに紐付いた注文であることを確認（他人の注文には登録できない）
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, tracking_number')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  if (order.status === '承認待ち') {
    return { error: 'この注文はまだ受付確認中です。確認後に追跡番号を登録してください。' }
  }

  const update: Record<string, unknown> =
    order.status === '申込'
      ? { tracking_number: trackingNumber.trim(), status: '発送済' }
      : {
          tracking_number: order.tracking_number
            ? `${order.tracking_number}\n${trackingNumber.trim()}`
            : trackingNumber.trim(),
        }

  const { data:savedTracking,error } = await supabase.from('orders').update(update).eq('id',order.id)
    .eq('status',order.status).select('id').maybeSingle()
  if(!savedTracking&&!error)return {error:'注文状況が変わりました。最新の案内をご確認ください。'}
  if (error) return { error: sanitizeError(error) }
  return { success: true }
}

// 検品完了後に減額があった注文で、お客様が「減額されても買取」か「着払いで返送」かを選ぶ
export async function submitReductionDecisionByIdToken(
  idToken: string,
  orderNumber: string,
  decision: 'accept_discount' | 'return_items',
  db?: string
) {
  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }

  const supabase = clientForDb(db)
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, inspection_discount, reduction_decision')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  if (order.status !== '検品完了') return { error: '検品完了後にお選びいただけます' }
  if (!order.inspection_discount || order.inspection_discount <= 0) return { error: 'この注文に減額はありません' }
  if (order.reduction_decision) return { error: 'すでに選択済みです' }

  const { error } = await supabase
    .from('orders')
    .update({ reduction_decision: decision, reduction_decided_at: new Date().toISOString() })
    .eq('id', order.id)
    .is('reduction_decision', null)
  if (error) return { error: sanitizeError(error) }
  return { success: true }
}

export async function getOrderByOrderNumber(orderNumber: string, idToken?: string) {
  // 公開追跡ページ用：テナント絞り込みを行う
  const tenantId = await requireTenantId()
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return null
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('orders')
    .select('id, order_number, status, tracking_number, office_id, customer_identity_method, kyc_deferred, identity_verified_at')
    .eq('order_number', orderNumber)
    .eq('tenant_id', tenantId)  // テナント境界を強制
    .single()

  if (error || !data) return null
  const {data:managed}=await supabase.from('orders').select('id').eq('tenant_id',tenantId).eq('id',data.id)
    .not('line_user_id','is',null).not('line_push_user_id','is',null).maybeSingle()
  return {...data,managed:!!managed}
}

export async function submitTrackingNumber(orderNumber: string, trackingNumber: string, idToken?: string) {
  if (!orderNumber || !trackingNumber) {
    return { error: '注文番号と追跡番号を入力してください' }
  }

  // 注文の本人確認を行ってから参照・更新する
  let tenantId: string
  try {
    tenantId = await requireTenantId()
  } catch {
    return { error: 'テナント情報の取得に失敗しました' }
  }
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return { error: '公式LINEの「査定状況」から本人確認してお開きください' }
  const supabase = createAdminClient()

  // テナント絞り込みで検索
  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, status, tracking_number')
    .eq('order_number', orderNumber)
    .eq('tenant_id', tenantId)  // テナント境界
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  if (order.status === '承認待ち') {
    return { error: 'この注文はまだ承認されていません。承認後に追跡番号を登録してください。' }
  }

  if (order.status === '申込') {
    const { data:savedTracking,error: updateError } = await supabase
      .from('orders')
      .update({
        tracking_number: trackingNumber,
        status: '発送済',
      })
      .eq('id', order.id)
      .eq('tenant_id', tenantId)  // 念のため二重チェック

      .eq('status','申込').select('id').maybeSingle()
    if(!savedTracking&&!updateError)return {error:'注文状況が変わりました。最新の案内をご確認ください。'}
    if (updateError) {
      return { error: sanitizeError(updateError) }
    }
    return { success: true }
  }

  if (order.tracking_number) {
    const existing = order.tracking_number as string
    const newValue = `${existing}\n${trackingNumber}`
    const { error: updateError } = await supabase
      .from('orders')
      .update({ tracking_number: newValue })
      .eq('id', order.id)
      .eq('tenant_id', tenantId)

    if (updateError) {
      return { error: sanitizeError(updateError) }
    }
    return { success: true }
  }

  return { error: 'この注文には追跡番号を追加できません' }
}

export async function addTrackingNumber(orderNumber: string, trackingNumber: string, idToken?: string) {
  if (!orderNumber || !trackingNumber) {
    return { error: '注文番号と追跡番号を入力してください' }
  }

  const tenantId = await requireTenantId()
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return { error: '公式LINEの「査定状況」から本人確認してお開きください' }
  const supabase = createAdminClient()

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, status, tracking_number')
    .eq('order_number', orderNumber)
    .eq('tenant_id', tenantId)
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  if (order.status === '申込'||order.status==='承認待ち') {
    return { error: 'この注文はまだ発送されていません' }
  }

  const existing = (order.tracking_number as string) || ''
  const newValue = existing ? `${existing}\n${trackingNumber}` : trackingNumber

  const { error: updateError } = await supabase
    .from('orders')
    .update({ tracking_number: newValue })
    .eq('id', order.id)
    .eq('tenant_id', tenantId)

  if (updateError) {
    return { error: `更新に失敗しました: ${updateError.message}` }
  }

  revalidatePath(`/admin/orders/${order.id}`)
  return { success: true }
}

export async function updateOrderNotes(orderId: string, notes: string) {
  const supabase = await createClient()
  const { error } = await supabase
    .from('orders')
    .update({ notes })
    .eq('id', orderId)

  if (error) return { error: error.message }

  revalidatePath(`/admin/orders/${orderId}`)
  return { success: true }
}

export async function getOrderWithItems(orderNumber: string, idToken?: string) {
  // 公開ページ（配送状況確認等）: テナント境界で絞り込む
  const tenantId = await requireTenantId()
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return null
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('orders')
    .select('order_number, order_items(product_id, product_name, unit_price, quantity)')
    .eq('order_number', orderNumber)
    .eq('tenant_id', tenantId)  // テナント境界
    .single()

  if (error || !data) return null
  return data
}

export async function getOrdersForCSV(year: number, month: number) {
  const supabase = await createClient()

  const startDate = `${year}-${String(month).padStart(2, '0')}-01`
  const nextMonth = month === 12 ? 1 : month + 1
  const nextYear = month === 12 ? year + 1 : year
  const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`

  const { data, error } = await supabase
    .from('orders')
    .select('*, order_items(*), office:offices(name)')
    .gte('created_at', startDate)
    .lt('created_at', endDate)
    .order('created_at', { ascending: true })

  if (error) throw new Error(error.message)
  return data
}

export async function updateOrderItems(
  orderNumber: string,
  items: { product_id: string; product_name: string; unit_price: number; quantity: number }[],
  idToken?: string
) {
  if (!items || items.length === 0) {
    return { error: '商品を1つ以上選択してください' }
  }

  const tenantId = await requireTenantId()
  if (!await hasOrderAccess(tenantId, orderNumber, idToken)) return { error: '公式LINEの「査定状況」から本人確認してお開きください' }
  const supabase = createAdminClient()

  // Fetch order
  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, status, tenant_id,line_user_id,line_push_user_id')
    .eq('order_number', orderNumber)
    .eq('tenant_id', tenantId)
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  if(await squareOrder(order))return {error:editGuidance}
  if (order.status !== '申込' && order.status !== '承認待ち') {
    return { error: '申込または承認待ちステータスの注文のみ編集できます' }
  }

  const { error } = await supabase.rpc('replace_owned_order_items', { p_tenant: tenantId, p_order: order.id, p_items: items })
  if (error) return { error: '商品・価格・数量が現在の受付条件と一致しません。画面を開き直してください' }
  return { success: true }
}

export async function updateOrderItemQuantities(
  orderId: string,
  items: { id: string; quantity: number; unit_price?: number }[]
) {
  const supabase = await createClient()

  // 各order_itemのquantity（および単価）を更新
  for (const item of items) {
    const updateData: { quantity: number; unit_price?: number } = { quantity: item.quantity }
    if (item.unit_price !== undefined) updateData.unit_price = item.unit_price
    const { error } = await supabase
      .from('order_items')
      .update(updateData)
      .eq('id', item.id)
      .eq('order_id', orderId)

    if (error) {
      return { error: `数量の更新に失敗しました: ${error.message}` }
    }
  }

  // 合計金額を再計算
  const { data: orderItems, error: fetchError } = await supabase
    .from('order_items')
    .select('unit_price, quantity')
    .eq('order_id', orderId)

  if (fetchError || !orderItems) {
    return { error: '明細の取得に失敗しました' }
  }

  const total_amount = orderItems.reduce(
    (sum, item) => sum + item.unit_price * item.quantity,
    0
  )

  const { error: updateError } = await supabase
    .from('orders')
    .update({ total_amount })
    .eq('id', orderId)

  if (updateError) {
    return { error: `合計金額の更新に失敗しました: ${updateError.message}` }
  }

  revalidatePath(`/admin/orders/${orderId}`)
  return { success: true }
}

export async function addOrderItem(
  orderId: string,
  item: { product_id: string; product_name: string; unit_price: number; quantity: number }
) {
  const supabase = await createClient()

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, status, tenant_id')
    .eq('id', orderId)
    .single()

  if (fetchError || !order) {
    return { error: '注文が見つかりません' }
  }

  if (!['申込', '発送済'].includes(order.status)) {
    return { error: '申込または発送済ステータスの注文のみ商品を追加できます' }
  }

  const { error: insertError } = await supabase
    .from('order_items')
    .insert({
      order_id: orderId,
      product_id: item.product_id,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      tenant_id: order.tenant_id,
    })

  if (insertError) {
    return { error: `商品の追加に失敗しました: ${insertError.message}` }
  }

  // 合計金額を再計算
  const { data: orderItems } = await supabase
    .from('order_items')
    .select('unit_price, quantity')
    .eq('order_id', orderId)

  if (orderItems) {
    const total_amount = orderItems.reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
    await supabase.from('orders').update({ total_amount }).eq('id', orderId)
  }

  // 持ち込み申込（商品なしで受付）に明細が入ったので「商品未入力」の目印を外す。
  // 合計の更新とは別に行い、失敗しても商品の追加は成功のままにする
  await supabase.from('orders').update({ items_pending: false }).eq('id', orderId).eq('items_pending', true)

  revalidatePath(`/admin/orders/${orderId}`)
  return { success: true }
}

export async function updateBuybackType(orderId: string, buybackType: BuybackType | null) {
  const supabase = await createClient()

  const { error } = await supabase
    .from('orders')
    .update({ buyback_type: buybackType })
    .eq('id', orderId)

  if (error) return { error: error.message }

  revalidatePath(`/admin/orders/${orderId}`)
  revalidatePath('/admin/orders')
  return { success: true }
}

export async function updateOrderOffice(orderId: string, officeId: string) {
  const supabase = await createClient()

  const { error } = await supabase
    .from('orders')
    .update({ office_id: officeId })
    .eq('id', orderId)

  if (error) return { error: error.message }

  revalidatePath(`/admin/orders/${orderId}`)
  revalidatePath('/admin/orders')
  return { success: true }
}

// 本人確認書類の同封忘れをお客様の公式LINEへ自動連絡する
// 認証済み管理画面から呼ばれる想定（RLSにより未認証は注文を取得できない）

export async function deleteOrder(orderId: string) {
  const currentUser = await getCurrentUser()
  if (!currentUser || !['admin', 'manager'].includes(currentUser.role)) {
    return { error: '管理者またはマネージャー権限が必要です' }
  }

  const supabase = await createClient()

  const { error } = await supabase
    .from('orders')
    .delete()
    .eq('id', orderId)

  if (error) {
    return { error: `削除に失敗しました: ${error.message}` }
  }

  revalidatePath('/admin/orders')
  revalidatePath('/admin')
  return { success: true }
}

// LIFF（LINEアプリ内）用: お客様が自分の注文に商品を後から追加する。
// 「あとで思い出した」「もう1箱送りたい」をスタッフを介さず反映できるようにするもの。
// 価格は申込時ではなく「追加した時点の買取価格」を使う（買取価格は日ごとに変わるため）。
const MY_ORDER_EDITABLE_STATUSES = ['承認待ち', '申込', '発送済']

export async function getMyOrderAddableProducts(
  idToken: string,
  orderNumber: string,
  db?: string
) {
  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }

  const supabase = clientForDb(db)
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, tenant_id,line_user_id,line_push_user_id')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  if(await squareOrder(order))return {error:editGuidance}
  if (!MY_ORDER_EDITABLE_STATUSES.includes(order.status)) {
    return { error: 'この注文はすでに検品が進んでいるため、商品を追加できません' }
  }

  const { data: products, error } = await supabase
    .from('products')
    .select('id, name, price, subcategory_id, category:categories(name), subcategory:subcategories(name)')
    .eq('tenant_id', order.tenant_id)
    .eq('is_active', true)
    .eq('show_in_price_list', true)
    .gt('price', 0)
    .order('sort_order')
    .order('name')

  if (error) return { error: sanitizeError(error) }

  return {
    products: (products ?? []).filter((p) => !isIndividual30thPikachu(p)).map((p) => {
      const category = p.category as unknown as { name: string } | null
      const subcategory = p.subcategory as unknown as { name: string } | null
      return {
        id: p.id,
        name: p.name,
        price: p.price,
        category_name: category?.name ?? '',
        subcategory_name: subcategory?.name ?? '',
      }
    }),
  }
}

export async function addMyOrderItems(
  idToken: string,
  orderNumber: string,
  items: { product_id: string; quantity: number }[],
  db?: string
) {
  if (!Array.isArray(items) || items.length === 0) return { error: '追加する商品を選択してください' }
  if (items.length > 50) return { error: '一度に追加できるのは50種類までです' }
  for (const it of items) {
    if (typeof it?.product_id !== 'string' || !Number.isSafeInteger(it?.quantity) || it.quantity < 1 || it.quantity > 9999) {
      return { error: '数量が正しくありません' }
    }
  }

  const userId = await resolveLineUserId(idToken)
  if (!userId) return { error: 'LINEの本人確認に失敗しました' }
  if (!await limitPublicRequest('my-order-add-items', 30, 3600)) {
    return { error: '操作が多すぎます。しばらくしてからお試しください' }
  }

  const supabase = clientForDb(db)
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, tenant_id,line_user_id,line_push_user_id')
    .eq('order_number', orderNumber)
    .eq('line_user_id', userId)
    .maybeSingle()

  if (!order) return { error: '注文が見つかりません' }
  if(await squareOrder(order))return {error:editGuidance}
  if (!MY_ORDER_EDITABLE_STATUSES.includes(order.status)) {
    return { error: 'この注文はすでに検品が進んでいるため、商品を追加できません' }
  }

  // 価格・受付状況はクライアントの申告を信用せず、必ずサーバー側の現在値を使う
  const ids = [...new Set(items.map((i) => i.product_id))]
  const { data: products } = await supabase
    .from('products')
    .select('id, name, price, subcategory_id')
    .eq('tenant_id', order.tenant_id)
    .eq('is_active', true)
    .eq('show_in_price_list', true)
    .gt('price', 0)
    .in('id', ids)

  const productMap = new Map((products ?? []).filter((p) => !isIndividual30thPikachu(p)).map((p) => [p.id, p]))
  if (productMap.size !== ids.length) {
    return { error: '受付停止中の商品が含まれています。画面を開き直してご確認ください' }
  }

  // PSA10はお一人様1枚まで（既存明細＋今回追加分の合計で判定）
  const { data: psaSubs } = await supabase.from('subcategories').select('id').eq('name', 'PSA10')
  const psaSubIds = new Set((psaSubs ?? []).map((s) => s.id))
  const psaIds = ids.filter((id) => psaSubIds.has(productMap.get(id)!.subcategory_id))
  if (psaIds.length > 0) {
    const { data: existing } = await supabase
      .from('order_items')
      .select('product_id, quantity')
      .eq('order_id', order.id)
      .in('product_id', psaIds)
    const already = new Map<string, number>()
    for (const e of existing ?? []) already.set(e.product_id, (already.get(e.product_id) ?? 0) + e.quantity)
    for (const it of items) {
      if (!psaSubIds.has(productMap.get(it.product_id)!.subcategory_id)) continue
      if ((already.get(it.product_id) ?? 0) + it.quantity > 1) {
        return { error: `PSA10商品はお一人様1枚までです（${productMap.get(it.product_id)!.name}）` }
      }
    }
  }

  // added_at を入れて「申込後に追加された明細」と分かるようにする
  const addedAt = new Date().toISOString()
  const rows = items.map((it) => {
    const p = productMap.get(it.product_id)!
    return {
      order_id: order.id,
      product_id: p.id,
      product_name: p.name,
      unit_price: p.price,
      quantity: it.quantity,
      tenant_id: order.tenant_id,
      added_at: addedAt,
    }
  })

  const { error: insertError } = await supabase.from('order_items').insert(rows)
  if (insertError) return { error: sanitizeError(insertError) }

  // 合計金額を再計算
  const { data: allItems } = await supabase
    .from('order_items')
    .select('unit_price, quantity')
    .eq('order_id', order.id)
  const total_amount = (allItems ?? []).reduce((sum, i) => sum + i.unit_price * i.quantity, 0)
  await supabase.from('orders').update({ total_amount }).eq('id', order.id)

  // 申込と同じく、PSA10は1枚入った時点で自動締切にする
  try {
    const addedPsaIds = ids.filter((id) => psaSubIds.has(productMap.get(id)!.subcategory_id))
    if (addedPsaIds.length > 0) {
      await supabase
        .from('products')
        .update({ show_in_price_list: false, auto_closed_at: new Date().toISOString() })
        .in('id', addedPsaIds)
        .eq('tenant_id', order.tenant_id)
    }
  } catch (e) {
    console.error('[addMyOrderItems] PSA10自動締切に失敗:', e)
  }

  revalidatePath('/admin/orders')
  return { success: true, total_amount }
}
