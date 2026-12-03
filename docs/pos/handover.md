# 店舗 POS 引き継ぎ書

店舗 POS（山口店）を、これまで関わっていない人が直せるようにするための入口です。Claude Code や ChatGPT などの AI に作業を頼む前提で書いています。経緯と細かい仕様は `docs/pos/design.md`（設計書）にあります。ここは「まずこれだけ読めば直せる」範囲に絞っています。

最終更新: 2026-12-01

## 1. AI に頼むときの最初のひとこと

作業を始めるとき、AI に次を渡してください。

```
このリポジトリの店舗 POS を修正します。先に docs/pos/handover.md を読み、
必要な節だけ docs/pos/design.md を読んでから作業してください。
handover.md の「5. 守ること」に反する変更はしないでください。
変更したら「4. 修正の手順」のテストと型チェックとビルドを実行し、結果を報告してください。
```

AI の報告で必ず確かめること:

- テスト・型チェック・ビルドを**実際に実行した結果**が書かれているか（「通るはずです」は不可）。
- DB の変更（移行ファイル）があるか。ある場合は、マージの前に本番で実行する必要があります（4.3）。
- 通販側のファイルや `products` テーブルを変えていないか（5.1）。

## 2. 全体像

- POS は通販の買取サイトと**同じリポジトリ・同じ DB**（Supabase、東京の本番プロジェクト）にあります。別のアプリではありません。
- 店舗は「テナント」の 1 つです。山口店は slug `yamaguchi-cardshop`、業態（`tenants.mode`）が `store`。URL は `https://yamaguchi-cardshop.kaitorisquare.com`。
- 店舗テナントでは通販の公開ページと `/admin` を出さず、すべて `/pos` から始まります。入口の `/pos` は権限で振り分けるだけの画面です（管理者は状況、スタッフはレジ開局か待機）。
- 通販の商品（価格表）は**読むだけ**です。店舗テナントに商品をコピーしていません。店舗の買取価格は「通販の買取価格 × 率」をその場で計算します（3.3）。
- main に入ると Vercel が自動で本番に反映します。Vercel のプロジェクトは 3 つ（`trading-card-buyback`、`trading-card-buyback-chiba`、`buyback-saas`）あり、どれも同じリポジトリからビルドされます。

### 権限

| 役割 | できること |
|---|---|
| staff | 受付、査定、本人確認の記録、署名、現金支払いの記録、販売、取消・返品、レジ開局と締め、在庫の振り分け、棚卸し。台帳・設定・履歴・価格表は閲覧のみ |
| manager | 上に加えて、売上などの数字（状況・分析）、商品ごとの価格調整、追加申請の承認 |
| admin | 上に加えて、スタッフ管理、設定（店舗情報・ランク表・価格帯・価格の率）、台帳の CSV |

admin と manager は二段階認証（MFA）済みのセッションでないと POS に入れません。店舗は staff のアカウントで運用する方針です。

サーバー側の処理は、必ず最初に `requirePosUser()`（`src/lib/pos-auth.ts`）で「店舗テナントの利用者か」と役割を確かめます。新しい処理を足すときも同じにしてください。

## 3. 画面とファイル

### 3.1 置き場所の決まり

| 種類 | 場所 | 役割 |
|---|---|---|
| ページ | `src/app/(pos)/pos/**/page.tsx` | データを読んで画面部品に渡す（サーバー側） |
| 画面部品 | `src/components/pos/*-screen.tsx` | 入力と表示（ブラウザ側） |
| サーバーの処理 | `src/actions/pos-*.ts` | 権限を確かめて DB に書く |
| 計算・検証 | `src/lib/pos-*.ts` | DB に依存しない純粋な関数。テストはここを直接呼ぶ |
| DB の変更 | `supabase/migrations/2026*store*.sql` ほか | 表・関数・権限 |
| テスト | `scripts/tests/pos-*.cjs`、`store-mode.cjs` | 4.2 |
| 外枠・左メニュー | `src/components/pos/pos-shell.tsx`、`src/app/(pos)/pos/layout.tsx` | メニューの項目、件数バッジ |

### 3.2 画面の一覧

| メニュー | URL | 画面部品 | サーバーの処理 |
|---|---|---|---|
| 状況 | `/pos/status` | （ページ内） | `src/lib/pos-overview.ts` |
| 待機 | `/pos/standby` | （ページ内） | — |
| 買取: 受付 | `/pos/buy` | `intake-screen` | `pos-buyback.ts`（印刷は `src/lib/pos-print.ts`） |
| LINEチェックイン | `/checkin`（`(public)`） | `checkin-liff` | `pos-line-checkin.ts`、`src/lib/line-store.ts` |
| 買取: 査定 | `/pos/buy/[id]/appraise` | `appraise-screen` | `pos-buyback.ts` |
| 買取: 提示 | `/pos/buy/[id]/present` | `present-screen` | `pos-buyback.ts` |
| 買取: 本人確認 | `/pos/buy/[id]/identity` | `identity-screen` | `pos-checkout.ts` |
| 買取: 署名 | `/pos/buy/[id]/sign` | `sign-screen` | `pos-checkout.ts`、PDF は `src/lib/pos-pdf.ts` |
| 買取: 支払い | `/pos/buy/[id]/pay` | `pay-screen` | `pos-checkout.ts`（高額承認は `src/lib/line-store.ts`） |
| 買取: 完了・明細 | `/pos/buy/[id]/done` | `done-screen` | — |
| 販売 | `/pos/sell`、`/pos/sell/[id]` | `sell-screen`、`sale-receipt-screen` | `pos-sales.ts` |
| 在庫 | `/pos/stock` | `stock-screen` | `pos-sales.ts` |
| 在庫: ラベル印刷 | `/pos/stock/labels` | `labels-screen` | バーコードは `src/lib/code128.ts` |
| 在庫: 棚卸し | `/pos/stock/stocktake`、`/[id]` | `stocktake-screen` | `pos-stocktake.ts` |
| 価格表 | `/pos/prices` | `prices-screen` | `pos-prices.ts`、読み取りは `src/lib/pos-catalog.ts` |
| 価格表: 店舗で追加した商品 | `/pos/prices/requests` | `product-requests-screen` | `pos-product-requests.ts` |
| レジ | `/pos/register` | `register-screen`、`cash-counter` | `pos-checkout.ts` |
| 履歴 | `/pos/history`、`/pos/history/sales` | `history-screen` | — |
| 分析 | `/pos/analytics` | （ページ内） | `src/lib/pos-sales.ts` |
| 台帳 | `/pos/ledger` | `ledger-screen` | `pos-checkout.ts` |
| スタッフ | `/pos/staff` | `staff-screen` | `pos-staff.ts` |
| 設定 | `/pos/settings` | `settings-screen` | `pos-settings.ts`、`pos-prices.ts` |

### 3.3 主な流れ

**買取**: 受付 → 査定 → 提示 → 本人確認 → 署名 → 支払い → 完了。注文は通販と同じ `orders` / `order_items` に `channel = 'store'` で入ります。状態の値は通販と共通で、POS では読み替えています（`申込` = 受付中、`検品完了` = 査定確定、`振込済` = 支払済、`キャンセル` = 持ち帰り・取消）。支払いが終わると古物台帳に確定し、買い取った物が在庫の「振分待ち」に入ります。

**在庫**: 振分待ち →「店頭販売（売価を付ける）」「価格帯（100 円帯など。枚数だけ持つ）」「本部へ移動」のどれかに振り分けます。ほかに「本部から入庫」「手入力で入庫」があります。

**価格**:

- 店舗の買取価格 = 通販の買取価格 × `tenants.store_price_rate`（既定 0.95）を `store_buy_round_unit`（既定 10 円）で切り捨て。
- 売価の初期値 = 仕入単価 × `store_sale_markup_rate`（既定 1.10）を `store_sale_round_unit`（既定 10 円）で切り上げ。
- 商品ごとに調整した買取価格は `store_product_prices` にあり、計算より優先します。
- 計算は `src/lib/pos-prices.ts`、通販の商品を読む処理は `src/lib/pos-catalog.ts` にまとまっています。価格の決め方を変えるならこの 2 つです。

**価格表にない商品（追加申請）**: 査定の「自由入力」で申請つきの明細を作る → 買取はそのまま支払いまで進む → 在庫は振分待ちで「名前確認待ち」になり振り分けできない → 管理者が在庫の画面（または価格表の「店舗で追加した商品」）で名前を確かめて承認／却下 → 振り分けできるようになる。承認した商品は `store_products` に持ち、通販の商品マスタには書きません。

### 3.4 店舗用の表

| 表 | 内容 |
|---|---|
| `store_customers` | 店頭の客（通販の会員 `customers` とは別） |
| `condition_ranks`、`price_bands` | 状態ランク表、価格帯（スリーブの色つき） |
| `store_identity_checks`、`store_agreements` | 本人確認の記録（保護者同意を含む）、署名済みの申込書 |
| `kobutsu_ledger` | 古物台帳。**追記のみ**（更新・削除は DB が拒否） |
| `register_sessions`、`cash_movements`、`register_spot_counts` | レジの開局・締め、入出金、途中点検 |
| `inventory_items`、`inventory_movements` | 在庫と入出庫の履歴 |
| `sales`、`sale_items`、`sale_returns` | 販売、明細、返品 |
| `stocktakes`、`stocktake_lines` | 棚卸し |
| `store_product_prices` | 商品ごとに調整した買取価格 |
| `store_products` | 店舗で追加した商品（申請中・承認済み・却下） |

通販と共有している表に足した列: `tenants`（`mode`、`price_source_tenant_id`、`store_price_rate` など）、`orders`（`channel`、`store_customer_id`、`intake_count`、`intake_kind`）、`order_items`（`condition_rank`、`price_band_id`、`list_price`、`deduction_reason`、`catalog_product_id`、`store_product_id`）。

店舗用の表は、どれも「読むのは同じテナントのスタッフ、書くのはサーバーだけ（service_role）」にしてあります。在庫の増減が絡む操作（振り分け・会計・取消・棚卸しの確定）は DB の関数（`store_*`）で 1 回の処理にまとめています。

## 4. 修正の手順

### 4.1 流れ

1. `git pull origin main` で最新にする（通販側の変更が頻繁に入ります）。
2. main から作業用のブランチを作る。
3. 修正する。計算や検証を変えたら、対応するテストも直す。
4. 4.2 のテスト・型チェック・ビルドを通す。
5. DB の変更があれば 4.3 の順で進める。なければ PR を作ってマージ（文言や見た目だけの小さな変更は main に直接入れてもよい）。
6. マージ後、本番の画面で確かめる。

ローカルには DB がありません。画面はログインできないので、**動作は本番でしか確かめられません**。その分、テストとビルドは必ず通してください。

### 4.2 確認コマンド

```bash
# POS のテスト（1 本ずつ実行する。どれも数秒）
for t in store-mode pos-buyback pos-buyback-db pos-checkout-db pos-sales pos-sales-db \
         pos-stocktake pos-stocktake-db pos-prices pos-prices-db \
         pos-product-requests pos-product-requests-db pos-labels pos-print \
         pos-settings pos-line-checkin-db pos-high-value-approval-db; do
  node scripts/tests/$t.cjs > /dev/null 2>&1 && echo "OK   $t" || echo "FAIL $t"
done

npx tsc --noEmit        # 型チェック
npx eslint src/components/pos src/actions src/lib "src/app/(pos)"   # 変更したファイルに error が無いこと
npm run build           # ビルド
```

- `-db` が付くテストは、移行ファイルを本物の PostgreSQL 互換の DB（PGlite）に流して、権限や制約を確かめます。移行を足したら、同じ形のテストを足してください。
- `npx tsc` がブランチを切り替えた直後に `.next/types/...` のエラーを出すことがあります。古いビルドの残りなので、`npm run build` をやり直せば消えます。
- リポジトリ全体に eslint をかけると、POS 以外の既存のエラーが出ます。POS のファイルに新しいエラーが無いことだけ見てください。

### 4.3 DB の変更があるとき

移行は**マージの前に**本番へ手で流します。順番を逆にすると、新しいコードが無い列を読んで本番が止まります。

1. `supabase/migrations/` に、日付で始まる新しいファイルを足す（例: `20261205000001_store_xxx.sql`）。既存のファイルは書き換えない。
2. `BEGIN;` 〜 `COMMIT;` で囲み、`IF NOT EXISTS` / `CREATE OR REPLACE` / `DROP ... IF EXISTS` を使って、2 回流しても壊れない形にする。
3. PR を作る。
4. Supabase の**東京の本番プロジェクト**の SQL Editor で、そのファイルの中身を実行する。「destructive operations」の警告は、`DROP POLICY IF EXISTS` などに反応して出るものです。中身を確かめたうえで実行します。
5. 確認用の SELECT で、列や表ができたことを見る。
6. PR をマージする。

新しい表には必ず、RLS の有効化、`anon` / `authenticated` からの権限の取り消し、同じテナントのスタッフだけが読める方針を付けてください。既存の移行（例: `20261201000001_store_product_requests.sql`）が見本になります。

## 5. 守ること

### 5.1 通販側を壊さない

- **`products`（商品マスタ）・カテゴリ・通販の価格まわりには書かない。列も足さない。** 通販側は別の担当者が main に直接変更を入れ続けている領域です。POS は読むだけにしています。
- 通販と共有している表（`orders`、`order_items`、`tenants`）に手を入れるときは、`channel = 'online'` の動きが変わらないことを確かめる。
- 通販の商品は別テナントなので、利用者の権限では読めません。`src/lib/pos-catalog.ts` が、POS の利用者を確かめたあとにサーバー権限で `tenant_id` を必ず付けて読みます。この「`tenant_id` を必ず付ける」を外さないでください。外すと他のテナントのデータが混ざります。

### 5.2 これまでに踏んだ落とし穴

- **リポジトリに無い DB のルールが本番にある。** 本番だけで出る DB のエラーは、まず本番の関数・トリガーを調べてください（`select proname, prosrc from pg_proc where prosrc ilike '%エラー文の一部%'`）。査定確定が「検品枚数が入っていない」で止まったのがこの例です。
- **`order_items.product_id` には自テナントの商品しか入れられない**（RLS）。通販の商品を指すときは `catalog_product_id`、店舗で追加した商品は `store_product_id` を使います。
- **古物台帳は追記のみ。** 直す・消す処理は書けません（DB が拒否します）。
- **現金支払いの記録**は、通販と同じ DB の関数 `record_order_payment` を使っています。本来は管理者の MFA セッションが要る処理を、店頭の条件を確かめたうえでサーバー権限で呼んでいます（`recordStoreCashPayment`）。条件の確認を弱めないでください。
- **注文の状態の値を増やさない。** 支払いまわりのトリガーが状態の値に依存しています。
- **Vercel のプレビューのビルドがたまに 1 つだけ失敗する**（`buyback-saas`）。同じコードで他の 2 つが通っていれば一時的な失敗のことが多いですが、マージ後に本番のデプロイが 3 つとも成功したかは必ず見てください。
- **商品は数万件ある。** 一覧を全件読む書き方をしない（検索して上限つきで読む）。
- **Next.js は新しい版**で、書き方が以前と違う箇所があります。AI には既存の POS のページを見本にさせ、迷ったら `node_modules/next/dist/docs/` の該当の説明を読ませてください。

### 5.3 法令まわり（変えるときは必ず確認）

- 本人確認は金額にかかわらず全件。
- 18 歳未満は、保護者の同意（氏名・続柄・署名）が無いと買取を進められない（山口県の条例）。
- マイナンバーカードの裏面は保存しない。
- 古物台帳は 3 年保存。

## 6. 未完了・未決

**機材や外部の準備待ち**

- レシートプリンタ・ラベルプリンタへ直接送る印刷。今はブラウザの印刷で出します。機種が決まってから。
- ラベル印刷の実機確認（POS の画面からの印刷、iPad の Safari での用紙サイズ、リーダーでの読み取り）。
- 店舗専用の公式 LINE を使った本人情報の事前入力フォームと、査定完了の通知。LINE の開設待ち。

**通販側の担当者との確認が要るもの**

- 店舗で追加した商品を、通販の商品マスタにも載せるか。
- リポジトリに無い本番 DB のルールの全体像。

**開店前に決めること・やること**

- テスト取引のデータを消す（台帳を含むので、対象と件数を確かめてから）。
- 本部から入庫した在庫の仕入れ値を「その商品の通販での直近の買取単価」にしている件。会計上これでよいか。
- 仮に決めて実装した動き（下の表）をこのままにするか。

| 場面 | 今の動き |
|---|---|
| 棚卸し | スタッフも確定できる |
| 棚卸し | 実数を入れなかった行は在庫を変えない |
| 棚卸し | 開始後に入った在庫はその回の対象外 |
| 販売 | レジを開局していないと会計できない |
| 販売 | 取消・返品はスタッフもできる |
| 販売 | 価格帯の在庫はマイナスになってもよい |
| 在庫 | 本部への移動は在庫から外すだけで、伝票を作らない |
| 画面 | スタッフにも台帳・設定（閲覧のみ）・履歴が見える |
| 価格表 | 商品ごとの調整は管理者とマネージャー、率と端数は管理者のみ |
| 価格表 | 通販で受付を止めている商品も、店舗の査定では選べる |
| 価格表 | 通販で 0 円の商品は店舗でも 0 円で出る |

**作っていないもの**（設計書にはあるが未着手）

- 開封入庫（ボックスを開けて在庫にする）、仕入ロット
- 本部との移動伝票
- 高額取引の遠隔承認（今は画面で管理者への連絡を促すだけ）
- 客向けの売価表示（iPad の客向け画面、価格ページ）
- 顧客ごとの来店履歴の画面、買取拒否の記録
- 申込書の文面を画面から編集する機能

## 7. 関連する文書

- `docs/pos/design.md`: 設計書。決定の経緯と、各機能の細かい仕様。節番号で探せます（価格は 6.1・6.3、追加申請は 6.8、棚卸しは 6.4、権限は 2.3）。
- `docs/pos/mockup.html`: 最初に作った画面の見本。実装とは違う箇所があります。
- `docs/pos/overview.html` / `overview.pdf`: 社内向けの説明資料（開発開始時点の内容）。
