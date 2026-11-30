// 店舗 POS の追加申請の移行（20261201000001）: 状態の制約、RLS（読むのは同じテナントのスタッフ、書くのはサーバーだけ）、明細との紐付けを PGlite で確かめる
const fs=require('node:fs'),assert=require('node:assert/strict');
const { PGlite }=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const S='bbbbbbbb-0000-0000-0000-000000000002', Q='aaaaaaaa-0000-0000-0000-000000000001';
const staff='11111111-1111-4111-8111-111111111111', onlineStaff='77777777-7777-4777-8777-777777777777';
const order='44444444-4444-4444-8444-444444444444';
const uuid=(n)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let db,count=0;
async function test(name,f){await f();count++;console.log('PASS '+name)}
async function session(role,uid=null){await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({role,sub:uid})]);await db.exec('SET ROLE '+role)}
async function failsWith(re,sql,params){await assert.rejects(()=>db.query(sql,params),(e)=>{assert.match(String(e.message),re);return true})}
const q=async(sql,params)=>(await db.query(sql,params)).rows;
(async()=>{
db=new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT (auth.jwt()->>'sub')::uuid$$;
GRANT USAGE ON SCHEMA auth,public TO anon,authenticated,service_role;
CREATE TABLE tenants(id uuid primary key,slug text);
CREATE TABLE profiles(id uuid primary key,tenant_id uuid,role text);
CREATE FUNCTION get_user_role(user_id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT role FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION get_user_tenant_id(user_id uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT tenant_id FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION update_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.updated_at=now();RETURN NEW;END$$;
CREATE TABLE orders(id uuid primary key,tenant_id uuid,status text);
CREATE TABLE order_items(id uuid primary key default gen_random_uuid(),order_id uuid,tenant_id uuid,product_name text,unit_price integer,quantity integer);
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role;
INSERT INTO tenants VALUES('${S}','yamaguchi-cardshop'),('${Q}','quadra');
INSERT INTO profiles VALUES('${staff}','${S}','staff'),('${onlineStaff}','${Q}','staff');
INSERT INTO orders VALUES('${order}','${S}','申込');
`);
const sql=fs.readFileSync('supabase/migrations/20261201000001_store_product_requests.sql','utf8');
await db.exec(sql); await db.exec(sql); // 2 回流しても壊れない

await test('申請は pending で入り、確認済みにするには確認日時が要る',async()=>{
 await session('service_role');
 await db.query("INSERT INTO store_products(id,tenant_id,name,model_number,buy_price,requested_by_name,source_order_id,requested_name) VALUES($1,$2,'りざーどん',NULL,9000,'中村',$3,'りざーどん')",[uuid(1),S,order]);
 assert.equal((await q('SELECT status FROM store_products WHERE id=$1',[uuid(1)]))[0].status,'pending');
 await failsWith(/store_products_review_check/,"UPDATE store_products SET status='approved' WHERE id=$1",[uuid(1)]);
 await failsWith(/store_products_status_check/,"UPDATE store_products SET status='done', reviewed_at=now() WHERE id=$1",[uuid(1)]);
 await failsWith(/store_products_buy_price_check/,"UPDATE store_products SET buy_price=-1 WHERE id=$1",[uuid(1)]);
 await failsWith(/store_products_name_check/,"UPDATE store_products SET name='  ' WHERE id=$1",[uuid(1)]);
 await db.query("UPDATE store_products SET status='approved', name='リザードン ex', model_number='201/165', reviewed_at=now(), reviewed_by_name='管理者' WHERE id=$1",[uuid(1)]);
 const row=(await q('SELECT name,requested_name,status,updated_at>=created_at AS touched FROM store_products WHERE id=$1',[uuid(1)]))[0];
 assert.deepEqual([row.name,row.requested_name,row.status,row.touched],['リザードン ex','りざーどん','approved',true]);
});

await test('読めるのは同じテナントのスタッフだけ。利用者は書けない',async()=>{
 await session('authenticated',staff);
 assert.equal((await q('SELECT count(*)::int c FROM store_products'))[0].c,1);
 await failsWith(/permission denied/,"INSERT INTO store_products(tenant_id,name,buy_price) VALUES($1,'x',1)",[S]);
 await failsWith(/permission denied/,"UPDATE store_products SET status='approved', reviewed_at=now()",[]);
 await failsWith(/permission denied/,'DELETE FROM store_products',[]);
 await session('authenticated',onlineStaff);
 assert.equal((await q('SELECT count(*)::int c FROM store_products'))[0].c,0);
 await session('anon');
 await failsWith(/permission denied/,'SELECT * FROM store_products',[]);
});

await test('明細は申請を指せる。申請を消しても明細は残り、受付を消しても申請は残る',async()=>{
 await session('service_role');
 await db.query("INSERT INTO store_products(id,tenant_id,name,buy_price,source_order_id) VALUES($1,$2,'プロモ',300,$3)",[uuid(2),S,order]);
 await db.query("INSERT INTO order_items(id,order_id,tenant_id,product_name,unit_price,quantity,store_product_id) VALUES($1,$2,$3,'プロモ',300,1,$4)",[uuid(11),order,S,uuid(2)]);
 // 在庫を止める判定に使う結合: 申請中の商品を指す明細
 const held=await q("SELECT i.id FROM order_items i JOIN store_products p ON p.id=i.store_product_id WHERE p.status='pending'");
 assert.deepEqual(held.map(r=>r.id),[uuid(11)]);
 await db.query('DELETE FROM store_products WHERE id=$1',[uuid(2)]);
 const item=(await q('SELECT store_product_id,product_name FROM order_items WHERE id=$1',[uuid(11)]))[0];
 assert.deepEqual([item.store_product_id,item.product_name],[null,'プロモ']);
 await db.query('DELETE FROM orders WHERE id=$1',[order]);
 assert.equal((await q('SELECT source_order_id FROM store_products WHERE id=$1',[uuid(1)]))[0].source_order_id,null);
});

console.log(`pos-product-requests-db: ${count} passed`);
})().catch((e)=>{console.error(e);process.exit(1)});
