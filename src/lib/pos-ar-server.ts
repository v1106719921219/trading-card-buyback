import 'server-only'
import { createHash } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import type { ArCard, ArDisplay, ArStock, ArUnit } from '@/lib/pos-ar'

// The private, fixed import is shared between the store's devices. Only its digest is in git.
export const AR_BATCH = 'ar-showcase-20261225'
export const arKey = (tenant: string) => AR_BATCH + ':' + tenant
export const arNotes = (unit: ArUnit) => AR_BATCH + ':' + unit.lot + ':' + unit.line
export function parseArFile(text: string): ArCard[] | null {
  if (typeof text !== 'string' || text.length > 400000) return null
  const raw = text.trim()
  if (createHash('sha256').update(raw).digest('hex') !== '653bcba3ab4ef36ed1810f8de946b0289018251b3bf84e599ed205f9f96158ef') return null
  return JSON.parse(raw) as ArCard[]
}

// One stable inventory key per physical card. State, sale price and display order are not keys.
export function arId(tenant: string, unit: ArUnit) {
  const bytes = createHash('sha256').update(tenant + ':' + arNotes(unit)).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export async function arManifest(tenant: string) {
  const { data, error } = await createAdminClient().from('app_settings').select('value')
    .eq('tenant_id', tenant).eq('key', arKey(tenant)).maybeSingle()
  if (error) throw new Error('AR load failed')
  if (!data) return null
  const cards = parseArFile(data.value)
  if (!cards) throw new Error('AR manifest mismatch')
  return cards
}

export const arColumns = 'id, barcode, condition_rank, sale_price, status, allocation, quantity'

export async function arDisplay(tenant: string, cards: ArCard[]): Promise<ArDisplay[]> {
  const db = createAdminClient()
  const existing = new Map<string, ArStock>()
  // Keep sold/removed copies visible so reloading can never turn them back into ungraded cards.
  let cursor = ''
  for (;;) {
    let query = db.from('inventory_items').select(arColumns).eq('tenant_id', tenant)
      .eq('source', 'manual').like('notes', AR_BATCH + ':%')
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query.order('id').limit(500)
    if (error || !data) throw new Error('AR inventory load failed')
    for (const row of data) existing.set(row.id, row)
    if (data.length < 500) break
    cursor = data[data.length - 1].id
  }
  return cards.map(card => ({
    ...card,
    units: card.units.map(unit => {
      const id = arId(tenant, unit)
      return { id, suffix: unit.lot.slice(-5), day: unit.day, line: unit.line, cost: unit.cost, stock: existing.get(id) ?? null }
    }),
  }))
}
