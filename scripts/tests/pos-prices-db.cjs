// 店舗 POS の価格表の移行（20261130000001）: 店舗テナントの初期値、商品ごとの調整（RLS・制約）、通販の商品を指す明細 → 在庫 を PGlite で確かめる
const fs=require('node:fs'),assert=require('node:assert/strict');
const { PGlite }=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const Q='aaaaaaaa-0000-0000-0000-000000000001', S='bbbbbbbb-0000-0000-0000-000000000002', S2='cccccccc-0000-0000-0000-000000000003';
const staff='11111111-1111-4111-8111-111111111111', onlineStaff='77777777-7777-4777-8777-777777777777';
const order='44444444-4444-4444-8444-444444444444';
const prodOnline='55555555-5555-4555-8555-555555555555', prodOwn='66666666-6666-4666-8666-666666666666';
const uuid=(n)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let db,count=0;
async function test(name,f){await f();count++;console.log('PASS '+name)}
async function session(role,uid=null,aal='aal1'){await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({role,sub:uid,aal})]);await db.exec('SET ROLE '+role)}
async function failsWith(re,sql,params){await assert.rejects(()=>db.query(sql,params),(e)=>{assert.match(String(e.message),re);return true})}
const q=async(sql,params)=>(await db.query(sql,params)).rows;
(async()=>{
db=new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT (auth.jwt()->>'sub')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT auth.jwt()->>'role'$$;
GRANT USAGE ON SCHEMA auth,public TO anon,authenticated,service_role;
CREATE TABLE tenants(id uuid primary key,slug text,mode text default 'online',price_source_tenant_id uuid,store_price_rate numeric(5,4) NOT NULL DEFAULT 1.0);
CREATE TABLE profiles(id uuid primary key,tenant_id uuid,role text);
CREATE FUNCTION get_user_role(user_id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT role FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION get_user_tenant_id(user_id uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path=public AS $$SELECT tenant_id FROM profiles WHERE profiles.id=$1$$;
CREATE FUNCTION update_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.updated_at=now();RETURN NEW;END$$;
CREATE TABLE orders(id uuid primary key default gen_random_uuid(),order_number text unique,tenant_id uuid,status text,customer_name text,total_amount integer default 0,notes text,created_at timestamptz default now(),updated_at timestamptz default now());
CREATE FUNCTION generate_order_number() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.order_number=coalesce(NEW.order_number,gen_random_uuid()::text);RETURN NEW;END$$;
CREATE TRIGGER trg_orders_generate_number BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION generate_order_number();
CREATE TABLE products(id uuid primary key,tenant_id uuid,name text,model_number text,price integer,is_active boolean);
CREATE TABLE order_items(id uuid primary key default gen_random_uuid(),order_id uuid,tenant_id uuid,product_id uuid,product_name text,unit_price integer,quantity integer,psa_cert_numbers text[] default '{}');
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role;
INSERT INTO tenants(id,slug,mode,store_price_rate) VALUES('${Q}','quadra','online',1.0),('${S}','yamaguchi-cardshop','store',1.0),('${S2}','already-set','store',0.9);
UPDATE tenants SET price_source_tenant_id='${S2}' WHERE id='${S2}';
INSERT INTO profiles VALUES('${staff}','${S}','staff'),('${onlineStaff}','${Q}','staff');
INSERT INTO products VALUES('${prodOnline}','${Q}','リザードン ex','201/165',16000,true),('${prodOwn}','${S}','店舗だけの商品','ST-001',500,true);
`);
for (const f of ['20261107000002_store_buyback_intake.sql','20261107000003_store_buyback_checkout.sql','20261108000002_store_guardian_consent.sql','20261121000001_store_inventory_sales.sql','20261130000001_store_catalog_prices.sql']) {
  await db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
}
// 2 回流しても壊れない
await db.exec(fs.readFileSync('supabase/migrations/20261130000001_store_catalog_prices.sql','utf8'));

await test('店舗テナントの初期値: 取り込み元は quadra、買取率 95%。設定済みと通販は変えない',async()=>{
 const rows=await q('SELECT slug,price_source_tenant_id,store_price_rate::float8 AS rate,store_buy_round_unit,store_sale_markup_rate::float8 AS markup,store_sale_round_unit FROM tenants ORDER BY slug');
 const by=Object.fromEntries(rows.map(r=>[r.slug,r]));
 assert.equal(by['yamaguchi-cardshop'].price_source_tenant_id,Q); assert.equal(by['yamaguchi-cardshop'].rate,0.95);
 assert.deepEqual([by['yamaguchi-cardshop'].store_buy_round_unit,by['yamaguchi-cardshop'].markup,by['yamaguchi-cardshop'].store_sale_round_unit],[10,1.1,10]);
 assert.equal(by['already-set'].price_source_tenant_id,S2); assert.equal(by['already-set'].rate,0.9);
 assert.equal(by['quadra'].price_source_tenant_id,null); assert.equal(by['quadra'].rate,1);
});

await test('設定の制約: 端数は 1・10・50・100、上乗せ率は 1 以上',async()=>{
 await session('service_role');
 await failsWith(/tenants_store_buy_round_unit_check/,'UPDATE tenants SET store_buy_round_unit=7 WHERE id=$1',[S]);
 await failsWith(/tenants_store_sale_round_unit_check/,'UPDATE tenants SET store_sale_round_unit=0 WHERE id=$1',[S]);
 await failsWith(/tenants_store_sale_markup_rate_check/,'UPDATE tenants SET store_sale_markup_rate=0.9 WHERE id=$1',[S]);
 await db.query('UPDATE tenants SET store_buy_round_unit=100, store_sale_markup_rate=1.2, store_sale_round_unit=50 WHERE id=$1',[S]);
});

await test('商品ごとの調整: サーバーだけが書ける。店舗のスタッフは読める。別テナントからは見えない',async()=>{
 await session('service_role');
 await db.query('INSERT INTO store_product_prices(tenant_id,product_id,buy_price,updated_by_name) VALUES($1,$2,$3,$4)',[S,prodOnline,14000,'管理者']);
 await failsWith(/duplicate key/,'INSERT INTO store_product_prices(tenant_id,product_id,buy_price) VALUES($1,$2,$3)',[S,prodOnline,13000]);
 await failsWith(/store_product_prices_buy_price_check/,'INSERT INTO store_product_prices(tenant_id,product_id,buy_price) VALUES($1,$2,$3)',[S,prodOwn,-1]);
 await db.query('INSERT INTO store_product_prices(tenant_id,product_id,buy_price) VALUES($1,$2,0)',[S,prodOwn]); // 0 円（買い取らない）は可
 await session('authenticated',staff);
 assert.deepEqual((await q('SELECT buy_price FROM store_product_prices ORDER BY buy_price')).map(r=>r.buy_price),[0,14000]);
 await failsWith(/permission denied/,'UPDATE store_product_prices SET buy_price=1 WHERE product_id=$1',[prodOnline]);
 await failsWith(/permission denied/,'INSERT INTO store_product_prices(tenant_id,product_id,buy_price) VALUES($1,$2,1)',[S,uuid(9)]);
 await failsWith(/permission denied/,'DELETE FROM store_product_prices',[]);
 await session('authenticated',onlineStaff);
 assert.equal((await q('SELECT count(*)::int c FROM store_product_prices'))[0].c,0);
 await session('anon');
 await failsWith(/permission denied/,'SELECT * FROM store_product_prices',[]);
});

await test('通販の商品が消えると調整も消え、明細の参照は外れる（明細そのものは残る）',async()=>{
 await session('service_role');
 await db.exec(`INSERT INTO products VALUES('${uuid(50)}','${Q}','消える商品','X-1',1000,true);
 INSERT INTO store_product_prices(tenant_id,product_id,buy_price) VALUES('${S}','${uuid(50)}',900);
 INSERT INTO orders(id,tenant_id,status,customer_name,channel) VALUES('${uuid(60)}','${S}','申込','z','store');
 INSERT INTO order_items(id,order_id,tenant_id,catalog_product_id,product_name,unit_price,quantity) VALUES('${uuid(61)}','${uuid(60)}','${S}','${uuid(50)}','消える商品',900,1);
 DELETE FROM products WHERE id='${uuid(50)}';`);
 assert.equal((await q('SELECT count(*)::int c FROM store_product_prices WHERE product_id=$1',[uuid(50)]))[0].c,0);
 const item=(await q('SELECT catalog_product_id,product_name,unit_price FROM order_items WHERE id=$1',[uuid(61)]))[0];
 assert.deepEqual([item.catalog_product_id,item.product_name,item.unit_price],[null,'消える商品',900]);
});

await test('買取 → 在庫: 通販の商品（catalog_product_id）でも型番と商品が入る。従来の product_id・自由入力も同じ',async()=>{
 await session('service_role');
 await db.exec(`INSERT INTO orders(id,tenant_id,status,customer_name,channel) VALUES('${order}','${S}','振込済','x','store');
 INSERT INTO order_items(id,order_id,tenant_id,product_id,catalog_product_id,product_name,unit_price,quantity,condition_rank) VALUES
  ('${uuid(11)}','${order}','${S}',NULL,'${prodOnline}','リザードン ex',15200,1,'A'),
  ('${uuid(12)}','${order}','${S}','${prodOwn}','${prodOwn}','店舗だけの商品',400,2,'B'),
  ('${uuid(13)}','${order}','${S}',NULL,NULL,'自由入力のカード',300,1,NULL);`);
 assert.equal((await q('SELECT store_intake_paid_orders($1) AS r',[S]))[0].r,3);
 assert.equal((await q('SELECT store_intake_paid_orders($1) AS r',[S]))[0].r,0);
 const rows=await q('SELECT name,product_id,model_number,cost,quantity,allocation FROM inventory_items WHERE source_order_id=$1 ORDER BY cost DESC',[order]);
 assert.deepEqual(rows.map(r=>[r.name,r.product_id,r.model_number,r.cost,r.quantity,r.allocation]),[
  ['リザードン ex',prodOnline,'201/165',15200,1,'pending'],
  ['店舗だけの商品',prodOwn,'ST-001',400,2,'pending'],
  ['自由入力のカード',null,null,300,1,'pending'],
 ]);
 await session('authenticated',staff);
 await failsWith(/permission denied/,'SELECT store_intake_paid_orders($1)',[S]);
});

console.log(`pos-prices-db: ${count} passed`);
})().catch((e)=>{console.error(e);process.exit(1)});
