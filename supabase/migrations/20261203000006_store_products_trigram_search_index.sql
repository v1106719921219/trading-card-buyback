-- 査定画面の商品検索（店舗独自商品 store_products）が ILIKE '%term%' で毎回フルスキャンになっていたのを防ぐ
-- (products テーブルは 20261203000004 で既に対応済み。store_products にも同様の索引を追加する)
create extension if not exists pg_trgm;
create index concurrently if not exists store_products_name_trgm_idx on public.store_products using gin (name gin_trgm_ops);
create index concurrently if not exists store_products_model_number_trgm_idx on public.store_products using gin (model_number gin_trgm_ops);
