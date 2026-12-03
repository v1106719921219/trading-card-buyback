-- 店舗 POS: LINE QR チェックイン（docs/pos/design.md 6.3 節「決定済みでこれから作るもの」）
-- 店舗専用の公式 LINE（通販の Bot とは別チャンネル）から LIFF で受付し、受付番号を発行する。
-- 査定完了時の通知は orders.line_push_user_id（既存列、2026-08-30 追加）をそのまま使う。

BEGIN;

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS line_channel_id text;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS line_channel_secret text;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS line_liff_id text;

-- 次回以降の来店で LINE チェックインと客を自動で紐付けるため（任意・無ければ毎回新規扱い）
ALTER TABLE public.store_customers ADD COLUMN IF NOT EXISTS line_user_id text;
CREATE INDEX IF NOT EXISTS store_customers_tenant_line_user_idx ON public.store_customers (tenant_id, line_user_id) WHERE line_user_id IS NOT NULL;

COMMIT;
