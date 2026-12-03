-- 店舗 POS の査定画面（価格表検索）が遅い件への対応。
-- src/lib/pos-catalog.ts の searchCatalog は products.name / model_number / set_number に
-- 先頭ワイルドカード付きILIKE（%語%）を使っており、通常のB-treeインデックスが効かず全件スキャンになる。
-- pg_trgm のGINインデックスを足すことで ILIKE '%...%' を高速化する（読み取り専用の最適化。
-- 既存のクエリ結果やアプリの挙動は変わらない。CONCURRENTLY のためトランザクションの外で実行する）。
--
-- products は通販（quadra）側の商品マスタ（別の開発者の領域）だが、インデックス追加は
-- データ・列を変えずクエリ速度だけを上げるので安全。2回流しても IF NOT EXISTS で壊れない。

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS products_name_trgm_idx ON public.products USING gin (name gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS products_model_number_trgm_idx ON public.products USING gin (model_number gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS products_set_number_trgm_idx ON public.products USING gin (set_number gin_trgm_ops);
