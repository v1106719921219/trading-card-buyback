-- 支払予定が「未定」の注文でも、銀行振込の支払いを記録できるようにする。
--
-- 持ち込み用リンクの注文は支払予定が「未定」で始まる。その場で一部を振り込んだとき、
-- いったん支払予定を「銀行振込」に変えてから記録し、また戻す手間があった。
--
-- - 「未定」: 銀行振込を記録できる。支払予定は「未定」のまま変えないので、残額は振込待ち・振込 CSV・一括振込に載らない
-- - 「現金手渡し」: これまでどおり銀行振込は記録できない（現金で渡すと決めた注文への誤った振込記録を防ぐ）
BEGIN;

CREATE OR REPLACE FUNCTION public.block_bank_payment_for_cash_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.orders;
BEGIN
 IF NEW.method='bank_transfer' THEN
  SELECT * INTO o FROM public.orders WHERE id=NEW.order_id AND tenant_id=NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '注文が見つかりません'; END IF;
  IF o.planned_payment_method='cash' THEN RAISE EXCEPTION '支払予定が現金手渡しの注文には銀行振込を登録できません。先に支払予定を銀行振込か未定に変更してください'; END IF;
 END IF;
 RETURN NEW;
END $$;

COMMIT;
