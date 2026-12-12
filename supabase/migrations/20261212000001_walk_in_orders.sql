-- 持ち込み買取（商品なしで申込 → スタッフがあとから明細を入力）への対応。
-- これまでは「仮の商品を 1 つ入れて申込 → 管理画面で入れ直す」運用で、明細が未入力の申込を見分けられなかった。
--
-- items_pending : 持ち込み用リンクから商品なしで申込され、まだ明細が入っていない申込。明細を登録したら false に戻す。
--
-- 列の追加だけで、既存の行・既存の処理には影響しない（既定値 false）。2 回流しても壊れない。
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS items_pending boolean NOT NULL DEFAULT false;

-- 一覧の「商品未入力」絞り込み用（該当行はごく少数なので部分インデックス）
CREATE INDEX IF NOT EXISTS orders_items_pending_idx ON public.orders (tenant_id, created_at DESC) WHERE items_pending;
