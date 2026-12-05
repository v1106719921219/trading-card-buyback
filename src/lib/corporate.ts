import 'server-only'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { grantOrderAccess, hasOrderAccess } from '@/lib/order-access'

// 法人申込（通販買取）の共通処理。登記簿の画像は kyc-documents バケットの <tenant>/corporate/<登録ID>/ に置く。
const BUCKET = 'kyc-documents'
export const MAX_REGISTRY_FILE_BYTES = 10 * 1024 * 1024
export const MAX_REGISTRY_FILES = 6
// 差し戻し後の再提出を含めた、1 つの登録に保存できる総数
export const MAX_REGISTRY_FILES_TOTAL = 24

export type CorporateRegistrationStatus = 'draft' | 'pending' | 'approved' | 'rejected'

// 全角半角・空白の違いは同じ内容として扱う（「同じ法人か」の判定用）
export function normalizeCorporateText(value: string | null | undefined) {
  return (value ?? '').normalize('NFKC').replace(/[\s　]/g, '')
}

export function sameCorporate(
  a: { corporate_name: string; prefecture: string; address: string },
  b: { corporate_name: string; prefecture: string; address: string },
) {
  return normalizeCorporateText(a.corporate_name) === normalizeCorporateText(b.corporate_name)
    && normalizeCorporateText(a.prefecture) === normalizeCorporateText(b.prefecture)
    && normalizeCorporateText(a.address) === normalizeCorporateText(b.address)
}

// 申込中（注文がまだ無い）の登記簿の登録に対する操作権。作成した端末にだけ短時間の Cookie を渡す
export async function grantCorporateAccess(tenantId: string, registrationId: string) {
  await grantOrderAccess(tenantId, 'corp:' + registrationId, 2 * 3600)
}
export async function hasCorporateAccess(tenantId: string, registrationId: string) {
  return hasOrderAccess(tenantId, 'corp:' + registrationId)
}

// 同じ LINE 本人が、同じ法人名・同じ住所で確認済みにした登録（2 回目以降のアップロード省略に使う）
export async function findApprovedCorporateRegistration(
  db: SupabaseClient, tenantId: string, lineUserId: string,
  corporate: { corporate_name: string; prefecture: string; address: string },
): Promise<{ id: string } | null> {
  const { data, error } = await db.from('corporate_registrations')
    .select('id, corporate_name, prefecture, address')
    .eq('tenant_id', tenantId).eq('line_user_id', lineUserId).eq('status', 'approved')
    .order('reviewed_at', { ascending: false }).limit(50)
  if (error || !data) return null
  const found = data.find((r) => sameCorporate(r, corporate))
  return found ? { id: found.id } : null
}

export async function uploadCorporateRegistryImage(tenantId: string, registrationId: string, file: Buffer) {
  const path = `${tenantId}/corporate/${registrationId}/registry-${randomUUID()}.jpg`
  const { error } = await createAdminClient().storage.from(BUCKET).upload(path, file, { contentType: 'image/jpeg', upsert: false })
  if (error) {
    console.error('[Corporate] Registry upload error:', error)
    return { path: '', error: 'ファイルのアップロードに失敗しました' }
  }
  return { path, error: null }
}

// 従業員（担当者）の名刺（任意）。注文ごとに <tenant>/corporate/cards/<注文ID>/ に置く
export const MAX_BUSINESS_CARD_FILES = 2
export async function uploadBusinessCardImage(tenantId: string, orderId: string, file: Buffer) {
  const path = `${tenantId}/corporate/cards/${orderId}/card-${randomUUID()}.jpg`
  const { error } = await createAdminClient().storage.from(BUCKET).upload(path, file, { contentType: 'image/jpeg', upsert: false })
  if (error) {
    console.error('[Corporate] Business card upload error:', error)
    return { path: '', error: 'ファイルのアップロードに失敗しました' }
  }
  return { path, error: null }
}

export async function removeCorporateRegistryImage(path: string) {
  await createAdminClient().storage.from(BUCKET).remove([path]).catch(() => {})
}

export type CorporatePrefill = {
  corporate_name: string
  corporate_number: string | null
  corporate_prefecture: string
  corporate_address: string
  corporate_applicant_role: 'representative' | 'employee'
}

// 直近の注文が法人申込なら、その法人情報を返す（申込フォームの自動入力用）。
// 法人申込に未対応の DB では列が無くエラーになるので、その場合は null（個人として扱う）
export async function lookupCorporatePrefill(db: SupabaseClient, tenantId: string, lineUserId: string): Promise<CorporatePrefill | null> {
  try {
    const { data, error } = await db.from('orders')
      .select('applicant_type, corporate_name, corporate_number, corporate_prefecture, corporate_address, corporate_applicant_role')
      .eq('line_user_id', lineUserId).eq('tenant_id', tenantId)
      .not('customer_name', 'ilike', '【テスト】%')
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (error || !data || data.applicant_type !== 'corporate' || !data.corporate_name) return null
    return {
      corporate_name: data.corporate_name, corporate_number: data.corporate_number ?? null,
      corporate_prefecture: data.corporate_prefecture ?? '', corporate_address: data.corporate_address ?? '',
      corporate_applicant_role: data.corporate_applicant_role === 'employee' ? 'employee' : 'representative',
    }
  } catch {
    return null
  }
}
