// 法人申込の移行（20261205000001）: 登記簿が未確認の間は支払えない・確認の関数・画面からの直接変更の禁止・閲覧権限を確かめる
const fs = require('node:fs'), assert = require('node:assert/strict');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const A = 'aaaaaaaa-0000-0000-0000-000000000001', B = 'bbbbbbbb-0000-0000-0000-000000000002';
const staff = '11111111-1111-4111-8111-111111111111', admin = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333';
const individual = '44444444-4444-4444-8444-444444444441', corp1 = '44444444-4444-4444-8444-444444444442', corp2 = '44444444-4444-4444-8444-444444444443';
const reg = '55555555-5555-4555-8555-555555555551', regEmpty = '55555555-5555-4555-8555-555555555552';
let db, count = 0;
const q = async (sql, params) => (await db.query(sql, params)).rows;
async function test(name, f) { await f(); count++; console.log('PASS ' + name) }
async function session(role, uid = null, aal = 'aal1') {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claims',$1,false)", [JSON.stringify({ role, sub: uid, aal })]);
  await db.exec('SET ROLE ' + role);
}

(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT (auth.jwt()->>'sub')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT auth.jwt()->>'role'$$;
GRANT USAGE ON SCHEMA auth,public TO anon,authenticated,service_role;
CREATE TABLE tenants(id uuid primary key, slug text);
CREATE TABLE profiles(id uuid primary key, tenant_id uuid, role text);
CREATE FUNCTION get_user_role(user_id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT role FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION get_user_tenant_id(user_id uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT tenant_id FROM profiles WHERE profiles.id=$1$$;
CREATE TABLE orders(id uuid primary key, tenant_id uuid, status text, customer_name text, paid_amount bigint NOT NULL DEFAULT 0, notes text);
CREATE TABLE security_audit_events(id uuid primary key default gen_random_uuid(), tenant_id uuid, actor_id uuid, action text, record_id uuid, details jsonb);
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated,service_role;
INSERT INTO tenants VALUES('${A}','quadra'),('${B}','other');
INSERT INTO profiles VALUES('${staff}','${A}','staff'),('${admin}','${A}','admin'),('${other}','${B}','staff');
INSERT INTO orders(id,tenant_id,status,customer_name) VALUES('${individual}','${A}','検品完了','個人');`);

  await db.exec(fs.readFileSync('supabase/migrations/20261205000001_corporate_apply.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261206000001_corporate_ai_review.sql', 'utf8'));
  await db.exec('GRANT ALL ON public.orders TO authenticated,service_role');

  await session('service_role');
  await db.query(`INSERT INTO corporate_registrations(id,tenant_id,line_user_id,corporate_name,prefecture,address,status) VALUES
    ($1,$3,'Uline','株式会社テスト','東京都','渋谷区1-2-3','pending'),($2,$3,'Uline','株式会社空','東京都','渋谷区9','pending')`, [reg, regEmpty, A]);
  await db.query("INSERT INTO corporate_registration_files(tenant_id,registration_id,storage_path) VALUES($1,$2,'a/corporate/x/1.jpg')", [A, reg]);
  const corporate = `'corporate',$3,'株式会社テスト','東京都','渋谷区1-2-3','representative'`;
  await db.query(`INSERT INTO orders(id,tenant_id,status,customer_name,applicant_type,corporate_registration_id,corporate_name,corporate_prefecture,corporate_address,corporate_applicant_role)
    VALUES($1,$2,'検品完了','代表 太郎',${corporate})`, [corp1, A, reg]);
  await db.query(`INSERT INTO orders(id,tenant_id,status,customer_name,applicant_type,corporate_registration_id,corporate_name,corporate_prefecture,corporate_address,corporate_applicant_role)
    VALUES($1,$2,'申込','担当 花子',${corporate.replace('representative', 'employee')})`, [corp2, A, reg]);

  await test('個人の申込は今までどおり（既定は individual、支払いも通る）', async () => {
    assert.equal((await q('SELECT applicant_type FROM orders WHERE id=$1', [individual]))[0].applicant_type, 'individual');
    await db.query('UPDATE orders SET paid_amount=1000 WHERE id=$1', [individual]);
  });

  await test('法人申込は法人情報が揃っていないと作れない', async () => {
    await assert.rejects(() => db.query("INSERT INTO orders(id,tenant_id,status,applicant_type) VALUES(gen_random_uuid(),$1,'申込','corporate')", [A]), /orders_corporate_complete/);
  });

  await test('登記簿が未確認の間は、一部払いも支払い済みへの変更もできない（サーバー権限でも）', async () => {
    await assert.rejects(() => db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [corp1]), /登記簿が未確認/);
    await assert.rejects(() => db.query("UPDATE orders SET status='振込済' WHERE id=$1", [corp1]), /登記簿が未確認/);
    // 支払い以外の更新は通る
    await db.query("UPDATE orders SET notes='memo' WHERE id=$1", [corp1]);
  });

  await test('確認日時だけ入れても、登録が確認済みでなければ支払えない', async () => {
    await db.query('UPDATE orders SET corporate_verified_at=now() WHERE id=$1', [corp1]);
    await assert.rejects(() => db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [corp1]), /登記簿が未確認/);
    await db.query('UPDATE orders SET corporate_verified_at=NULL WHERE id=$1', [corp1]);
  });

  await test('画面（ログイン利用者）からは法人申込の項目を直接変えられない', async () => {
    await session('authenticated', admin, 'aal2');
    await assert.rejects(() => db.query('UPDATE orders SET corporate_verified_at=now() WHERE id=$1', [corp1]), /直接変更できません/);
    await assert.rejects(() => db.query("UPDATE orders SET applicant_type='individual' WHERE id=$1", [corp1]), /直接変更できません/);
    await db.query("UPDATE orders SET notes='ok' WHERE id=$1", [corp1]);
    await assert.rejects(() => db.query("UPDATE corporate_registrations SET status='approved' WHERE id=$1", [reg]), /permission denied/);
    await assert.rejects(() => db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,$3)', [A, reg, admin]), /permission denied/);
  });

  await test('登記簿の閲覧は自テナントのスタッフと、二段階認証済みの管理者だけ', async () => {
    await session('authenticated', staff);
    assert.equal((await q('SELECT id FROM corporate_registrations')).length, 2);
    assert.equal((await q('SELECT id FROM corporate_registration_files')).length, 1);
    await session('authenticated', admin, 'aal1');
    assert.equal((await q('SELECT id FROM corporate_registrations')).length, 0);
    await session('authenticated', admin, 'aal2');
    assert.equal((await q('SELECT id FROM corporate_registrations')).length, 2);
    await session('authenticated', other);
    assert.equal((await q('SELECT id FROM corporate_registrations')).length, 0);
    assert.equal((await q('SELECT id FROM corporate_registration_files')).length, 0);
  });

  await test('確認の関数: 画像なし・理由なしの差し戻し・別テナントは拒否', async () => {
    await session('service_role');
    await assert.rejects(() => db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,$3)', [A, regEmpty, staff]), /画像がありません/);
    await assert.rejects(() => db.query("SELECT public.review_corporate_registration($1,$2,false,'  ',$3)", [A, reg, staff]), /理由を入力/);
    await assert.rejects(() => db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,$3)', [B, reg, staff]), /見つかりません/);
  });

  await test('差し戻し → 再提出（確認待ちに戻す）→ 確認済みで、同じ登記簿の注文がすべて支払える', async () => {
    await db.query("SELECT public.review_corporate_registration($1,$2,false,'2ページ目がありません',$3)", [A, reg, staff]);
    let r = (await q('SELECT status,reject_reason FROM corporate_registrations WHERE id=$1', [reg]))[0];
    assert.deepEqual([r.status, r.reject_reason], ['rejected', '2ページ目がありません']);
    await assert.rejects(() => db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,$3)', [A, reg, staff]), /確認待ちではありません/);
    await assert.rejects(() => db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [corp1]), /登記簿が未確認/);

    await db.query("UPDATE corporate_registrations SET status='pending' WHERE id=$1", [reg]);
    await db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,$3)', [A, reg, staff]);
    r = (await q('SELECT status,reject_reason,reviewed_by FROM corporate_registrations WHERE id=$1', [reg]))[0];
    assert.deepEqual([r.status, r.reject_reason, r.reviewed_by], ['approved', null, staff]);
    const verified = await q('SELECT id FROM orders WHERE corporate_registration_id=$1 AND corporate_verified_at IS NOT NULL', [reg]);
    assert.equal(verified.length, 2);
    await db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [corp1]);
    await db.query("UPDATE orders SET status='振込済' WHERE id=$1", [corp1]);
    const audit = await q("SELECT action FROM security_audit_events WHERE record_id=$1 ORDER BY action", [reg]);
    assert.deepEqual(audit.map(a => a.action), ['corporate_registration_approved', 'corporate_registration_rejected']);
  });

  await test('確認済みの登記簿を使う 2 回目の申込は、作成時から支払える', async () => {
    const id = '44444444-4444-4444-8444-444444444449';
    await db.query(`INSERT INTO orders(id,tenant_id,status,customer_name,applicant_type,corporate_registration_id,corporate_name,corporate_prefecture,corporate_address,corporate_applicant_role,corporate_verified_at)
      VALUES($1,$2,'検品完了','代表 太郎',${corporate},now())`, [id, A, reg]);
    await db.query('UPDATE orders SET paid_amount=300 WHERE id=$1', [id]);
  });

  await test('AI の自動チェック: 結果を残せる。操作者なしで確認済みにでき、状態は決められた値だけ', async () => {
    const regAi = '55555555-5555-4555-8555-555555555553', orderAi = '44444444-4444-4444-8444-444444444451';
    await session('service_role');
    await db.query("INSERT INTO corporate_registrations(id,tenant_id,line_user_id,corporate_name,prefecture,address,status) VALUES($1,$2,'Uline','株式会社自動','東京都','港区1','pending')", [regAi, A]);
    await db.query("INSERT INTO corporate_registration_files(tenant_id,registration_id,storage_path) VALUES($1,$2,'a/corporate/y/1.jpg')", [A, regAi]);
    await db.query(`INSERT INTO orders(id,tenant_id,status,customer_name,applicant_type,corporate_registration_id,corporate_name,corporate_prefecture,corporate_address,corporate_applicant_role)
      VALUES($1,$2,'検品完了','代表 次郎','corporate',$3,'株式会社自動','東京都','港区1','representative')`, [orderAi, A, regAi]);
    await assert.rejects(() => db.query("UPDATE corporate_registrations SET ai_review_status='approved' WHERE id=$1", [regAi]), /ai_review_status/);
    await db.query(`UPDATE corporate_registrations SET ai_review='{"verdict":"pass"}', ai_review_status='needs_review', ai_reviewed_at=now() WHERE id=$1`, [regAi]);
    await assert.rejects(() => db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [orderAi]), /登記簿が未確認/);
    await db.query('SELECT public.review_corporate_registration($1,$2,true,NULL,NULL)', [A, regAi]);
    await db.query("UPDATE corporate_registrations SET ai_review_status='auto_approved' WHERE id=$1", [regAi]);
    const r = (await q('SELECT status,reviewed_by,ai_review_status FROM corporate_registrations WHERE id=$1', [regAi]))[0];
    assert.deepEqual([r.status, r.reviewed_by, r.ai_review_status], ['approved', null, 'auto_approved']);
    await db.query('UPDATE orders SET paid_amount=500 WHERE id=$1', [orderAi]);
    await session('authenticated', admin, 'aal2');
    await assert.rejects(() => db.query("UPDATE corporate_registrations SET ai_review_status='auto_approved' WHERE id=$1", [reg]), /permission denied/);
  });

  await test('名刺: サーバーだけが保存でき、閲覧は自テナントのスタッフと二段階認証済みの管理者だけ。注文を消すと一緒に消える', async () => {
    await session('service_role');
    await db.query("INSERT INTO order_business_cards(tenant_id,order_id,storage_path) VALUES($1,$2,'a/corporate/cards/x/1.jpg')", [A, corp2]);
    await session('authenticated', staff);
    assert.equal((await q('SELECT id FROM order_business_cards')).length, 1);
    await assert.rejects(() => db.query("INSERT INTO order_business_cards(tenant_id,order_id,storage_path) VALUES($1,$2,'a/2.jpg')", [A, corp2]), /permission denied/);
    await session('authenticated', admin, 'aal1');
    assert.equal((await q('SELECT id FROM order_business_cards')).length, 0);
    await session('authenticated', admin, 'aal2');
    assert.equal((await q('SELECT id FROM order_business_cards')).length, 1);
    await session('authenticated', other);
    assert.equal((await q('SELECT id FROM order_business_cards')).length, 0);
    await session('service_role');
    await db.query('DELETE FROM orders WHERE id=$1', [corp2]);
    assert.equal((await q('SELECT id FROM order_business_cards')).length, 0);
  });

  console.log(`corporate-apply-db: ok (${count} tests)`);
})().catch((e) => { console.error(e); process.exit(1) });
