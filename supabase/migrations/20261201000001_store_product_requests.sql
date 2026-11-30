-- 店舗 POS: 価格表にない商品の追加申請（docs/pos/design.md 6.8 節）
-- 現場が査定中に仮作成 → 買取はそのまま進む → 管理者が名前・型番を確かめて承認／却下。
-- 承認した商品は店舗だけの商品として持つ。通販の products には書かない。

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. 店舗だけの商品（申請中・承認済み・却下）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CONSTRAINT store_products_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  model_number text,
  buy_price integer NOT NULL CONSTRAINT store_products_buy_price_check CHECK (buy_price >= 0),
  status text NOT NULL DEFAULT 'pending' CONSTRAINT store_products_status_check CHECK (status IN ('pending', 'approved', 'rejected')),
  -- 申請
  requested_by uuid,
  requested_by_name text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  source_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  -- 申請したときの内容（管理者が直す前の名前・型番）
  requested_name text,
  requested_model_number text,
  -- 確認
  reviewed_by uuid,
  reviewed_by_name text,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_products_review_check CHECK (status = 'pending' OR reviewed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_store_products_tenant_status ON public.store_products (tenant_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_products_source_order ON public.store_products (source_order_id) WHERE source_order_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_store_products_updated_at ON public.store_products;
CREATE TRIGGER trg_store_products_updated_at BEFORE UPDATE ON public.store_products
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

ALTER TABLE public.store_products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_products FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.store_products TO authenticated;
GRANT ALL ON public.store_products TO service_role;
DROP POLICY IF EXISTS store_products_select_tenant ON public.store_products;
CREATE POLICY store_products_select_tenant ON public.store_products FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.get_user_role(auth.uid()) IN ('admin', 'manager', 'staff'));

COMMENT ON TABLE public.store_products IS '店舗だけの商品。現場の追加申請（pending）を管理者が承認（approved）／却下（rejected）する';

-- ---------------------------------------------------------------------------
-- 2. 店頭買取の明細が指す店舗だけの商品
--    申請中（pending）の商品を指す明細から入った在庫は、確認が済むまで振り分けできない（アプリ側で止める）
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS store_product_id uuid REFERENCES public.store_products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_store_product ON public.order_items (store_product_id) WHERE store_product_id IS NOT NULL;
COMMENT ON COLUMN public.order_items.store_product_id IS '店頭買取で選んだ店舗だけの商品（追加申請中のものを含む）';

COMMIT;
