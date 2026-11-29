-- 千葉DBにPSA10→素体シングル紐付けカラムを追加（東京DBはマイグレーション 20261129000001 で適用）
-- 未適用でも既存機能は動くが、千葉で「PSA10版も同時作成」を使うとエラーになる
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS base_product_id UUID REFERENCES products(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_base_product_id ON products (base_product_id);

COMMENT ON COLUMN products.base_product_id IS 'PSA10商品が参照する素体シングル商品のID（素体側はNULL）';

-- 既存PSA10商品のバックフィル（同テナント・同カテゴリで「素体名 + " PSA10"」一致）
UPDATE products AS psa
SET base_product_id = base.id
FROM products AS base
WHERE psa.subcategory_id IN (SELECT id FROM subcategories WHERE name = 'PSA10')
  AND psa.base_product_id IS NULL
  AND base.id <> psa.id
  AND base.tenant_id IS NOT DISTINCT FROM psa.tenant_id
  AND base.category_id = psa.category_id
  AND (base.subcategory_id IS NULL
       OR base.subcategory_id NOT IN (SELECT id FROM subcategories WHERE name = 'PSA10'))
  AND base.name = regexp_replace(psa.name, '\s*PSA10\s*$', '');
