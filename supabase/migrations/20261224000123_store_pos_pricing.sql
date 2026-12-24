BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS pos_pricing jsonb;
NOTIFY pgrst, 'reload schema';
COMMIT;
