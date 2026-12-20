-- 店舗 POS: オリパ（店頭の在庫から中身を選んで作り、1 口ずつレジで売る）
--
-- 1 口 = 中身 1 点。等級（1 等 1 本・2 等 5 本・通常枠 …）ごとに、店頭の在庫か価格帯のカードを割り当てる。
-- 確定すると中身の在庫を押さえる（個別の在庫は status = 'oripa'、価格帯は枚数を引く）ので、店頭で二重に売れない。
-- 販売は 1 口単位。どの口に何が入っていたかは記録しない（売れた口数だけ数える）。
-- 当たりが出たら、その商品に「出た」を記録できる（画面で押すか、在庫ラベルを読む）。残り当たりの表示と、月末の在庫金額に使う。
-- 終了のときに、売れ残った口の中身を選んで在庫へ戻す。残りは販売済みにする。
--
-- この移行は store_complete_sale と store_return_sale_items を作り直す（オリパの行を足す）。
-- 本番に適用する前に、本番の定義が移行 20261121000001 / 20261122000001 のままかを確かめること。

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. 在庫の状態と入出庫の種類に「オリパ」を足す
-- ---------------------------------------------------------------------------
ALTER TABLE public.inventory_items DROP CONSTRAINT IF EXISTS inventory_items_status_check;
ALTER TABLE public.inventory_items ADD CONSTRAINT inventory_items_status_check
  CHECK (status IN ('in_stock', 'sold', 'written_off', 'transferred', 'banded', 'oripa'));

-- oripa: オリパの中身として押さえた（負） / oripa_release: 売れ残りを在庫へ戻した（正）
ALTER TABLE public.inventory_movements DROP CONSTRAINT IF EXISTS inventory_movements_kind_check;
ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movements_kind_check
  CHECK (kind IN ('in', 'sale', 'return', 'adjust', 'transfer', 'allocate', 'oripa', 'oripa_release'));

-- ---------------------------------------------------------------------------
-- 2. オリパ本体と中身
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.oripas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL CONSTRAINT oripas_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'on_sale' CONSTRAINT oripas_status_check CHECK (status IN ('on_sale', 'closed')),
  -- 口数と 1 口の値段（税込）。総額 = slots × unit_price
  slots integer NOT NULL CONSTRAINT oripas_slots_check CHECK (slots BETWEEN 1 AND 10000),
  unit_price integer NOT NULL CONSTRAINT oripas_unit_price_check CHECK (unit_price BETWEEN 1 AND 10000000),
  -- 作るときに目標にした還元率（%）。実際の還元率は content_value ÷ 総額
  target_rate numeric(6, 2) CONSTRAINT oripas_target_rate_check CHECK (target_rate IS NULL OR (target_rate > 0 AND target_rate <= 1000)),
  note text,
  -- 等級の定義（確定時点の写し）: [{"name": "1 等", "count": 1}, …]
  tiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 確定時点の中身の合計（店頭の売価・税込）と仕入れ値の合計
  content_value integer NOT NULL DEFAULT 0,
  content_cost integer NOT NULL DEFAULT 0,
  sold_slots integer NOT NULL DEFAULT 0,
  -- 終了のときの仕入れ値の調整 = 実際に売れた中身の仕入れ値 − 販売のたびに平均で計上した仕入れ値。
  -- 正なら粗利を減らし、負なら増やす。分析では終了した日の粗利に反映する（過去の販売の記録は書き換えない）
  cost_adjustment integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  closed_by_name text,
  close_note text,
  CONSTRAINT oripas_sold_check CHECK (sold_slots BETWEEN 0 AND slots),
  CONSTRAINT oripas_closed_check CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS oripas_tenant_status_idx ON public.oripas(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.oripa_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  oripa_id uuid NOT NULL REFERENCES public.oripas(id) ON DELETE CASCADE,
  tier_index integer NOT NULL CONSTRAINT oripa_items_tier_check CHECK (tier_index >= 0),
  tier_name text NOT NULL,
  -- 個別の在庫（押さえた行）か、価格帯のどちらか
  inventory_item_id uuid REFERENCES public.inventory_items(id),
  price_band_id uuid REFERENCES public.price_bands(id),
  name text NOT NULL,
  quantity integer NOT NULL CONSTRAINT oripa_items_quantity_check CHECK (quantity > 0),
  -- 確定時点の店頭の売価（税込）と仕入単価
  unit_value integer NOT NULL CONSTRAINT oripa_items_value_check CHECK (unit_value >= 0),
  unit_cost integer NOT NULL DEFAULT 0,
  -- 「出た」と記録した点数（お客様が引き当てた分。記録は任意で、主に当たりの等級に付ける）
  drawn_quantity integer NOT NULL DEFAULT 0,
  -- 終了のときに在庫へ戻した点数（売れ残り）
  returned_quantity integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT oripa_items_target_check CHECK ((inventory_item_id IS NOT NULL) <> (price_band_id IS NOT NULL)),
  CONSTRAINT oripa_items_drawn_check CHECK (drawn_quantity BETWEEN 0 AND quantity),
  CONSTRAINT oripa_items_returned_check CHECK (returned_quantity BETWEEN 0 AND quantity - drawn_quantity)
);
CREATE INDEX IF NOT EXISTS oripa_items_oripa_idx ON public.oripa_items(oripa_id, tier_index);
CREATE INDEX IF NOT EXISTS oripa_items_inventory_idx ON public.oripa_items(inventory_item_id) WHERE inventory_item_id IS NOT NULL;

-- 「出た」の記録の履歴（だれが・いつ。取り消しは quantity が負）。追記のみ
CREATE TABLE IF NOT EXISTS public.oripa_draws (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  oripa_id uuid NOT NULL REFERENCES public.oripas(id) ON DELETE CASCADE,
  oripa_item_id uuid NOT NULL REFERENCES public.oripa_items(id) ON DELETE CASCADE,
  quantity integer NOT NULL CONSTRAINT oripa_draws_quantity_check CHECK (quantity <> 0),
  -- button: 画面で押した / scan: ラベルを読んだ
  method text NOT NULL DEFAULT 'button' CONSTRAINT oripa_draws_method_check CHECK (method IN ('button', 'scan')),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oripa_draws_oripa_idx ON public.oripa_draws(oripa_id, created_at DESC);

-- 販売の明細にオリパの行を足す（在庫・価格帯・オリパのどれか 1 つ）
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS oripa_id uuid REFERENCES public.oripas(id);
ALTER TABLE public.sale_items DROP CONSTRAINT IF EXISTS sale_items_target_check;
ALTER TABLE public.sale_items ADD CONSTRAINT sale_items_target_check
  CHECK (num_nonnulls(inventory_item_id, price_band_id, oripa_id) = 1);
CREATE INDEX IF NOT EXISTS sale_items_oripa_idx ON public.sale_items(oripa_id) WHERE oripa_id IS NOT NULL;

-- 読み取りはテナントのスタッフ全員（販売画面に出すため）。書き込みは service_role（サーバーアクションと下の関数）だけ
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['oripas','oripa_items','oripa_draws'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS %I_select_tenant ON public.%I', t, t);
    EXECUTE format('CREATE POLICY %I_select_tenant ON public.%I FOR SELECT TO authenticated USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.get_user_role(auth.uid()) IN (''admin'',''manager'',''staff''))', t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. オリパの確定。中身の在庫を押さえて、オリパを販売中にする
-- p_tiers: [{"name": "1 等", "count": 1}, …]（本数の合計 = 口数）
-- p_lines: [{"tier_index": 0, "inventory_item_id": "...", "quantity": 1, "unit_value": 30000},
--           {"tier_index": 2, "price_band_id": "...", "quantity": 80, "unit_value": 100}]
-- unit_value は画面に出ていた売価。確定までに売価が変わっていたら止める
-- 同じ p_oripa で 2 回呼ばれたら 1 回目の結果を返す
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_create_oripa(
  p_tenant uuid, p_oripa uuid, p_name text, p_slots integer, p_unit_price integer, p_target_rate numeric,
  p_note text, p_tiers jsonb, p_lines jsonb, p_user uuid, p_user_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.oripas%ROWTYPE;
  v_tier jsonb;
  v_tier_count integer;
  v_tier_total integer := 0;
  v_n integer;
  v_filled integer[];
  v_line jsonb;
  v_idx integer;
  v_qty integer;
  v_expected integer;
  v_item public.inventory_items%ROWTYPE;
  v_band public.price_bands%ROWTYPE;
  v_reserved uuid;
  v_tier_name text;
  v_value bigint := 0;
  v_cost bigint := 0;
  i integer;
BEGIN
  -- 会計と同じ鍵。押さえる途中で同じ在庫が売れない
  PERFORM pg_advisory_xact_lock(hashtext('store_sale:' || p_tenant::text));
  SELECT * INTO v_existing FROM public.oripas WHERE id = p_oripa;
  IF FOUND THEN
    IF v_existing.tenant_id <> p_tenant THEN RAISE EXCEPTION '不正なリクエストです' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('oripa_id', v_existing.id, 'content_value', v_existing.content_value, 'duplicate', true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant AND mode = 'store') THEN
    RAISE EXCEPTION 'この店舗ではオリパは使えません' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(btrim(p_name), '') = '' OR char_length(btrim(p_name)) > 100 THEN
    RAISE EXCEPTION 'オリパの名前を入力してください（100 文字まで）' USING ERRCODE = 'P0001';
  END IF;
  IF p_slots IS NULL OR p_slots < 1 OR p_slots > 10000 THEN RAISE EXCEPTION '口数は 1〜10,000 で入力してください' USING ERRCODE = 'P0001'; END IF;
  IF p_unit_price IS NULL OR p_unit_price < 1 OR p_unit_price > 10000000 THEN RAISE EXCEPTION '1 口の値段を入力してください' USING ERRCODE = 'P0001'; END IF;
  IF p_target_rate IS NOT NULL AND (p_target_rate <= 0 OR p_target_rate > 1000) THEN RAISE EXCEPTION '還元率が正しくありません' USING ERRCODE = 'P0001'; END IF;
  IF p_tiers IS NULL OR jsonb_typeof(p_tiers) <> 'array' OR jsonb_array_length(p_tiers) = 0 OR jsonb_array_length(p_tiers) > 20 THEN
    RAISE EXCEPTION '等級を 1〜20 個で指定してください' USING ERRCODE = 'P0001';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION '中身が選ばれていません' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(p_lines) > 5000 THEN RAISE EXCEPTION '中身の行が多すぎます' USING ERRCODE = 'P0001'; END IF;

  v_n := jsonb_array_length(p_tiers);
  FOR v_tier IN SELECT * FROM jsonb_array_elements(p_tiers) LOOP
    v_tier_count := (v_tier->>'count')::integer;
    IF coalesce(btrim(v_tier->>'name'), '') = '' OR char_length(btrim(v_tier->>'name')) > 40 THEN
      RAISE EXCEPTION '等級の名前を入力してください（40 文字まで）' USING ERRCODE = 'P0001';
    END IF;
    IF v_tier_count IS NULL OR v_tier_count < 1 THEN RAISE EXCEPTION '等級「%」の本数が正しくありません', btrim(v_tier->>'name') USING ERRCODE = 'P0001'; END IF;
    v_tier_total := v_tier_total + v_tier_count;
  END LOOP;
  IF v_tier_total <> p_slots THEN
    RAISE EXCEPTION '等級の本数の合計（%）が口数（%）と合いません', v_tier_total, p_slots USING ERRCODE = 'P0001';
  END IF;
  v_filled := array_fill(0, ARRAY[v_n]);

  INSERT INTO public.oripas (id, tenant_id, name, slots, unit_price, target_rate, note, tiers, created_by, created_by_name)
    VALUES (p_oripa, p_tenant, btrim(p_name), p_slots, p_unit_price, p_target_rate, nullif(btrim(coalesce(p_note, '')), ''), p_tiers, p_user, p_user_name);

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_idx := (v_line->>'tier_index')::integer;
    v_qty := (v_line->>'quantity')::integer;
    v_expected := (v_line->>'unit_value')::integer;
    IF v_idx IS NULL OR v_idx < 0 OR v_idx >= v_n THEN RAISE EXCEPTION '等級の指定が正しくありません' USING ERRCODE = 'P0001'; END IF;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 10000 THEN RAISE EXCEPTION '数量が正しくありません' USING ERRCODE = 'P0001'; END IF;
    v_tier_name := btrim(p_tiers->v_idx->>'name');

    IF v_line ? 'inventory_item_id' THEN
      SELECT * INTO v_item FROM public.inventory_items WHERE id = (v_line->>'inventory_item_id')::uuid AND tenant_id = p_tenant FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '在庫が見つかりません' USING ERRCODE = 'P0001'; END IF;
      IF v_item.status <> 'in_stock' OR v_item.allocation <> 'store' THEN
        RAISE EXCEPTION '「%」は店頭の在庫ではありません（売れたか、ほかのオリパで使っています）', v_item.name USING ERRCODE = 'P0001';
      END IF;
      IF v_item.sale_price IS NULL THEN RAISE EXCEPTION '「%」は売価が未設定です', v_item.name USING ERRCODE = 'P0001'; END IF;
      IF v_item.quantity < v_qty THEN RAISE EXCEPTION '「%」の在庫が足りません（残り %）', v_item.name, v_item.quantity USING ERRCODE = 'P0001'; END IF;
      IF v_expected IS NULL OR v_expected <> v_item.sale_price THEN
        RAISE EXCEPTION '「%」の売価が変わりました。候補を出し直してください', v_item.name USING ERRCODE = 'P0001';
      END IF;

      IF v_qty = v_item.quantity THEN
        UPDATE public.inventory_items SET status = 'oripa' WHERE id = v_item.id;
        v_reserved := v_item.id;
      ELSE
        -- 一部だけ使うときは在庫を分ける（振り分けと同じやり方）。分けた行がオリパの中身になる
        UPDATE public.inventory_items SET quantity = quantity - v_qty WHERE id = v_item.id;
        INSERT INTO public.inventory_items (tenant_id, product_id, name, model_number, condition_rank, psa_cert_number, source, source_order_item_id, source_order_id, parent_item_id, cost, sale_price, quantity, allocation, status, created_by)
          VALUES (p_tenant, v_item.product_id, v_item.name, v_item.model_number, v_item.condition_rank, v_item.psa_cert_number, v_item.source, v_item.source_order_item_id, v_item.source_order_id, v_item.id, v_item.cost, v_item.sale_price, v_qty, 'store', 'oripa', p_user)
          RETURNING id INTO v_reserved;
      END IF;
      INSERT INTO public.inventory_movements (tenant_id, inventory_item_id, kind, quantity, reason, created_by, created_by_name)
        VALUES (p_tenant, v_item.id, 'oripa', -v_qty, 'オリパ「' || btrim(p_name) || '」の中身へ', p_user, p_user_name);
      INSERT INTO public.oripa_items (tenant_id, oripa_id, tier_index, tier_name, inventory_item_id, name, quantity, unit_value, unit_cost)
        VALUES (p_tenant, p_oripa, v_idx, v_tier_name, v_reserved, v_item.name, v_qty, v_item.sale_price, v_item.cost);
      v_value := v_value + v_item.sale_price::bigint * v_qty;
      v_cost := v_cost + v_item.cost::bigint * v_qty;
    ELSIF v_line ? 'price_band_id' THEN
      SELECT * INTO v_band FROM public.price_bands WHERE id = (v_line->>'price_band_id')::uuid AND tenant_id = p_tenant AND is_active FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '価格帯が見つかりません' USING ERRCODE = 'P0001'; END IF;
      IF v_band.sell_price IS NULL THEN RAISE EXCEPTION '価格帯「%」は売価が未設定です', v_band.label USING ERRCODE = 'P0001'; END IF;
      IF v_expected IS NULL OR v_expected <> v_band.sell_price THEN
        RAISE EXCEPTION '価格帯「%」の売価が変わりました。候補を出し直してください', v_band.label USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.price_bands SET stock_quantity = stock_quantity - v_qty WHERE id = v_band.id;
      INSERT INTO public.inventory_movements (tenant_id, price_band_id, kind, quantity, reason, created_by, created_by_name)
        VALUES (p_tenant, v_band.id, 'oripa', -v_qty, 'オリパ「' || btrim(p_name) || '」の中身へ', p_user, p_user_name);
      INSERT INTO public.oripa_items (tenant_id, oripa_id, tier_index, tier_name, price_band_id, name, quantity, unit_value, unit_cost)
        VALUES (p_tenant, p_oripa, v_idx, v_tier_name, v_band.id, v_band.label, v_qty, v_band.sell_price, v_band.buy_price);
      v_value := v_value + v_band.sell_price::bigint * v_qty;
      v_cost := v_cost + v_band.buy_price::bigint * v_qty;
    ELSE
      RAISE EXCEPTION '中身の行が正しくありません' USING ERRCODE = 'P0001';
    END IF;
    v_filled[v_idx + 1] := v_filled[v_idx + 1] + v_qty;
  END LOOP;

  FOR i IN 1..v_n LOOP
    IF v_filled[i] <> (p_tiers->(i - 1)->>'count')::integer THEN
      RAISE EXCEPTION '「%」は % 本ですが、中身が % 点です', btrim(p_tiers->(i - 1)->>'name'), (p_tiers->(i - 1)->>'count')::integer, v_filled[i] USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF v_value > 2000000000 OR v_cost > 2000000000 THEN RAISE EXCEPTION '中身の合計が大きすぎます' USING ERRCODE = 'P0001'; END IF;

  UPDATE public.oripas SET content_value = v_value::integer, content_cost = v_cost::integer WHERE id = p_oripa;
  RETURN jsonb_build_object('oripa_id', p_oripa, 'content_value', v_value::integer, 'duplicate', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. オリパの終了。売れ残った口の中身を在庫へ戻し、残りは販売済みにする
-- p_returns: [{"oripa_item_id": "...", "quantity": 1}]（戻す点数の合計 = 売れ残りの口数）。1 口も売れていなければ全部を戻す＝取りやめ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_close_oripa(
  p_tenant uuid, p_oripa uuid, p_returns jsonb, p_note text, p_user uuid, p_user_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_oripa public.oripas%ROWTYPE;
  v_line jsonb;
  v_oi public.oripa_items%ROWTYPE;
  v_qty integer;
  v_unsold integer;
  v_returned integer := 0;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_actual_cost bigint;
  v_recorded_cost bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('store_sale:' || p_tenant::text));
  SELECT * INTO v_oripa FROM public.oripas WHERE id = p_oripa AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'オリパが見つかりません' USING ERRCODE = 'P0001'; END IF;
  IF v_oripa.status <> 'on_sale' THEN RAISE EXCEPTION 'このオリパは終了済みです' USING ERRCODE = 'P0001'; END IF;
  v_unsold := v_oripa.slots - v_oripa.sold_slots;

  IF p_returns IS NULL THEN p_returns := '[]'::jsonb; END IF;
  IF jsonb_typeof(p_returns) <> 'array' OR jsonb_array_length(p_returns) > 5000 THEN
    RAISE EXCEPTION '戻す商品の指定が正しくありません' USING ERRCODE = 'P0001';
  END IF;
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_returns) LOOP
    v_qty := (v_line->>'quantity')::integer;
    SELECT * INTO v_oi FROM public.oripa_items
      WHERE id = (v_line->>'oripa_item_id')::uuid AND oripa_id = p_oripa AND tenant_id = p_tenant FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '戻す商品が見つかりません' USING ERRCODE = 'P0001'; END IF;
    IF v_oi.id = ANY (v_seen) THEN RAISE EXCEPTION '同じ商品が 2 回指定されています' USING ERRCODE = 'P0001'; END IF;
    v_seen := v_seen || v_oi.id;
    -- 「出た」と記録した分は売れているので戻せない
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > v_oi.quantity - v_oi.drawn_quantity THEN
      RAISE EXCEPTION '「%」を戻す点数が正しくありません（% 点まで）', v_oi.name, v_oi.quantity - v_oi.drawn_quantity USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.oripa_items SET returned_quantity = v_qty WHERE id = v_oi.id;
    v_returned := v_returned + v_qty;
  END LOOP;
  IF v_returned <> v_unsold THEN
    RAISE EXCEPTION '売れ残りは % 口です。在庫へ戻す商品を合計 % 点選んでください（いま % 点）', v_unsold, v_unsold, v_returned USING ERRCODE = 'P0001';
  END IF;

  FOR v_oi IN SELECT * FROM public.oripa_items WHERE oripa_id = p_oripa ORDER BY tier_index, created_at LOOP
    IF v_oi.inventory_item_id IS NOT NULL THEN
      IF v_oi.returned_quantity = 0 THEN
        UPDATE public.inventory_items SET quantity = 0, status = 'sold'
          WHERE id = v_oi.inventory_item_id AND tenant_id = p_tenant AND status = 'oripa';
      ELSE
        UPDATE public.inventory_items SET quantity = v_oi.returned_quantity, status = 'in_stock'
          WHERE id = v_oi.inventory_item_id AND tenant_id = p_tenant AND status = 'oripa';
        INSERT INTO public.inventory_movements (tenant_id, inventory_item_id, kind, quantity, reason, created_by, created_by_name)
          VALUES (p_tenant, v_oi.inventory_item_id, 'oripa_release', v_oi.returned_quantity, 'オリパ「' || v_oripa.name || '」の売れ残りを戻す', p_user, p_user_name);
      END IF;
    ELSIF v_oi.returned_quantity > 0 THEN
      UPDATE public.price_bands SET stock_quantity = stock_quantity + v_oi.returned_quantity WHERE id = v_oi.price_band_id AND tenant_id = p_tenant;
      INSERT INTO public.inventory_movements (tenant_id, price_band_id, kind, quantity, reason, created_by, created_by_name)
        VALUES (p_tenant, v_oi.price_band_id, 'oripa_release', v_oi.returned_quantity, 'オリパ「' || v_oripa.name || '」の売れ残りを戻す', p_user, p_user_name);
    END IF;
  END LOOP;

  -- 仕入れ値の調整。販売のたびの仕入れ値は平均（合計 ÷ 口数）なので、途中で終了すると実際に売れた中身とずれる。
  -- 完売なら差は端数だけ。終了後に返品があった分までは追いかけない
  SELECT COALESCE(SUM(unit_cost::bigint * (quantity - returned_quantity)), 0) INTO v_actual_cost
    FROM public.oripa_items WHERE oripa_id = p_oripa;
  SELECT COALESCE(SUM(unit_cost::bigint * (quantity - returned_quantity)), 0) INTO v_recorded_cost
    FROM public.sale_items WHERE oripa_id = p_oripa AND tenant_id = p_tenant;

  UPDATE public.oripas
    SET status = 'closed', closed_at = now(), closed_by = p_user, closed_by_name = p_user_name, close_note = nullif(btrim(coalesce(p_note, '')), ''),
        cost_adjustment = (v_actual_cost - v_recorded_cost)::integer
    WHERE id = p_oripa;
  RETURN jsonb_build_object('sold_slots', v_oripa.sold_slots, 'returned', v_returned, 'cost_adjustment', (v_actual_cost - v_recorded_cost)::integer);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4b. 当たりが「出た」の記録（p_delta = 1）と、その取り消し（p_delta = -1）
-- 売れた口数より多くは記録できない。販売中のオリパだけ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_mark_oripa_draw(
  p_tenant uuid, p_oripa_item uuid, p_delta integer, p_method text, p_user uuid, p_user_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_oi public.oripa_items%ROWTYPE;
  v_oripa public.oripas%ROWTYPE;
  v_drawn integer;
BEGIN
  IF p_delta IS NULL OR p_delta NOT IN (1, -1) THEN RAISE EXCEPTION '不正なリクエストです' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('store_sale:' || p_tenant::text));
  SELECT * INTO v_oi FROM public.oripa_items WHERE id = p_oripa_item AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'オリパの中身が見つかりません' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_oripa FROM public.oripas WHERE id = v_oi.oripa_id AND tenant_id = p_tenant FOR UPDATE;
  IF v_oripa.status <> 'on_sale' THEN RAISE EXCEPTION 'オリパ「%」は終了しています', v_oripa.name USING ERRCODE = 'P0001'; END IF;
  IF p_delta = 1 THEN
    IF v_oi.drawn_quantity >= v_oi.quantity THEN RAISE EXCEPTION '「%」はすでに出た記録があります', v_oi.name USING ERRCODE = 'P0001'; END IF;
    SELECT COALESCE(SUM(drawn_quantity), 0) INTO v_drawn FROM public.oripa_items WHERE oripa_id = v_oripa.id;
    IF v_drawn + 1 > v_oripa.sold_slots THEN
      RAISE EXCEPTION 'オリパ「%」は % 口しか売れていないので、これ以上は記録できません。先に会計をしてください', v_oripa.name, v_oripa.sold_slots USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_oi.drawn_quantity < 1 THEN
    RAISE EXCEPTION '「%」には取り消せる記録がありません', v_oi.name USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.oripa_items SET drawn_quantity = drawn_quantity + p_delta WHERE id = v_oi.id;
  INSERT INTO public.oripa_draws (tenant_id, oripa_id, oripa_item_id, quantity, method, created_by, created_by_name)
    VALUES (p_tenant, v_oripa.id, v_oi.id, p_delta, CASE WHEN p_method = 'scan' THEN 'scan' ELSE 'button' END, p_user, p_user_name);
  RETURN jsonb_build_object('oripa_id', v_oripa.id, 'oripa_name', v_oripa.name, 'tier_name', v_oi.tier_name, 'name', v_oi.name,
    'drawn_quantity', v_oi.drawn_quantity + p_delta, 'quantity', v_oi.quantity);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. 会計（オリパの行を足して作り直す。在庫・価格帯の行は移行 20261121000001 と同じ）
-- p_lines に {"oripa_id": "...", "quantity": 2, "unit_price": 1000} を足せる。売れた口数を数え、口数を超えては売れない
-- 仕入単価は「中身の仕入れ値の合計 ÷ 口数」（1 円未満は四捨五入）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_complete_sale(
  p_tenant uuid, p_sale uuid, p_lines jsonb, p_tendered integer, p_user uuid, p_user_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.sales%ROWTYPE;
  v_session uuid;
  v_line jsonb;
  v_qty integer;
  v_expected integer;
  v_item public.inventory_items%ROWTYPE;
  v_band public.price_bands%ROWTYPE;
  v_oripa public.oripas%ROWTYPE;
  v_total bigint := 0;
  v_tax integer;
  v_today text;
  v_max integer;
  v_number text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('store_sale:' || p_tenant::text));
  SELECT * INTO v_existing FROM public.sales WHERE id = p_sale;
  IF FOUND THEN
    IF v_existing.tenant_id <> p_tenant THEN RAISE EXCEPTION '不正なリクエストです' USING ERRCODE = 'P0001'; END IF;
    RETURN jsonb_build_object('sale_id', v_existing.id, 'sale_number', v_existing.sale_number, 'total', v_existing.total, 'change_due', v_existing.change_due, 'duplicate', true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant AND mode = 'store') THEN
    RAISE EXCEPTION 'この店舗では販売は使えません' USING ERRCODE = 'P0001';
  END IF;
  SELECT id INTO v_session FROM public.register_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1;
  IF v_session IS NULL THEN RAISE EXCEPTION 'レジが開局されていません。レジ画面で開局してから会計してください' USING ERRCODE = 'P0001'; END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'カートが空です' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(p_lines) > 200 THEN RAISE EXCEPTION '明細が多すぎます' USING ERRCODE = 'P0001'; END IF;

  v_today := to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYYMMDD');
  SELECT COALESCE(MAX(CAST(SUBSTRING(sale_number FROM '^SL-' || v_today || '-(\d+)$') AS integer)), 0) INTO v_max
    FROM public.sales WHERE tenant_id = p_tenant AND sale_number LIKE 'SL-' || v_today || '-%';
  v_number := 'SL-' || v_today || '-' || lpad((v_max + 1)::text, 3, '0');

  -- 先に販売の行を作り（合計は後で確定）、明細と在庫を処理する
  INSERT INTO public.sales (id, tenant_id, sale_number, total, tax_amount, tendered, change_due, register_session_id, sold_by, sold_by_name)
    VALUES (p_sale, p_tenant, v_number, 0, 0, 0, 0, v_session, p_user, p_user_name);

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_qty := (v_line->>'quantity')::integer;
    v_expected := (v_line->>'unit_price')::integer;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 10000 THEN RAISE EXCEPTION '数量が正しくありません' USING ERRCODE = 'P0001'; END IF;

    IF v_line ? 'inventory_item_id' THEN
      SELECT * INTO v_item FROM public.inventory_items WHERE id = (v_line->>'inventory_item_id')::uuid AND tenant_id = p_tenant FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '在庫が見つかりません' USING ERRCODE = 'P0001'; END IF;
      IF v_item.status <> 'in_stock' OR v_item.allocation <> 'store' THEN
        RAISE EXCEPTION '「%」は販売できる在庫ではありません（売約済みか、振り分け前です）', v_item.name USING ERRCODE = 'P0001';
      END IF;
      IF v_item.sale_price IS NULL THEN RAISE EXCEPTION '「%」は売価が未設定です', v_item.name USING ERRCODE = 'P0001'; END IF;
      IF v_item.quantity < v_qty THEN RAISE EXCEPTION '「%」の在庫が足りません（残り %）', v_item.name, v_item.quantity USING ERRCODE = 'P0001'; END IF;
      IF v_expected IS NULL OR v_expected <> v_item.sale_price THEN
        RAISE EXCEPTION '「%」の売価が変わりました。カートに入れ直してください', v_item.name USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.inventory_items
        SET quantity = quantity - v_qty, status = CASE WHEN quantity - v_qty = 0 THEN 'sold' ELSE status END
        WHERE id = v_item.id;
      INSERT INTO public.sale_items (tenant_id, sale_id, inventory_item_id, name, quantity, unit_price, unit_cost)
        VALUES (p_tenant, p_sale, v_item.id, v_item.name, v_qty, v_item.sale_price, v_item.cost);
      INSERT INTO public.inventory_movements (tenant_id, inventory_item_id, kind, quantity, sale_id, created_by, created_by_name)
        VALUES (p_tenant, v_item.id, 'sale', -v_qty, p_sale, p_user, p_user_name);
      v_total := v_total + v_item.sale_price::bigint * v_qty;
    ELSIF v_line ? 'price_band_id' THEN
      SELECT * INTO v_band FROM public.price_bands WHERE id = (v_line->>'price_band_id')::uuid AND tenant_id = p_tenant AND is_active FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '価格帯が見つかりません' USING ERRCODE = 'P0001'; END IF;
      IF v_band.sell_price IS NULL THEN RAISE EXCEPTION '価格帯「%」は売価が未設定です', v_band.label USING ERRCODE = 'P0001'; END IF;
      IF v_expected IS NULL OR v_expected <> v_band.sell_price THEN
        RAISE EXCEPTION '価格帯「%」の売価が変わりました。カートに入れ直してください', v_band.label USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.price_bands SET stock_quantity = stock_quantity - v_qty WHERE id = v_band.id;
      INSERT INTO public.sale_items (tenant_id, sale_id, price_band_id, name, quantity, unit_price, unit_cost)
        VALUES (p_tenant, p_sale, v_band.id, v_band.label, v_qty, v_band.sell_price, v_band.buy_price);
      INSERT INTO public.inventory_movements (tenant_id, price_band_id, kind, quantity, sale_id, created_by, created_by_name)
        VALUES (p_tenant, v_band.id, 'sale', -v_qty, p_sale, p_user, p_user_name);
      v_total := v_total + v_band.sell_price::bigint * v_qty;
    ELSIF v_line ? 'oripa_id' THEN
      SELECT * INTO v_oripa FROM public.oripas WHERE id = (v_line->>'oripa_id')::uuid AND tenant_id = p_tenant FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'オリパが見つかりません' USING ERRCODE = 'P0001'; END IF;
      IF v_oripa.status <> 'on_sale' THEN RAISE EXCEPTION 'オリパ「%」は終了しています', v_oripa.name USING ERRCODE = 'P0001'; END IF;
      IF v_oripa.slots - v_oripa.sold_slots < v_qty THEN
        RAISE EXCEPTION 'オリパ「%」の残りは % 口です', v_oripa.name, v_oripa.slots - v_oripa.sold_slots USING ERRCODE = 'P0001';
      END IF;
      IF v_expected IS NULL OR v_expected <> v_oripa.unit_price THEN
        RAISE EXCEPTION 'オリパ「%」の値段が変わりました。カートに入れ直してください', v_oripa.name USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.oripas SET sold_slots = sold_slots + v_qty WHERE id = v_oripa.id;
      INSERT INTO public.sale_items (tenant_id, sale_id, oripa_id, name, quantity, unit_price, unit_cost)
        VALUES (p_tenant, p_sale, v_oripa.id, 'オリパ ' || v_oripa.name, v_qty, v_oripa.unit_price, round(v_oripa.content_cost::numeric / v_oripa.slots)::integer);
      v_total := v_total + v_oripa.unit_price::bigint * v_qty;
    ELSE
      RAISE EXCEPTION '明細が正しくありません' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_total > 100000000 THEN RAISE EXCEPTION '合計金額が大きすぎます' USING ERRCODE = 'P0001'; END IF;
  IF p_tendered IS NULL OR p_tendered < v_total THEN
    RAISE EXCEPTION '預り金が合計（% 円）に足りません', v_total USING ERRCODE = 'P0001';
  END IF;
  -- 10% 内税。1 円未満は切り捨て
  v_tax := floor(v_total * 10 / 110.0)::integer;
  UPDATE public.sales SET total = v_total::integer, tax_amount = v_tax, tendered = p_tendered, change_due = p_tendered - v_total::integer WHERE id = p_sale;
  RETURN jsonb_build_object('sale_id', p_sale, 'sale_number', v_number, 'total', v_total::integer, 'change_due', p_tendered - v_total::integer, 'duplicate', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. 返品（オリパの行を足して作り直す。在庫・価格帯の行は移行 20261122000001 と同じ）
-- オリパの口を返品したら、販売中のオリパは売れた口数を戻す（未開封で戻ってきた口をまた売れる）。
-- 終了済みのオリパは返金だけ行い、在庫は動かさない
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_return_sale_items(
  p_tenant uuid, p_sale uuid, p_lines jsonb, p_reason text, p_user uuid, p_user_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_session uuid;
  v_item public.sale_items%ROWTYPE;
  v_line jsonb;
  v_qty integer;
  v_refund bigint := 0;
  v_done jsonb := '[]'::jsonb;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_fully boolean;
BEGIN
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION '返品・取消の理由を入力してください' USING ERRCODE = 'P0001'; END IF;
  -- オリパの口数を動かすので、会計・オリパの確定と同じ鍵を取る
  PERFORM pg_advisory_xact_lock(hashtext('store_sale:' || p_tenant::text));
  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '販売が見つかりません' USING ERRCODE = 'P0001'; END IF;
  IF v_sale.voided_at IS NOT NULL THEN RAISE EXCEPTION 'この販売は取消済みです' USING ERRCODE = 'P0001'; END IF;
  SELECT id INTO v_session FROM public.register_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1;
  IF v_session IS NULL THEN RAISE EXCEPTION 'レジが開局されていません。レジ画面で開局してから返品・取消をしてください' USING ERRCODE = 'P0001'; END IF;

  IF p_lines IS NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('sale_item_id', id, 'quantity', quantity - returned_quantity)), '[]'::jsonb)
      INTO p_lines FROM public.sale_items WHERE sale_id = p_sale AND quantity > returned_quantity;
  END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION '返品する商品を選んでください' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_array_length(p_lines) > 200 THEN RAISE EXCEPTION '明細が多すぎます' USING ERRCODE = 'P0001'; END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_qty := (v_line->>'quantity')::integer;
    SELECT * INTO v_item FROM public.sale_items
      WHERE id = (v_line->>'sale_item_id')::uuid AND sale_id = p_sale AND tenant_id = p_tenant FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '返品する明細が見つかりません' USING ERRCODE = 'P0001'; END IF;
    IF v_item.id = ANY (v_seen) THEN RAISE EXCEPTION '同じ明細が 2 回指定されています' USING ERRCODE = 'P0001'; END IF;
    v_seen := v_seen || v_item.id;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > v_item.quantity - v_item.returned_quantity THEN
      RAISE EXCEPTION '「%」の返品数が正しくありません（返品できるのは % 点まで）', v_item.name, v_item.quantity - v_item.returned_quantity USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.sale_items SET returned_quantity = returned_quantity + v_qty WHERE id = v_item.id;
    IF v_item.inventory_item_id IS NOT NULL THEN
      UPDATE public.inventory_items SET quantity = quantity + v_qty, status = 'in_stock'
        WHERE id = v_item.inventory_item_id AND tenant_id = p_tenant;
      INSERT INTO public.inventory_movements (tenant_id, inventory_item_id, kind, quantity, sale_id, reason, created_by, created_by_name)
        VALUES (p_tenant, v_item.inventory_item_id, 'return', v_qty, p_sale, btrim(p_reason), p_user, p_user_name);
    ELSIF v_item.oripa_id IS NOT NULL THEN
      UPDATE public.oripas SET sold_slots = sold_slots - v_qty
        WHERE id = v_item.oripa_id AND tenant_id = p_tenant AND status = 'on_sale';
    ELSE
      UPDATE public.price_bands SET stock_quantity = stock_quantity + v_qty WHERE id = v_item.price_band_id AND tenant_id = p_tenant;
      INSERT INTO public.inventory_movements (tenant_id, price_band_id, kind, quantity, sale_id, reason, created_by, created_by_name)
        VALUES (p_tenant, v_item.price_band_id, 'return', v_qty, p_sale, btrim(p_reason), p_user, p_user_name);
    END IF;
    v_refund := v_refund + v_item.unit_price::bigint * v_qty;
    v_done := v_done || jsonb_build_object('sale_item_id', v_item.id, 'name', v_item.name, 'quantity', v_qty, 'unit_price', v_item.unit_price);
  END LOOP;

  INSERT INTO public.sale_returns (tenant_id, sale_id, register_session_id, amount, reason, lines, returned_by, returned_by_name)
    VALUES (p_tenant, p_sale, v_session, v_refund::integer, btrim(p_reason), v_done, p_user, p_user_name);

  v_fully := NOT EXISTS (SELECT 1 FROM public.sale_items WHERE sale_id = p_sale AND quantity > returned_quantity);
  UPDATE public.sales
    SET refunded_total = refunded_total + v_refund::integer,
        voided_at = CASE WHEN v_fully THEN now() ELSE voided_at END,
        voided_by = CASE WHEN v_fully THEN p_user ELSE voided_by END,
        voided_by_name = CASE WHEN v_fully THEN p_user_name ELSE voided_by_name END,
        void_reason = CASE WHEN v_fully THEN btrim(p_reason) ELSE void_reason END,
        void_register_session_id = CASE WHEN v_fully THEN v_session ELSE void_register_session_id END
    WHERE id = p_sale;
  RETURN jsonb_build_object('refunded', v_refund::integer, 'fully_returned', v_fully);
END;
$$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'store_create_oripa(uuid, uuid, text, integer, integer, numeric, text, jsonb, jsonb, uuid, text)',
    'store_close_oripa(uuid, uuid, jsonb, text, uuid, text)',
    'store_mark_oripa_draw(uuid, uuid, integer, text, uuid, text)',
    'store_complete_sale(uuid, uuid, jsonb, integer, uuid, text)',
    'store_return_sale_items(uuid, uuid, jsonb, text, uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

COMMIT;
