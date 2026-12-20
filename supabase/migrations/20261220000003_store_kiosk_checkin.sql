-- 店舗 POS: 店頭の受付用の端末（お客様が自分で本人情報を入力するタブレット）からのチェックイン。
--
-- LINE を使わないお客様に、スタッフ用の POS 画面を触らせずに本人情報を入力してもらうためのもの。
-- - tenants.kiosk_token_hash: 受付用の端末を登録する合言葉のハッシュ（SHA-256）。設定タブで発行し、端末にはクッキーで持たせる。
--   合言葉そのものは保存しない。発行し直すと、前に登録した端末は使えなくなる
-- - orders.checkin_source: お客様が自分で入力して作った受付の入口。'kiosk' = 店頭の受付用の端末。
--   LINE チェックインは従来どおり line_push_user_id で見分ける（ここには入れない）
BEGIN;

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS kiosk_token_hash text;
COMMENT ON COLUMN public.tenants.kiosk_token_hash IS '店頭の受付用の端末を登録する合言葉の SHA-256。NULL なら受付用の端末は使えない';

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS checkin_source text;
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_checkin_source_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_checkin_source_check CHECK (checkin_source IS NULL OR checkin_source IN ('kiosk'));
COMMENT ON COLUMN public.orders.checkin_source IS 'お客様が自分で入力して作った受付の入口。kiosk: 店頭の受付用の端末';

COMMIT;
