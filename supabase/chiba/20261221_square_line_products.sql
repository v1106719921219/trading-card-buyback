-- Only on the Chiba database. The sender validates the current central catalog.
-- Local product identities stay outside the store catalog, including during revisions.
begin;
create or replace function public.square_line_products(p_catalog jsonb, p_order uuid default null, p_lines jsonb default null)
returns integer language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 t constant uuid := '8649ca8a-4393-4510-839f-3c08ead6ae21';
 r record; cat uuid; sub uuid; changed_ids uuid[] := '{}'; label text;
begin
 if auth.role() is distinct from 'service_role' or jsonb_typeof(p_catalog) is distinct from 'array'
    or jsonb_array_length(p_catalog)>500 then raise exception 'Invalid catalog'; end if;
 if p_order is not null then
   perform 1 from public.orders where tenant_id=t and id=p_order and status='承認待ち'
     and tracking_number is null and office_id='dbcba9eb-69d6-4376-8f20-585034ac5a6a'
     and line_push_user_id is not null and notes like 'LINE申込・千葉への情報提供に同意%' for update;
   if not found or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Not editable'; end if;
 end if;
 for r in select * from jsonb_to_recordset(p_catalog) as x(id uuid,name text,category text,sub text,model text,"set" text,price integer) order by category,sub,id loop
   if r.id is null or coalesce(r.price,0)<=0 or coalesce(r.name,'')='' or coalesce(r.category,'')='' then raise exception 'Invalid product'; end if;
   label := 'LINE専用｜'||r.category||'｜'||coalesce(r.sub,'');
   insert into public.categories(tenant_id,name,is_active,sort_order) values(t,label,false,9999) on conflict do nothing;
   select id into strict cat from public.categories where tenant_id=t and name=label and is_active=false;
   sub := null;
   if coalesce(r.sub,'')<>'' then
     insert into public.subcategories(tenant_id,category_id,name,is_active,sort_order) values(t,cat,r.sub,false,9999) on conflict do nothing;
     select id into strict sub from public.subcategories where tenant_id=t and category_id=cat and name=r.sub and is_active=false;
   end if;
   insert into public.products as p(id,tenant_id,category_id,subcategory_id,name,price,model_number,set_number,is_active,show_in_price_list,sort_order)
     values(r.id,t,cat,sub,r.name,r.price,nullif(r.model,''),nullif(r."set",''),false,false,9999)
     on conflict(id) do update set price=excluded.price
     where p.tenant_id=t and p.category_id=cat and p.subcategory_id is not distinct from excluded.subcategory_id
       and p.name=excluded.name and p.model_number is not distinct from excluded.model_number
       and p.set_number is not distinct from excluded.set_number and p.is_active=false and p.show_in_price_list=false;
   if not found then raise exception 'Product identity conflict'; end if;
   changed_ids := array_append(changed_ids,r.id);
 end loop;
 if p_order is not null then
   -- Use the existing atomic extra-unit and price guards. No enabled version is ever committed.
   update public.products set is_active=true,show_in_price_list=true where tenant_id=t and id=any(changed_ids);
   perform public.replace_owned_order_items(t,p_order,p_lines);
   update public.products set is_active=false,show_in_price_list=false where tenant_id=t and id=any(changed_ids);
 end if;
 return cardinality(changed_ids);
end $$;
revoke all on function public.square_line_products(jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.square_line_products(jsonb,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
