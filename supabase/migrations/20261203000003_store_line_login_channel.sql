-- 店舗 POS: LINE QRチェックインの土台変更。
-- LINEの仕様変更で、Messaging APIチャンネルにはLIFFを追加できなくなったため、
-- LIFF専用に別の「LINE Loginチャンネル」を作る必要がある。LIFFのIDトークンのaud（宛先）は
-- このLoginチャンネルのIDになるので、Messaging APIチャンネル（line_channel_id）とは別に持つ。

BEGIN;

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS line_login_channel_id text;

COMMIT;
