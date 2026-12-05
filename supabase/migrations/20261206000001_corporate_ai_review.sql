BEGIN;
-- 法人申込: 登記簿の AI 自動チェックの結果と、従業員の名刺（任意）。
-- AI が登記簿の画像を読み、申込内容（法人名・住所・代表者・口座名義）とすべて一致すれば自動で確認済みにする。
-- 一致しない・読めない・AI が動かないときは今までどおりスタッフの確認待ちのまま。結果は登録に残して管理画面に出す。

ALTER TABLE public.corporate_registrations
 ADD COLUMN ai_review jsonb,
 -- auto_approved: AI が自動で確認済みにした / needs_review: AI は確認済みにせずスタッフの確認待ち
 ADD COLUMN ai_review_status text CHECK (ai_review_status IN ('auto_approved','needs_review')),
 ADD COLUMN ai_reviewed_at timestamptz;

-- 従業員（担当者）の名刺。任意。注文ごとに持つ。画像本体は kyc-documents バケットの
-- <tenant_id>/corporate/cards/<order_id>/ 配下。書き込みはサーバー（service_role）経由のみ。
CREATE TABLE public.order_business_cards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
 storage_path text NOT NULL UNIQUE CHECK (length(storage_path) BETWEEN 1 AND 500),
 uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX order_business_cards_order ON public.order_business_cards(tenant_id, order_id);

ALTER TABLE public.order_business_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_business_cards FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.order_business_cards TO authenticated;
GRANT ALL ON public.order_business_cards TO service_role;
-- 閲覧条件は登記簿と同じ（スタッフ、または二段階認証済みの管理者・マネージャー）
CREATE POLICY order_business_cards_read ON public.order_business_cards FOR SELECT TO authenticated USING (
 tenant_id=public.get_user_tenant_id(auth.uid()) AND
 (public.get_user_role(auth.uid())='staff' OR (public.get_user_role(auth.uid()) IN ('admin','manager') AND auth.jwt()->>'aal'='aal2'))
);

NOTIFY pgrst,'reload schema';
COMMIT;
