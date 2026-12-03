-- LINEチェックインで作られた受付票が、店頭で自動印刷済みかを記録する（docs/pos/design.md 6.3 節）
alter table public.orders add column if not exists ticket_printed_at timestamptz;
