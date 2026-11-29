-- PSA10商品を素体シングル商品に紐付ける
-- 目的:
--   1. 新商品追加時にシングル・PSA10を二重登録しなくて済むようにする（登録は素体1回＋自動生成）
--   2. 申込フォームでカードを選んだあとに素体/PSA10を選べるようにする
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS base_product_id UUID REFERENCES products(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_base_product_id ON products (base_product_id);

COMMENT ON COLUMN products.base_product_id IS 'PSA10商品が参照する素体シングル商品のID（素体側はNULL）';

-- 既存PSA10商品のバックフィル:
-- 同テナント・同カテゴリで「素体の商品名 + " PSA10"」が一致する素体商品に紐付ける。
-- 商品名は (category_id, name) でユニークのため一意に決まる。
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
