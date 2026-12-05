BEGIN;
-- 通販買取の法人申込。
-- 申込者（代表者または従業員）の本人確認は今までどおり個人として行い、法人の確認は登記簿（履歴事項全部証明書）の画像で行う。
-- 登記簿は法人ごとに 1 件の corporate_registrations にまとめ、同じ LINE 本人・同じ法人名・同じ住所の 2 回目以降は
-- 承認済みの登録を使い回してアップロードを省略する。画像本体は kyc-documents バケットの
-- <tenant_id>/corporate/<registration_id>/ 配下に置く。書き込みはサーバー（service_role）経由のみ。

CREATE TABLE public.corporate_registrations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 line_user_id text,
 corporate_name text NOT NULL CHECK (length(corporate_name) BETWEEN 1 AND 200),
 corporate_number text CHECK (corporate_number ~ '^[0-9]{13}$'),
 prefecture text NOT NULL CHECK (length(prefecture) BETWEEN 1 AND 20),
 address text NOT NULL CHECK (length(address) BETWEEN 1 AND 500),
 -- draft: 申込前（画像のアップロード中） / pending: 確認待ち / approved: 確認済み / rejected: 差し戻し（再提出待ち）
 status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected')),
 reject_reason text CHECK (reject_reason IS NULL OR length(reject_reason) BETWEEN 1 AND 500),
 reviewed_by uuid,
 reviewed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX corporate_registrations_line ON public.corporate_registrations(tenant_id, line_user_id, status);

CREATE TABLE public.corporate_registration_files (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 registration_id uuid NOT NULL REFERENCES public.corporate_registrations(id) ON DELETE RESTRICT,
 storage_path text NOT NULL UNIQUE CHECK (length(storage_path) BETWEEN 1 AND 500),
 uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX corporate_registration_files_registration ON public.corporate_registration_files(tenant_id, registration_id);

ALTER TABLE public.corporate_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.corporate_registration_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.corporate_registrations, public.corporate_registration_files FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.corporate_registrations, public.corporate_registration_files TO authenticated;
GRANT ALL ON public.corporate_registrations, public.corporate_registration_files TO service_role;
-- 閲覧条件は紙の本人確認書類と同じ（スタッフ、または二段階認証済みの管理者・マネージャー）
CREATE POLICY corporate_registrations_read ON public.corporate_registrations FOR SELECT TO authenticated USING (
 tenant_id=public.get_user_tenant_id(auth.uid()) AND
 (public.get_user_role(auth.uid())='staff' OR (public.get_user_role(auth.uid()) IN ('admin','manager') AND auth.jwt()->>'aal'='aal2'))
);
CREATE POLICY corporate_registration_files_read ON public.corporate_registration_files FOR SELECT TO authenticated USING (
 tenant_id=public.get_user_tenant_id(auth.uid()) AND
 (public.get_user_role(auth.uid())='staff' OR (public.get_user_role(auth.uid()) IN ('admin','manager') AND auth.jwt()->>'aal'='aal2'))
);

-- 注文側。一覧・支払い・明細でそのまま表示できるよう、法人名などは申込時点の内容を注文にも持つ。
-- corporate_verified_at は「登記簿を確認済みにした日時」。法人申込はこれが入るまで支払えない。
ALTER TABLE public.orders
 ADD COLUMN applicant_type text NOT NULL DEFAULT 'individual' CHECK (applicant_type IN ('individual','corporate')),
 ADD COLUMN corporate_registration_id uuid REFERENCES public.corporate_registrations(id),
 ADD COLUMN corporate_name text,
 ADD COLUMN corporate_number text,
 ADD COLUMN corporate_prefecture text,
 ADD COLUMN corporate_address text,
 ADD COLUMN corporate_applicant_role text CHECK (corporate_applicant_role IN ('representative','employee')),
 ADD COLUMN corporate_verified_at timestamptz,
 ADD CONSTRAINT orders_corporate_complete CHECK (
  applicant_type='individual' OR (corporate_registration_id IS NOT NULL AND corporate_name IS NOT NULL AND corporate_prefecture IS NOT NULL AND corporate_address IS NOT NULL AND corporate_applicant_role IS NOT NULL)
 );
CREATE INDEX orders_corporate_registration ON public.orders(corporate_registration_id) WHERE corporate_registration_id IS NOT NULL;

-- 法人申込の項目はサーバー（service_role）からしか変えられない。登記簿が未確認の間は支払いを記録できない。
-- 支払いの記録（record_order_payment）は注文の paid_amount を更新するので、どの経路の支払いもここで止まる。
CREATE FUNCTION public.guard_corporate_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' AND auth.role() IS DISTINCT FROM 'service_role' AND
  (NEW.applicant_type,NEW.corporate_registration_id,NEW.corporate_name,NEW.corporate_number,NEW.corporate_prefecture,NEW.corporate_address,NEW.corporate_applicant_role,NEW.corporate_verified_at)
  IS DISTINCT FROM
  (OLD.applicant_type,OLD.corporate_registration_id,OLD.corporate_name,OLD.corporate_number,OLD.corporate_prefecture,OLD.corporate_address,OLD.corporate_applicant_role,OLD.corporate_verified_at)
 THEN RAISE EXCEPTION '法人申込の内容は画面から直接変更できません'; END IF;
 IF NEW.applicant_type='corporate' AND (NEW.status IN ('振込済','振込確認済') OR NEW.paid_amount>0) THEN
  IF NEW.corporate_verified_at IS NULL OR NOT EXISTS (
   SELECT 1 FROM public.corporate_registrations r WHERE r.id=NEW.corporate_registration_id AND r.tenant_id=NEW.tenant_id AND r.status='approved'
  ) THEN RAISE EXCEPTION '登記簿が未確認です。確認済みにするまで支払いできません'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_corporate_order() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_guard_corporate_order BEFORE INSERT OR UPDATE ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.guard_corporate_order();

-- 登記簿の確認（確認済み／差し戻し）。登録の状態と、その登録を使う注文の確認日時を同時に更新する。
CREATE FUNCTION public.review_corporate_registration(p_tenant uuid,p_registration uuid,p_approve boolean,p_reason text,p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.corporate_registrations;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION '権限がありません'; END IF;
 SELECT * INTO r FROM public.corporate_registrations WHERE id=p_registration AND tenant_id=p_tenant FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '登記簿の登録が見つかりません'; END IF;
 IF r.status<>'pending' THEN RAISE EXCEPTION 'この登記簿は確認待ちではありません。再読み込みしてください'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.corporate_registration_files WHERE registration_id=p_registration) THEN RAISE EXCEPTION '登記簿の画像がありません'; END IF;
 IF NOT p_approve AND (p_reason IS NULL OR length(btrim(p_reason))=0) THEN RAISE EXCEPTION '差し戻しの理由を入力してください'; END IF;
 UPDATE public.corporate_registrations SET status=CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
  reject_reason=CASE WHEN p_approve THEN NULL ELSE btrim(p_reason) END,reviewed_by=p_actor,reviewed_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE id=p_registration;
 IF p_approve THEN
  UPDATE public.orders SET corporate_verified_at=clock_timestamp() WHERE tenant_id=p_tenant AND corporate_registration_id=p_registration AND corporate_verified_at IS NULL;
 END IF;
 INSERT INTO public.security_audit_events(tenant_id,actor_id,action,record_id,details)
 VALUES(p_tenant,p_actor,CASE WHEN p_approve THEN 'corporate_registration_approved' ELSE 'corporate_registration_rejected' END,p_registration,jsonb_build_object('reason',p_reason));
END $$;
REVOKE ALL ON FUNCTION public.review_corporate_registration(uuid,uuid,boolean,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.review_corporate_registration(uuid,uuid,boolean,text,uuid) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
