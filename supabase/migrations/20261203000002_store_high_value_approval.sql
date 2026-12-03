-- 店舗 POS: 高額取引の遠隔承認（docs/pos/design.md 2.3 節・11 章「未決事項」6）
-- 手順: 管理者の個人LINE（店舗の公式LINEを友だち追加して連携）に通知 → 承認ボタンの返信で承認。
-- 承認済みでなければ高額の支払いを記録できない（record_order_payment 自体は変えず、サーバーアクション側で止める）。

BEGIN;

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS line_admin_user_id text;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS high_value_approval_status text
  CONSTRAINT orders_high_value_approval_status_check CHECK (high_value_approval_status IN ('pending', 'approved'));
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS high_value_approval_requested_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS high_value_approved_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS high_value_approved_by text;

COMMIT;
