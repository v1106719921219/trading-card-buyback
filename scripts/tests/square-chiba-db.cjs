const assert=require('node:assert/strict'),fs=require('node:fs'),{randomUUID}=require('node:crypto')
const {PGlite}=require(process.env.PGLITE_MODULE || '@electric-sql/pglite')
;(async()=>{
 const db=new PGlite()
 const t='8649ca8a-4393-4510-839f-3c08ead6ae21', order=randomUUID()
 await db.exec(`
 create role anon; create role authenticated; create role service_role; create schema auth;
 create function auth.role() returns text language sql as $$ select 'service_role'::text $$;
 create table categories(id uuid primary key default gen_random_uuid(),tenant_id uuid,name text,is_active boolean,sort_order int,unique(tenant_id,name));
 create table subcategories(id uuid primary key default gen_random_uuid(),tenant_id uuid,category_id uuid,name text,is_active boolean,sort_order int,unique(category_id,name));
 create table products(id uuid primary key,tenant_id uuid,category_id uuid,subcategory_id uuid,name text,price int,model_number text,set_number text,is_active boolean,show_in_price_list boolean,sort_order int,unique(category_id,name));
 create table orders(id uuid primary key,tenant_id uuid,status text,tracking_number text,office_id uuid,line_push_user_id text,notes text,total_amount int);
 create table order_items(order_id uuid,tenant_id uuid,product_id uuid,product_name text,unit_price int,quantity int);
 create table security_audit_events(tenant_id uuid,action text,record_id uuid,details jsonb);
 insert into orders values('${order}','${t}','承認待ち',null,'dbcba9eb-69d6-4376-8f20-585034ac5a6a','mock','LINE申込・千葉への情報提供に同意（個人）',0);
 `)
 const sql=fs.readFileSync('supabase/migrations/20260913000002_security_workflow_guards.sql','utf8')
 await db.exec(sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.replace_owned_order_items'),sql.indexOf('REVOKE ALL ON FUNCTION public.replace_owned_order_items')))
 await db.exec(fs.readFileSync('supabase/chiba/20261221_square_line_products.sql','utf8'))
 const product={id:randomUUID(),name:'見本',category:'カード',sub:'シングル',price:100,model:'M1',set:'001'}
 const line={product_id:product.id,quantity:2,unit_price:100}
 const sync=(items,lines)=>db.query('select square_line_products($1,$2,$3) as n',[JSON.stringify(items),lines?order:null,lines?JSON.stringify(lines):null])
 const check=async()=>assert.equal((await db.query('select count(*) as n from products where is_active or show_in_price_list')).rows[0].n,0)
 const batch=Array.from({length:307},(_,i)=>({...product,id:randomUUID(),name:'見本'+i}))
 assert.equal((await sync(batch)).rows[0].n,307)
 await sync([product]);await sync([product])
 await assert.rejects(sync([{...product,name:'別商品'}]))
 await assert.rejects(sync([{...product,id:randomUUID()}]))
 await sync([product],[line])
 await check()
 await assert.rejects(sync([{...product,price:120}],[{...line,quantity:3}]))
 await sync([{...product,price:120}],[line,{...line,quantity:1,unit_price:120}])
 assert.equal((await db.query('select total_amount from orders')).rows[0].total_amount,320)
 await check()
 await sync([],[{...line,quantity:1}])
 await db.exec("update orders set status='発送済'")
 await assert.rejects(sync([product],[line]))
 await check()
 await db.close()
 console.log('PASS Chiba 307 products, hidden catalog, collision guards, price lots, rollback, reduction and shipping lock')
})().catch(e=>{console.error(e.message,e.where);process.exitCode=1})
