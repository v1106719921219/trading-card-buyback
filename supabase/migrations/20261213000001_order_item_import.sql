-- 注文の詳細画面で、LINE のやりとりを貼り付けて明細をまとめて登録する機能への対応。
--
-- orders.line_chat_note : 明細を作るときに貼り付けた LINE のやりとり（何をいくらで合意したかの記録）。
-- product_aliases       : LINE での略称（「ハドウ」「ストーム」など）と商品の対応。スタッフが選んだ結果を覚え、次回から自動で当てる。
--
-- どちらも追加だけで、既存の行・既存の処理には影響しない。2 回流しても壊れない。
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS line_chat_note text;

CREATE TABLE IF NOT EXISTS public.product_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  -- 表記ゆれを吸収した形（NFKC・小文字・空白なし）で保存する
  alias text NOT NULL CHECK (length(alias) BETWEEN 1 AND 100),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- 1 つの略称は 1 つの商品に対応させる（選び直したら上書き）
  UNIQUE (tenant_id, alias)
);

-- 読み書きはサーバー側（権限を確認したあとの service_role）だけが行う
ALTER TABLE public.product_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_aliases FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.product_aliases TO service_role;
