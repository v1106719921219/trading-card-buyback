import { z } from 'zod'
import { PREFECTURES } from '@/lib/constants'

export const orderItemSchema = z.object({
  product_id: z.string().uuid(),
  product_name: z.string().min(1),
  unit_price: z.number().int().min(0),
  quantity: z.number().int().min(1).max(9999),
})

// 本人確認はeKYC（顔写真＋写真付き身分証の撮影）のみ。以下の4種類に対応
export const IDENTITY_METHODS = [
  '運転免許証',
  'マイナンバーカード',
  '在留カード',
  'パスポート',
] as const

export const INVOICE_NUMBER_PATTERN = /^T[0-9]{13}$/

export const customerInfoSchema = z.object({
  customer_name: z.string().min(1, 'お名前を入力してください').max(100),
  customer_line_name: z.string().min(1, 'LINE登録名を入力してください').max(100),
  // メール入力は廃止（LINE一本化）。任意項目として残す
  customer_email: z.string().email().optional().or(z.literal('')),
  customer_phone: z.string().regex(/^[0-9-]{10,15}$/, '正しい電話番号を入力してください').optional().or(z.literal('')),
  customer_birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '生年月日を入力してください'),
  customer_occupation: z.string().min(1, '職業を入力してください').max(100),
  customer_prefecture: z.enum(PREFECTURES, { message: '都道府県を選択してください' }),
  customer_address: z.string().min(1, '住所を入力してください').max(500),
  customer_not_invoice_issuer: z.boolean(),
  invoice_issuer_number: z.string().trim().optional().or(z.literal('')).transform(v => v || null),
  // 本人確認方法はフォームでは選ばせず、eKYC撮影で選んだ種類を注文に反映する（任意）
  customer_identity_method: z.enum(IDENTITY_METHODS).optional().or(z.literal('')),
  bank_name: z.string().min(1, '銀行名を入力してください').max(100),
  bank_branch: z.string().min(1, '支店名を入力してください').max(100),
  bank_account_type: z.enum(['普通', '当座']),
  bank_account_number: z.string().regex(/^[0-9]{7,8}$/, '口座番号は7桁または8桁の数字で入力してください'),
  bank_account_holder: z.string().min(1, '口座名義を入力してください').max(100),
}).superRefine((v, ctx) => {
  // 適格請求書発行事業者「はい」のときは登録番号（T + 13桁）が必須
  if (!v.customer_not_invoice_issuer && !INVOICE_NUMBER_PATTERN.test(v.invoice_issuer_number ?? '')) {
    ctx.addIssue({ code: 'custom', path: ['invoice_issuer_number'], message: '適格請求書発行事業者の登録番号（T + 13桁の数字）を入力してください' })
  }
})

// 法人申込。申込者本人（代表者または従業員）の情報は customer_* に入り、ここは法人そのものの情報
export const corporateInfoSchema = z.object({
  corporate_name: z.string().trim().min(1, '法人名を入力してください').max(200),
  corporate_number: z.string().trim().regex(/^[0-9]{13}$/, '法人番号は13桁の数字で入力してください').optional().or(z.literal('')),
  corporate_prefecture: z.enum(PREFECTURES, { message: '法人の都道府県を選択してください' }),
  corporate_address: z.string().trim().min(1, '法人の住所を入力してください').max(500),
  applicant_role: z.enum(['representative', 'employee'], { message: 'お申し込みされる方を選択してください' }),
  // 今回アップロードした登記簿の登録ID。無い場合は、同じ法人で確認済みの登録を使う（2回目以降）
  registration_id: z.string().uuid().optional(),
})

export const createOrderSchema = z.object({
  // 通常は 1 つ以上必須。持ち込み用リンク（walk_in_token）のときだけ商品なしを許す（下の superRefine とサーバー側で検証）
  items: z.array(orderItemSchema).max(500),
  // スタッフが発行した持ち込み買取用リンクのトークン。有効なら商品なしで申込できる
  walk_in_token: z.string().max(2000).optional(),
  quote_token: z.string().max(1_000_000),
  customer: customerInfoSchema,
  corporate: corporateInfoSchema.optional(),
  customer_id: z.string().uuid().optional(),
  office_id: z.string().uuid('発送先事務所を選択してください'),
  shipped_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '発送日を入力してください').optional(),
  price_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  buyback_type: z.enum(['ar_quality', 'minimum_guarantee']).optional(),
  from_line: z.boolean().optional(),
  line_user_token: z.string().max(500).optional(),
  // LIFF（LINEアプリ内で開いた申込）のIDトークン。サーバーで検証してline_user_idを紐付ける
  line_id_token: z.string().max(4000).optional(),
  // 申込直前に撮影したeKYCのリクエストID（フォームから直接受け取り、メール照合を廃止）
  kyc_request_id: z.string().uuid().optional(),
  defer_kyc: z.boolean().optional(),
}).superRefine((v, ctx) => {
  if (!v.walk_in_token && v.items.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['items'], message: '商品を1つ以上選択してください' })
  }
})

export type CreateOrderInput = z.infer<typeof createOrderSchema>
export type OrderItemInput = z.infer<typeof orderItemSchema>
export type CustomerInfoInput = z.infer<typeof customerInfoSchema>
export type CorporateInfoInput = z.infer<typeof corporateInfoSchema>
