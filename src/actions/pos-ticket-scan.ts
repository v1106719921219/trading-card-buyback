'use server'

import { z } from 'zod'
import { requirePosUser } from '@/lib/pos-auth'
import { createClient } from '@/lib/supabase/server'

// 一覧の件数・更新タイミングに依存せず、現在の状態を参照する。印刷・状態更新はしない。
export async function checkAppraisalTicket(value: string) {
  const byNumber = /^ST-20\d{6}-\d{3}$/.test(value)
  const { user, tenant } = await requirePosUser()
  if (!user || tenant.slug !== 'yamaguchi-cardshop' || tenant.id !== user.tenant_id || (!byNumber && !z.uuid().safeParse(value).success)) {
    return { error: '山口店のPOSにログインして、店舗控えを読み取ってください。' }
  }
  const db = await createClient()
  const { data, error } = await db.from('orders').select('id, status')
    .eq('tenant_id', tenant.id).eq('channel', 'store').eq(byNumber ? 'order_number' : 'id', value).maybeSingle()
  if (error) return { error: '受付の確認に失敗しました。もう一度読み取ってください。' }
  if (!data) return { error: '該当する受付がありません。店舗控えをご確認ください。' }
  // 受付詳細の既存の振り分けを使う。再度確定・LINE通知をせず、振込待ちはその手続きに戻す。
  if (data.status === '検品完了') return { path: '/pos/buy/' + data.id }
  if (data.status !== '申込') return { error: '終了または取消済みの受付です。査定は開始できません。' }
  return { path: '/pos/buy/' + data.id + '/appraise' }
}
