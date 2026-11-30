/**
 * 価格表にない商品の追加申請（docs/pos/design.md 6.8 節）の純粋な検証と表示。
 * 現場が査定中に仮作成 → 買取はそのまま進む → 管理者が名前・型番を確かめて承認／却下。
 */

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string }

export type StoreProductStatus = 'pending' | 'approved' | 'rejected'

export const STORE_PRODUCT_STATUS_LABELS: Record<StoreProductStatus, string> = {
  pending: '申請中',
  approved: '登録済み',
  rejected: '却下',
}

export function isStoreProductStatus(v: unknown): v is StoreProductStatus {
  return v === 'pending' || v === 'approved' || v === 'rejected'
}

export interface StoreProductInput {
  name: string
  model_number: string
  buy_price: string | number
}

export interface StoreProductValue {
  name: string
  model_number: string | null
  buy_price: number
}

const clean = (s: unknown) => (typeof s === 'string' ? s.normalize('NFKC').replace(/\s+/g, ' ').trim() : '')

/** 商品名・型番・買取価格。申請のときも、管理者が直すときも同じ規則 */
export function validateStoreProduct(input: StoreProductInput): Validation<StoreProductValue> {
  const name = clean(input.name)
  if (!name) return { ok: false, error: '商品名を入力してください' }
  if (name.length > 200) return { ok: false, error: '商品名は 200 文字以内で入力してください' }
  const model = clean(input.model_number)
  if (model.length > 100) return { ok: false, error: '型番は 100 文字以内で入力してください' }
  const raw = typeof input.buy_price === 'number' ? String(input.buy_price) : clean(input.buy_price).replace(/[,円]/g, '')
  if (!/^\d+$/.test(raw)) return { ok: false, error: '買取価格は 0 以上の整数（円）で入力してください' }
  const buy_price = Number(raw)
  if (!Number.isSafeInteger(buy_price) || buy_price > 100_000_000) return { ok: false, error: '買取価格が大きすぎます' }
  return { ok: true, value: { name, model_number: model || null, buy_price } }
}

/** 在庫を振り分けてよいか。申請中の商品から入った在庫は、管理者の確認が済むまで止める */
export function isHeldForNameCheck(status: string | null | undefined): boolean {
  return status === 'pending'
}

export const NAME_CHECK_HOLD_MESSAGE = 'この在庫は名前確認待ちです。管理者が追加申請を確認すると振り分けできます'

/** 確認のとき、申請時の名前・型番から変わったところを 1 行で（監査ログ・一覧の表示用） */
export function describeReviewChanges(
  before: { name: string; model_number: string | null; buy_price: number },
  after: StoreProductValue,
): string[] {
  const changes: string[] = []
  if (before.name !== after.name) changes.push(`商品名: ${before.name} → ${after.name}`)
  if ((before.model_number ?? '') !== (after.model_number ?? '')) changes.push(`型番: ${before.model_number || 'なし'} → ${after.model_number || 'なし'}`)
  if (before.buy_price !== after.buy_price) changes.push(`買取価格: ${before.buy_price} 円 → ${after.buy_price} 円`)
  return changes
}
