'use strict';
/* Regression tests for portal audit fixes:
 *  1. listEnabledGateways() returns [] when all gateway rows are disabled (not 3 sandbox defaults)
 *  2. TERMINATED subscriber is blocked from online purchase checkout (403)
 *  3. describePortalState expiry-day: days_remaining === 0 and normalized_state === 'EXPIRED'
 *  4. buildMonthlyQuota source:'none' stays 'none' (not 'radacct')
 *  5. GET /api/portal/announcements returns DB rows, not fake hardcoded array
 *  6. GET /api/portal/notifications includes email & reminder related_types + announcements
 *  7. POST /api/portal/payment-methods validates gateway name against enabled gateways
 *  8. GET /api/portal/sessions filters active-only (revoked_at IS NULL AND expires_at > now())
 *     and POST /api/portal/sessions/revoke-others revokes other sessions
 *  9. PUT /api/portal/profile clears optional fields (empty string -> null)
 *
 * Run: node tests/portal-gaps-regressions.test.cjs (requires tsc build first)
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';

const express = require('express');
const db = require('../dist/db/index.js');
const portalRouter = require('../dist/routes/portal.js').default;
const portalPayments = require('../dist/integrations/portal-payments.js');
const usageIntegration = require('../dist/integrations/usage.js');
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
  app.use((err, _req, res, _next) => {
    res.status(err?.status || 500).json({ message: err?.message || 'Internal error' });
  });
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

/* ── 1. listEnabledGateways: empty when all rows disabled ─────────────────── */
async function testGatewaysEmpty() {
  const fake = makeDb([
    {
      when: (c) => has(c, 'FROM payment_gateway_configs'),
      return: {
        rows: [
          { gateway: 'bkash', enabled: false, mode: 'SANDBOX', config: {} },
          { gateway: 'nagad', enabled: false, mode: 'SANDBOX', config: {} },
        ],
      },
    },
  ]);
  try {
    const gateways = await portalPayments.listEnabledGateways();
    check('listEnabledGateways: returns [] when all rows disabled', Array.isArray(gateways) && gateways.length === 0);
  } finally { fake.restore(); }
}

/* ── 2. TERMINATED subscriber blocked at checkout ─────────────────────────── */
async function testTerminatedBlock() {
  const hash = await hashPassword('Portal@1');
  const sub = { id: 'sub-t', client_code: 'T-1', username: 'tuser', portal_password: hash, password: null, status: 'TERMINATED' };
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT * FROM payment_gateway_configs WHERE gateway=$1'), return: { rows: [{ gateway: 'bkash', enabled: true, mode: 'SANDBOX', config: {} }] } },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'T-1', password: 'Portal@1' }),
    });
    const { token } = await login.json();
    const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/payments/checkout`, {
      method: 'POST', headers,
      body: JSON.stringify({ gateway: 'bkash', amount: 100, purpose: 'ADVANCE_PAYMENT' }),
    });
    const body = await r.json();
    check('checkout: TERMINATED subscriber gets 403', r.status === 403 && /terminated/i.test(String(body.message || '')));
  });
}

/* ── 3. describePortalState: expiry-day days_remaining === 0 ──────────────── */
async function testExpiryDayZero() {
  const fake = makeDb([]);
  try {
    const todayDhaka = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    // Even if expiry_date has a later timestamp on the same business day,
    // inclusive validity means validityExpired=true, days_remaining=0, EXPIRED.
    const state = await portalPayments.describePortalState({
      status: 'ACTIVE',
      expiry_date: `${todayDhaka}T23:59:59.000Z`,
    });
    check('describePortalState: days_remaining=0 on expiry day', state.days_remaining === 0);
    check('describePortalState: normalized_state is EXPIRED on expiry day', state.normalized_state === 'EXPIRED');
  } finally { fake.restore(); }
}

/* ── 4. buildMonthlyQuota source:'none' stays 'none' ──────────────────────── */
function testQuotaSourceNone() {
  const quota = usageIntegration.buildMonthlyQuota(
    { data_cap_gb: 100, fup_speed_mbps: 2 },
    { used_bytes: 0, download_bytes: 0, upload_bytes: 0, source: 'none', period_start: null, period_end: null },
  );
  check('buildMonthlyQuota: returns quota object', !!quota);
  check('buildMonthlyQuota: source stays "none" when usage source is none', quota?.source === 'none');
}

/* ── 5. GET /announcements returns DB rows not hardcoded ──────────────────── */
async function testAnnouncementsFromDb() {
  const dbRows = [
    { id: 'ann-1', title: 'DB announcement', body: 'From database', severity: 'INFO', created_at: new Date() },
  ];
  const handlers = [
    { when: (c) => has(c, 'FROM portal_announcements'), return: { rows: dbRows } },
  ];
  await withPortal(handlers, async (port) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/announcements`);
    const body = await r.json();
    check('announcements: HTTP 200', r.status === 200);
    check('announcements: returns DB row title', (body.data || []).some((a) => a.title === 'DB announcement'));
    check('announcements: does not return legacy fake announcement', !(body.data || []).some((a) => String(a.id) === 'maintenance-info'));
  });
}

/* ── 6. GET /notifications includes email & reminder related_types ────────── */
async function testNotificationsTypes() {
  const hash = await hashPassword('P@ss2');
  const sub = { id: 'sub-n', client_code: 'N-1', username: 'nuser', portal_password: hash, password: null, status: 'ACTIVE', phone: '01700000000', email: 'n@test.com', reseller_id: null };
  let msgLogSql = '';
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] } },
    { when: (c) => has(c, 'SELECT id, client_code, full_name, username'), return: { rows: [sub] } },
    { when: (c) => has(c, 'FROM portal_announcements'), return: { rows: [] } },
    {
      when: (c) => has(c, 'FROM message_logs'),
      return: (c) => {
        msgLogSql = c.sql;
        return {
          rows: [
            { id: 'ml-1', channel_type: 'EMAIL', status: 'SENT', created_at: new Date(), body: 'Invoice due', related_type: 'INVOICE_DUE_REMINDER', recipient: 'n@test.com' },
            { id: 'ml-2', channel_type: 'SMS', status: 'SENT', created_at: new Date(), body: 'Expiring soon', related_type: 'VALIDITY_EXPIRY_REMINDER', recipient: '01700000000' },
          ],
        };
      },
    },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'N-1', password: 'P@ss2' }),
    });
    const { token } = await login.json();
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/notifications`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await r.json();
    check('notifications: HTTP 200', r.status === 200);
    check('notifications: SQL queries email + reminder types', msgLogSql.includes('VALIDITY_EXPIRY_REMINDER') && msgLogSql.includes('INVOICE_DUE_REMINDER') && msgLogSql.includes('lower(recipient)'));
    const channels = (body.messages || []).map((m) => m.channel_type);
    const types = (body.messages || []).map((m) => m.related_type);
    check('notifications: returns EMAIL log', channels.includes('EMAIL'));
    check('notifications: returns reminder logs', types.includes('INVOICE_DUE_REMINDER') && types.includes('VALIDITY_EXPIRY_REMINDER'));
  });
}

/* ── 7. POST /payment-methods validates gateway name ──────────────────────── */
async function testPaymentMethodValidation() {
  const hash = await hashPassword('P@ss3');
  const sub = { id: 'sub-pm', client_code: 'PM-1', username: 'pmuser', portal_password: hash, password: null, status: 'ACTIVE' };
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] } },
    { when: (c) => has(c, 'FROM payment_gateway_configs'), return: { rows: [{ gateway: 'bkash', enabled: true, mode: 'SANDBOX', config: {} }] } },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'PM-1', password: 'P@ss3' }),
    });
    const { token } = await login.json();
    const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/payment-methods`, {
      method: 'POST', headers,
      body: JSON.stringify({ gateway: 'NOT_A_REAL_GATEWAY_12345', label: 'My wallet', masked_identifier: '01XXXXXXXXX' }),
    });
    check('payment-methods: unavailable/invalid gateway rejected with 400', r.status === 400);
  });
}

/* ── 8. Active-only sessions SQL & revoke-others ──────────────────────────── */
async function testActiveOnlySessions() {
  const hash = await hashPassword('P@ss4');
  const sub = { id: 'sub-s', client_code: 'S-1', username: 'suser', portal_password: hash, password: null, status: 'ACTIVE' };
  let listSql = '';
  let revokeOthersCalled = false;
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] } },
    {
      when: (c) => has(c, 'FROM portal_sessions WHERE subscriber_id=$1'),
      return: (c) => {
        listSql = c.sql;
        return { rows: [{ id: 'sess-active', last_seen_at: new Date(), created_at: new Date(), expires_at: new Date(Date.now() + 60000), user_agent: 'Test/1.0', ip_address: '127.0.0.1' }] };
      },
    },
    {
      when: (c) => has(c, 'UPDATE portal_sessions SET revoked_at=now() WHERE subscriber_id=$1 AND id<>$2'),
      return: () => { revokeOthersCalled = true; return { rowCount: 2, rows: [] }; },
    },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'S-1', password: 'P@ss4' }),
    });
    const { token } = await login.json();
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/sessions`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await r.json();
    check('sessions: HTTP 200', r.status === 200 && Array.isArray(body.data));
    check('sessions: SQL filters revoked_at IS NULL AND expires_at > now()', listSql.includes('revoked_at IS NULL') && listSql.includes('expires_at > now()'));
    const rev = await fetch(`http://127.0.0.1:${port}/api/portal/sessions/revoke-others`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    const revBody = await rev.json();
    check('sessions: revoke-others succeeds with count', rev.status === 200 && revokeOthersCalled && revBody.revoked === 2);
  });
}

/* ── 9. PUT /profile clears optional fields with empty string -> null ─────── */
async function testProfileClear() {
  const hash = await hashPassword('P@ss5');
  const sub = { id: 'sub-p', client_code: 'P-1', username: 'puser', portal_password: hash, password: null, status: 'ACTIVE', email: 'old@test.com', address: 'Old address' };
  const updateCalls = [];
  const handlers = [
    { when: (c) => has(c, 'INSERT INTO portal_sessions'), return: { rows: [{}] } },
    { when: (c) => has(c, 'FROM subscribers s WHERE (lower(s.client_code)'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60000) }] } },
    {
      when: (c) => has(c, 'UPDATE subscribers SET'),
      return: (c) => {
        updateCalls.push(c);
        return { rows: [{ ...sub, email: null, address: null }] };
      },
    },
  ];
  await withPortal(handlers, async (port) => {
    const login = await fetch(`http://127.0.0.1:${port}/api/portal/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_code: 'P-1', password: 'P@ss5' }),
    });
    const { token } = await login.json();
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: '', address: '' }),
    });
    check('profile: PUT returns 200', r.status === 200);
    const p = updateCalls[0]?.params || [];
    check('profile: empty email/address cleared to null while phone untouched', p[0] === false && p[1] === null && p[2] === true && p[3] === null && p[4] === true && p[5] === null);
  });
}

(async () => {
  await testGatewaysEmpty();
  await testTerminatedBlock();
  await testExpiryDayZero();
  testQuotaSourceNone();
  await testAnnouncementsFromDb();
  await testNotificationsTypes();
  await testPaymentMethodValidation();
  await testActiveOnlySessions();
  await testProfileClear();

  console.log(`\nportal gaps regressions: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
