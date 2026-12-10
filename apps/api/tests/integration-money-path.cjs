'use strict';
/*
 * Real-Postgres integration tests for the money path (the mocked unit suites
 * cannot prove uniqueness, FK cascades, or covering indexes).
 *
 * Creates a DEDICATED throwaway database (name must end in
 * `integration_test`), bootstraps the full schema + migrations into it,
 * exercises invoicing / payment-gated activation / FUP enforcement, then
 * drops the database. Refuses to run against any other database name.
 *
 * Run (after `pnpm --filter api build`):
 *   pnpm --filter api test:integration
 * Connection comes from INT_DB_* env vars, falling back to docker/.env
 * (POSTGRES_PASSWORD) + localhost:5432.
 */
const fs = require('fs');

const TEST_DB = process.env.INT_TEST_DB || 'izandesk_integration_test';
if (!/integration_test$/.test(TEST_DB)) {
  console.error(`Refusing to run against database "${TEST_DB}" — name must end with integration_test`);
  process.exit(2);
}

function envFromDockerDotEnv() {
  try {
    const txt = fs.readFileSync(new URL('../../../docker/.env', `file://${__dirname}/`).pathname, 'utf8');
    const out = {};
    for (const line of txt.split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
    return out;
  } catch { return {}; }
}
const localEnv = envFromDockerDotEnv();
const CONN = {
  host: process.env.INT_DB_HOST || '127.0.0.1',
  port: Number(process.env.INT_DB_PORT || 5432),
  user: process.env.INT_DB_USER || 'izandesk_user',
  password: process.env.INT_DB_PASSWORD || localEnv.POSTGRES_PASSWORD || '',
};

process.env.DB_HOST = CONN.host;
process.env.DB_PORT = String(CONN.port);
process.env.DB_USER = CONN.user;
process.env.DB_PASSWORD = CONN.password;
process.env.DB_NAME = TEST_DB;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-integration-test-secret';

const { Client } = require('pg');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

async function adminQuery(sql) {
  const c = new Client({ ...CONN, database: 'postgres' });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
}

async function main() {
  await adminQuery(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await adminQuery(`CREATE DATABASE ${TEST_DB}`);
  console.log(`integration DB ready: ${TEST_DB}`);

  const db = require('../dist/db/index.js');
  const { runMigrations } = require('../dist/db/migrator.js');
  await db.initDb();
  const mig = await runMigrations();
  check('migrations applied', mig.total >= 15);
  const billing = require('../dist/integrations/billing.js');
  const pool = db.pool;

  // Seed package
  const pkg = (await pool.query(
    `INSERT INTO bandwidth_packages(name, profile_name, download_mbps, upload_mbps, price, data_cap_gb, fup_speed_mbps, fup_daily_cap_gb, validity_value, validity_unit, is_active)
     VALUES('int-pkg','int-profile',50,50,500,100,5,2,30,'DAY',true) RETURNING id`)).rows[0];
  check('package seeded', !!pkg.id);

  async function insertSub({ code, username, status = 'ACTIVE', suspension_source = 'NONE', monthly = 500 }) {
    const r = await pool.query(
      `INSERT INTO subscribers(client_code, full_name, username, password, package_name, monthly_bill, status, suspension_source, provisioning_mode, connection_type, expiry_date, created_at)
       VALUES($1,$2,$3,'IntTest@123','int-pkg',$4,$5,$6,'RADIUS','PPPOE', CURRENT_DATE + 30, now()) RETURNING *`,
      [code, 'Integration ' + code, username, monthly, status, suspension_source]);
    return r.rows[0];
  }

  /* A. Invoicing: creation, unique numbering, idempotent re-run */
  const a1 = await insertSub({ code: 'INT-A1', username: 'int_a1' });
  const a2 = await insertSub({ code: 'INT-A2', username: 'int_a2' });
  const a3 = await insertSub({ code: 'INT-A3', username: 'int_a3' });
  const inv1 = await billing.generateInvoiceForSubscriber(a1, { cycleDate: new Date() });
  const inv2 = await billing.generateInvoiceForSubscriber(a2, { cycleDate: new Date() });
  const inv3 = await billing.generateInvoiceForSubscriber(a3, { cycleDate: new Date() });
  check('invoice A1 created', inv1.ok === true && !!inv1.invoice?.invoice_number);
  check('invoice numbers unique + formatted', new Set([inv1.invoice.invoice_number, inv2.invoice.invoice_number, inv3.invoice.invoice_number]).size === 3
    && /^INV-\d{6}-\d{5}$/.test(inv1.invoice.invoice_number));
  const inv1again = await billing.generateInvoiceForSubscriber(a1, { cycleDate: new Date() });
  check('invoice re-run is skipped/idempotent', inv1again.skipped === true);
  const invCount = (await pool.query('SELECT COUNT(*)::int n FROM invoices WHERE subscriber_id = ANY($1::uuid[])', [[a1.id, a2.id, a3.id]])).rows[0].n;
  check('exactly 3 invoices in DB', invCount === 3);

  /* B. Payment-gated activation (created-EXPIRED) */
  const b1 = await insertSub({ code: 'INT-B1', username: 'int_b1', status: 'EXPIRED', suspension_source: 'CREATION' });
  const payOk = await billing.recordPaymentAndReactivate({
    subscriber_id: b1.id, gateway: 'manual', method: 'CASH', amount: 500,
    purpose: 'PACKAGE_PURCHASE', package_id: pkg.id, trx_id: 'INT-TRX-1',
  });
  const b1After = (await pool.query('SELECT status FROM subscribers WHERE id=$1', [b1.id])).rows[0];
  check('full-price payment activates created-EXPIRED', b1After.status === 'ACTIVE');
  const payDup = await billing.recordPaymentAndReactivate({
    subscriber_id: b1.id, gateway: 'manual', method: 'CASH', amount: 500,
    purpose: 'PACKAGE_PURCHASE', package_id: pkg.id, trx_id: 'INT-TRX-1',
  });
  check('duplicate trx is idempotent', payDup.duplicate === true);
  const trxCount = (await pool.query("SELECT COUNT(*)::int n FROM payments WHERE trx_id='INT-TRX-1'")).rows[0].n;
  check('exactly one payment row for trx', trxCount === 1);

  const b2 = await insertSub({ code: 'INT-B2', username: 'int_b2', status: 'EXPIRED', suspension_source: 'CREATION' });
  await billing.recordPaymentAndReactivate({
    subscriber_id: b2.id, gateway: 'manual', method: 'CASH', amount: 100,
    purpose: 'PACKAGE_PURCHASE', package_id: pkg.id, trx_id: 'INT-TRX-2',
  });
  const b2After = (await pool.query('SELECT status FROM subscribers WHERE id=$1', [b2.id])).rows[0];
  check('underpayment does NOT activate created-EXPIRED', b2After.status === 'EXPIRED');

  /* C. FUP enforcement against real radacct rows */
  const c1 = await insertSub({ code: 'INT-C1', username: 'int_c1' });
  await pool.query(
    `INSERT INTO radacct(username, nasipaddress, acctstarttime, acctstoptime, acctsessiontime, acctinputoctets, acctoutputoctets, framedipaddress, callingstationid)
     SELECT 'int_c1', '10.255.255.1',
       ((date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka') + interval '5 minutes'),
       ((date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka') + interval '65 minutes'),
       3600, 60000000000, 60000000000, '10.99.0.5'::inet, '02:00:00:00:00:01'`);
  const sweep1 = await billing.runFupEnforcementSweep();
  const c1Throttled = (await pool.query('SELECT fup_exceeded FROM subscribers WHERE id=$1', [c1.id])).rows[0];
  check('FUP sweep throttles over-cap subscriber', c1Throttled.fup_exceeded === true);
  const rateRow = (await pool.query("SELECT value FROM radreply WHERE username='int_c1' AND attribute='Mikrotik-Rate-Limit'")).rows[0];
  check('FUP writes RADIUS rate-limit reply', rateRow?.value === '5M/5M');
  check('sweep reports applied >= 1', sweep1.applied >= 1);
  await pool.query("DELETE FROM radacct WHERE username='int_c1'");
  await billing.runFupEnforcementSweep();
  const c1Cleared = (await pool.query('SELECT fup_exceeded FROM subscribers WHERE id=$1', [c1.id])).rows[0];
  check('FUP sweep clears throttle when usage drops', c1Cleared.fup_exceeded === false);

  await pool.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  console.log(`\nintegration-money-path: ${pass} passed, ${fail} failed (test DB dropped)`);
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => {
  console.error('INTEGRATION ERROR:', e?.message || e);
  try { await adminQuery(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  process.exit(1);
});
