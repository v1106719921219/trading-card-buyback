import 'server-only'
import { arManifest, arId, AR_BATCH } from '@/lib/pos-ar-server'
import type { Tenant } from '@/lib/tenant'

/** 12/25のメルカリ明細だけに適用。同名・同型番の通常買取は対象外。 */
export async function retailCaps(tenant: Tenant, items: { id: string; notes: string | null }[]): Promise<Record<string, number>> {
  const caps: Record<string, number> = {}
  if (tenant.slug !== 'yamaguchi-cardshop') return caps
  const wanted = new Set(items.filter(i => i.notes?.startsWith(AR_BATCH + ':')).map(i => i.id))
  if (!wanted.size) return caps
  const cards = await arManifest(tenant.id)
  if (!cards) throw new Error('ARの仕入れ明細を確認してください')
  for (const card of cards) for (const unit of card.units) {
    const id = arId(tenant.id, unit)
    if (wanted.has(id) && Number.isSafeInteger(card.base) && card.base > 0) caps[id] = card.base
  }
  if (Object.keys(caps).length !== wanted.size) throw new Error('ARの通販販売価格を確認してください')
  return caps
}
