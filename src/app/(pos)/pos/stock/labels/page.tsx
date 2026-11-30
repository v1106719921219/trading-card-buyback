import { createClient } from '@/lib/supabase/server'
import { requireTenantId } from '@/lib/tenant'
import { LabelsScreen, type LabelItem } from '@/components/pos/labels-screen'

export const dynamic = 'force-dynamic'

const MAX_LABELS = 200

/**
 * 在庫ラベルの印刷（docs/pos/design.md 6.2 節）。バーコード（在庫の番号）・商品名・売価を 1 枚に。
 * ?ids=a,b,c で選んだ在庫、無ければ店頭在庫（?q= で絞り込み）を新しい順に出す。
 */
export default async function PosLabelsPage({ searchParams }: { searchParams: Promise<{ ids?: string; q?: string }> }) {
  const sp = await searchParams
  const tenantId = await requireTenantId()
  const supabase = await createClient()
  const ids = (sp.ids ?? '').split(',').filter((v) => /^[0-9a-f-]{36}$/i.test(v)).slice(0, MAX_LABELS)
  const q = (sp.q ?? '').normalize('NFKC').trim().slice(0, 50)

  let req = supabase
    .from('inventory_items')
    .select('id, name, model_number, condition_rank, psa_cert_number, barcode, sale_price, quantity')
    .eq('tenant_id', tenantId)
    .eq('status', 'in_stock')
  if (ids.length > 0) {
    req = req.in('id', ids)
  } else {
    req = req.eq('allocation', 'store')
    for (const t of q.split(/\s+/).map((x) => x.replace(/[,%()."'\\]/g, '')).filter(Boolean).slice(0, 5)) {
      req = req.or(`name.ilike.%${t}%,model_number.ilike.%${t}%,barcode.ilike.%${t}%,psa_cert_number.ilike.%${t}%`)
    }
  }
  const { data, error } = await req.order('created_at', { ascending: false }).limit(MAX_LABELS)
  return <LabelsScreen items={(data ?? []) as LabelItem[]} loadError={error ? '在庫を読めませんでした' : null} selected={ids.length > 0} q={q} max={MAX_LABELS} />
}
