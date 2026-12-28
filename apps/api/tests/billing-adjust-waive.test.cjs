'use strict';
/* Regression tests for atomic invoice adjust/waive (Phase 3). */
const billing = require('../dist/integrations/billing.js');
const db = require('../dist/db/index.js');

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }
const has = (call, fragment) => call.sql.includes(fragment);

function makeDb(handlers) {
  const calls = [];
  const original = db.pool.query;
  const originalConnect = db.pool.connect;
  const runner = async function (text, params) {
    const call = { sql: String(text).replace(/\s+/g, ' ').trim(), params: params || [] };
    calls.push(call);
    for (const h of handlers) {
      if (!h.when(call)) continue;
      const out = typeof h.return === 'function' ? h.return(call) : h.return;
      if (out && out.throw) throw out.throw;
      return out;
    }
    return { rows: [] };
  };
  db.pool.query = runner;
  db.pool.connect = async () => ({ query: runner, release: () => {} });
  return { calls, restore: () => { db.pool.query = original; db.pool.connect = originalConnect; } };
}

async function main() {
  // adjust/waive should reduce due, mark PAID when fully covered, post ADJUSTMENT txn, and recalc/reactivate
  {
    const fake = makeDb([
      { when: (c) => has(c, 'BEGIN'), return: { rows: [] } },
      { when: (c) => has(c, 'SELECT * FROM invoices WHERE id=$1 FOR UPDATE'), return: { rows: [{ id: 'inv1', invoice_number: 'INV-1', subscriber_id: 'sub1', due_amount: 100, paid_amount: 0, status: 'UNPAID' }] } },
      { when: (c) => has(c, 'UPDATE invoices SET due_amount=$2'), return: { rows: [{ id: 'inv1', invoice_number: 'INV-1', subscriber_id: 'sub1', due_amount: 0, paid_amount: 100, status: 'PAID' }] } },
      { when: (c) => has(c, 'INSERT INTO finance_transactions'), return: { rows: [{ id: 'txn1' }] } },
      { when: (c) => has(c, 'COMMIT'), return: { rows: [] } },
      { when: (c) => has(c, 'FROM invoices WHERE subscriber_id=$1') || has(c, 'SELECT COALESCE(SUM'), return: { rows: [{ due: 0 }] } },
      { when: (c) => has(c, 'UPDATE subscribers SET current_due'), return: { rows: [] } },
      { when: (c) => has(c, 'SELECT COALESCE(current_due,0)::numeric(12,2) AS due FROM subscribers'), return: { rows: [{ due: 0 }] } },
      { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1'), return: { rows: [{ id: 'sub1', status: 'EXPIRED', package_name: 'Home', monthly_bill: 500, reseller_id: null, username: 'u1' }] } },
      { when: (c) => has(c, 'UPDATE subscribers SET status'), return: { rows: [] } },
      { when: (c) => has(c, 'INSERT INTO audit_logs') || has(c, 'INSERT INTO system_notifications') || has(c, 'INSERT INTO subscriber_events') || has(c, 'SELECT * FROM reseller_users'), return: { rows: [] } },
      { when: (c) => has(c, 'ROLLBACK'), return: { rows: [] } },
    ]);
    try {
      const r = await billing.applyInvoiceAdjustmentAtomic({ invoiceId: 'inv1', amount: 100, reason: 'test waiver', mode: 'WAIVE', actor: 'tester' });
      check('adjust returns invoice', r.invoice && r.invoice.status === 'PAID');
      check('new due is zero', Number(r.new_due) === 0);
      check('adjustment txn inserted', fake.calls.some((c) => has(c, 'INSERT INTO finance_transactions') && c.params[1] === 100));
      check('invoice update set PAID', fake.calls.some((c) => has(c, 'UPDATE invoices SET due_amount=$2') && c.params[3] === 'PAID'));
    } catch (e) {
      fail++; console.log('FAIL: atomic adjust threw', e && e.message);
    } finally {
      fake.restore();
    }
  }

  // amount > due should throw
  {
    const fake = makeDb([
      { when: (c) => has(c, 'BEGIN'), return: { rows: [] } },
      { when: (c) => has(c, 'SELECT * FROM invoices WHERE id=$1 FOR UPDATE'), return: { rows: [{ id: 'inv2', invoice_number: 'INV-2', subscriber_id: 'sub2', due_amount: 50, paid_amount: 0, status: 'UNPAID' }] } },
      { when: (c) => has(c, 'ROLLBACK'), return: { rows: [] } },
    ]);
    try {
      let threw = false;
      try { await billing.applyInvoiceAdjustmentAtomic({ invoiceId: 'inv2', amount: 60, reason: 'too much', mode: 'ADJUST', actor: 'tester' }); }
      catch (e) { threw = /exceeds due/i.test(String(e && e.message)); }
      check('rejects amount > due', threw);
    } finally { fake.restore(); }
  }

  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
