import type { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllById } from '@/lib/fetch-all-rows'
import { chiba } from './square-line/estimate'
import { isIndividual30thPikachu } from '@/lib/30th-pikachu'

// 公開価格表と買取スクエアの公式LINEで同じ受付条件を使う。
export async function publicPriceCatalog(supabase: ReturnType<typeof createAdminClient>, tenantId: string) {
  // 公開項目のみ取得。仕入相場や管理用メモなどは外部サイトに渡さない。
  const columns = tenantId===chiba
    ? 'id, name, price, model_number, set_number, sort_order, category_id, subcategory_id'
    : 'id, name, price, image_url, model_number, set_number, sort_order, category_id, subcategory_id'
  type CatalogRow={id:string;name:string;price:number;image_url?:string|null;model_number:string|null;set_number:string|null;sort_order:number;category_id:string;subcategory_id:string|null}
  function productPage(after: string | null, size: number) {
    let query = supabase.from('products').select(columns)
      .eq('tenant_id', tenantId).eq('is_active', true).eq('show_in_price_list', true)
      .is('auto_closed_at', null).gt('price', 0).order('id').limit(size)
    if (after) query = query.gt('id', after)
    return query.returns<CatalogRow[]>()
  }
  const [cats, subs, rows] = await Promise.all([
    supabase.from('categories').select('id, name, sort_order')
      .eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    supabase.from('subcategories').select('id, name, category_id, sort_order')
      .eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    fetchAllById<CatalogRow>(productPage),
  ])
  if (cats.error || subs.error || rows.error || !cats.data || !subs.data || !rows.data) return null

  const categories = new Map(cats.data.map(c => [c.id, c]))
  const subcategories = new Map(subs.data.map(s => [s.id, s]))
  const products = rows.data.flatMap(p => {
    const category = categories.get(p.category_id)
    const subcategory = subcategories.get(p.subcategory_id) ?? null
    if (!category || (p.subcategory_id && subcategory?.category_id !== p.category_id) || isIndividual30thPikachu(p)) return []
    return [{ ...p, category, subcategory, max_quantity: subcategory?.name === 'PSA10' ? 1 : 9999 }]
  }).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'ja'))

  return { categories: cats.data, subcategories: subs.data, products }
}
