const {PGlite} = require('@electric-sql/pglite')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const migration = name => fs.readFileSync('supabase/migrations/' + name + '.sql','utf8')
async function test(){
  const db = new PGlite()
  await db.exec(`
    create role authenticated; create role anon; create role service_role bypassrls;
    create schema auth;
    create function auth.role() returns text language sql as $$select 'service_role'::text$$;
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
    create function get_user_role(uuid) returns text language sql as $$select null::text$$;
    create function get_user_tenant_id(uuid) returns uuid language sql as $$select null::uuid$$;
    create table tenants(id uuid primary key,slug text,high_value_approval_threshold int);
    create table store_agreements(id uuid primary key,tenant_id uuid,order_id uuid,content_snapshot jsonb,voided_at timestamptz);
    create table store_identity_checks(order_id uuid,tenant_id uuid,name text,revoked_at timestamptz);
    create table orders(id uuid primary key,tenant_id uuid,channel text,status text,line_user_id text,updated_at timestamptz,
      high_value_approval_status text,paid_amount bigint default 0,total_amount bigint,inspected_total_amount bigint,inspection_discount int,
      planned_payment_method text default 'cash',planned_payment_note text,payment_checked boolean,kyc_request_id uuid,identity_verified_at timestamptz,
      bank_payment_count int,bank_paid_amount bigint,payment_date date,payment_method text,paid_at timestamptz);
    create table order_payments(id uuid primary key,tenant_id uuid,order_id uuid,amount bigint,method text,paid_on date,created_by uuid,voided_at timestamptz,prior_status text);
    create table security_audit_events(tenant_id uuid,actor_id uuid,action text,record_id uuid,details jsonb);
    create table kyc_requests(id uuid,tenant_id uuid,status text);
    grant all on all tables in schema public to service_role;
  `)
  const payment = migration('20261108000001_remaining_payment_plan')
  await db.exec(payment.replace('DROP FUNCTION IF EXISTS public.record_order_payment(uuid,uuid,text,bigint,date,uuid,timestamptz,boolean);',''))
  await db.exec(migration('20261224000124_store_line_transfer'))
  const [tenant,order,agreement,actor,request] = Array.from({length:5},()=>crypto.randomUUID())
  const q = (sql,...args) => db.query(sql,args)
  await q("insert into tenants values($1,'yamaguchi-cardshop',5000)",tenant)
  await q("insert into orders(id,tenant_id,channel,status,line_user_id,updated_at,total_amount) values($1,$2,'store','検品完了','owner','2026-01-01',5000)",order,tenant)
  const sign = id => q("insert into store_agreements values($1,$2,$3,$4,null)",id,tenant,order,JSON.stringify({payment_method:'bank_transfer',customer:{name:'テスト'},total:5000}))
  await sign(agreement)
  await assert.rejects(sign(crypto.randomUUID()))
  await q("insert into store_identity_checks values($1,$2,'テスト',null)",order,tenant)
  const pay = (n=5000,stamp='2026-01-01',shop=tenant) => q("select record_store_transfer($1,$2,$3,$4,$5,$6,(now() at time zone 'Asia/Tokyo')::date,$7)",shop,order,agreement,n,request,stamp,actor)
  await db.exec('set role service_role')
  await assert.rejects(pay())
  const submit = () => q("insert into store_transfer_accounts values($1,$2,$3,'owner','銀行','支店','普通','0012345','テスト',now())",agreement,tenant,order)
  await submit()
  await assert.rejects(submit())
  await assert.rejects(pay())
  await db.exec("update orders set high_value_approval_status='approved'")
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role)
    await assert.rejects(q('select * from store_transfer_accounts'))
    await assert.rejects(pay())
  }
  await db.exec('set role service_role')
  await assert.rejects(pay(4999))
  await assert.rejects(pay(5000,'2026-01-02'))
  await assert.rejects(pay(5000,'2026-01-01',crypto.randomUUID()))
  assert.equal((await q('select planned_payment_method from orders')).rows[0].planned_payment_method,'cash')
  await pay()
  await assert.rejects(pay())
  assert.equal((await q('select * from store_transfer_accounts')).rows.length,0)
  assert.equal((await q("select * from order_payments where method='cash'")).rows.length,0)
  assert.equal((await q("select * from order_payments where method='bank_transfer' and amount=5000 and created_by=$1",actor)).rows.length,1)
  assert.equal((await q('select status from orders')).rows[0].status,'振込済')
  await db.close()
  console.log('PASS transfer permission, owner, signature, high value, stale, duplicate, cleanup and cash separation')
}
test().catch(e=>{console.error(e.message,e.where,e.stack?.slice(0,450));process.exitCode=1})
