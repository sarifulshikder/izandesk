'use strict';
/* Regression tests for quota/usage accounting and FUP parity.
 * Run: node tests/usage-regressions.test.cjs (requires pnpm --filter api build first) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../dist/db/index.js');
const usage = require('../dist/integrations/usage.js');
const billing = require('../dist/integrations/billing.js');
const telemetry = require('../dist/integrations/telemetry-history.js');
const liveSessions = require('../dist/integrations/live-sessions.js');
const networkCollector = require('../dist/integrations/network-collector.js');
const portalRouter = require('../dist/routes/portal.js').default;

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}
const has = (call, fragment) => call.sql.includes(fragment);
const DHAKA_MONTH = "date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka'";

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

function portalToken() {
  return jwt.sign({
    type: 'PORTAL_SUBSCRIBER',
    sub: 'sub-1',
    client_code: 'DEMO-1',
    // portalAuth binds tokens to a hash of the portal credential.
    ver: crypto.createHash('sha256').update('pw').digest('hex').slice(0, 16),
    jti: 'jti-usage-test',
  }, process.env.JWT_SECRET, { expiresIn: 3600 });
}

function authHandlers(sub) {
  return [
    { when: (c) => has(c, 'SELECT password, portal_password FROM subscribers WHERE id=$1'), return: { rows: [{ portal_password: 'pw', password: null }] } },
    { when: (c) => has(c, 'SELECT revoked_at, expires_at FROM portal_sessions'), return: { rows: [{ revoked_at: null, expires_at: new Date(Date.now() + 60_000) }] } },
    { when: (c) => has(c, 'SELECT id, client_code, full_name, username'), return: { rows: [sub] } },
  ];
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

function capTests() {
  check('cap: decimal GB uses 1e9 bytes, not GiB', usage.monthlyCapBytes('12.5') === 12_500_000_000 && usage.monthlyCapBytes(1) === 1_000_000_000);
  const quota = usage.buildMonthlyQuota(
    { data_cap_gb: '1.5', fup_speed_mbps: 5 },
    { used_bytes: 1_200_000_000, source: 'radacct' },
    { exempt: true, throttled: false },
  );
  check('quota: decimal cap fields are consistent',
    quota && quota.cap_gb === 1.5 && quota.remaining_bytes === 300_000_000
      && quota.over_cap === false && Math.abs(quota.percent - 80) < 0.001
      && quota.exempt === true && quota.throttled === false && quota.source === 'radacct');
  const failed = usage.buildMonthlyQuota({ data_cap_gb: 10 }, { used_bytes: 0, source: 'none', error: 'radacct unavailable' });
  check('quota: computation error is surfaced inside the quota payload', failed.error === 'radacct unavailable');
  check('quota: no cap means no quota object', usage.buildMonthlyQuota({ data_cap_gb: null }, { used_bytes: 0, source: 'radacct' }) === null);
}

function overlapTests() {
  const start = new Date('2026-10-20T00:00:00Z');
  const stop = new Date('2026-11-05T00:00:00Z');
  const monthStart = new Date('2026-11-01T00:00:00Z');
  const nowMs = Date.parse('2026-11-10T00:00:00Z');
  const fraction = usage.allocateOverlapFraction(start, stop, 16 * 86400, monthStart, nowMs);
  check('overlap: only the in-month portion of a cross-month session counts', Math.abs(fraction - 0.25) < 1e-9);
  const whole = usage.allocateOverlapFraction('2026-11-02T00:00:00Z', '2026-11-04T00:00:00Z', 0, monthStart, nowMs);
  check('overlap: missing duration keeps the whole counter', whole === 1);
  check('overlap: finished sessions outside the month contribute nothing',
    usage.allocateOverlapFraction('2026-10-01T00:00:00Z', '2026-10-31T00:00:00Z', 30 * 86400, monthStart, nowMs) === 0);
}

async function monthlyUsageTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'rad_alloc'), return: { rows: [{ rows: 2, download_bytes: '700000000', upload_bytes: '300000000', period_start: new Date('2026-11-01T00:00:00Z'), period_end: new Date() }] } },
    { when: (c) => has(c, 'FROM subscriber_session_history'), return: { rows: [{ download_bytes: '999', upload_bytes: '1' }] } },
  ]);
  try {
    const result = await usage.getSubscriberMonthlyUsage('sub-1', 'demo');
    const call = fake.calls.find((c) => has(c, 'rad_alloc'));
    check('usage: radacct month SQL uses Asia/Dhaka month boundaries', !!call && call.sql.includes(DHAKA_MONTH));
    check('usage: radacct octets use overlap allocation', !!call
      && call.sql.includes('acctoutputoctets') && call.sql.includes('acctinputoctets')
      && call.sql.includes('overlap_fraction') && call.sql.includes('NULLIF'));
    check('usage: output octets are download, input octets are upload',
      result.source === 'radacct' && result.download_bytes === 700_000_000
        && result.upload_bytes === 300_000_000 && result.used_bytes === 1_000_000_000);
    check('usage: history fallback was not queried when radacct has rows', !fake.calls.some((c) => has(c, 'FROM subscriber_session_history')));
    check('usage: open RADIUS rows end at the last accounting update, not at now()', !!call
      && call.sql.includes('COALESCE(a.acctstoptime, a.acctupdatetime, a.acctstarttime, now())'));
    check('usage: fresh RADIUS session helper uses a 10-minute cutoff', usage.freshRadiusSessionSql('a').includes("now() - interval '10 minutes'"));
  } finally { fake.restore(); }

  const fallback = makeDb([
    { when: (c) => has(c, 'rad_alloc'), return: { throw: new Error('radacct down') } },
    { when: (c) => has(c, 'FROM subscriber_session_history'), return: { rows: [{ download_bytes: '400', upload_bytes: '100' }] } },
  ]);
  try {
    const result = await usage.getSubscriberMonthlyUsage('sub-1', 'demo');
    check('usage: falls back to session deltas when radacct fails', result.source === 'session_history' && result.used_bytes === 500);
    check('usage: fallback retains the radacct error for the UI', String(result.error || '').includes('radacct down'));
    const historyCall = fallback.calls.find((c) => has(c, 'FROM subscriber_session_history'));
    check('usage: fallback is scoped to the same Dhaka month', !!historyCall && historyCall.sql.includes(DHAKA_MONTH));
  } finally { fallback.restore(); }
}

async function dailyUsageTests() {
  const sub = { id: 'sub-1', client_code: 'DEMO-1', username: 'demo', status: 'ACTIVE' };
  const dailyRows = [
    { day: '2026-11-01T00:00:00Z', sessions: 1, session_seconds: 100, rx_bytes: '1000', tx_bytes: '200' },
    { day: '2026-11-02T00:00:00Z', sessions: 2, session_seconds: 200, rx_bytes: '3000', tx_bytes: '400' },
  ];
  const handlers = [
    ...authHandlers(sub),
    { when: (c) => has(c, 'daily_alloc') && has(c, 'LEFT JOIN daily_alloc'), return: { rows: dailyRows } },
    { when: (c) => has(c, 'FROM radacct') && has(c, 'ORDER BY acctstarttime DESC'), return: { rows: [{ radacctid: 7, username: 'demo', rx_bytes: '1000', tx_bytes: '200' }] } },
  ];
  await withPortal(handlers, async (port, calls) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/portal/usage`, { headers: { Authorization: `Bearer ${portalToken()}` } });
    const body = await res.json();
    check('usage route: returns ok with session and daily arrays', res.status === 200 && body.ok === true && Array.isArray(body.sessions) && Array.isArray(body.daily));
    check('usage route: daily rows are oldest first and capped at 30', body.daily.length === 2 && body.daily[0].day < body.daily[1].day);
    const dailyCall = calls.find((c) => has(c, 'daily_alloc') && has(c, 'LEFT JOIN daily_alloc'));
    check('usage route: daily SQL orders ascending with LIMIT 30', !!dailyCall && dailyCall.sql.includes('ORDER BY 1 ASC LIMIT 30'));
    check('usage route: daily sessions are allocated across Dhaka days', !!dailyCall
      && dailyCall.sql.includes("LEAST(a.session_end, (b.day + interval '1 day') AT TIME ZONE 'Asia/Dhaka')")
      && dailyCall.sql.includes('a.fraction'));
    check('usage route: rx_bytes is download, tx_bytes is upload', !!dailyCall
      && dailyCall.sql.includes('SUM(COALESCE(a.acctoutputoctets,0)::double precision * a.fraction)')
      && dailyCall.sql.includes('SUM(COALESCE(a.acctinputoctets,0)::double precision * a.fraction)'));
    const sessionCall = calls.find((c) => has(c, 'ORDER BY acctstarttime DESC'));
    check('usage route: session rows use the same direction mapping', !!sessionCall
      && sessionCall.sql.includes('COALESCE(acctoutputoctets,0) as rx_bytes')
      && sessionCall.sql.includes('COALESCE(acctinputoctets,0) as tx_bytes'));
  });

  // Staging NAS devices often authenticate without sending accounting rows.
  const fallbackHandlers = [
    ...authHandlers(sub),
    { when: (c) => has(c, 'FROM radacct'), return: { rows: [] } },
    { when: (c) => has(c, 'FROM subscriber_session_history') && has(c, 'GROUP BY 1, 2'), return: { rows: [{ username: 'demo', acctstarttime: '2026-11-02T00:00:00Z', rx_bytes: '400', tx_bytes: '100' }] } },
    { when: (c) => has(c, 'FROM subscriber_session_history') && has(c, 'GROUP BY 1 ORDER BY 1 ASC'), return: { rows: [
      { day: '2026-11-01T00:00:00Z', sessions: 1, session_seconds: 0, rx_bytes: '100', tx_bytes: '50' },
      { day: '2026-11-02T00:00:00Z', sessions: 1, session_seconds: 0, rx_bytes: '300', tx_bytes: '50' },
    ] } },
  ];
  await withPortal(fallbackHandlers, async (port, calls) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/portal/usage`, { headers: { Authorization: `Bearer ${portalToken()}` } });
    const body = await res.json();
    check('usage route: empty radacct falls back to session_history deltas', res.status === 200
      && body.source === 'session_history' && body.daily.length === 2 && !body.error);
    check('usage route: fallback daily rows are also oldest first', body.daily[0].day < body.daily[1].day);
    check('usage route: fallback keeps the download/upload direction mapping', !!calls.find((c) => has(c, 'FROM subscriber_session_history')
      && c.sql.includes('SUM(COALESCE(rx_bytes,0))') && c.sql.includes('SUM(COALESCE(tx_bytes,0))')));
  });
}

async function staleSessionTests() {
  const sub = { id: 'sub-1', client_code: 'DEMO-1', username: 'demo', status: 'ACTIVE' };
  const stale = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const handlers = [
    ...authHandlers(sub),
    { when: (c) => has(c, 'SELECT status, rx_bps, tx_bps') && has(c, 'subscriber_sessions'), return: { rows: [{ status: 'ONLINE', updated_at: stale, username: 'demo', rx_bps: 999, tx_bps: 999, uptime_sec: 10 }] } },
    { when: (c) => has(c, 'FROM radacct') && has(c, 'acctstoptime IS NULL'), return: { rows: [{ username: 'demo', last_seen: stale, ip_address: '10.0.0.1', uptime_seconds: 10, rx_bytes: 5, tx_bytes: 6 }] } },
  ];
  await withPortal(handlers, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/portal/live`, { headers: { Authorization: `Bearer ${portalToken()}` } });
    const body = await res.json();
    check('live route: stale RADIUS cannot keep a stale session ONLINE', res.status === 200 && body.session?.status === 'UNKNOWN');
    check('live route: measured-rate flag is explicit and false without a fresh poll', body.rate_available === false);
    check('live route: response contract keys are present', body.ok === true && Number(body.t) > 0);
  });
}

async function liveSummaryTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'ORDER BY ss.updated_at DESC LIMIT 200'), return: { rows: [{ username: 'demo', status: 'ONLINE', rx_bps: 1, tx_bps: 2, uptime_sec: 60 }] } },
    { when: (c) => has(c, "COUNT(*) FILTER (WHERE status='ONLINE'") && has(c, 'FROM subscriber_sessions'), return: { rows: [{ online: 12, total: 80, aggRxBps: '1200', aggTxBps: '2400' }] } },
  ]);
  try {
    const snapshot = await liveSessions.queryLiveSessionsPayload();
    check('live summary: displayed rows stay bounded', snapshot.sessions.length === 1);
    check('live summary: totals use the full subscriber_sessions aggregate', snapshot.summary.online === 12
      && snapshot.summary.aggRxBps === 1200 && snapshot.summary.aggTxBps === 2400);
    check('live summary: aggregate query is separate from the display query', fake.calls.filter((c) => has(c, 'FROM subscriber_sessions')).length >= 2);
    const aggCall = fake.calls.find((c) => has(c, "COUNT(*) FILTER (WHERE status='ONLINE'"));
    check('live summary: stale ONLINE rows are excluded from totals', !!aggCall
      && aggCall.sql.includes("updated_at >= now() - interval '10 minutes'"));
  } finally { fake.restore(); }
}

async function telemetryByteTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'FROM subscriber_session_history'), return: { rows: [{ ts: new Date(), rx_bytes: '100', tx_bytes: '50', rx_bps: 10, tx_bps: 5 }] } },
  ]);
  try {
    const rows = await telemetry.getSubscriberTelemetryHistory('sub-1', 24);
    const call = fake.calls.find((c) => has(c, 'FROM subscriber_session_history'));
    check('telemetry: subscriber history query returns rows', rows.length === 1);
    check('telemetry: byte buckets are SUM deltas, not MAX snapshots', !!call
      && call.sql.includes('SUM(COALESCE(rx_bytes,0))') && call.sql.includes('SUM(COALESCE(tx_bytes,0))')
      && !call.sql.includes('MAX(rx_bytes)') && !call.sql.includes('MAX(tx_bytes)'));
  } finally { fake.restore(); }
}

async function telemetryRateAvailabilityTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'INSERT INTO router_telemetry_history'), return: { rows: [] } },
  ]);
  try {
    await telemetry.recordRouterTelemetrySample({
      router_id: '00000000-0000-0000-0000-000000000001',
      rate_available: false, rx_bps: 999, tx_bps: 999,
    });
    const unavailable = fake.calls.find((c) => has(c, 'INSERT INTO router_telemetry_history'));
    check('telemetry: unavailable aggregate rates are stored as NULL, not 0', !!unavailable
      && unavailable.params[5] === null && unavailable.params[6] === null);
    await telemetry.recordRouterTelemetrySample({
      router_id: '00000000-0000-0000-0000-000000000001',
      rate_available: true, rx_bps: 1234, tx_bps: 5678,
    });
    const available = fake.calls.filter((c) => has(c, 'INSERT INTO router_telemetry_history'))[1];
    check('telemetry: measured aggregate rates stay numeric', !!available
      && available.params[5] === 1234 && available.params[6] === 5678);
  } finally { fake.restore(); }
}

async function radiusFreshnessTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'FROM subscribers s WHERE s.username IS NOT NULL'), return: { rows: [] } },
    { when: (c) => has(c, 'rx_bytes, tx_bytes FROM subscriber_sessions'), return: { rows: [] } },
    { when: (c) => has(c, 'FROM network_routers ORDER BY created_at'), return: { rows: [{ id: 'router-1', integration_mode: 'RADIUS', is_enabled: true }] } },
    { when: (c) => has(c, 'FROM radacct a') && has(c, 'acct_seen_at'), return: { rows: [{
      username: 'demo', acct_seen_at: new Date().toISOString(), acctstarttime: new Date().toISOString(),
      acctsessiontime: 60, acctinputoctets: 10, acctoutputoctets: 20,
    }] } },
    { when: (c) => has(c, 'SELECT username, router_id, status FROM subscriber_sessions'), return: { rows: [] } },
  ]);
  try {
    const result = await networkCollector.collectSessionsOnce();
    const acctCall = fake.calls.find((c) => has(c, 'FROM radacct a') && has(c, 'acct_seen_at'));
    check('collector: RADIUS overlay excludes stale open sessions', result.ok === true && !!acctCall
      && acctCall.sql.includes("a.acctstoptime IS NULL AND")
      && acctCall.sql.includes("now() - interval '10 minutes'"));
    const writeCall = fake.calls.find((c) => has(c, 'INSERT INTO subscriber_sessions'));
    check('collector: RADIUS overlay preserves the NAS timestamp', !!writeCall
      && writeCall.sql.includes('COALESCE($11, now())'));
  } finally { fake.restore(); }
}

function sourceContractTests() {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  const collector = read('integrations/network-collector.ts');
  const network = read('routes/network.ts');
  const mikrotik = read('integrations/mikrotik.ts');
  const resellers = read('routes/resellers.ts');
  check('collector source: RADIUS overlay uses freshness + NAS timestamp', collector.includes("freshRadiusSessionSql('a')")
    && collector.includes('COALESCE($11, now())'));
  check('network source: on-demand overlay uses the same freshness contract', network.includes("freshRadiusSessionSql('a')")
    && network.includes('COALESCE($11, now())'));
  check('mikrotik source: aggregate rates use isolated non-mutating baselines', mikrotik.includes('routerAggregateByteBaselines')
    && mikrotik.includes('readRawActiveSessions'));
  check('mikrotik source: unavailable rates are not fabricated as zero', mikrotik.includes('rx_bps: null, tx_bps: null, rate_available: false'));
  check('reseller source: no UTC current-month truncation remains', !resellers.includes("date_trunc('month', now())"));
  check('reseller source: traffic buckets filter on allocated month', resellers.includes('WHERE m.month_start'));
}

function fupParityTests() {
  const parental = { parental_control_enabled: true, status: 'ACTIVE', fup_exempt: false };
  const expectedParentalFup = billing.parentalProfileFor(parental, 5);
  check('FUP: manual decision uses the parental+FUP profile', !!expectedParentalFup
    && billing.resolveFupProfile(parental, 5, true) === expectedParentalFup);
  check('FUP: clearing keeps the plain parental profile', billing.resolveFupProfile(parental, 5, false) === billing.parentalProfileFor(parental, null));
  check('FUP: non-parental subscribers get the standard FUP profile', billing.resolveFupProfile({ parental_control_enabled: false }, 5, true) === 'izn-fup-5m');
  const restricted = { ...parental, walled_garden: true };
  check('FUP: billing restrictions drop the parental profile', billing.resolveFupProfile(restricted, 5, true) === 'izn-fup-5m');
  check('FUP: no FUP means no FUP profile', billing.resolveFupProfile({ parental_control_enabled: false }, 5, false) === null);

  const capped = { status: 'ACTIVE', data_cap_gb: '1.5', fup_speed_mbps: 5, fup_exempt: false };
  check('FUP: decimal cap comparison is shared and correct', billing.decideFupState(capped, 1_500_000_001).shouldFup === true
    && billing.decideFupState(capped, 1_499_999_999).shouldFup === false);
  check('FUP: billing restrictions and exemption still win', billing.decideFupState({ ...capped, status: 'SUSPENDED' }, 9e9).shouldFup === false
    && billing.decideFupState({ ...capped, fup_exempt: true }, 9e9).shouldFup === false);
}

async function fupUsageErrorTests() {
  const fake = makeDb([
    { when: (c) => has(c, 'FROM subscribers s'), return: { rows: [{ id: 'sub-1', username: 'demo', status: 'ACTIVE', fup_exceeded: true, fup_exempt: false }] } },
  ]);
  const original = usage.getSubscriberMonthlyUsage;
  usage.getSubscriberMonthlyUsage = async () => ({
    used_bytes: 0, download_bytes: 0, upload_bytes: 0,
    source: 'session_history', period_start: null, period_end: null, error: 'accounting unavailable',
  });
  try {
    const result = await billing.evaluateFupForSubscriber('sub-1');
    check('FUP: any usage error never clears an active throttle', result.changed === false
      && result.fup_exceeded === true && result.skipped === 'usage_unavailable');
    check('FUP: transient usage failure makes no provisioning writes', !fake.calls.some((c) => has(c, 'UPDATE subscribers SET fup_exceeded')));
    const sweep = await billing.runFupEnforcementSweep();
    check('FUP: sweep skips any usage error, including a partial history source', sweep.evaluated === 1
      && sweep.skipped === 1 && sweep.applied === 0 && sweep.cleared === 0);
  } finally {
    usage.getSubscriberMonthlyUsage = original;
    fake.restore();
  }
}

(async () => {
  capTests();
  overlapTests();
  await monthlyUsageTests();
  await dailyUsageTests();
  await staleSessionTests();
  await liveSummaryTests();
  await telemetryByteTests();
  await telemetryRateAvailabilityTests();
  await radiusFreshnessTests();
  sourceContractTests();
  fupParityTests();
  await fupUsageErrorTests();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
