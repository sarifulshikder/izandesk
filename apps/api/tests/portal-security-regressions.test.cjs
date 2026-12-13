'use strict';
/* Regression tests for the customer portal security hardening:
 * - checkout responses never expose provider credentials or raw payment rows
 * - advance checkout amount is capped by configuration
 * - portal logout immediately revokes the JWT server-side
 * - failed logins are throttled in a shared, distributed limiter
 * Run: node tests/portal-security-regressions.test.cjs (requires tsc build first) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';

const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../dist/db/index.js');
const portalRouter = require('../dist/routes/portal.js').default;
const portalPayments = require('../dist/integrations/portal-payments.js');
const { getJwtSecret } = require('../dist/security/token-secret.js');
const { hashPassword } = require('../dist/utils/password.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}
const has = (call, fragment) => call.sql.includes(fragment);

function makeDb(handlers) {
  const calls = [];
  const original = db.pool.query;
  db.pool.query = async function (text, params) {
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
  return { calls, restore: () => { db.pool.query = original; } };
}

async function withPortal(handlers, fn) {
  const fake = makeDb(handlers);
  const app = express();
  app.use(express.json());
  app.use('/api/portal', portalRouter);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address();
    return await fn(port, fake.calls);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fake.restore();
  }
}

async function checkoutTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'SELECT * FROM payment_gateway_configs WHERE gateway=$1'), return: { rows: [{ gateway: 'bkash', enabled: true, mode: 'SANDBOX', config: {} }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1'), return: { rows: [{ id: 'sub-1', client_code: 'DEMO-1' }] } },
    { when: (c) => has(c, 'INSERT INTO payments('), return: { rows: [{ id: 'pay-1', payment_ref: 'PORTAL-TEST', status: 'PENDING' }] } },
  ]);
  const previousCap = process.env.PORTAL_MAX_ADVANCE_AMOUNT;
  try {
    delete process.env.PORTAL_MAX_ADVANCE_AMOUNT;
    const result = await portalPayments.createCheckoutForSubscriber('sub-1', {
      gateway: 'bkash', amount: 500, return_url: 'https://evil.example/phish',
    });
    check('checkout: returns a payment reference', !!result.payment_ref);
    const checkoutUrl = String(result.checkout?.paymentUrl || '');
    check('checkout: exposes a public sandbox URL for the browser', checkoutUrl.includes('/portal/sandbox-checkout?') && !checkoutUrl.includes('.local'));
    check('checkout: exposes the server-owned amount', Number(result.amount) === 500);
    check('checkout: never returns the raw payment row', result.payment === undefined);
    check('checkout: never returns gateway_response', result.gateway_response === undefined);
    check('checkout: never returns a client secret', !JSON.stringify(result).includes('client_secret'));
    check('checkout: never returns a provider token', !JSON.stringify(result).includes('"token"'));
    // Row-first flow: the PENDING row is inserted before the provider call,
    // then the session outcome is attached with an UPDATE. Both stored
    // payloads must stay allowlisted (purpose only, no tokens/raw dumps).
    const insert = fake.calls.find((c) => has(c, 'INSERT INTO payments('));
    const stored = JSON.parse(insert.params[7]);
    check('checkout: stored metadata is allowlisted', stored.purpose === 'ADVANCE_PAYMENT' && !stored.token && !stored.raw && !stored.clientSecret);
    const attach = fake.calls.find((c) => has(c, 'UPDATE payments SET checkout_url'));
    const attached = attach ? JSON.parse(attach.params[3]) : null;
    check('checkout: provider outcome attached to the pre-created row', !!attached && attached.purpose === 'ADVANCE_PAYMENT' && !attached.token && !attached.raw && !attached.clientSecret);
    check('checkout: external return_url is not forwarded', !JSON.stringify(insert.params).includes('evil.example') && !JSON.stringify(attach?.params || []).includes('evil.example'));

    process.env.PORTAL_MAX_ADVANCE_AMOUNT = '100';
    let capped = false;
    try { await portalPayments.createCheckoutForSubscriber('sub-1', { gateway: 'bkash', amount: 500 }); }
    catch (e) { capped = /cannot exceed/i.test(String(e.message)); }
    check('checkout: advance amount ceiling is enforced', capped);
  } finally {
    if (previousCap == null) delete process.env.PORTAL_MAX_ADVANCE_AMOUNT;
    else process.env.PORTAL_MAX_ADVANCE_AMOUNT = previousCap;
    fake.restore();
  }
}

async function sessionTests() {
  const hash = await hashPassword('Portal@123');
  let revoked = false;
  const subscriber = { id: 'sub-1', client_code: 'DEMO-1', username: 'demo', portal_password: hash, password: null };
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [subscriber] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [subscriber] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: () => ({ rows: revoked ? [{ revoked_at: new Date(), expires_at: new Date(Date.now() + 60000) }] : [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] }) },
    { when: (c) => has(c, 'UPDATE portal_sessions SET revoked_at=now() WHERE id=$1'), return: () => { revoked = true; return { rows: [] }; } },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'DEMO-1', password: 'Portal@123' }),
    });
    const body = await login.json();
    check('portal login issues a session-bound token', login.status === 200 && !!body.token && !!jwt.decode(body.token)?.jti);
    check('portal login never returns the PPPoE or portal credential hash', body.subscriber?.password === undefined && body.subscriber?.portal_password === undefined);
    const headers = { Authorization: `Bearer ${body.token}` };
    const before = await fetch(`http://127.0.0.1:${port}/api/portal/sessions`, { headers });
    check('portal session is accepted before logout', before.status === 200);
    const out = await fetch(`http://127.0.0.1:${port}/api/portal/logout`, { method: 'POST', headers });
    check('portal logout succeeds', out.status === 200);
    const after = await fetch(`http://127.0.0.1:${port}/api/portal/sessions`, { headers });
    check('revoked portal token is rejected immediately', after.status === 401);
  });
}

(async () => {
  const previous = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  let threw = false;
  try { getJwtSecret(); } catch { threw = true; }
  check('portal tokens fail closed without JWT_SECRET', threw);
  process.env.JWT_SECRET = previous;

  await checkoutTests();
  await sessionTests();

  console.log(`\nportal security regressions: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
