-- 注文の明細を、別の注文へ移す。
--
-- 持ち込み買取で、友達と一緒に持ち込まれた分や、別の口座で受け取りたい分を、
-- あとからその人（その口座）の注文へ分けるためのもの。
-- 移した記録（どの注文から、どの注文へ、何を、いくつ、誰が、いつ）を残す。
--
-- 追加だけで、既存の行・既存の処理には影響しない。2 回流しても壊れない。
CREATE TABLE IF NOT EXISTS public.order_item_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  -- 注文が削除されても記録は残す（番号は文字でも持つ）
  source_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  target_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  source_order_number text NOT NULL,
  target_order_number text NOT NULL,
  product_id uuid,
  product_name text NOT NULL,
  unit_price bigint NOT NULL,
  quantity bigint NOT NULL CHECK (quantity > 0),
  moved_by uuid,
  moved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_item_moves_source_idx ON public.order_item_moves (source_order_id);
CREATE INDEX IF NOT EXISTS order_item_moves_target_idx ON public.order_item_moves (target_order_id);

-- 読み書きはサーバー側（権限を確認したあとの service_role）だけが行う
ALTER TABLE public.order_item_moves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_item_moves FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.order_item_moves TO service_role;

-- p_items: [{"id": 明細の行の ID, "quantity": 移す数量}, ...]
-- すべて移せたときだけ確定する。1 行でも条件に合わなければ、何も変更しない。
CREATE OR REPLACE FUNCTION public.move_order_items(p_tenant uuid, p_source uuid, p_target uuid, p_items jsonb, p_user uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  src public.orders;
  dst public.orders;
  req record;
  item public.order_items;
  moved integer := 0;
BEGIN
  -- 権限の確認はサーバー側で済ませてから呼ぶ（画面から直接は呼べない）
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION '明細を移す権限がありません'; END IF;
  IF p_source = p_target THEN RAISE EXCEPTION '同じ注文には移せません'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION '移す商品を選択してください';
  END IF;

  -- 2 つの注文を、いつも同じ順番でロックする（同時操作での行き違いを防ぐ）
  PERFORM 1 FROM public.orders WHERE id IN (p_source, p_target) AND tenant_id = p_tenant ORDER BY id FOR UPDATE;
  SELECT * INTO src FROM public.orders WHERE id = p_source AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION '移す元の注文が見つかりません'; END IF;
  SELECT * INTO dst FROM public.orders WHERE id = p_target AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION '移す先の注文が見つかりません'; END IF;
  IF src.status NOT IN ('承認待ち', '申込', '発送済') THEN RAISE EXCEPTION '移す元の注文は、検品前（承認待ち・申込・発送済）のときだけ移せます'; END IF;
  IF dst.status NOT IN ('承認待ち', '申込', '発送済') THEN RAISE EXCEPTION '移す先の注文は、検品前（承認待ち・申込・発送済）のときだけ移せます'; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS x(id uuid, quantity bigint) GROUP BY x.id HAVING count(*) > 1
  ) THEN RAISE EXCEPTION '同じ行が 2 回指定されています'; END IF;

  FOR req IN SELECT x.id, x.quantity FROM jsonb_to_recordset(p_items) AS x(id uuid, quantity bigint) LOOP
    SELECT * INTO item FROM public.order_items WHERE id = req.id AND order_id = p_source FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '移す元の注文に無い行が含まれています。画面を再読み込みしてください'; END IF;
    IF item.inspected_quantity IS NOT NULL THEN RAISE EXCEPTION '検品済みの行は移せません（%）', item.product_name; END IF;
    IF req.quantity IS NULL OR req.quantity < 1 OR req.quantity > item.quantity THEN
      RAISE EXCEPTION '移す数量を確認してください（%）', item.product_name;
    END IF;

    INSERT INTO public.order_items (order_id, tenant_id, product_id, product_name, unit_price, quantity)
    VALUES (p_target, p_tenant, item.product_id, item.product_name, item.unit_price, req.quantity);
    IF req.quantity = item.quantity THEN
      DELETE FROM public.order_items WHERE id = item.id;
    ELSE
      UPDATE public.order_items SET quantity = item.quantity - req.quantity WHERE id = item.id;
    END IF;

    INSERT INTO public.order_item_moves (tenant_id, source_order_id, target_order_id, source_order_number, target_order_number, product_id, product_name, unit_price, quantity, moved_by)
    VALUES (p_tenant, p_source, p_target, src.order_number, dst.order_number, item.product_id, item.product_name, item.unit_price, req.quantity, p_user);
    moved := moved + 1;
  END LOOP;

  -- 合計は明細のトリガーでも再計算されるが、既存の商品追加と同じく明示的にも合わせる
  UPDATE public.orders o SET total_amount = COALESCE((SELECT sum(i.unit_price * i.quantity) FROM public.order_items i WHERE i.order_id = o.id), 0)
  WHERE o.id IN (p_source, p_target);
  -- 移した先は商品が入ったので「商品未入力」を外す
  UPDATE public.orders SET items_pending = false WHERE id = p_target AND items_pending;
  RETURN moved;
END $$;

REVOKE ALL ON FUNCTION public.move_order_items(uuid, uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_order_items(uuid, uuid, uuid, jsonb, uuid) TO service_role;
