const fs=require('node:fs'),assert=require('node:assert/strict');
const { PGlite }=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const A='aaaaaaaa-0000-0000-0000-000000000001', B='bbbbbbbb-0000-0000-0000-000000000002';
const staff='11111111-1111-4111-8111-111111111111', admin='22222222-2222-4222-8222-222222222222', manager='33333333-3333-4333-8333-333333333333';
const order='44444444-4444-4444-8444-444444444444', product='55555555-5555-4555-8555-555555555555', kyc='66666666-6666-4666-8666-666666666666';
let db,count=0;
async function test(name,f){await f();count++;console.log('PASS '+name)}
async function session(role,uid=null,aal='aal1'){await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({role,sub:uid,aal})]);await db.exec('SET ROLE '+role)}
async function fails(sql,params){await assert.rejects(()=>db.query(sql,params))}
(async()=>{
db=new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT (auth.jwt()->>'sub')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT auth.jwt()->>'role'$$;
GRANT USAGE ON SCHEMA auth,public TO anon,authenticated,service_role;
CREATE TABLE tenants(id uuid primary key,slug text);
CREATE TABLE profiles(id uuid primary key,tenant_id uuid,role text);
CREATE FUNCTION get_user_role(user_id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT role FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION get_user_tenant_id(user_id uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT tenant_id FROM profiles WHERE profiles.id=$1$$;
CREATE TABLE orders(id uuid primary key,tenant_id uuid,status text,customer_name text,customer_birth_date text,customer_occupation text,customer_prefecture text,customer_address text,customer_identity_method text,bank_name text,bank_branch text,bank_account_type text,bank_account_number text,bank_account_holder text,kyc_request_id uuid,identity_verified_at timestamptz,paid_at timestamptz,total_amount numeric,notes text,inspected_total_amount numeric,inspection_discount integer default 0,updated_at timestamptz default now(),payment_checked boolean default false);
CREATE TABLE products(id uuid primary key,tenant_id uuid,name text,price integer,is_active boolean,show_in_price_list boolean);
CREATE TABLE order_items(id uuid default gen_random_uuid(),order_id uuid,tenant_id uuid,product_id uuid,product_name text,unit_price integer,quantity integer);
CREATE TABLE kyc_requests(id uuid primary key,tenant_id uuid,status text);
CREATE TABLE kyc_audit_logs(id uuid,tenant_id uuid);
CREATE TABLE app_settings(key text,tenant_id uuid);
CREATE TABLE categories(id uuid,tenant_id uuid);CREATE TABLE subcategories(id uuid,tenant_id uuid);CREATE TABLE offices(id uuid,tenant_id uuid);
CREATE TABLE mf_tokens(id integer primary key,access_token text,refresh_token text);
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role;
INSERT INTO tenants VALUES('${A}','quadra'),('${B}','other');
INSERT INTO profiles VALUES('${staff}','${A}','staff'),('${admin}','${A}','admin'),('${manager}','${A}','manager');
INSERT INTO orders(id,tenant_id,status) VALUES('${order}','${A}','申込');
INSERT INTO products VALUES('${product}','${A}','Fixture',80,true,true);
INSERT INTO order_items(order_id,tenant_id,product_id,product_name,unit_price,quantity) VALUES('${order}','${A}','${product}','Fixture',100,10);
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_tenant ON orders FOR ALL TO authenticated USING(tenant_id=get_user_tenant_id(auth.uid())) WITH CHECK(tenant_id=get_user_tenant_id(auth.uid()));
CREATE POLICY orders_insert_anon ON orders FOR INSERT TO anon WITH CHECK(tenant_id IS NOT NULL);
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY existing_items ON order_items FOR ALL TO authenticated USING(true) WITH CHECK(true);
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_select ON profiles FOR SELECT TO authenticated USING(id=auth.uid());
CREATE POLICY profiles_update_admin ON profiles FOR UPDATE TO authenticated USING(get_user_role(auth.uid())='admin') WITH CHECK(get_user_role(auth.uid())='admin');
`);
for(const f of ['20260913000002_security_workflow_guards.sql','20260913000003_shared_security_controls.sql','20260913000004_staff_access_revocation.sql','20261006000001_cash_payment_method.sql','20261006000002_partial_payments.sql','20261013000001_deferred_kyc.sql','20261013000002_paper_kyc.sql','20261024000001_paper_kyc_documents.sql','20261024000002_paper_kyc_document_types.sql','20261104000001_planned_payment_method.sql','20261108000001_remaining_payment_plan.sql','20261220000002_bank_transfer_for_undecided_order.sql'])await db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
await test('paper KYC document rows readable only by own-tenant staff or MFA admins; browser roles cannot write',async()=>{
 await session('service_role');await db.query("INSERT INTO order_paper_kyc_documents(tenant_id,order_id,label,storage_path,uploaded_by) VALUES($1,$2,'front','fixture/paper/front.jpg',$3)",[A,order,staff]);
 await session('authenticated',staff);assert.equal((await db.query('SELECT id FROM order_paper_kyc_documents')).rows.length,1);
 await fails("INSERT INTO order_paper_kyc_documents(tenant_id,order_id,label,storage_path,uploaded_by) VALUES($1,$2,'back','fixture/paper/back.jpg',$3)",[A,order,staff]);await fails('DELETE FROM order_paper_kyc_documents');
 await session('authenticated',admin);assert.equal((await db.query('SELECT id FROM order_paper_kyc_documents')).rows.length,0);
 await session('authenticated',admin,'aal2');assert.equal((await db.query('SELECT id FROM order_paper_kyc_documents')).rows.length,1);
 await session('service_role');await db.query('DELETE FROM order_paper_kyc_documents');
});
await test('anonymous direct order creation rejected',async()=>{await session('anon');await fails('INSERT INTO orders(id,tenant_id,status) VALUES(gen_random_uuid(),$1,$2)',[A,'申込'])});
await test('staff bank/identity/payment changes rejected, ordinary notes allowed',async()=>{await session('authenticated',staff);for(const set of ["bank_account_number='9999999'","identity_verified_at=now()","status='振込済'","paid_at=now()"]){await fails(`UPDATE orders SET ${set} WHERE id=$1`,[order])}await db.query('UPDATE orders SET notes=$1 WHERE id=$2',['fixture',order]);assert.equal((await db.query('SELECT notes FROM orders WHERE id=$1',[order])).rows[0].notes,'fixture')});
await test('cross-tenant items rejected despite permissive legacy policy',async()=>{await session('authenticated',staff);await fails('INSERT INTO order_items(order_id,tenant_id,product_id,unit_price,quantity) VALUES($1,$2,$3,80,1)',[order,B,product]);await db.query('INSERT INTO order_items(order_id,tenant_id,product_id,unit_price,quantity) VALUES($1,$2,$3,80,1)',[order,A,product]);await db.query('DELETE FROM order_items WHERE unit_price=80')});
await test('admin password-only session cannot read orders',async()=>{await session('authenticated',admin);assert.equal((await db.query('SELECT * FROM orders')).rows.length,0);await session('authenticated',admin,'aal2');assert.equal((await db.query('SELECT id FROM orders')).rows.length,1)});
await test('unapproved KYC blocks payment atomically',async()=>{await session('service_role');await db.query('INSERT INTO kyc_requests VALUES($1,$2,$3)',[kyc,A,'processing']);await db.query("UPDATE orders SET status='検品完了',kyc_request_id=$1 WHERE id=$2",[kyc,order]);await session('authenticated',manager,'aal2');await fails("UPDATE orders SET status='振込済' WHERE id=$1",[order]);await session('service_role');await db.query("UPDATE kyc_requests SET status='approved' WHERE id=$1",[kyc]);await db.query('UPDATE orders SET identity_verified_at=now() WHERE id=$1',[order]);await session('authenticated',manager,'aal2');await db.query("UPDATE orders SET status='振込済',paid_at=now() WHERE id=$1",[order]);await fails("UPDATE orders SET status='検品完了' WHERE id=$1",[order])});
await test('customer item RPC rejects browser roles and other tenant',async()=>{await session('authenticated',staff);await fails('SELECT replace_owned_order_items($1,$2,$3)',[A,order,'[]']);await session('service_role');await db.query("UPDATE orders SET status='申込' WHERE id=$1",[order]);await fails('SELECT replace_owned_order_items($1,$2,$3)',[B,order,JSON.stringify([{product_id:product,unit_price:100,quantity:1}])])});
await test('old-price quantity inflation rolls back; current-price additions succeed',async()=>{await session('service_role');const call=items=>db.query('SELECT replace_owned_order_items($1,$2,$3)',[A,order,JSON.stringify(items)]);await assert.rejects(()=>call([{product_id:product,unit_price:100,quantity:5},{product_id:product,unit_price:100,quantity:6}]));assert.equal((await db.query('SELECT sum(quantity)::int AS n FROM order_items')).rows[0].n,10);await call([{product_id:product,unit_price:100,quantity:10},{product_id:product,unit_price:80,quantity:1}]);assert.equal(Number((await db.query('SELECT total_amount FROM orders')).rows[0].total_amount),1080)});
await test('shared counter works across repeated calls and is server-only',async()=>{await session('service_role');assert.equal((await db.query("SELECT consume_security_limit('fixture',1,60) AS ok")).rows[0].ok,true);assert.equal((await db.query("SELECT consume_security_limit('fixture',1,60) AS ok")).rows[0].ok,false);await session('authenticated',admin,'aal2');await fails("SELECT consume_security_limit('fixture',1,60)")});
await test('cash method requires privileged MFA and paid date; logs corrections and clears on reopen',async()=>{
 await session('service_role');await db.query("UPDATE orders SET status='振込済',paid_at=now(),payment_method='cash',payment_date=(now() at time zone 'Asia/Tokyo')::date WHERE id=$1",[order]);
 await session('authenticated',staff);await fails("UPDATE orders SET payment_method='bank_transfer' WHERE id=$1",[order]);
 await session('authenticated',manager,'aal2');await fails("UPDATE orders SET payment_date=NULL WHERE id=$1",[order]);await fails("UPDATE orders SET payment_date=(now() at time zone 'Asia/Tokyo')::date + 1 WHERE id=$1",[order]);
 await db.query("UPDATE orders SET payment_method='bank_transfer' WHERE id=$1",[order]);
 await session('authenticated',admin,'aal2');await db.query("UPDATE orders SET status='検品完了' WHERE id=$1",[order]);
 const row=(await db.query('SELECT payment_method,payment_date,paid_at FROM orders WHERE id=$1',[order])).rows[0];assert.deepEqual(row,{payment_method:null,payment_date:null,paid_at:null});
 await session('service_role');assert.ok((await db.query("SELECT count(*)::int n FROM security_audit_events WHERE action='payment_method_changed'")).rows[0].n>=3);
});

const partial='77777777-7777-4777-8777-777777777777', final='88888888-8888-4888-8888-888888888888';
const snapshot=async()=> (await db.query('SELECT * FROM orders WHERE id=$1',[order])).rows[0];
const pay=(id,amount,stamp,method='cash',tenant=A,date='2026-01-02',plan=null)=>db.query('SELECT record_order_payment($1,$2,$3,$4,$5,$6,$7,false,$8)',[tenant,order,method,amount,date,id,stamp,plan]);
await test('partial payments reject unauthorized, foreign tenant, invalid amount/date and KYC',async()=>{
 await session('service_role');await db.query("UPDATE orders SET status='検品完了',total_amount=1696500,kyc_request_id=$1,identity_verified_at=now() WHERE id=$2",[kyc,order]);const stamp=(await snapshot()).updated_at;
 await session('authenticated',staff);await assert.rejects(()=>pay(partial,1000000,stamp));
 await session('authenticated',manager,'aal2');await assert.rejects(()=>pay(partial,1000000,stamp,'cash',B));
 for(const amount of [0,-1,1696501]) await assert.rejects(()=>pay(partial,amount,stamp));
 await assert.rejects(()=>pay(partial,1,stamp,'other'));await assert.rejects(()=>pay(partial,1,stamp,'cash',A,'2099-01-01'));
 await session('service_role');await db.query("UPDATE kyc_requests SET status='processing' WHERE id=$1",[kyc]);await assert.rejects(()=>pay(partial,1000000,stamp));await db.query("UPDATE kyc_requests SET status='approved' WHERE id=$1",[kyc]);
});
await test('cash 1000000 leaves 696500, idempotent retry and stale second request cannot double pay',async()=>{
 await session('authenticated',manager,'aal2');const stamp=(await snapshot()).updated_at;
 await assert.rejects(()=>pay(partial,1000000,stamp),/残りの支払方法/);await assert.rejects(()=>pay(partial,1000000,stamp,'cash',A,'2026-01-02','later'));
 await pay(partial,1000000,stamp,'cash',A,'2026-01-02','bank_transfer');await pay(partial,1000000,stamp);
 const o=await snapshot();assert.equal(Number(o.paid_amount),1000000);assert.equal(o.status,'検品完了');assert.equal(o.paid_at,null);assert.equal(Number(o.total_amount)-Number(o.paid_amount),696500);
 assert.equal(o.planned_payment_method,'bank_transfer');assert.equal(o.payment_checked,false);
 await assert.rejects(()=>pay(final,696500,stamp,'bank_transfer'));
 await fails("UPDATE orders SET paid_amount=0 WHERE id=$1",[order]);await fails("UPDATE orders SET status='振込済' WHERE id=$1",[order]);await fails("UPDATE orders SET total_amount=999999 WHERE id=$1",[order]);
 await fails("INSERT INTO order_payments(id,tenant_id,order_id,method,amount,paid_on,prior_status) VALUES(gen_random_uuid(),$1,$2,'cash',1,'2026-01-02','検品完了')",[A,order]);
 await fails('DELETE FROM order_payments WHERE id=$1',[partial]);
});
await test('undecided remainder stays off the transfer list; cash plan blocks bank transfer until the plan is changed; cash history no longer blocks it',async()=>{
 await session('authenticated',manager,'aal2');
 await db.query("UPDATE orders SET planned_payment_method='undecided',planned_payment_note='客が未定' WHERE id=$1",[order]);
 await fails('UPDATE orders SET payment_checked=true WHERE id=$1',[order]);
 await db.query("UPDATE orders SET planned_payment_method='cash',planned_payment_note='後日現金' WHERE id=$1",[order]);
 let stamp=(await snapshot()).updated_at;await assert.rejects(()=>pay(final,696500,stamp,'bank_transfer'),/支払予定が現金手渡し/);
 await session('authenticated',staff);await fails("UPDATE orders SET planned_payment_method='bank_transfer',planned_payment_note='スタッフが変更' WHERE id=$1",[order]);
 await session('authenticated',manager,'aal2');await db.query("UPDATE orders SET planned_payment_method='bank_transfer',planned_payment_note='残りは振込' WHERE id=$1",[order]);
 const after=await snapshot();assert.equal(after.payment_method,'cash');assert.equal(after.planned_payment_method,'bank_transfer');
 await session('service_role');assert.ok((await db.query("SELECT count(*)::int n FROM security_audit_events WHERE action='planned_payment_changed' AND record_id=$1",[order])).rows[0].n>=3);
 await session('authenticated',manager,'aal2');
});
await test('remaining bank payment completes mixed payment exactly once',async()=>{
 const stamp=(await snapshot()).updated_at;await pay(final,696500,stamp,'bank_transfer');await pay(final,696500,stamp,'bank_transfer');
 const o=await snapshot();assert.equal(o.status,'振込済');assert.equal(o.payment_method,'mixed');assert.equal(Number(o.paid_amount),1696500);assert.equal(Number(o.bank_paid_amount),696500);assert.equal(o.bank_payment_count,1);
 await assert.rejects(()=>pay('99999999-9999-4999-8999-999999999999',1,o.updated_at));
});
await test('void preserves history, is admin only, restores remainder and rejects stale correction',async()=>{
 const call=(id,stamp)=>db.query('SELECT void_order_payment($1,$2,$3,$4,$5)',[A,order,id,'入力間違い',stamp]);const stamp=(await snapshot()).updated_at;
 await assert.rejects(()=>call(final,stamp));await session('authenticated',admin,'aal2');await call(final,stamp);
 let o=await snapshot();assert.equal(o.status,'検品完了');assert.equal(Number(o.paid_amount),1000000);assert.equal(o.payment_method,'cash');assert.equal(Number(o.bank_paid_amount),0);
 await assert.rejects(()=>call(partial,stamp));await call(partial,o.updated_at);o=await snapshot();assert.equal(Number(o.paid_amount),0);assert.equal(o.payment_method,null);
 const history=await db.query('SELECT * FROM order_payments WHERE order_id=$1',[order]);assert.equal(history.rows.length,2);assert.ok(history.rows.every(p=>p.voided_at && p.void_reason));
});
await test('disabled staff loses database access with an existing session',async()=>{await session('service_role');await db.query('UPDATE profiles SET is_active=false WHERE id=$1',[staff]);await session('authenticated',staff);assert.equal((await db.query('SELECT * FROM orders')).rows.length,0);await fails('INSERT INTO order_items(order_id,tenant_id,product_id,quantity,unit_price) VALUES($1,$2,$3,1,80)',[order,A,product]);});
await test('deferred KYC blocks cash/bank partial payments and status bypass until approved',async()=>{
 await session('service_role');
 const d='11112222-1111-4111-8111-111111111111';
 await db.query("INSERT INTO orders(id,tenant_id,status,total_amount,kyc_deferred) VALUES($1,$2,'申込',1000,true)",[d,A]);
 await fails('UPDATE orders SET kyc_deferred=false WHERE id=$1',[d]);
 await fails("UPDATE orders SET status='振込済',paid_at=now() WHERE id=$1",[d]);
 await fails("UPDATE orders SET identity_verified_at=now(),status='振込済' WHERE id=$1",[d]);
 const payDeferred=async(method)=>{
  const stamp=(await db.query('SELECT updated_at FROM orders WHERE id=$1',[d])).rows[0].updated_at;
  return db.query('SELECT record_order_payment($1,$2,$3,$4,$5,$6,$7,false,$8)',[A,d,method,100,'2026-10-01',require('node:crypto').randomUUID(),stamp,method==='cash'?'undecided':null]);
 };
 await session('authenticated',admin,'aal2');
 for(const method of ['cash','bank_transfer'])await assert.rejects(()=>payDeferred(method));
 await session('service_role');
 await fails("INSERT INTO order_payments(id,tenant_id,order_id,method,amount,paid_on,prior_status) VALUES(gen_random_uuid(),$1,$2,'cash',100,'2026-10-01','申込')",[A,d]);
 await db.query("UPDATE kyc_requests SET status='processing' WHERE id=$1",[kyc]);
 await db.query('UPDATE orders SET kyc_request_id=$1,identity_verified_at=now() WHERE id=$2',[kyc,d]);
 await session('authenticated',admin,'aal2');await assert.rejects(()=>payDeferred('cash'));
 await session('service_role');await db.query("UPDATE kyc_requests SET status='approved' WHERE id=$1",[kyc]);
 await session('authenticated',admin,'aal2');await payDeferred('cash');
 let planned=(await db.query('SELECT planned_payment_method,planned_payment_note FROM orders WHERE id=$1',[d])).rows[0];assert.equal(planned.planned_payment_method,'undecided');assert.match(planned.planned_payment_note,/残り 900 円は未定/);
 // 支払予定が「未定」のままでも銀行振込を記録できる。支払予定は変わらず、振込対象にも選べない
 await payDeferred('bank_transfer');
 planned=(await db.query('SELECT planned_payment_method,paid_amount,bank_paid_amount,payment_method,status FROM orders WHERE id=$1',[d])).rows[0];
 assert.equal(planned.planned_payment_method,'undecided');assert.equal(Number(planned.paid_amount),200);assert.equal(Number(planned.bank_paid_amount),100);assert.equal(planned.payment_method,'mixed');assert.equal(planned.status,'申込');
 await fails('UPDATE orders SET payment_checked=true WHERE id=$1',[d]);
 await db.query("UPDATE orders SET planned_payment_method='cash',planned_payment_note='残りは現金に決定' WHERE id=$1",[d]);await assert.rejects(()=>payDeferred('bank_transfer'),/支払予定が現金手渡し/);
 await db.query("UPDATE orders SET planned_payment_method='bank_transfer',planned_payment_note='残りは振込に決定' WHERE id=$1",[d]);await payDeferred('bank_transfer');
 const actual=(await db.query('SELECT paid_amount,kyc_deferred FROM orders WHERE id=$1',[d])).rows[0];
 assert.equal(Number(actual.paid_amount),300);assert.equal(actual.kyc_deferred,true);
});
const paperOrder='abcdef00-0000-4000-8000-000000000001';
const paperSnapshot=async()=> (await db.query('SELECT * FROM orders WHERE id=$1',[paperOrder])).rows[0];
const approvePaper=(tenant,stamp,check=true,date='2026-10-01',storage='Fixture cabinet',type='residence_certificate',orderId=paperOrder)=>db.query('SELECT approve_order_paper_kyc($1,$2,$3,$4,$5,$6,$7,$8,$9)',[tenant,orderId,type,date,storage,check,true,true,stamp]);
const payPaper=async(method,amount=100)=>db.query('SELECT record_order_payment($1,$2,$3,$4,$5,$6,$7)',[A,paperOrder,method,amount,'2026-10-01',require('node:crypto').randomUUID(),(await paperSnapshot()).updated_at]);
await test('paper approval requires staff or MFA admin/manager, tenant ownership, receipt and matching checks',async()=>{
 await session('service_role');
 await db.query("INSERT INTO orders(id,tenant_id,status,total_amount,kyc_deferred,customer_name,customer_birth_date,customer_occupation,customer_prefecture,customer_address,bank_name,bank_branch,bank_account_type,bank_account_number,bank_account_holder) VALUES($1,$2,'検品完了',1000,true,'Fixture','1990-01-01','Fixture job','Tokyo','Fixture address','Fixture bank','Fixture branch','普通','0000000','FIXTURE')",[paperOrder,A]);
 const stamp=(await paperSnapshot()).updated_at;
 await assert.rejects(()=>approvePaper(A,stamp));
 await session('anon');await assert.rejects(()=>approvePaper(A,stamp));
 await session('authenticated',staff);await assert.rejects(()=>approvePaper(A,stamp,true,'2026-10-01','Fixture cabinet','driving_license'));await assert.rejects(()=>approvePaper(A,stamp,true,'2026-10-01','Fixture cabinet','bogus'));
 await session('authenticated',admin);await assert.rejects(()=>approvePaper(A,stamp));
 await session('authenticated',manager,'aal2');await assert.rejects(()=>approvePaper(B,stamp));
 await assert.rejects(()=>approvePaper(A,stamp,false));await assert.rejects(()=>approvePaper(A,stamp,true,'2099-01-01'));await assert.rejects(()=>approvePaper(A,stamp,true,'2026-10-01',''));
 await assert.rejects(()=>approvePaper(A,'2000-01-01'));await assert.rejects(()=>payPaper('bank_transfer'));
 await db.query('UPDATE orders SET bank_account_holder=NULL WHERE id=$1',[paperOrder]);await assert.rejects(async()=>approvePaper(A,(await paperSnapshot()).updated_at));
 await db.query("UPDATE orders SET bank_account_holder='FIXTURE' WHERE id=$1",[paperOrder]);
});
await test('paper approval is atomic and idempotent; customer/bank changes and cash bypass remain blocked',async()=>{
 const stamp=(await paperSnapshot()).updated_at;
 await approvePaper(A,stamp);await approvePaper(A,stamp);
 const o=await paperSnapshot();assert.ok(o.identity_verified_at);assert.equal(o.kyc_request_id,null);assert.equal(o.kyc_deferred,true);
 assert.equal((await db.query('SELECT count(*)::int n FROM order_paper_kyc WHERE order_id=$1',[paperOrder])).rows[0].n,1);
 for(const set of ["bank_account_number='7654321'","customer_name='Other'","customer_address='Elsewhere'","kyc_deferred=false","status='振込済',paid_at=now(),payment_method='cash',payment_date='2026-10-01'"])
  await fails(`UPDATE orders SET ${set} WHERE id=$1`,[paperOrder]);
 await fails('DELETE FROM order_paper_kyc WHERE order_id=$1',[paperOrder]);
 await assert.rejects(()=>payPaper('cash'));
 await session('service_role');await fails("INSERT INTO order_payments(id,tenant_id,order_id,method,amount,paid_on,prior_status) VALUES(gen_random_uuid(),$1,$2,'cash',100,'2026-10-01','検品完了')",[A,paperOrder]);
 await fails('UPDATE order_paper_kyc SET revoked_at=now() WHERE order_id=$1',[paperOrder]);
 await session('authenticated',manager,'aal2');await payPaper('bank_transfer');assert.equal(Number((await paperSnapshot()).paid_amount),100);
});
await test('paper revocation is admin-only, requires clearing paid records and preserves history',async()=>{
 const revoke=async()=>db.query('SELECT revoke_order_paper_kyc($1,$2,$3,$4)',[A,paperOrder,'Fixture correction',(await paperSnapshot()).updated_at]);
 await assert.rejects(revoke);await session('authenticated',admin,'aal2');await assert.rejects(revoke);
 const payment=(await db.query('SELECT id FROM order_payments WHERE order_id=$1 AND voided_at IS NULL',[paperOrder])).rows[0];
 await db.query('SELECT void_order_payment($1,$2,$3,$4,$5)',[A,paperOrder,payment.id,'Fixture correction',(await paperSnapshot()).updated_at]);
 await revoke();assert.equal((await paperSnapshot()).identity_verified_at,null);await assert.rejects(()=>payPaper('bank_transfer'));
 await approvePaper(A,(await paperSnapshot()).updated_at);await payPaper('bank_transfer',1000);
 const o=await paperSnapshot();assert.equal(o.status,'振込済');assert.equal(Number(o.paid_amount),1000);assert.equal(o.payment_method,'bank_transfer');
 assert.equal((await db.query('SELECT count(*)::int n FROM order_paper_kyc WHERE order_id=$1',[paperOrder])).rows[0].n,2);
 assert.equal((await db.query("SELECT count(*)::int n FROM security_audit_events WHERE record_id=$1 AND action IN ('paper_kyc_approved','paper_kyc_revoked')",[paperOrder])).rows[0].n,3);
 await session('service_role');await db.query('UPDATE profiles SET tenant_id=$1 WHERE id=$2',[B,manager]);
 await session('authenticated',manager,'aal2');assert.equal((await db.query('SELECT * FROM order_paper_kyc')).rows.length,0);
});
await test('staff approves a licence copy only after an image is stored; order becomes verified and bank-only',async()=>{
 const copyOrder='abcdef00-0000-4000-8000-000000000002', activeStaff='77777777-7777-4777-8777-777777777777'; // 既定の staff は先のテストで停止済み
 const snap=async()=> (await db.query('SELECT * FROM orders WHERE id=$1',[copyOrder])).rows[0];
 await session('service_role');await db.query('INSERT INTO profiles(id,tenant_id,role) VALUES($1,$2,$3)',[activeStaff,A,'staff']);
 await db.query("INSERT INTO orders(id,tenant_id,status,total_amount,kyc_deferred,customer_name,customer_birth_date,customer_occupation,customer_prefecture,customer_address,bank_name,bank_branch,bank_account_type,bank_account_number,bank_account_holder) VALUES($1,$2,'検品完了',1000,true,'Fixture','1990-01-01','Fixture job','Tokyo','Fixture address','Fixture bank','Fixture branch','普通','0000000','FIXTURE')",[copyOrder,A]);
 await session('authenticated',activeStaff);
 await assert.rejects(async()=>approvePaper(A,(await snap()).updated_at,true,'2026-10-01','Fixture cabinet','driving_license',copyOrder));
 await session('service_role');await db.query("INSERT INTO order_paper_kyc_documents(tenant_id,order_id,label,storage_path,uploaded_by) VALUES($1,$2,'front','fixture/paper/copy-front.jpg',$3)",[A,copyOrder,activeStaff]);
 await session('authenticated',activeStaff);
 await fails('UPDATE orders SET identity_verified_at=now() WHERE id=$1',[copyOrder]);
 await approvePaper(A,(await snap()).updated_at,true,'2026-10-01','Fixture cabinet','driving_license',copyOrder);
 const o=await snap();assert.ok(o.identity_verified_at);assert.equal(o.customer_identity_method,'紙確認済み（運転免許証コピー・本人名義振込限定）');
 assert.equal((await db.query('SELECT document_type FROM order_paper_kyc WHERE order_id=$1 AND revoked_at IS NULL',[copyOrder])).rows[0].document_type,'driving_license');
 await fails('UPDATE orders SET identity_verified_at=NULL WHERE id=$1',[copyOrder]);
 await assert.rejects(async()=>db.query('SELECT record_order_payment($1,$2,$3,$4,$5,$6,$7)',[A,copyOrder,'cash',100,'2026-10-01',require('node:crypto').randomUUID(),(await snap()).updated_at]));
 await session('service_role');assert.equal((await db.query("SELECT (details->>'document_type') t,(details->>'image_count')::int n FROM security_audit_events WHERE record_id=$1 AND action='paper_kyc_approved'",[copyOrder])).rows[0].t,'driving_license');
});
console.log(`${count} DB tests passed against isolated PostgreSQL; no production connections.`);await db.close();
})().catch(async e=>{console.error(e.message);if(db)await db.close();process.exitCode=1});
