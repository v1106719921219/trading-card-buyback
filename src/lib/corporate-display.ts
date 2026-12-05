// 法人申込の表示用（画面・CSV・PDF 共通）。個人の申込や、法人申込に未対応の DB の注文では applicant_type が無い
type CorporateOrderFields = {
  applicant_type?: 'individual' | 'corporate' | null
  corporate_name?: string | null
  corporate_verified_at?: string | null
  corporate_applicant_role?: 'representative' | 'employee' | null
  customer_name?: string | null
}

export function isCorporateOrder(order: CorporateOrderFields) {
  return order.applicant_type === 'corporate'
}

// 登記簿が未確認の法人申込（支払いできない）
export function corporateUnverified(order: CorporateOrderFields) {
  return isCorporateOrder(order) && !order.corporate_verified_at
}

export function corporateRoleLabel(role: 'representative' | 'employee' | null | undefined) {
  return role === 'employee' ? '従業員' : '代表者'
}

// CSV など 1 つの欄に入れる名前: 「法人名（申込者名）」
export function orderPartyName(order: CorporateOrderFields) {
  return isCorporateOrder(order) && order.corporate_name ? `${order.corporate_name}（${order.customer_name ?? ''}）` : order.customer_name ?? ''
}
