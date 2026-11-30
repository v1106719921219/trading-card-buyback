-- 店舗 POS: 通販の価格表を読んで店舗の買取価格を出す（docs/pos/design.md 6.1・6.3 節）
-- products には書かない。通販の商品は読むだけで、店舗が調整した価格だけを store_product_prices に持つ。
-- 通販（channel = 'online'）の動作は変えない。

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. 価格の決め方（店舗テナントの設定）
--    買取 = 通販の買取価格 × store_price_rate を store_buy_round_unit 円単位で切り捨て
--    売価 = 仕入単価 × store_sale_markup_rate を store_sale_round_unit 円単位で切り上げ
-- ---------------------------------------------------------------------------
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS store_buy_round_unit integer NOT NULL DEFAULT 10
    CONSTRAINT tenants_store_buy_round_unit_check CHECK (store_buy_round_unit IN (1, 10, 50, 100)),
  ADD COLUMN IF NOT EXISTS store_sale_markup_rate numeric(5,4) NOT NULL DEFAULT 1.10
    CONSTRAINT tenants_store_sale_markup_rate_check CHECK (store_sale_markup_rate >= 1 AND store_sale_markup_rate <= 5),
  ADD COLUMN IF NOT EXISTS store_sale_round_unit integer NOT NULL DEFAULT 10
    CONSTRAINT tenants_store_sale_round_unit_check CHECK (store_sale_round_unit IN (1, 10, 50, 100));

COMMENT ON COLUMN public.tenants.store_buy_round_unit IS '店舗の買取価格の端数（この円単位で切り捨て）';
COMMENT ON COLUMN public.tenants.store_sale_markup_rate IS '店舗の売価の上乗せ率。仕入単価に掛ける（例 1.10 = +10%）';
COMMENT ON COLUMN public.tenants.store_sale_round_unit IS '店舗の売価の端数（この円単位で切り上げ）';

-- 店舗テナントの初期値: 取り込み元は通販（quadra）、買取は通販の 95%（2026-11-23 決定）。設定済みなら変えない
UPDATE public.tenants t
  SET price_source_tenant_id = s.id
  FROM public.tenants s
  WHERE s.slug = 'quadra' AND t.mode = 'store' AND t.price_source_tenant_id IS NULL AND t.id <> s.id;
UPDATE public.tenants SET store_price_rate = 0.95 WHERE mode = 'store' AND store_price_rate = 1.0;

-- ---------------------------------------------------------------------------
-- 2. 店舗が商品ごとに調整した買取価格。行がある商品は率の計算より優先する
--    product_id は取り込み元（通販）の商品。書き込みはサーバーだけ
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_product_prices (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  buy_price integer NOT NULL CONSTRAINT store_product_prices_buy_price_check CHECK (buy_price >= 0),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_store_product_prices_product ON public.store_product_prices (product_id);

ALTER TABLE public.store_product_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_product_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.store_product_prices TO authenticated;
GRANT ALL ON public.store_product_prices TO service_role;
DROP POLICY IF EXISTS store_product_prices_select_tenant ON public.store_product_prices;
CREATE POLICY store_product_prices_select_tenant ON public.store_product_prices FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.get_user_role(auth.uid()) IN ('admin', 'manager', 'staff'));

COMMENT ON TABLE public.store_product_prices IS '店舗が商品ごとに調整した買取価格（通販の価格 × 率より優先）';

-- ---------------------------------------------------------------------------
-- 3. 店頭買取の明細が指す価格表の商品
--    order_items.product_id は RLS で「自テナントの商品」に限られるので、通販の商品は別の列で持つ
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS catalog_product_id uuid REFERENCES public.products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_catalog_product ON public.order_items (catalog_product_id) WHERE catalog_product_id IS NOT NULL;
COMMENT ON COLUMN public.order_items.catalog_product_id IS '店頭買取で選んだ価格表の商品（取り込み元テナントの商品でもよい）。product_id は自テナントの商品のときだけ入る';

-- ---------------------------------------------------------------------------
-- 4. 買取 → 在庫: 価格表の商品（catalog_product_id）から型番を引く。ほかは 20261121000001 と同じ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_intake_paid_orders(p_tenant uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH ins AS (
    INSERT INTO public.inventory_items (tenant_id, product_id, name, model_number, condition_rank, psa_cert_number, source, source_order_item_id, source_order_id, cost, quantity)
    SELECT o.tenant_id, COALESCE(i.product_id, i.catalog_product_id), i.product_name, p.model_number, i.condition_rank,
           nullif(array_to_string(i.psa_cert_numbers, ', '), ''),
           'buyback', i.id, o.id, i.unit_price, i.quantity
    FROM public.order_items i
    JOIN public.orders o ON o.id = i.order_id
    LEFT JOIN public.products p ON p.id = COALESCE(i.product_id, i.catalog_product_id)
    WHERE o.tenant_id = p_tenant
      AND o.channel = 'store'
      AND o.status IN ('振込済', '振込確認済')
      AND i.quantity > 0
      AND NOT EXISTS (SELECT 1 FROM public.inventory_items x WHERE x.source_order_item_id = i.id)
    ON CONFLICT DO NOTHING
    RETURNING id, tenant_id, quantity, source_order_id
  ), mv AS (
    INSERT INTO public.inventory_movements (tenant_id, inventory_item_id, kind, quantity, order_id, reason)
    SELECT tenant_id, id, 'in', quantity, source_order_id, '買取' FROM ins
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM mv;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.store_intake_paid_orders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_intake_paid_orders(uuid) TO service_role;

COMMIT;
