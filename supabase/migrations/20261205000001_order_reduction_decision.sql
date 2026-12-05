-- 検品で減額があった注文で、お客様が「減額されても買取」か「着払いで返送」かを選べるようにする
alter table public.orders add column if not exists reduction_decision text check (reduction_decision in ('accept_discount', 'return_items'));
alter table public.orders add column if not exists reduction_decided_at timestamptz;
