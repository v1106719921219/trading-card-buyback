// 店舗 POS の LINE チェックイン移行（20261203000001）: tenants / store_customers への列追加が 2 回流しても壊れないこと
const fs = require('node:fs'), assert = require('node:assert/strict');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const S = 'bbbbbbbb-0000-0000-0000-000000000002';
const q = async (db, sql, params) => (await db.query(sql, params)).rows;

(async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE tenants(id uuid primary key, slug text);
    CREATE TABLE store_customers(id uuid primary key default gen_random_uuid(), tenant_id uuid, name text, phone text);
    INSERT INTO tenants VALUES('${S}', 'yamaguchi-cardshop');
  `);

  const sql = fs.readFileSync('supabase/migrations/20261203000001_store_line_checkin.sql', 'utf8');
  await db.exec(sql);
  await db.exec(sql); // 2 回流しても壊れない

  await db.query("UPDATE tenants SET line_channel_id='1234567890', line_channel_secret='secret', line_liff_id='1234567890-abcdWXYZ' WHERE id=$1", [S]);
  const tenantRow = (await q(db, 'SELECT line_channel_id, line_liff_id FROM tenants WHERE id=$1', [S]))[0];
  assert.equal(tenantRow.line_channel_id, '1234567890');
  assert.equal(tenantRow.line_liff_id, '1234567890-abcdWXYZ');

  await db.query("INSERT INTO store_customers(tenant_id, name, line_user_id) VALUES($1, 'LINEのお客様', 'U1234')", [S]);
  const customerRow = (await q(db, 'SELECT line_user_id FROM store_customers WHERE tenant_id=$1', [S]))[0];
  assert.equal(customerRow.line_user_id, 'U1234');

  // 同じ line_user_id で 2 人目を作っても（紐付け漏れの確認用の部分インデックスなので）一意制約では無い＝複数行を許す
  await db.query("INSERT INTO store_customers(tenant_id, name, line_user_id) VALUES($1, '二人目', 'U1234')", [S]);
  const count = (await q(db, 'SELECT count(*)::int c FROM store_customers WHERE line_user_id=$1', ['U1234']))[0].c;
  assert.equal(count, 2);

  console.log('pos-line-checkin-db: ok');
})();
