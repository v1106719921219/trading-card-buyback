// 店舗 POS のオリパの移行（20261220000001）: 確定で在庫を押さえる、口数の販売、返品、終了で売れ残りを戻す、RLS を PGlite で確かめる
const fs=require('node:fs'),assert=require('node:assert/strict');
const { PGlite }=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const A='aaaaaaaa-0000-0000-0000-000000000001', B='bbbbbbbb-0000-0000-0000-000000000002';
const staff='11111111-1111-4111-8111-111111111111', other='77777777-7777-4777-8777-777777777777';
const order='44444444-4444-4444-8444-444444444444', orderOpen='45444444-4444-4444-8444-444444444444';
const prod='55555555-5555-4555-8555-555555555555';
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
CREATE TABLE tenants(id uuid primary key,slug text,mode text default 'store');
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
INSERT INTO tenants VALUES('${A}','yamaguchi','store'),('${B}','online','online');
INSERT INTO profiles VALUES('${staff}','${A}','staff'),('${other}','${B}','staff');
INSERT INTO products VALUES('${prod}','${A}','リザードン ex','201/165',12000,true);
`);
for (const f of ['20261107000002_store_buyback_intake.sql','20261107000003_store_buyback_checkout.sql','20261108000002_store_guardian_consent.sql','20261121000001_store_inventory_sales.sql','20261122000001_store_register_count_and_returns.sql','20261220000001_store_oripa.sql']) {
  await db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
}
// 2 回流しても壊れない
await db.exec(fs.readFileSync('supabase/migrations/20261220000001_store_oripa.sql','utf8'));
const call=(fn,args,casts={})=>db.query(`SELECT ${fn}(${args.map((_,i)=>'$'+(i+1)+(casts[i]?'::'+casts[i]:'')).join(',')}) AS r`,args).then(r=>r.rows[0].r);
const J=JSON.stringify;
const band100=uuid(1), band300=uuid(2), bandNoPrice=uuid(3);
const top=uuid(11), mid=uuid(12), multi=uuid(13), pendingItem=uuid(14), otherTenantItem=uuid(15);
await db.exec(`
INSERT INTO price_bands(id,tenant_id,label,buy_price,sell_price,stock_quantity) VALUES('${band100}','${A}','100 円帯',30,100,50),('${band300}','${A}','300 円帯',90,300,10),('${bandNoPrice}','${A}','売価なし帯',10,NULL,5);
INSERT INTO inventory_items(id,tenant_id,name,source,cost,sale_price,quantity,allocation,status) VALUES
 ('${top}','${A}','リザードン SAR','manual',20000,30000,1,'store','in_stock'),
 ('${mid}','${A}','ピカチュウ AR','manual',2000,3000,1,'store','in_stock'),
 ('${multi}','${A}','イーブイ','manual',500,800,5,'store','in_stock'),
 ('${pendingItem}','${A}','振分待ちのカード','manual',100,NULL,1,'pending','in_stock'),
 ('${otherTenantItem}','${B}','別テナントのカード','manual',100,500,1,'store','in_stock');
INSERT INTO register_sessions(id,tenant_id,opening_float,operator_name) VALUES('${uuid(50)}','${A}',30000,'中村');
`);
const tiers=J([{name:'1 等',count:1},{name:'2 等',count:3},{name:'通常枠',count:6}]);
const lines=J([
 {tier_index:0,inventory_item_id:top,quantity:1,unit_value:30000},
 {tier_index:1,inventory_item_id:mid,quantity:1,unit_value:3000},
 {tier_index:1,inventory_item_id:multi,quantity:2,unit_value:800},
 {tier_index:2,price_band_id:band100,quantity:4,unit_value:100},
 {tier_index:2,price_band_id:band300,quantity:2,unit_value:300},
]);
const create=(id,over={})=>{const a={tenant:A,name:'年末オリパ',slots:10,price:1000,rate:80,note:' メモ ',tiers,lines,...over};
 return call('store_create_oripa',[a.tenant,id,a.name,a.slots,a.price,a.rate,a.note,a.tiers,a.lines,staff,'中村'],{7:'jsonb',8:'jsonb'})};
const createFails=(re,over)=>assert.rejects(()=>create(uuid(200),over),(e)=>{assert.match(String(e.message),re);return true});
const OP=uuid(201);

await test('確定の前の確認: 条件・本数・売価・在庫の状態がおかしければ止まり、在庫は動かない',async()=>{
 await session('service_role');
 await createFails(/オリパは使えません/,{tenant:B});
 await createFails(/名前を入力/,{name:'  '});
 await createFails(/口数は 1〜10,000/,{slots:0});
 await createFails(/1 口の値段/,{price:0});
 await createFails(/本数の合計（10）が口数（11）/,{slots:11});
 await createFails(/「2 等」は 3 本ですが、中身が 2 点/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===multi?{...l,quantity:1}:l).concat([{tier_index:2,price_band_id:band100,quantity:1,unit_value:100}]).map((l,i,a)=>l))});
 await createFails(/売価が変わりました/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===top?{...l,unit_value:29000}:l))});
 await createFails(/在庫が足りません/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===multi?{...l,quantity:6}:l))});
 await createFails(/店頭の在庫ではありません/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===mid?{...l,inventory_item_id:pendingItem,unit_value:0}:l))});
 await createFails(/在庫が見つかりません/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===mid?{...l,inventory_item_id:otherTenantItem,unit_value:500}:l))});
 await createFails(/売価が未設定/,{lines:J(JSON.parse(lines).map(l=>l.price_band_id===band300?{...l,price_band_id:bandNoPrice,unit_value:0}:l))});
 await createFails(/等級の指定が正しくありません/,{lines:J(JSON.parse(lines).map(l=>l.inventory_item_id===top?{...l,tier_index:3}:l))});
 await createFails(/中身が選ばれていません/,{lines:'[]'});
 assert.equal((await q('SELECT count(*)::int c FROM oripas'))[0].c,0);
 assert.equal((await q("SELECT count(*)::int c FROM inventory_items WHERE status='oripa'"))[0].c,0);
 assert.deepEqual((await q('SELECT stock_quantity FROM price_bands ORDER BY id')).map(r=>r.stock_quantity),[50,10,5]);
});

let multiChild;
await test('確定: 中身の在庫を押さえる（1 点物は状態を変える、一部だけなら分割、価格帯は枚数を引く）',async()=>{
 const r=await create(OP);
 assert.deepEqual([r.oripa_id,r.content_value,r.duplicate],[OP,30000+3000+1600+400+600,false]);
 const again=await create(OP,{name:'別の名前'});
 assert.equal(again.duplicate,true);
 const o=(await q('SELECT * FROM oripas WHERE id=$1',[OP]))[0];
 assert.deepEqual([o.name,o.status,o.slots,o.unit_price,Number(o.target_rate),o.note,o.content_value,o.content_cost,o.sold_slots],['年末オリパ','on_sale',10,1000,80,'メモ',35600,20000+2000+1000+120+180,0]);
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id IN ($1,$2) ORDER BY cost',[top,mid])).map(r=>[r.status,r.quantity]),[['oripa',1],['oripa',1]]);
 // イーブイ 5 点のうち 2 点: 元の行は 3 点で店頭に残り、分けた 2 点がオリパの中身
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[multi]))[0],{status:'in_stock',quantity:3});
 const child=(await q('SELECT id,status,quantity,sale_price,cost,allocation,barcode FROM inventory_items WHERE parent_item_id=$1',[multi]))[0];
 multiChild=child.id;
 assert.deepEqual([child.status,child.quantity,child.sale_price,child.cost,child.allocation],['oripa',2,800,500,'store']);
 assert.match(child.barcode,/^S\d{8}$/);
 assert.deepEqual((await q('SELECT stock_quantity FROM price_bands WHERE id IN ($1,$2) ORDER BY id',[band100,band300])).map(r=>r.stock_quantity),[46,8]);
 const items=await q('SELECT tier_index,tier_name,inventory_item_id,price_band_id,name,quantity,unit_value,unit_cost FROM oripa_items WHERE oripa_id=$1 ORDER BY tier_index,unit_value DESC',[OP]);
 assert.deepEqual(items.map(i=>[i.tier_index,i.tier_name,i.name,i.quantity,i.unit_value,i.unit_cost]),[[0,'1 等','リザードン SAR',1,30000,20000],[1,'2 等','ピカチュウ AR',1,3000,2000],[1,'2 等','イーブイ',2,800,500],[2,'通常枠','300 円帯',2,300,90],[2,'通常枠','100 円帯',4,100,30]]);
 assert.equal(items[2].inventory_item_id,multiChild);
 assert.deepEqual((await q("SELECT quantity FROM inventory_movements WHERE kind='oripa' ORDER BY quantity")).map(r=>r.quantity),[-4,-2,-2,-1,-1]);
 // 別テナントの ID で同じ番号を使うことはできない
 await assert.rejects(()=>create(OP,{tenant:B}),/不正なリクエスト|オリパは使えません/);
});

await test('押さえた在庫は店頭で売れず、ほかのオリパにも使えない',async()=>{
 await failsWith(/販売できる在庫ではありません/,'SELECT store_complete_sale($1,$2,$3::jsonb,$4,$5,$6)',[A,uuid(300),J([{inventory_item_id:top,quantity:1,unit_price:30000}]),30000,staff,'中村']);
 await createFails(/店頭の在庫ではありません/,{lines:lines});
 assert.equal((await q('SELECT count(*)::int c FROM sales'))[0].c,0);
});

let sale1;
await test('販売: 1 口ずつ売れ、売れた口数が増える。残りを超える・値段違い・終了済みは止まる',async()=>{
 const sell=(id,qty,price=1000,tendered=20000)=>call('store_complete_sale',[A,id,J([{oripa_id:OP,quantity:qty,unit_price:price}]),tendered,staff,'中村'],{2:'jsonb'});
 await assert.rejects(()=>sell(uuid(301),1,900),/値段が変わりました/);
 await assert.rejects(()=>sell(uuid(301),11),/残りは 10 口/);
 await failsWith(/オリパが見つかりません/,'SELECT store_complete_sale($1,$2,$3::jsonb,$4,$5,$6)',[A,uuid(301),J([{oripa_id:uuid(999),quantity:1,unit_price:1000}]),20000,staff,'中村']);
 // オリパ 3 口 + 店頭に残ったイーブイ 1 点を一緒に会計
 const r=await call('store_complete_sale',[A,uuid(302),J([{oripa_id:OP,quantity:3,unit_price:1000},{inventory_item_id:multi,quantity:1,unit_price:800}]),5000,staff,'中村'],{2:'jsonb'});
 sale1=r.sale_id;
 assert.deepEqual([r.total,r.change_due],[3800,1200]);
 assert.equal((await q('SELECT sold_slots FROM oripas WHERE id=$1',[OP]))[0].sold_slots,3);
 const si=(await q('SELECT id,name,quantity,unit_price,unit_cost,inventory_item_id,price_band_id FROM sale_items WHERE sale_id=$1 AND oripa_id=$2',[sale1,OP]))[0];
 // 仕入単価 = 仕入れ値の合計 23,300 ÷ 10 口
 assert.deepEqual([si.name,si.quantity,si.unit_price,si.unit_cost,si.inventory_item_id,si.price_band_id],['オリパ 年末オリパ',3,1000,2330,null,null]);
 // オリパの販売では在庫の入出庫は記録しない（確定のときに引いてある）
 assert.equal((await q("SELECT count(*)::int c FROM inventory_movements WHERE sale_id=$1 AND kind='sale'",[sale1]))[0].c,1);
 await sell(uuid(303),6,1000,6000);
 await assert.rejects(()=>sell(uuid(304),2),/残りは 1 口/);
 // 在庫・価格帯・オリパのどれか 1 つだけを指す
 await failsWith(/sale_items_target_check/,'INSERT INTO sale_items(tenant_id,sale_id,name,quantity,unit_price) VALUES($1,$2,$3,1,100)',[A,sale1,'どれも指さない']);
});

await test('返品: オリパの口を返品すると売れた口数が戻り、返金額が記録される',async()=>{
 const si=(await q('SELECT id FROM sale_items WHERE sale_id=$1 AND oripa_id=$2',[sale1,OP]))[0].id;
 const r=await call('store_return_sale_items',[A,sale1,J([{sale_item_id:si,quantity:2}]),'未開封で返品',staff,'中村'],{2:'jsonb'});
 assert.deepEqual([r.refunded,r.fully_returned],[2000,false]);
 assert.equal((await q('SELECT sold_slots FROM oripas WHERE id=$1',[OP]))[0].sold_slots,7);
 assert.equal((await q('SELECT returned_quantity FROM sale_items WHERE id=$1',[si]))[0].returned_quantity,2);
 // 残り（オリパ 1 口とイーブイ 1 点）を取消
 assert.equal(await call('store_void_sale',[A,sale1,'打ち間違い',staff,'中村']),1800);
 assert.equal((await q('SELECT sold_slots FROM oripas WHERE id=$1',[OP]))[0].sold_slots,6);
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[multi]))[0],{status:'in_stock',quantity:3});
});

await test('当たりの記録: 出た・取消ができ、売れた口数より多くは記録できない。履歴が残る',async()=>{
 const ids=Object.fromEntries((await q('SELECT id,name FROM oripa_items WHERE oripa_id=$1',[OP])).map(r=>[r.name,r.id]));
 const mark=(item,delta,method='button',tenant=A)=>call('store_mark_oripa_draw',[tenant,item,delta,method,staff,'中村']);
 const r=await mark(ids['リザードン SAR'],1,'scan');
 assert.deepEqual([r.oripa_name,r.tier_name,r.name,r.drawn_quantity,r.quantity],['年末オリパ','1 等','リザードン SAR',1,1]);
 await assert.rejects(()=>mark(ids['リザードン SAR'],1),/すでに出た記録/);
 await assert.rejects(()=>mark(ids['ピカチュウ AR'],-1),/取り消せる記録がありません/);
 await assert.rejects(()=>mark(ids['ピカチュウ AR'],2),/不正なリクエスト/);
 await assert.rejects(()=>mark(ids['ピカチュウ AR'],1,'button',B),/中身が見つかりません/);
 // 取り消して付け直す
 await mark(ids['リザードン SAR'],-1);
 await mark(ids['リザードン SAR'],1);
 await mark(ids['イーブイ'],1);
 assert.deepEqual((await q('SELECT name,drawn_quantity FROM oripa_items WHERE oripa_id=$1 AND drawn_quantity>0 ORDER BY unit_value DESC',[OP])).map(r=>[r.name,r.drawn_quantity]),[['リザードン SAR',1],['イーブイ',1]]);
 assert.deepEqual((await q('SELECT quantity,method FROM oripa_draws WHERE oripa_id=$1 ORDER BY created_at,quantity DESC',[OP])).map(r=>[r.quantity,r.method]).sort(),[[-1,'button'],[1,'button'],[1,'button'],[1,'scan']].sort());
 // 売れた口数（6）までしか記録できない: 100 円帯 4 点を足すと 6 点。7 点目は止まる
 for(let i=0;i<4;i++) await mark(ids['100 円帯'],1);
 await assert.rejects(()=>mark(ids['300 円帯'],1),/6 口しか売れていない/);
 for(let i=0;i<4;i++) await mark(ids['100 円帯'],-1);
 // 履歴は追記のみ（スタッフは読むだけ）
 await session('authenticated',staff);
 assert.ok((await q('SELECT count(*)::int c FROM oripa_draws'))[0].c>=4);
 await failsWith(/permission denied/,'DELETE FROM oripa_draws');
 await failsWith(/permission denied/,'SELECT store_mark_oripa_draw($1,$2,1,$3,$4,$5)',[A,ids['ピカチュウ AR'],'button',staff,'x']);
 await session('service_role');
});

await test('終了: 戻す点数の合計が売れ残りの口数と合わなければ止まる',async()=>{
 const ids=Object.fromEntries((await q('SELECT id,name FROM oripa_items WHERE oripa_id=$1',[OP])).map(r=>[r.name,r.id]));
 const item=(name)=>ids[name];
 const close=(returns,tenant=A)=>call('store_close_oripa',[tenant,OP,J(returns),' 年内で終了 ',staff,'中村'],{2:'jsonb'});
 await assert.rejects(()=>close([]),/売れ残りは 4 口.*いま 0 点/);
 // イーブイは 2 点のうち 1 点が「出た」なので、戻せるのは 1 点まで。出たリザードンは戻せない
 await assert.rejects(()=>close([{oripa_item_id:item('イーブイ'),quantity:2}]),/戻す点数が正しくありません（1 点まで）/);
 await assert.rejects(()=>close([{oripa_item_id:item('リザードン SAR'),quantity:1},{oripa_item_id:item('100 円帯'),quantity:3}]),/戻す点数が正しくありません（0 点まで）/);
 await assert.rejects(()=>close([{oripa_item_id:item('イーブイ'),quantity:1},{oripa_item_id:item('イーブイ'),quantity:1}]),/2 回指定/);
 await assert.rejects(()=>close([{oripa_item_id:uuid(998),quantity:4}]),/戻す商品が見つかりません/);
 await assert.rejects(()=>close([],B),/オリパが見つかりません/);
 assert.equal((await q('SELECT status FROM oripas WHERE id=$1',[OP]))[0].status,'on_sale');
 assert.equal((await q('SELECT sum(returned_quantity)::int s FROM oripa_items WHERE oripa_id=$1',[OP]))[0].s,0);

 // 売れ残り 4 口: ピカチュウ 1、イーブイ 1（2 点のうち）、100 円帯 2 を戻す
 const r=await close([{oripa_item_id:item('ピカチュウ AR'),quantity:1},{oripa_item_id:item('イーブイ'),quantity:1},{oripa_item_id:item('100 円帯'),quantity:2}]);
 // 仕入れ値の調整: 実際に売れた中身 = リザードン 20,000 + イーブイ 500 + 100 円帯 30×2 + 300 円帯 90×2 = 20,740。
 // 販売のたびに計上した分 = 平均 2,330 × 6 口（返品・取消を除く）= 13,980。差の 6,760 を終了日の粗利から引く
 assert.deepEqual([r.sold_slots,r.returned,r.cost_adjustment],[6,4,20740-13980]);
 assert.equal((await q('SELECT cost_adjustment FROM oripas WHERE id=$1',[OP]))[0].cost_adjustment,6760);
 const o=(await q('SELECT status,closed_at,closed_by_name,close_note FROM oripas WHERE id=$1',[OP]))[0];
 assert.deepEqual([o.status,o.closed_by_name,o.close_note],['closed','中村','年内で終了']); assert.ok(o.closed_at);
 // 戻さなかったリザードンは販売済み、ピカチュウは店頭へ、イーブイの分けた行は 1 点で店頭へ
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[top]))[0],{status:'sold',quantity:0});
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[mid]))[0],{status:'in_stock',quantity:1});
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[multiChild]))[0],{status:'in_stock',quantity:1});
 assert.deepEqual((await q('SELECT stock_quantity FROM price_bands WHERE id IN ($1,$2) ORDER BY id',[band100,band300])).map(r=>r.stock_quantity),[48,8]);
 assert.deepEqual((await q("SELECT quantity FROM inventory_movements WHERE kind='oripa_release' ORDER BY quantity")).map(r=>r.quantity),[1,1,2]);
 assert.equal((await q("SELECT count(*)::int c FROM inventory_items WHERE status='oripa'"))[0].c,0);
 await assert.rejects(()=>close([]),/終了済み/);
 await failsWith(/終了しています/,'SELECT store_mark_oripa_draw($1,$2,1,$3,$4,$5)',[A,item('ピカチュウ AR'),'button',staff,'中村']);
 // 終了後は売れない。終了後の返品は返金だけで、口数は動かない
 await failsWith(/終了しています/,'SELECT store_complete_sale($1,$2,$3::jsonb,$4,$5,$6)',[A,uuid(310),J([{oripa_id:OP,quantity:1,unit_price:1000}]),1000,staff,'中村']);
 assert.equal(await call('store_void_sale',[A,uuid(303),'終了後の返金',staff,'中村']),6000);
 assert.equal((await q('SELECT sold_slots FROM oripas WHERE id=$1',[OP]))[0].sold_slots,6);
});

await test('取りやめ: 1 口も売れていなければ全部を戻して終了できる。完売なら何も戻さず終了できる',async()=>{
 const OP2=uuid(202), OP3=uuid(203);
 await create(OP2,{name:'取りやめ用',slots:2,tiers:J([{name:'通常枠',count:2}]),lines:J([{tier_index:0,inventory_item_id:mid,quantity:1,unit_value:3000},{tier_index:0,price_band_id:band300,quantity:1,unit_value:300}])});
 assert.equal((await q('SELECT status FROM inventory_items WHERE id=$1',[mid]))[0].status,'oripa');
 const items=await q('SELECT id,quantity FROM oripa_items WHERE oripa_id=$1',[OP2]);
 assert.equal((await call('store_close_oripa',[A,OP2,J(items.map(i=>({oripa_item_id:i.id,quantity:i.quantity}))),'',staff,'中村'],{2:'jsonb'})).cost_adjustment,0);
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[mid]))[0],{status:'in_stock',quantity:1});
 assert.equal((await q('SELECT stock_quantity FROM price_bands WHERE id=$1',[band300]))[0].stock_quantity,8);

 await create(OP3,{name:'完売用',slots:1,tiers:J([{name:'通常枠',count:1}]),lines:J([{tier_index:0,inventory_item_id:mid,quantity:1,unit_value:3000}])});
 await call('store_complete_sale',[A,uuid(320),J([{oripa_id:OP3,quantity:1,unit_price:1000}]),1000,staff,'中村'],{2:'jsonb'});
 // 完売: 実際 2,000 = 平均 2,000 × 1 口で、調整なし
 assert.equal((await call('store_close_oripa',[A,OP3,null,null,staff,'中村'],{2:'jsonb'})).cost_adjustment,0);
 assert.deepEqual((await q('SELECT status,quantity FROM inventory_items WHERE id=$1',[mid]))[0],{status:'sold',quantity:0});
});

await test('RLS: 自テナントのスタッフだけ読める。書き込みと関数の実行は service_role だけ',async()=>{
 await session('authenticated',staff);
 assert.equal((await q('SELECT count(*)::int c FROM oripas'))[0].c,3);
 assert.ok((await q('SELECT count(*)::int c FROM oripa_items'))[0].c>0);
 await failsWith(/permission denied/,"UPDATE oripas SET sold_slots=0");
 await failsWith(/permission denied/,'SELECT store_close_oripa($1,$2,NULL,NULL,$3,$4)',[A,OP,staff,'x']);
 await failsWith(/permission denied/,'SELECT store_create_oripa($1,$2,$3,1,1,NULL,NULL,$4::jsonb,$5::jsonb,$6,$7)',[A,uuid(299),'x','[]','[]',staff,'x']);
 await session('authenticated',other);
 assert.equal((await q('SELECT count(*)::int c FROM oripas'))[0].c,0);
 assert.equal((await q('SELECT count(*)::int c FROM oripa_items'))[0].c,0);
 await session('anon');
 await failsWith(/permission denied/,'SELECT id FROM oripas');
});
console.log(`${count} tests passed`);
})().catch(e=>{console.error(e);process.exit(1)});
