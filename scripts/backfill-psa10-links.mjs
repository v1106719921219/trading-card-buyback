// 未紐付けのPSA10商品を素体シングルに紐付ける（表記ゆれ吸収版）
// 比較キー: NFKC正規化 → 小文字化 → スペース・コロン除去。同テナント・同カテゴリで一意に一致した場合のみ紐付ける。
// 実行: node scripts/backfill-psa10-links.mjs [--dry-run]
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
)
const URL_ = env.NEXT_PUBLIC_SUPABASE_URL
const KEY = env.SUPABASE_SERVICE_ROLE_KEY
const dryRun = process.argv.includes('--dry-run')
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }

const normalize = (name) => name.normalize('NFKC').toLowerCase().replace(/[\s:：]/g, '')

async function fetchAll(path) {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${URL_}/rest/v1/${path}`, { headers: { ...headers, Range: `${from}-${from + 999}` } })
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
    const batch = await res.json()
    rows.push(...batch)
    if (batch.length < 1000) return rows
  }
}

const subs = await fetchAll('subcategories?select=id,name')
const psa10SubIds = new Set(subs.filter((s) => s.name === 'PSA10').map((s) => s.id))
const products = await fetchAll('products?select=id,name,category_id,subcategory_id,tenant_id,base_product_id')

const singlesByKey = new Map()
for (const p of products) {
  if (psa10SubIds.has(p.subcategory_id)) continue
  const key = `${p.tenant_id}|${p.category_id}|${normalize(p.name)}`
  singlesByKey.set(key, singlesByKey.has(key) ? 'ambiguous' : p)
}

let linked = 0, ambiguous = 0, noMatch = 0
const noMatchSamples = []
for (const psa of products) {
  if (!psa10SubIds.has(psa.subcategory_id) || psa.base_product_id) continue
  const baseName = psa.name.replace(/\s*PSA10\s*$/i, '')
  if (baseName === psa.name) { noMatch++; continue } // 「PSA10」で終わらない特殊商品
  const base = singlesByKey.get(`${psa.tenant_id}|${psa.category_id}|${normalize(baseName)}`)
  if (base === 'ambiguous') { ambiguous++; console.log(`  曖昧: ${psa.name}`); continue }
  if (!base) { noMatch++; if (noMatchSamples.length < 20) noMatchSamples.push(psa.name); continue }
  if (!dryRun) {
    const res = await fetch(`${URL_}/rest/v1/products?id=eq.${psa.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ base_product_id: base.id }),
    })
    if (!res.ok) { console.error(`  失敗: ${psa.name}: ${res.status}`); continue }
  }
  linked++
  console.log(`  紐付け: ${psa.name} ← ${base.name}`)
}
console.log(`\n${dryRun ? '[dry-run] ' : ''}紐付け ${linked}件 / 曖昧 ${ambiguous}件 / 素体なし ${noMatch}件`)
if (noMatchSamples.length) console.log('素体なしの例:\n  ' + noMatchSamples.join('\n  '))
