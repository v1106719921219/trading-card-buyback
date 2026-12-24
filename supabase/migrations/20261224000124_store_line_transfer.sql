begin;
create table public.store_transfer_accounts (
  agreement_id uuid primary key references public.store_agreements(id),
  tenant_id uuid not null references public.tenants(id),
  order_id uuid not null unique references public.orders(id),
  line_user_id text not null,
  bank text not null check (length(bank) between 1 and 60),
  branch text not null check (length(branch) between 1 and 60),
  kind text not null check (kind in ('普通','当座')),
  account_no text not null check (account_no ~ '^[0-9]{7}$'),
  holder text not null check (length(holder) between 1 and 80),
  created_at timestamptz not null default now()
);
alter table public.store_transfer_accounts enable row level security;
revoke all on public.store_transfer_accounts from public, anon, authenticated, service_role;
grant select, insert, delete on public.store_transfer_accounts to service_role;

-- Serialize signatures, including older cash clients, only for this store.
create function public.check_yamaguchi_signature() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.orders;
begin
  if new.voided_at is not null or not exists (select 1 from public.tenants where id=new.tenant_id and slug='yamaguchi-cardshop') then return new; end if;
  select * into o from public.orders where id=new.order_id and tenant_id=new.tenant_id and channel='store' for update;
  if not found or o.status<>'検品完了' or o.paid_amount<>0 or exists (
    select 1 from public.store_agreements where order_id=new.order_id and voided_at is null
  ) then raise exception '受付または署名が更新されました。再読み込みしてください'; end if;
  if new.content_snapshot->>'payment_method'='bank_transfer' and (
    o.line_user_id is null or (new.content_snapshot->>'total')::bigint is distinct from
      coalesce(o.inspected_total_amount,o.total_amount)-coalesce(o.inspection_discount,0)
  ) then raise exception 'LINE受付・金額を確認してください'; end if;
  return new;
end $$;
revoke all on function public.check_yamaguchi_signature() from public,anon,authenticated;
create trigger check_yamaguchi_signature before insert on public.store_agreements
for each row execute function public.check_yamaguchi_signature();

create function public.record_store_transfer(p_tenant uuid,p_order uuid,p_agreement uuid,p_amount bigint,p_request uuid,p_expected_updated_at timestamptz,p_paid_on date,p_actor uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare stamp timestamptz;
begin
  update public.orders o set planned_payment_method='bank_transfer', planned_payment_note='店頭買取・銀行で送金確認済み'
  from public.store_agreements a, public.store_transfer_accounts b, public.tenants t
  where o.id=p_order and o.tenant_id=p_tenant and o.channel='store' and o.status='検品完了'
    and o.updated_at=p_expected_updated_at and o.paid_amount=0
    and t.id=p_tenant and t.slug='yamaguchi-cardshop'
    and (t.high_value_approval_threshold is null or p_amount<t.high_value_approval_threshold or o.high_value_approval_status='approved')
    and a.id=p_agreement and a.tenant_id=p_tenant and a.order_id=o.id and a.voided_at is null
    and a.content_snapshot->>'payment_method'='bank_transfer' and (a.content_snapshot->>'total')::bigint=p_amount
    and b.agreement_id=a.id and b.tenant_id=p_tenant and b.order_id=o.id and b.line_user_id=o.line_user_id
    and p_paid_on >= (b.created_at at time zone 'Asia/Tokyo')::date
    and exists (select 1 from public.store_identity_checks i where i.order_id=o.id and i.tenant_id=p_tenant and i.revoked_at is null and i.name=a.content_snapshot#>>'{customer,name}')
  returning o.updated_at into stamp;
  if not found then raise exception '受付・振込先・振込日・承認状況を再確認してください'; end if;
  perform public.record_order_payment(p_tenant,p_order,'bank_transfer',p_amount,p_paid_on,p_request,stamp,true);
  update public.order_payments set created_by=p_actor where id=p_request and tenant_id=p_tenant and order_id=p_order;
  delete from public.store_transfer_accounts where agreement_id=p_agreement and tenant_id=p_tenant and order_id=p_order;
  return p_request;
end $$;
revoke all on function public.record_store_transfer(uuid,uuid,uuid,bigint,uuid,timestamptz,date,uuid) from public,anon,authenticated;
grant execute on function public.record_store_transfer(uuid,uuid,uuid,bigint,uuid,timestamptz,date,uuid) to service_role;
commit;
