export type UserRole = 'admin' | 'manager' | 'staff'

export type OrderStatus = '承認待ち' | '申込' | '発送済' | '検品完了' | '振込済' | '振込確認済' | 'キャンセル' | '精算済'

export type BankAccountType = '普通' | '当座'

export type ReturnStatus = '返送待ち' | '返送済'
/** 支払予定。bank_transfer のときだけ振込対象。cash と undecided（残りの支払方法が未定）は振込対象外 */
export type PlannedPaymentMethod = 'bank_transfer' | 'cash' | 'undecided'

export type InspectionStatus = '問題あり'

export type BuybackType = 'ar_quality' | 'minimum_guarantee'

export interface Profile {
  is_active?: boolean
  id: string
  email: string
  display_name: string
  role: UserRole
  office_id: string | null
  created_at: string
  updated_at: string
  // joined
  office?: Office
}

export interface Category {
  id: string
  name: string
  sort_order: number
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface Subcategory {
  id: string
  category_id: string
  name: string
  sort_order: number
  is_active: boolean
  created_at: string
  updated_at: string
  // joined
  category?: Category
}

export interface Product {
  id: string
  category_id: string
  subcategory_id: string | null
  base_product_id: string | null
  name: string
  model_number: string | null
  set_number: string | null
  price: number
  price_no_shrink: number | null
  is_active: boolean
  show_in_price_list: boolean
  sort_order: number
  image_url: string | null
  wanted_quantity: number
  snkrdunk_url: string | null
  market_price: number | null
  market_listing_count: number | null
  market_top5_prices: number[] | null
  market_price_updated_at: string | null
  market_reference?: { label: string; url: string; checked_at: string } | null
  auto_closed_at: string | null
  created_at: string
  updated_at: string
  // joined
  category?: Category
  subcategory?: Subcategory
}

export interface ProductPriceHistory {
  id: string
  product_id: string
  old_price: number
  new_price: number
  changed_by: string | null
  changed_at: string
  // joined
  product?: Product
  changer?: Profile
}

export interface Order {
  settlement_order_numbers?: string[]
  settled_at?: string | null
  id: string
  order_number: string
  status: OrderStatus
  customer_name: string
  customer_email: string
  customer_phone: string | null
  customer_address: string | null
  customer_prefecture: string | null
  bank_name: string | null
  bank_branch: string | null
  bank_account_type: BankAccountType | null
  bank_account_number: string | null
  bank_account_holder: string | null
  bank_verified: boolean
  bank_verified_stage: '発送済' | '検品完了' | null
  payment_checked: boolean
  total_amount: number
  inspected_total_amount: number | null
  inspection_discount: number
  inspection_notes: string | null
  /** 減額があった注文で、お客様が選んだ対応。未選択はnull */
  reduction_decision: 'accept_discount' | 'return_items' | null
  reduction_decided_at: string | null
  inspected_by: string | null
  inspected_by_name: string | null
  kyc_request_id: string | null
  kyc_deferred?: boolean
  identity_verified_at: string | null
  shipped_date: string | null
  tracking_number: string | null
  // ヤマト追跡の自動チェック結果（キー=数字のみの追跡番号）。cronが更新する
  tracking_statuses: Record<
    string,
    { status: string; summary?: string | null; last_event?: string | null; checked_at: string }
  > | null
  notes: string | null
  customer_line_name: string | null
  line_user_id: string | null
  line_push_user_id: string | null
  // LINEチェックインの受付票を、POS側が自動印刷済みか（docs/pos/design.md 6.3 節）
  ticket_printed_at?: string | null
  /** お客様が自分で入力して作った受付の入口。kiosk: 店頭の受付用の端末 */
  checkin_source?: 'kiosk' | null
  // 高額取引の遠隔承認（docs/pos/design.md 2.3 節・11 章。店舗POS専用）
  high_value_approval_status?: 'pending' | 'approved' | null
  high_value_approval_requested_at?: string | null
  high_value_approved_at?: string | null
  high_value_approved_by?: string | null
  id_reminder_sent_at: string | null
  customer_birth_date: string | null
  customer_occupation: string | null
  customer_not_invoice_issuer: boolean
  invoice_issuer_number: string | null
  customer_identity_method: string | null
  customer_id: string | null
  // 法人申込（通販買取）。個人の申込・未対応の DB では undefined / 'individual'
  applicant_type?: 'individual' | 'corporate'
  corporate_registration_id?: string | null
  corporate_name?: string | null
  corporate_number?: string | null
  corporate_prefecture?: string | null
  corporate_address?: string | null
  corporate_applicant_role?: 'representative' | 'employee' | null
  // 登記簿を確認済みにした日時。法人申込はこれが入るまで支払えない
  corporate_verified_at?: string | null
  office_id: string | null
  return_status: ReturnStatus | null
  return_tracking_number: string | null
  inspection_status: InspectionStatus | null
  buyback_type: BuybackType | null
  arrival_date: string | null
  price_date: string | null
  assigned_to: string | null
  planned_payment_method?: PlannedPaymentMethod
  planned_payment_note?: string | null
  /** 持ち込み用リンクから商品なしで申込され、まだ明細が入っていない */
  items_pending?: boolean
  /** 明細を作るときに貼り付けた LINE のやりとり（合意内容の記録） */
  line_chat_note?: string | null
  payment_method?: 'bank_transfer' | 'cash' | 'mixed' | null
  paid_amount?: number
  bank_paid_amount?: number
  bank_payment_count?: number
  payment_date?: string | null
  paid_at: string | null
  /** online: 通販の申込（既定）。store: 店頭買取（POS） */
  channel?: 'online' | 'store'
  store_customer_id?: string | null
  intake_count?: number | null
  intake_kind?: 'singles' | 'bulk' | 'both' | null
  tenant_id: string
  created_at: string
  updated_at: string
  // joined
  order_items?: OrderItem[]
  store_customer?: StoreCustomer | null
  assignee?: Profile
  customer?: Customer
  office?: Office
}

export interface PosPricing {
  base: number
  mode: 'yen' | 'percent'
  adjustment: number
}

export interface OrderItem {
  /** 受付時の基準単価と、状態を反映した後に適用する1枚あたりの増減。 */
  pos_pricing?: PosPricing | null
  psa_cert_numbers?: string[]
  inspection_cost_bands?: import('@/lib/inspection-costs').InspectionCostBand[]
  products?: { subcategories?: { name: string } | null } | null
  id: string
  order_id: string
  product_id: string | null
  product_name: string
  unit_price: number
  quantity: number
  inspected_quantity: number | null
  /** 申込後に追加された明細の追加時刻。NULLなら申込時の明細 */
  added_at?: string | null
  returned_quantity: number | null
  /** 店頭査定: 状態ランク（condition_ranks.code） */
  condition_rank?: string | null
  /** 店頭査定: まとめ買取の価格帯 */
  price_band_id?: string | null
  /** 店頭査定: ランク適用前の価格表の単価 */
  list_price?: number | null
  catalog_product_id?: string | null
  store_product_id?: string | null
  /** 店頭査定: ランク外の減額理由 */
  deduction_reason?: string | null
  created_at: string
}

/** 店頭の来店客（docs/pos/design.md 5.2 節）。会員アカウントの Customer とは別 */
export interface StoreCustomer {
  id: string
  tenant_id: string
  name: string
  name_kana: string | null
  phone: string | null
  phone_normalized?: string | null
  address: string | null
  birth_date: string | null
  occupation: string | null
  last_document_type: string | null
  last_verified_at: string | null
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

/** 店舗の状態ランク表 */
export interface ConditionRank {
  id: string
  tenant_id: string
  code: string
  label: string
  /** 価格表の単価に掛ける率。null は個別入力 */
  rate: number | null
  description: string | null
  sample_image_path: string | null
  sort_order: number
  is_active: boolean
}

/** 安価カードの価格帯 */
export interface PriceBand {
  id: string
  tenant_id: string
  label: string
  buy_price: number
  sell_price: number | null
  sleeve_color: string | null
  barcode: string | null
  /** 価格帯の在庫枚数（理論値。実数とのずれは調整で直す） */
  stock_quantity?: number
  sort_order: number
  is_active: boolean
}

export type InventoryAllocation = 'pending' | 'store' | 'transfer'
export type InventoryStatus = 'in_stock' | 'sold' | 'written_off' | 'transferred' | 'banded' | 'oripa'

/** 店舗の在庫（段階 2） */
export interface InventoryItem {
  id: string
  tenant_id: string
  product_id: string | null
  name: string
  model_number: string | null
  condition_rank: string | null
  psa_cert_number: string | null
  barcode: string
  source: 'buyback' | 'opened_box' | 'transfer_in' | 'manual'
  source_order_item_id: string | null
  source_order_id: string | null
  parent_item_id: string | null
  cost: number
  sale_price: number | null
  quantity: number
  allocation: InventoryAllocation
  status: InventoryStatus
  notes: string | null
  created_at: string
  updated_at: string
}

/** 棚卸し（docs/pos/design.md 6.4 節） */
export interface Stocktake {
  id: string
  tenant_id: string
  status: 'open' | 'confirmed' | 'cancelled'
  note: string | null
  started_by_name: string | null
  started_at: string
  closed_by_name: string | null
  closed_at: string | null
  line_count: number
  counted_count: number
  diff_count: number
  diff_quantity: number
  diff_cost: number
}

export interface StocktakeLine {
  id: string
  tenant_id: string
  stocktake_id: string
  kind: 'item' | 'band'
  inventory_item_id: string | null
  price_band_id: string | null
  position: number
  name: string
  detail: string | null
  barcode: string | null
  allocation: string | null
  unit_cost: number
  sale_price: number | null
  expected_quantity: number
  counted_quantity: number | null
  reason: string | null
  counted_by_name: string | null
  counted_at: string | null
  applied_diff: number | null
  has_diff: boolean
}

/** 店頭販売 */
export interface Sale {
  id: string
  tenant_id: string
  sale_number: string
  total: number
  tax_amount: number
  tendered: number
  change_due: number
  register_session_id: string
  sold_by: string | null
  sold_by_name: string | null
  voided_at: string | null
  voided_by_name: string | null
  void_reason: string | null
  void_register_session_id: string | null
  /** 返品・取消で返金した合計 */
  refunded_total: number
  created_at: string
}

/** 販売の返品（1 回ごと） */
export interface SaleReturn {
  id: string
  tenant_id: string
  sale_id: string
  register_session_id: string
  amount: number
  reason: string
  lines: { sale_item_id: string; name: string; quantity: number; unit_price: number }[]
  returned_by_name: string | null
  created_at: string
}

export interface SaleItem {
  id: string
  sale_id: string
  inventory_item_id: string | null
  price_band_id: string | null
  name: string
  quantity: number
  /** うち返品済みの数量 */
  returned_quantity: number
  unit_price: number
  unit_cost: number
  tax_rate: number
}

/** 店頭の本人確認 */
export interface StoreIdentityCheck {
  id: string
  tenant_id: string
  order_id: string
  customer_id: string | null
  method: 'id_document' | 'handwritten'
  document_type: string | null
  name: string
  address: string
  birth_date: string
  occupation: string
  age_at_check: number
  front_image_path: string | null
  handwritten_image_path: string | null
  /** 18 歳未満のときの保護者同意（age_at_check < 18 なら氏名・続柄・署名が必須） */
  guardian_name: string | null
  guardian_relation: string | null
  guardian_document_type: string | null
  guardian_image_path: string | null
  guardian_signature_path: string | null
  verified_by: string | null
  verified_at: string
  revoked_at: string | null
  revoked_by: string | null
  revoke_reason: string | null
}

/** 申込書兼受領書 */
export interface StoreAgreement {
  id: string
  tenant_id: string
  order_id: string
  template_version: string
  content_snapshot: Record<string, unknown>
  signature_path: string
  pdf_path: string | null
  signed_at: string
  witnessed_by: string | null
  voided_at: string | null
  void_reason: string | null
}

/** 古物台帳（追記のみ） */
export interface KobutsuLedgerEntry {
  id: string
  tenant_id: string
  order_id: string | null
  sale_id: string | null
  transaction_type: 'purchase' | 'sale'
  transacted_on: string
  items: { name: string; quantity: number; unit_price: number; amount: number; features: string[] }[]
  total_amount: number
  counterparty_name: string
  counterparty_address: string
  counterparty_occupation: string
  counterparty_age: number
  identity_method: string
  recorded_by: string | null
  recorded_by_name: string | null
  recorded_at: string
}

/** レジの開局〜閉局 */
export interface RegisterSession {
  id: string
  tenant_id: string
  opened_at: string
  opened_by: string | null
  opening_float: number
  operator_name: string | null
  closed_at: string | null
  closed_by: string | null
  expected_cash: number | null
  counted_cash: number | null
  /** 締めで数えた金種。{ pieces: { 額面: バラの枚数 }, rolls: { 額面: 棒金の本数 } } */
  counted_denominations: { pieces: Record<string, number>; rolls: Record<string, number> } | null
  /** 締めでレジから回収した額 */
  withdrawn_amount: number | null
  /** 締めでレジに残した額（翌日の釣銭準備金） */
  carry_over_float: number | null
  difference: number | null
  notes: string | null
  created_at: string
}

/** 営業中の途中点検（時間帯ごとに札だけ数えた記録） */
export interface RegisterSpotCount {
  id: string
  tenant_id: string
  register_session_id: string
  /** 時間帯（日本時間の「時」） */
  slot_hour: number
  /** 札の枚数。{ 額面: 枚数 } */
  bills: Record<string, number>
  amount: number
  /** 記録した時点の理論残高（硬貨を含む。参考値） */
  expected_cash: number | null
  note: string | null
  counted_by_name: string | null
  created_by: string | null
  created_at: string
}

export interface CashMovement {
  id: string
  tenant_id: string
  register_session_id: string
  kind: 'in' | 'out'
  category: 'change' | 'other_in' | 'expense' | 'pickup' | 'other_out' | null
  amount: number
  reason: string
  denominations: { pieces: Record<string, number>; rolls: Record<string, number> } | null
  created_by: string | null
  created_at: string
}

export interface OrderStatusHistory {
  id: string
  order_id: string
  old_status: OrderStatus | null
  new_status: OrderStatus
  changed_by: string | null
  note: string | null
  changed_at: string
  // joined
  changer?: Profile
}

export interface Customer {
  id: string
  email: string
  name: string
  phone: string | null
  address: string | null
  bank_name: string | null
  bank_branch: string | null
  bank_account_type: BankAccountType | null
  bank_account_number: string | null
  bank_account_holder: string | null
  line_name: string | null
  birth_date: string | null
  occupation: string | null
  not_invoice_issuer: boolean
  invoice_issuer_number: string | null
  identity_method: string | null
  created_at: string
  updated_at: string
}

export interface Office {
  id: string
  name: string
  postal_code: string
  address: string
  phone: string
  is_active: boolean
  sort_order: number
  created_at: string
  updated_at: string
}

export interface AppSetting {
  key: string
  value: string
  description: string | null
  updated_at: string
}

export interface OrderPayment {
  id: string
  method: 'cash' | 'bank_transfer'
  amount: number
  paid_on: string
  created_at: string
  voided_at: string | null
  void_reason: string | null
  signature_path: string | null
}
