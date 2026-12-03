// 店舗 POS の高額取引の遠隔承認の移行（20261203000002）: 2 回流しても壊れない。状態の制約を確かめる
const fs = require('node:fs'), assert = require('node:assert/strict');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const S = 'bbbbbbbb-0000-0000-0000-000000000002';
const order = '44444444-4444-4444-8444-444444444444';
const q = async (db, sql, params) => (await db.query(sql, params)).rows;

(async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE tenants(id uuid primary key, slug text);
    CREATE TABLE orders(id uuid primary key, tenant_id uuid, status text);
    INSERT INTO tenants VALUES('${S}', 'yamaguchi-cardshop');
    INSERT INTO orders VALUES('${order}', '${S}', '検品完了');
  `);

  const sql = fs.readFileSync('supabase/migrations/20261203000002_store_high_value_approval.sql', 'utf8');
  await db.exec(sql);
  await db.exec(sql); // 2 回流しても壊れない

  await db.query("UPDATE tenants SET line_admin_user_id='Uadmin123' WHERE id=$1", [S]);
  assert.equal((await q(db, 'SELECT line_admin_user_id FROM tenants WHERE id=$1', [S]))[0].line_admin_user_id, 'Uadmin123');

  await db.query("UPDATE orders SET high_value_approval_status='pending' WHERE id=$1", [order]);
  await db.query("UPDATE orders SET high_value_approval_status='approved', high_value_approved_at=now(), high_value_approved_by='LINE承認' WHERE id=$1", [order]);
  const row = (await q(db, 'SELECT high_value_approval_status, high_value_approved_by FROM orders WHERE id=$1', [order]))[0];
  assert.equal(row.high_value_approval_status, 'approved');
  assert.equal(row.high_value_approved_by, 'LINE承認');

  await assert.rejects(() => db.query("UPDATE orders SET high_value_approval_status='rejected' WHERE id=$1", [order]), /orders_high_value_approval_status_check/);

  console.log('pos-high-value-approval-db: ok');
})();
