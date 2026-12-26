'use server'

import { requireRole } from '@/lib/security'
import { requireTenantId } from '@/lib/tenant'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getMfTransactions, isMfConnected, type MFTransaction } from '@/lib/mf'
import { bankTransferAmount } from '@/lib/payment-display'

export interface ReconciliationOrder {
  id: string
  orderNumber: string
  customerName: string
  bankAccountHolder: string | null
  amount: number
  paidDate: string // 振込済にした日 (YYYY-MM-DD)
  status: string
}

export type MatchType = 'matched' | 'name_mismatch' | 'unmatched'

/** 振込が 2 回以上に分かれた注文の、振込 1 回分の照合結果 */
export interface MatchPart {
  paidOn: string
  amount: number
  mfTransaction: MFTransaction | null
  matchType: MatchType
}

export interface MatchResult {
  order: ReconciliationOrder
  mfTransaction: MFTransaction | null
  matchType: MatchType
  nameMatchedButUsed?: boolean
  /** 振込が 2 回以上の注文だけ入る。matchType は全回のうち一番悪い結果 */
  parts?: MatchPart[]
}

export interface DuplicateSuspect {
  order: ReconciliationOrder
  mfTransaction: MFTransaction // 紐付け済みとは別の、同名義・同額のMF出金
}

export interface ReconciliationResult {
  matches: MatchResult[]
  duplicateSuspects: DuplicateSuspect[] // 二重振込疑い
  unmatchedMfTransactions: MFTransaction[] // 注文と紐付かなかったMF出金（振込系のみ）
  summary: {
    total: number
    matched: number
    nameMismatch: number
    unmatched: number
    duplicateSuspects: number
  }
}

// 小書きカナ→大文字カナ（銀行明細では「リョウタ」が「リヨウタ」になるため）
const SMALL_KANA_MAP: Record<string, string> = {
  ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ',
  ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ッ: 'ツ', ヮ: 'ワ',
  ヵ: 'カ', ヶ: 'ケ',
}

// カタカナに酷似した漢字→カタカナ（顧客が「ウメタ二(漢数字)ヨウヘイ」のように誤入力するため）
const KANJI_LOOKALIKE_MAP: Record<string, string> = {
  二: 'ニ', 力: 'カ', 工: 'エ', 口: 'ロ', 卜: 'ト', 夕: 'タ', 千: 'チ', 八: 'ハ',
}

/** 銀行名義照合用にカナ正規化（半角カナ→全角・ひらがな→カタカナ・小書き→大文字・カナ英数字以外除去） */
function normalizeName(s: string | null | undefined): string {
  if (!s) return ''
  let t = s.normalize('NFKC') // 半角カナ→全角カナ、濁点合成、全角英数→半角
  // ひらがな→カタカナ
  t = t.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
  // 小書きカナ→大文字カナ
  t = t.replace(/[ァィゥェォャュョッヮヵヶ]/g, (ch) => SMALL_KANA_MAP[ch] ?? ch)
  // カタカナ酷似漢字→カタカナ（誤入力対策）
  t = t.replace(/[二力工口卜夕千八]/g, (ch) => KANJI_LOOKALIKE_MAP[ch] ?? ch)
  // カタカナ・英数字のみ残す（長音符・中点・スペース・株式会社等の漢字は除去）
  t = t.replace(/[^\u30A1-\u30F6A-Za-z0-9]/g, '')
  return t.toUpperCase()
}

function namesMatch(orderName: string, mfText: string): boolean {
  if (!orderName || !mfText) return false
  return mfText.includes(orderName) || orderName.includes(mfText)
}

async function requireAdmin() {
  const { error } = await requireRole(['admin', 'manager'])
  if (error) throw new Error(error)
}

export type MfStatus = 'unconfigured' | 'disconnected' | 'connected'

export async function getMfConnectionStatus(): Promise<MfStatus> {
  await requireAdmin()
  // MF環境変数がない環境（千葉など）はMF照合機能自体を無効にする
  if (!process.env.MF_CLIENT_ID || !process.env.MF_CLIENT_SECRET || !process.env.MF_REDIRECT_URI) {
    return 'unconfigured'
  }
  return (await isMfConnected()) ? 'connected' : 'disconnected'
}

/**
 * 指定した注文（振込確認ページに表示中の振込済注文）とMF銀行明細を突合する。
 * 期間は対象注文の振込日から自動決定（最古の振込日〜今日+3日バッファ）。
 */
export async function reconcileMfForOrders(
  orderIds: string[]
): Promise<ReconciliationResult | { error: string }> {
  try {
    await requireAdmin()
    if (orderIds.length === 0) return { error: '照合対象の注文がありません' }
    const supabase = createAdminClient()

    const { data: orders, error: ordersError } = await supabase
      .from('orders')
      .select('id, order_number, customer_name, bank_account_holder, total_amount, inspected_total_amount, inspection_discount, bank_paid_amount, bank_payment_count, status, updated_at, payment_date')
      .in('id', orderIds)
      // 現金併用（mixed）も対象。照合するのは振込した分だけ（bankTransferAmount）。
      // 振込が 2 回以上に分かれた注文は、振込 1 回ごとに明細と突き合わせる（下の splitMap）
      .or('payment_method.is.null,payment_method.in.(bank_transfer,mixed)')
      .eq('tenant_id', await requireTenantId())

    if (ordersError) return { error: `注文の取得に失敗しました: ${ordersError.message}` }

    // 振込日は支払履歴の振込記録（現金の日付と混ざらない）を最優先にする
    const bankPaidOnMap = new Map<string, string>()
    // 振込が 2 回以上の注文: 注文 ID → 振込 1 回ごとの日付と金額（古い順）
    const splitMap = new Map<string, { paidOn: string; amount: number }[]>()
    if ((orders?.length ?? 0) > 0) {
      const { data: bankPayments, error: paymentsError } = await supabase
        .from('order_payments')
        .select('order_id, paid_on, amount, created_at')
        .eq('method', 'bank_transfer')
        .is('voided_at', null)
        .in('order_id', orders?.map(o => o.id) ?? [])
        .order('paid_on', { ascending: true })
        .order('created_at', { ascending: true })
      if (paymentsError) return { error: `支払履歴の取得に失敗しました: ${paymentsError.message}` }
      const byOrder = new Map<string, { paidOn: string; amount: number }[]>()
      for (const p of bankPayments ?? []) {
        bankPaidOnMap.set(p.order_id, p.paid_on)
        byOrder.set(p.order_id, [...(byOrder.get(p.order_id) ?? []), { paidOn: p.paid_on, amount: Number(p.amount) }])
      }
      for (const o of orders ?? []) {
        if (Number(o.bank_payment_count) < 2) continue
        const parts = byOrder.get(o.id) ?? []
        // 支払履歴と注文の集計が合わないときは、照合せずに止める（誤った「一致」を出さない）
        if (parts.length !== Number(o.bank_payment_count) || parts.reduce((sum, p) => sum + p.amount, 0) !== Number(o.bank_paid_amount)) {
          return { error: `${o.order_number} の支払履歴を確認できません。注文詳細の支払履歴をご確認ください` }
        }
        splitMap.set(o.id, parts)
      }
    }

    // 2. 振込日（振込済に変更した日時）をステータス履歴から取得
    const paidDateMap = new Map<string, string>()
    if (orderIds.length > 0) {
      const { data: history } = await supabase
        .from('order_status_history')
        .select('order_id, created_at')
        .eq('new_status', '振込済')
        .in('order_id', orders?.map(o => o.id) ?? [])
        .order('created_at', { ascending: true })
      for (const h of history ?? []) {
        paidDateMap.set(h.order_id, h.created_at) // 最後の振込済遷移で上書き
      }
    }

    // 3. 照合対象の注文（振込日はステータス履歴から、なければupdated_at）
    const targetOrders: ReconciliationOrder[] = (orders ?? [])
      .map((o) => {
        const paidAt = paidDateMap.get(o.id) ?? o.updated_at
        return {
          id: o.id,
          orderNumber: o.order_number,
          customerName: o.customer_name,
          bankAccountHolder: o.bank_account_holder,
          amount: bankTransferAmount(o),
          paidDate: bankPaidOnMap.get(o.id) ?? o.payment_date ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(paidAt)),
          status: o.status,
        }
      })
      .sort((a, b) => a.paidDate.localeCompare(b.paidDate))

    // 4. 照合の単位を作る。振込 1 回の注文は注文そのもの、2 回以上の注文は振込 1 回ごと
    interface Target { order: ReconciliationOrder; amount: number; paidDate: string; split: boolean; mfTransaction: MFTransaction | null; matchType: MatchType }
    const targets: Target[] = targetOrders
      .flatMap((order): Target[] => {
        const parts = splitMap.get(order.id)
        if (!parts) return [{ order, amount: order.amount, paidDate: order.paidDate, split: false, mfTransaction: null, matchType: 'unmatched' }]
        return parts.map((p) => ({ order, amount: p.amount, paidDate: p.paidOn, split: true, mfTransaction: null, matchType: 'unmatched' }))
      })
      .sort((a, b) => a.paidDate.localeCompare(b.paidDate))

    // 5. MFの銀行自動連携取引を取得し、期間内の出金に絞る
    //    期間 = 最古の振込日 〜 最新の振込日+3日（翌営業日着金バッファ）
    const startDate = targets[0]?.paidDate ?? ''
    const bufferedEnd = new Date(targets[targets.length - 1]?.paidDate ?? new Date())
    bufferedEnd.setDate(bufferedEnd.getDate() + 3)
    const bufferedEndStr = bufferedEnd.toISOString().slice(0, 10)

    const mfWithdrawals = await getMfTransactions(startDate, bufferedEndStr)

    // 6. 突合（金額一致→名義一致の順でグリーディマッチ、1取引=振込1回）
    const usedTxnIds = new Set<string>()

    // 6-1. 金額＋名義の完全一致を優先
    for (const target of targets) {
      const holderNorm = normalizeName(target.order.bankAccountHolder)
      const candidate = mfWithdrawals.find((tx) => {
        if (usedTxnIds.has(tx.id) || tx.amount !== target.amount) return false
        const mfText = normalizeName(`${tx.description} ${tx.memo}`)
        return namesMatch(holderNorm, mfText)
      })
      if (candidate) {
        usedTxnIds.add(candidate.id)
        target.mfTransaction = candidate
        target.matchType = 'matched'
      }
    }

    // 6-2. 残りは金額のみ一致（名義不一致の疑い）
    for (const target of targets) {
      if (target.mfTransaction) continue
      const candidate = mfWithdrawals.find(
        (tx) => !usedTxnIds.has(tx.id) && tx.amount === target.amount
      )
      if (candidate) {
        usedTxnIds.add(candidate.id)
        target.mfTransaction = candidate
        target.matchType = 'name_mismatch'
      }
    }

    // 6-3. 注文ごとの結果にまとめる。振込が 2 回以上の注文は、全回のうち一番悪い結果を注文の結果にする
    const severity: Record<MatchType, number> = { matched: 0, name_mismatch: 1, unmatched: 2 }
    const matches: MatchResult[] = targetOrders.map((order) => {
      const own = targets.filter((t) => t.order.id === order.id)
      if (!own[0]?.split) return { order, mfTransaction: own[0]?.mfTransaction ?? null, matchType: own[0]?.matchType ?? 'unmatched' }
      const worst = own.reduce<MatchType>((w, t) => (severity[t.matchType] > severity[w] ? t.matchType : w), 'matched')
      return {
        order,
        mfTransaction: null,
        matchType: worst,
        parts: own.map((t) => ({ paidOn: t.paidDate, amount: t.amount, mfTransaction: t.mfTransaction, matchType: t.matchType })),
      }
    })

    // 7. 二重振込疑いの検出:
    //    紐付け済みの振込と同じ名義＋同じ金額のMF出金が「他にも」残っていれば疑いあり
    const duplicateSuspects: DuplicateSuspect[] = []
    const duplicateTxnIds = new Set<string>()
    for (const target of targets) {
      if (!target.mfTransaction) continue
      const holderNorm = normalizeName(target.order.bankAccountHolder)
      if (!holderNorm) continue
      for (const tx of mfWithdrawals) {
        if (usedTxnIds.has(tx.id) || duplicateTxnIds.has(tx.id)) continue
        if (tx.amount !== target.amount) continue
        const mfText = normalizeName(`${tx.description} ${tx.memo}`)
        if (namesMatch(holderNorm, mfText)) {
          duplicateTxnIds.add(tx.id)
          // 表示する金額は、重複が疑われる振込 1 回分の金額
          duplicateSuspects.push({ order: { ...target.order, amount: target.amount }, mfTransaction: tx })
        }
      }
    }

    // 8. 注文と紐付かなかったMF出金のうち、振込らしきもの（摘要に「振込」を含む、手数料は除外）
    const unmatchedMfTransactions = mfWithdrawals.filter(
      (tx) =>
        !usedTxnIds.has(tx.id) &&
        !duplicateTxnIds.has(tx.id) &&
        (tx.description.includes('振込') || tx.memo.includes('振込')) &&
        !tx.description.includes('手数料') &&
        !tx.memo.includes('手数料')
    )

    return {
      matches,
      duplicateSuspects,
      unmatchedMfTransactions,
      summary: {
        total: matches.length,
        matched: matches.filter((m) => m.matchType === 'matched').length,
        nameMismatch: matches.filter((m) => m.matchType === 'name_mismatch').length,
        unmatched: matches.filter((m) => m.matchType === 'unmatched').length,
        duplicateSuspects: duplicateSuspects.length,
      },
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : '照合処理に失敗しました' }
  }
}
