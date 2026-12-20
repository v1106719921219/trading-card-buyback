/**
 * 店頭の受付用の端末（お客様が自分で本人情報を入力するタブレット）の入力内容の確認。
 * 画面とサーバーの両方から使う純粋な関数だけを置く（DB・クッキーには触らない）。
 */

import { calcAge, isMinor, normalizePhone } from '@/lib/pos-buyback'

export interface KioskCheckinInput {
  name: string
  phone?: string
  occupation: string
  address: string
  /** YYYY-MM-DD */
  birthDate: string
}

export interface KioskCheckinValue {
  name: string
  /** 入力されたままの表記（空なら null） */
  phone: string | null
  /** 数字だけにした電話番号（空なら null）。前回のお客様を探すのに使う */
  phoneNormalized: string | null
  occupation: string
  address: string
  birthDate: string
  /** 18 歳未満。受付は作るが、保護者の同席と同意が要る */
  minor: boolean
}

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.normalize('NFKC').trim().slice(0, max) : '')

export function validateKioskCheckin(input: KioskCheckinInput): { ok: true; value: KioskCheckinValue } | { ok: false; error: string } {
  const name = clean(input?.name, 100)
  const phone = clean(input?.phone, 30)
  const occupation = clean(input?.occupation, 100)
  const address = clean(input?.address, 300)
  const birthDate = typeof input?.birthDate === 'string' ? input.birthDate : ''
  if (!name) return { ok: false, error: 'お名前を入力してください' }
  if (!occupation) return { ok: false, error: 'ご職業を選んでください' }
  if (!address) return { ok: false, error: 'ご住所を入力してください' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return { ok: false, error: '生年月日を選んでください' }
  const age = calcAge(birthDate)
  if (age === null || age < 0 || age > 120) return { ok: false, error: '生年月日を確認してください' }
  const digits = phone ? normalizePhone(phone) : ''
  if (phone && (digits.length < 10 || digits.length > 11)) return { ok: false, error: '電話番号を確認してください（入力しなくても受付できます）' }
  return {
    ok: true,
    value: { name, phone: phone || null, phoneNormalized: digits || null, occupation, address, birthDate, minor: isMinor(age) },
  }
}
