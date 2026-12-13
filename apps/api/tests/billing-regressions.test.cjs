'use strict';
/* Regression tests for the billing fixes: advance-credit application,
 * invoice-number collision retry, payment idempotency, overpayment crediting,
 * manual-suspension preservation, and SMS-to-checkout binding.
 * Run: node tests/billing-regressions.test.cjs (requires: pnpm --filter api build first) */
const billing = require('../dist/integrations/billing.js');
const billingHealth = require('../dist/integrations/billing-health.js');
const settings = require('../dist/integrations/settings.js');
const db = require('../dist/db/index.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}
const has = (call, fragment) => call.sql.includes(fragment);
const duplicateError = () => Object.assign(new Error('duplicate key value'), { code: '23505' });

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

const settingsHandlers = [
  { when: (c) => has(c, 'SELECT key, value FROM settings'), return: { rows: [] } },
  { when: (c) => has(c, 'INSERT INTO settings'), return: { rows: [] } },
];

async function invoiceCreditTest() {
  settings.invalidateCache();
  let count = 0;
  const fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM invoices WHERE subscriber_id'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT COUNT(*)::int as c FROM invoices WHERE invoice_number LIKE'), return: () => ({ rows: [{ c: count++ }] }) },
    { when: (c) => has(c, 'SELECT COALESCE(excess_amount,0)::numeric AS excess FROM subscribers'), return: { rows: [{ excess: 30 }] } },
    { when: (c) => has(c, 'UPDATE subscribers SET excess_amount=COALESCE(excess_amount,0)-'), return: { rows: [] } },
    { when: (c) => has(c, 'INSERT INTO invoices ('), return: { rows: [{ id: 'inv-credit', invoice_number: 'INV-CREDIT' }] } },
    { when: (c) => has(c, 'INSERT INTO invoice_items'), return: { rows: [] } },
    { when: (c) => has(c, 'UPDATE subscribers SET last_billed_at'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 70 }] } },
    { when: (c) => has(c, 'UPDATE subscribers SET current_due'), return: { rows: [] } },
  ]);
  try {
    const result = await billing.generateInvoiceForSubscriber({
      id: 's1', client_code: 'C1', full_name: 'Test Subscriber', monthly_bill: 100,
    }, { cycleDate: new Date('2026-11-01T00:00:00Z') });
    const insert = fake.calls.find((c) => has(c, 'INSERT INTO invoices ('));
    const consume = fake.calls.find((c) => has(c, 'UPDATE subscribers SET excess_amount=COALESCE(excess_amount,0)-'));
    check('invoice: generation succeeded with advance credit', result.ok === true);
    check('invoice: advance credit applied as discount', Number(insert?.params[11]) === 30);
    check('invoice: due reduced by advance credit', Number(insert?.params[14]) === 70);
    check('invoice: status remains UNPAID when credit is partial', insert?.params[15] === 'UNPAID');
    check('invoice: advance credit consumed from subscriber', Number(consume?.params[1]) === 30);
  } finally {
    fake.restore();
  }
}

async function invoiceRetryTest() {
  settings.invalidateCache();
  let count = 0;
  let attempts = 0;
  const numbers = [];
  const fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM invoices WHERE subscriber_id'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT COUNT(*)::int as c FROM invoices WHERE invoice_number LIKE'), return: () => ({ rows: [{ c: count++ }] }) },
    {
      when: (c) => has(c, 'INSERT INTO invoices ('),
      return: (c) => {
        attempts++;
        numbers.push(c.params[0]);
        if (attempts === 1) return { throw: duplicateError() };
        return { rows: [{ id: 'inv-retry', invoice_number: c.params[0] }] };
      },
    },
    { when: (c) => has(c, 'INSERT INTO invoice_items'), return: { rows: [] } },
    { when: (c) => has(c, 'UPDATE subscribers SET last_billed_at'), return: { rows: [] } },
  ]);
  try {
    const result = await billing.generateInvoiceForSubscriber({
      id: 's2', client_code: 'C2', full_name: 'Retry Subscriber', monthly_bill: 100,
    }, { cycleDate: new Date('2026-11-01T00:00:00Z') });
    check('invoice: collision retry eventually succeeds', result.ok === true);
    check('invoice: collision produced two insert attempts', attempts === 2);
    check('invoice: retry used a fresh number', numbers.length === 2 && numbers[0] !== numbers[1]);
  } finally {
    fake.restore();
  }
}

async function invoiceTaxTest() {
  settings.invalidateCache();
  let count = 0;
  const fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM invoices WHERE subscriber_id'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT COUNT(*)::int as c FROM invoices WHERE invoice_number LIKE'), return: () => ({ rows: [{ c: count++ }] }) },
    { when: (c) => has(c, 'INSERT INTO invoices ('), return: { rows: [{ id: 'inv-tax', invoice_number: 'INV-TAX' }] } },
    { when: (c) => has(c, 'INSERT INTO invoice_items'), return: { rows: [] } },
    { when: (c) => has(c, 'UPDATE subscribers SET last_billed_at'), return: { rows: [] } },
  ]);
  try {
    const result = await billing.generateInvoiceForSubscriber({
      id: 's-tax', client_code: 'CT', full_name: 'Tax Subscriber', monthly_bill: 1000, tax_percent: 5,
    }, { cycleDate: new Date('2026-11-01T00:00:00Z') });
    const insert = fake.calls.find((c) => has(c, 'INSERT INTO invoices ('));
    check('invoice tax: generation succeeded', result.ok === true);
    check('invoice tax: tax column receives 5% of amount', Number(insert?.params[12]) === 50);
    check('invoice tax: total includes tax', Number(insert?.params[13]) === 1050);
    check('invoice tax: due includes tax', Number(insert?.params[14]) === 1050);
    check('invoice tax: metadata records rate and amount', JSON.parse(insert?.params[19] || '{}').tax_percent === 5 && JSON.parse(insert?.params[19] || '{}').tax === 50);
  } finally {
    fake.restore();
  }
}

async function duplicatePaymentTest() {
  // applied_at marks the point where allocation/credit work finished. Only an
  // applied payment is a terminal duplicate; a COMPLETED row without it is a
  // half-finished delivery that a provider retry must be able to repair.
  const existing = { id: 'p1', payment_ref: 'PAY-1', invoice_id: 'i1', subscriber_id: 's1', status: 'COMPLETED', amount: 100, applied_at: new Date().toISOString() };
  const fake = makeDb([
    { when: (c) => has(c, "SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 AND status='COMPLETED'"), return: { rows: [existing] } },
    { when: (c) => has(c, 'SELECT * FROM invoices WHERE id=$1'), return: { rows: [{ id: 'i1' }] } },
    { when: (c) => has(c, 'SELECT 1 FROM finance_transactions'), return: { rows: [1] } },
  ]);
  try {
    const result = await billing.recordPaymentAndReactivate({
      gateway: 'bkash', amount: 100, trx_id: 'TRX-DUP', invoice_id: 'i1',
    });
    check('payment: duplicate transaction detected', result.duplicate === true && result.ok === true);
    check('payment: duplicate returns existing row', result.payment?.id === 'p1');
    check('payment: duplicate applies no mutation', !fake.calls.some((c) =>
      has(c, 'INSERT INTO payments') || has(c, 'UPDATE invoices') ||
      has(c, 'UPDATE subscribers') || has(c, 'INSERT INTO wallet_transactions')));
  } finally {
    fake.restore();
  }
}

async function gatewayResponseMergeTest() {
  // A callback upserts verification metadata onto the PENDING checkout row.
  // That metadata must merge with the stored checkout payload: replacing it
  // would drop the top-level bKash paymentID and break callback replay lookup.
  const fake = makeDb([
    { when: (c) => has(c, 'WITH meta AS ('), return: { rows: [{ purpose: 'ADVANCE_PAYMENT' }] } },
    { when: (c) => has(c, 'SELECT * FROM payments WHERE payment_ref=$1'), return: { rows: [{ payment_ref: 'PAY-META', status: 'PENDING' }] } },
    { when: (c) => has(c, 'INSERT INTO payments ('), return: { rows: [{ id: 'p-meta', payment_ref: 'PAY-META', status: 'COMPLETED' }] } },
    { when: (c) => has(c, 'SELECT 1 FROM finance_transactions'), return: { rows: [1] } },
  ]);
  try {
    await billing.recordPaymentAndReactivate({
      gateway: 'bkash', amount: 10, payment_ref: 'PAY-META', status: 'COMPLETED',
      raw: { bkash_execute: { transactionStatus: 'COMPLETED' } },
    });
    const upsert = fake.calls.find((c) => has(c, 'ON CONFLICT (payment_ref) DO UPDATE SET'));
    const merged = /gateway_response=COALESCE\(payments\.gateway_response,'\{\}'::jsonb\) \|\| COALESCE\(EXCLUDED\.gateway_response,'\{\}'::jsonb\)/.test(String(upsert?.sql));
    check('payment: callback metadata merges with stored checkout metadata', merged === true);
    check('payment: callback metadata does not replace stored checkout metadata', !String(upsert?.sql).includes('gateway_response=COALESCE(EXCLUDED.gateway_response,payments.gateway_response)'));
  } finally {
    fake.restore();
  }
}

async function overpaymentTest() {
  const fake = makeDb([
    { when: (c) => has(c, 'SELECT * FROM invoices WHERE id=$1'), return: { rows: [{ id: 'i2', subscriber_id: 's3', total_amount: 100, paid_amount: 20, due_amount: 50, status: 'PARTIAL' }] } },
    { when: (c) => has(c, 'INSERT INTO payments'), return: { rows: [{ id: 'p2', payment_ref: 'PAY-2', invoice_id: 'i2', subscriber_id: 's3', status: 'COMPLETED' }] } },
    { when: (c) => has(c, 'UPDATE invoices SET paid_amount'), return: { rows: [{ id: 'i2', paid_amount: 70, due_amount: 0, status: 'PAID' }] } },
    { when: (c) => has(c, 'advance_credit_applied'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 0 }] } },
    { when: (c) => has(c, 'UPDATE subscribers SET current_due'), return: { rows: [] } },
    { when: (c) => has(c, 'SELECT status, suspension_stage, walled_garden FROM subscribers'), return: { rows: [{ status: 'ACTIVE', suspension_stage: 'NONE', walled_garden: false }] } },
  ]);
  try {
    const result = await billing.recordPaymentAndReactivate({
      gateway: 'bkash', amount: 100, invoice_id: 'i2', trx_id: 'TRX-OVER', status: 'COMPLETED',
    });
    const invoiceUpdate = fake.calls.find((c) => has(c, 'UPDATE invoices SET paid_amount'));
    const creditUpdate = fake.calls.find((c) => has(c, 'advance_credit_applied'));
    check('payment: overpayment result is not a duplicate', result.ok === true && result.duplicate === false);
    check('payment: authoritative due_amount capped invoice payment', Number(invoiceUpdate?.params[1]) === 70 && Number(invoiceUpdate?.params[2]) === 0);
    check('payment: excess amount credited to subscriber', Number(creditUpdate?.params[1]) === 50 && has(creditUpdate, 'UPDATE subscribers SET excess_amount'));
    check('payment: excess credit is idempotent per payment', has(creditUpdate, 'advance_credit_applied,0) < $2::numeric'));
    check('payment: waiver not recreated as due', Number(invoiceUpdate?.params[2]) === 0);
  } finally {
    fake.restore();
  }
}

async function manualSuspensionTest() {
  const fake = makeDb([
    { when: (c) => has(c, 'SELECT status, suspension_source, suspension_reason FROM subscribers'), return: { rows: [{ status: 'SUSPENDED', suspension_source: 'MANUAL', suspension_reason: 'Manual suspension' }] } },
  ]);
  try {
    const result = await billing.reactivateSubscriber('s4');
    check('reactivation: manual suspension preserved', result.ok === true && result.skipped === true);
    check('reactivation: manual suspension causes no provisioning', !fake.calls.some((c) =>
      has(c, 'UPDATE subscribers SET status') || has(c, 'INSERT INTO billing_suspension_logs')));
  } finally {
    fake.restore();
  }
}

async function abandonedCheckoutTest() {
  const fake = makeDb([
    { when: (c) => has(c, "UPDATE payments SET status='ABANDONED'"), return: { rows: [{ id: 'p-abandoned' }], rowCount: 1 } },
  ]);
  try {
    const expired = await billingHealth.expireAbandonedCheckouts(30);
    const update = fake.calls.find((c) => has(c, "UPDATE payments SET status='ABANDONED'"));
    check('billing health: stale checkout is marked ABANDONED', expired === 1);
    check('billing health: expiry is bounded by age', /created_at < now\(\) - \(\$1 \|\| ' minutes'\)::interval/.test(String(update?.sql)));
    check('billing health: only pending checkouts are expired', String(update?.sql).includes("status IN ('PENDING','VERIFYING')"));
  } finally {
    fake.restore();
  }
}

async function smsBindingTests() {
  const eventRow = { id: 'sms-1' };
  const noTrx = makeDb([
    { when: (c) => has(c, 'INSERT INTO payment_sms_events'), return: { rows: [eventRow] } },
    { when: (c) => has(c, 'UPDATE payment_sms_events SET status'), return: { rows: [eventRow] } },
  ]);
  try {
    const result = await billing.ingestMfsSmsEvent({ gateway: 'bkash', message: 'paid 100.00' });
    check('sms: amount-only event is not auto-matched', result.recorded == null && /transaction id/i.test(String(result.reason || '')));
    check('sms: amount-only event records no payment', !noTrx.calls.some((c) => has(c, 'INSERT INTO payments')));
  } finally {
    noTrx.restore();
  }

  const tooMuch = makeDb([
    { when: (c) => has(c, 'INSERT INTO payment_sms_events'), return: (c) => ({ rows: [{ ...eventRow, amount: c.params[4] }] }) },
    { when: (c) => has(c, 'SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 ORDER BY'), return: { rows: [{ status: 'PENDING', payment_ref: 'PAY-3', amount: 50, subscriber_id: 's5' }] } },
    { when: (c) => has(c, 'UPDATE payment_sms_events SET status'), return: { rows: [eventRow] } },
  ]);
  try {
    const result = await billing.ingestMfsSmsEvent({ gateway: 'bkash', trx_id: 'TRX-SMS', amount: 80 });
    check('sms: amount above pending checkout rejected', result.recorded == null && /does not match/i.test(String(result.reason || '')));
    check('sms: over-amount event records no payment', !tooMuch.calls.some((c) => has(c, 'INSERT INTO payments')));
  } finally {
    tooMuch.restore();
  }

  const withinAmount = makeDb([
    { when: (c) => has(c, 'INSERT INTO payment_sms_events'), return: (c) => ({ rows: [{ ...eventRow, amount: c.params[4] }] }) },
    { when: (c) => has(c, 'SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 ORDER BY'), return: { rows: [{ status: 'PENDING', payment_ref: 'PAY-4', amount: 50, subscriber_id: 's6' }] } },
    { when: (c) => has(c, 'INSERT INTO payments'), return: { rows: [{ id: 'p4', payment_ref: 'PAY-4', status: 'COMPLETED' }] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 0 }] } },
    { when: (c) => has(c, 'UPDATE subscribers SET current_due'), return: { rows: [] } },
    { when: (c) => has(c, 'UPDATE payment_sms_events SET status'), return: { rows: [eventRow] } },
  ]);
  try {
    const result = await billing.ingestMfsSmsEvent({ gateway: 'bkash', trx_id: 'TRX-SMS-OK', amount: 50 });
    const insert = withinAmount.calls.find((c) => has(c, 'INSERT INTO payments'));
    check('sms: matched event records a payment', result.recorded?.ok === true);
    check('sms: payment capped at pending checkout amount', Number(insert?.params[5]) === 50);
  } finally {
    withinAmount.restore();
  }
}

function amountBindingTests() {
  const invoice = { amount: 500, purpose: 'INVOICE_PAYMENT', gateway_response: {} };
  const purchase = { amount: 500, purpose: 'PACKAGE_PURCHASE', gateway_response: {} };
  check('amount: exact invoice payment accepted', billing.webhookAmountMatchesPayment(invoice, 500) === true);
  check('amount: partial invoice payment is allowed', billing.webhookAmountMatchesPayment(invoice, 250) === true);
  check('amount: provider overpayment is rejected', billing.webhookAmountMatchesPayment(invoice, 500.02) === false);
  check('amount: short package purchase is rejected', billing.webhookAmountMatchesPayment(purchase, 499) === false);
  check('amount: exact package purchase accepted', billing.webhookAmountMatchesPayment(purchase, 500) === true);
  check('amount: missing payment row is rejected', billing.webhookAmountMatchesPayment(null, 500) === false);
  check('amount: zero or invalid provider amount is rejected', billing.webhookAmountMatchesPayment(invoice, 0) === false && billing.webhookAmountMatchesPayment(invoice, NaN) === false);
  check('amount: server-owned purpose in gateway_response is honoured', billing.webhookAmountMatchesPayment(
    { amount: 500, gateway_response: { purpose: 'PACKAGE_PURCHASE' } }, 499,
  ) === false);
}

async function phase2GuardTests() {
  settings.invalidateCache();
  // Central invoicing eligibility: TERMINATED / CREATION / auto-discovered
  // subscribers are never monthly-invoiced, on any path.
  for (const [name, sub] of [
    ['terminated', { id: 'g1', status: 'TERMINATED', monthly_bill: 100 }],
    ['created-expired', { id: 'g2', status: 'EXPIRED', suspension_source: 'CREATION', monthly_bill: 100 }],
    ['auto-discovered', { id: 'g3', status: 'ACTIVE', auto_discovered: true, monthly_bill: 100 }],
  ]) {
    const fake = makeDb([...settingsHandlers]);
    try {
      const r = await billing.generateInvoiceForSubscriber(sub, { cycleDate: new Date('2026-11-01T00:00:00Z') });
      check(`invoice guard: ${name} subscriber skipped`, r.skipped === true && !fake.calls.some((c) => has(c, 'INSERT INTO invoices (')));
    } finally { fake.restore(); }
  }
  // PREPAID billing mode is renewal-driven, never monthly-invoiced.
  {
    const fake = makeDb([
      ...settingsHandlers,
      { when: (c) => has(c, 'FROM subscriber_billing_settings sbs'), return: { rows: [{ billing_mode: 'PREPAID' }] } },
    ]);
    try {
      const r = await billing.generateInvoiceForSubscriber({ id: 'g4', status: 'ACTIVE', monthly_bill: 100 }, { cycleDate: new Date('2026-11-01T00:00:00Z') });
      check('invoice guard: PREPAID subscriber skipped', r.skipped === true && /prepaid/i.test(String(r.reason || '')));
    } finally { fake.restore(); }
  }
  // price_override is the billed amount, not monthly_bill.
  {
    let count = 90;
    const fake = makeDb([
      ...settingsHandlers,
      { when: (c) => has(c, 'FROM invoices WHERE subscriber_id'), return: { rows: [] } },
      { when: (c) => has(c, 'SELECT COUNT(*)::int as c FROM invoices WHERE invoice_number LIKE'), return: () => ({ rows: [{ c: count++ }] }) },
      { when: (c) => has(c, 'INSERT INTO invoices ('), return: { rows: [{ id: 'inv-po', invoice_number: 'INV-PO' }] } },
    ]);
    try {
      const r = await billing.generateInvoiceForSubscriber({ id: 'g5', status: 'ACTIVE', monthly_bill: 100, price_override: 80 }, { cycleDate: new Date('2026-11-01T00:00:00Z') });
      const insert = fake.calls.find((c) => has(c, 'INSERT INTO invoices ('));
      check('invoice: price_override billed instead of monthly_bill', r.ok === true && Number(insert?.params[10]) === 80 && Number(insert?.params[13]) === 80);
    } finally { fake.restore(); }
  }
  // Forced reissue must refuse an invoice that consumed advance credit.
  {
    const fake = makeDb([
      ...settingsHandlers,
      { when: (c) => has(c, 'FROM invoices WHERE subscriber_id'), return: { rows: [{ id: 'inv-credit', invoice_number: 'INV-1', paid_amount: 0, due_amount: 70, discount: 30, metadata: { advance_credit_applied: 30 } }] } },
      { when: (c) => has(c, 'FROM payments WHERE invoice_id=$1'), return: { rows: [{ paid_sum: 0 }] } },
    ]);
    try {
      const r = await billing.generateInvoiceForSubscriber({ id: 'g6', status: 'ACTIVE', monthly_bill: 100 }, { cycleDate: new Date('2026-11-01T00:00:00Z'), force: true });
      check('invoice: forced reissue refused when advance credit applied', r.skipped === true && /cannot reissue/i.test(String(r.reason || '')) && !fake.calls.some((c) => has(c, 'DELETE FROM invoices')));
    } finally { fake.restore(); }
  }
}

async function phase2SmsPackageTest() {
  const fake = makeDb([
    { when: (c) => has(c, 'INSERT INTO payment_sms_events'), return: (c) => ({ rows: [{ id: 'sms-pkg', amount: c.params[4] }] }) },
    { when: (c) => has(c, 'SELECT * FROM payments WHERE gateway=$1 AND trx_id=$2 ORDER BY'), return: { rows: [{ status: 'PENDING', payment_ref: 'PAY-PKG', amount: 500, subscriber_id: 's7', purpose: 'PACKAGE_PURCHASE' }] } },
    { when: (c) => has(c, 'UPDATE payment_sms_events SET status'), return: { rows: [{ id: 'sms-pkg' }] } },
  ]);
  try {
    const result = await billing.ingestMfsSmsEvent({ gateway: 'bkash', trx_id: 'TRX-SMS-PKG', amount: 400 });
    check('sms: partial amount cannot complete a PACKAGE_PURCHASE', result.recorded == null && /does not match/i.test(String(result.reason || '')));
    check('sms: partial package SMS records no payment', !fake.calls.some((c) => has(c, 'INSERT INTO payments')));
  } finally { fake.restore(); }
}

async function phase2SchedulerLockTest() {
  const fake = makeDb([
    { when: (c) => has(c, 'INSERT INTO billing_scheduler_locks'), return: { rows: [{ name: 'due-test' }] } },
    { when: (c) => has(c, 'UPDATE billing_scheduler_locks SET locked_until'), return: { rows: [{ name: 'due-test' }] } },
    { when: (c) => has(c, 'DELETE FROM billing_scheduler_locks'), return: { rows: [] } },
  ]);
  try {
    const holder = await billing.acquireSchedulerLock('due-test', 60_000);
    check('lock: acquire returns a unique holder token', typeof holder === 'string' && holder.includes('pid:'));
    const renewed = await billing.renewSchedulerLock('due-test', holder, 60_000);
    const renewCall = fake.calls.find((c) => has(c, 'UPDATE billing_scheduler_locks SET locked_until'));
    check('lock: renew is holder-checked', renewed === true && has(renewCall, 'holder=$3') && renewCall.params[2] === holder);
    await billing.releaseSchedulerLock('due-test', holder);
    const delCall = fake.calls.find((c) => has(c, 'DELETE FROM billing_scheduler_locks'));
    check('lock: release is holder-checked', !!delCall && delCall.params[1] === holder);
  } finally { fake.restore(); }
}

function timezoneFormatTest() {
  const formatted = settings.formatInTimezone(new Date('2026-11-29T10:43:09.465Z'), 'Asia/Dhaka');
  check('timezone: user-facing timestamp uses Asia/Dhaka', formatted === '2026-11-29 16:43:09 GMT+6');
}

(async () => {
  await amountBindingTests();
  timezoneFormatTest();
  await invoiceCreditTest();
  await invoiceRetryTest();
  await invoiceTaxTest();
  await duplicatePaymentTest();
  await gatewayResponseMergeTest();
  await overpaymentTest();
  await manualSuspensionTest();
  await abandonedCheckoutTest();
  await smsBindingTests();
  await phase2GuardTests();
  await phase2SmsPackageTest();
  await phase2SchedulerLockTest();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
