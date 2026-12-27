'use strict';
/* Hotspot audit hardening regressions (pure + fake-DB unit tests):
 *  - legacy phpNuxBill parsers (Dhaka timezone, list/view scraping)
 *  - RADIUS voucher sync + profile/expiration formatting
 *  - signed portal token issue/verify/tamper/expiry
 *  - safe login target validation (private hosts / izan.zone only)
 *  - package validity helpers + walled-garden host list
 *  - session sweep advisory lock + no-router expiry path
 * Run: node tests/hotspot-hardening.test.cjs (after `pnpm --filter api build`) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';
const crypto = require('crypto');
const db = require('../dist/db/index.js');
const nux = require('../dist/integrations/legacy-nux-sync.js');
const radius = require('../dist/integrations/hotspot-radius.js');
const hp = require('../dist/integrations/hotspot-portal.js');
const purchase = require('../dist/integrations/hotspot-purchase.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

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

function legacyParserTests() {
  check('nux date: Dhaka local time converts to UTC (minus 6h)', nux.parseNuxDate('20 May 2026 07:48') === '2026-05-20T01:48:00.000Z');
  check('nux date: midnight Dhaka rolls back a UTC day', nux.parseNuxDate('20 May 2026') === '2026-05-19T18:00:00.000Z');
  check('nux date: early morning rolls back a UTC day', nux.parseNuxDate('01 Jan 2026 03:00') === '2025-12-31T21:00:00.000Z');
  check('nux date: invalid month rejected', nux.parseNuxDate('20 Foo 2026 07:48') === null);
  check('nux date: garbage rejected', nux.parseNuxDate('not a date') === null);

  const listHtml = `
    <table><thead><tr><th>#</th><th>Username</th><th>Password</th><th>Type</th><th>Full Name</th><th>Service</th><th>Status</th></tr></thead>
    <tbody>
      <tr><td>1</td><td><a href="?_route=customers/view/42">01700000000</a></td><td>***</td><td>x</td><td>Alice Rahman</td><td>Hotspot</td><td>Active</td></tr>
      <tr><td>2</td><td><a href="?_route=customers/view/43">01800000000</a></td><td>***</td><td>x</td><td>Bob &amp; Co</td><td>PPPoE</td><td>Banned</td></tr>
      <tr><td colspan="7">No data</td></tr>
    </tbody></table>`;
  const rows = nux.parseNuxListHtml(listHtml);
  check('nux list: only customer view rows parsed', rows.length === 2);
  check('nux list: first row fields', !!rows[0] && rows[0].nux_id === '42' && rows[0].username === '01700000000' && rows[0].full_name === 'Alice Rahman' && rows[0].service === 'Hotspot' && rows[0].status === 'Active');
  check('nux list: second row service/status', !!rows[1] && rows[1].nux_id === '43' && rows[1].service === 'PPPoE' && rows[1].status === 'Banned');
  check('nux list: empty html yields no rows', nux.parseNuxListHtml('<html><body>nothing</body></html>').length === 0);

  const viewHtml = `<table>
    <tr><td>Invoice A</td><td>10 May 2026 12:00</td></tr>
    <tr><td>Invoice B</td><td>25 May 2026 10:00</td></tr>
    <tr><td>Invoice C</td><td>15 May 2026 08:30</td></tr>
  </table>`;
  const view = nux.parseNuxCustomerHtml(viewHtml);
  check('nux view: latest invoice expiry wins', view.expires_on === '2026-05-25T04:00:00.000Z');
  check('nux view: row populated', view.row.length >= 2 && view.row.some((c) => c.includes('Invoice B')));
  const fallback = nux.parseNuxCustomerHtml('<div>Expires 03 Jun 2026 09:15</div>');
  check('nux view: fallback scans free text date', fallback.expires_on === '2026-06-03T03:15:00.000Z');
  check('nux view: no dates -> null', nux.parseNuxCustomerHtml('<div>nothing here</div>').expires_on === null);
}

async function radiusTests() {
  check('radius expiration: UTC FreeRADIUS format', radius.radiusExpiration('2026-05-20T01:02:03.000Z') === '20 May 2026 01:02:03');
  check('radius expiration: invalid -> null', radius.radiusExpiration('nope') === null);

  const prev = process.env.HOTSPOT_PACKAGE_PROFILE;
  process.env.HOTSPOT_PACKAGE_PROFILE = 'hs999';
  try {
    check('radius profile: valid package name used', radius.radiusProfileName({ package_name: 'hs888' }) === 'hs888');
    check('radius profile: injection rejected -> fallback', radius.radiusProfileName({ package_name: 'bad name; drop' }) === 'hs999');
    check('radius profile: empty -> fallback', radius.radiusProfileName({}) === 'hs999');
  } finally {
    if (prev === undefined) delete process.env.HOTSPOT_PACKAGE_PROFILE; else process.env.HOTSPOT_PACKAGE_PROFILE = prev;
  }

  const expires = '2026-05-20T01:02:03.000Z';
  let fake = makeDb([]);
  try {
    const r = await radius.syncVoucherToRadius({ id: 'v1', code: 'ABC123', package_name: 'hs888', expires_at: expires, data_limit_mb: 50 }, true);
    check('radius sync active: succeeds with profile', r.ok === true && r.active === true && r.username === 'ABC123' && r.profile === 'hs888');
    check('radius sync active: clears previous rows first', fake.calls.slice(0, 3).every((c) => /^DELETE FROM rad/.test(c.sql)));
    check('radius sync active: inserts cleartext password', fake.calls.some((c) => c.sql.includes('Cleartext-Password') && c.params[0] === 'ABC123' && c.params[1] === 'ABC123'));
    check('radius sync active: inserts group profile', fake.calls.some((c) => c.sql.includes('INSERT INTO radusergroup') && c.params[1] === 'hs888'));
    check('radius sync active: inserts expiration', fake.calls.some((c) => c.sql.includes("'Expiration'") && c.params[1] === '20 May 2026 01:02:03'));
    check('radius sync active: data cap converted MB->bytes', fake.calls.some((c) => c.sql.includes('Mikrotik-Total-Limit') && c.params[1] === String(50 * 1024 * 1024)));
    check('radius sync active: voucher marked radius_synced', fake.calls.some((c) => c.sql.includes('SET radius_synced=true') && c.params[0] === 'v1'));
  } finally { fake.restore(); }

  fake = makeDb([]);
  try {
    const r = await radius.syncVoucherToRadius({ id: 'v2', code: 'XYZ' }, false);
    check('radius sync revoke: succeeds', r.ok === true && r.active === false && r.username === 'XYZ');
    check('radius sync revoke: inserts Auth-Type Reject', fake.calls.some((c) => c.sql.includes("'Reject'") && c.params[0] === 'XYZ'));
    check('radius sync revoke: no password/expiration attributes', !fake.calls.some((c) => c.sql.includes('Cleartext-Password') || c.sql.includes("'Expiration'")));
  } finally { fake.restore(); }

  fake = makeDb([{ when: () => true, return: { throw: new Error('db down') } }]);
  try {
    const r = await radius.syncVoucherToRadius({ id: 'v3', code: 'FAIL' }, true);
    check('radius sync failure: fails closed with error', r.ok === false && /db down/.test(r.error || ''));
  } finally { fake.restore(); }

  fake = makeDb([]);
  try {
    const r = await radius.syncVoucherToRadius({ id: 'v4', code: '' }, true);
    check('radius sync: missing code rejected', r.ok === false && r.reason === 'no code');
  } finally { fake.restore(); }
}

async function portalTokenTests() {
  const mac = 'AA:BB:CC:DD:EE:FF';
  const token = hp.issuePortalToken(mac, 300);
  check('portal token: verifies for issuing MAC (case-insensitive)', hp.verifyPortalToken(mac.toLowerCase(), token) === true);
  check('portal token: rejected for a different MAC', hp.verifyPortalToken('AA:BB:CC:DD:EE:00', token) === false);
  check('portal token: tampered token rejected', hp.verifyPortalToken(mac, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')) === false);
  check('portal token: garbage rejected', hp.verifyPortalToken(mac, 'not-a-token') === false && hp.verifyPortalToken(mac, '') === false);

  const exp = Math.floor(Date.now() / 1000) - 10;
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${hp.normalizeMac(mac)}.${exp}`).digest('base64url');
  check('portal token: expired token rejected', hp.verifyPortalToken(mac, `${exp}.${sig}`) === false);

  check('hotspot mac lookup: invalid/empty ip returns null', (await hp.hotspotMacForIp({}, '')) === null && (await hp.hotspotMacForIp({}, 'not an ip!')) === null);
}

function safeTargetTests() {
  const priv = 'http://172.31.1.1/login?username=user&password=pass';
  check('safeLoginTarget: private 172.16/12 host allowed', purchase.safeLoginTarget(priv) === new URL(priv).toString());
  check('safeLoginTarget: 10.x host allowed', purchase.safeLoginTarget('http://10.0.0.1/login') === 'http://10.0.0.1/login');
  check('safeLoginTarget: 192.168.x host allowed', purchase.safeLoginTarget('https://192.168.88.1/login') === 'https://192.168.88.1/login');
  check('safeLoginTarget: izan.zone host allowed', purchase.safeLoginTarget('https://wifi.izan.zone/login') === 'https://wifi.izan.zone/login');
  check('safeLoginTarget: subdomain of izan.zone allowed', purchase.safeLoginTarget('https://pay.izan.zone/ok') === 'https://pay.izan.zone/ok');
  check('safeLoginTarget: public IP rejected', purchase.safeLoginTarget('http://8.8.8.8/login') === '');
  check('safeLoginTarget: other domain rejected', purchase.safeLoginTarget('https://evil.example/login') === '');
  check('safeLoginTarget: javascript scheme rejected', purchase.safeLoginTarget('javascript:alert(1)') === '');
  check('safeLoginTarget: CRLF injection rejected', purchase.safeLoginTarget('http://10.0.0.1/login\r\nX: y') === '');
  check('safeLoginTarget: empty rejected', purchase.safeLoginTarget('') === '' && purchase.safeLoginTarget(null) === '');
}

function packageHelpersTests() {
  check('validity HOURS -> hours', purchase.validityToHours({ validity_value: 6, validity_unit: 'HOURS' }) === 6);
  check('validity DAYS -> hours', purchase.validityToHours({ validity_value: 3, validity_unit: 'DAYS' }) === 72);
  check('validity CALENDAR_MONTH -> hours', purchase.validityToHours({ validity_value: 2, validity_unit: 'CALENDAR_MONTH' }) === 1440);
  check('validity missing -> 1 day', purchase.validityToHours({}) === 24);
  check('validity label singular/plural', purchase.validityLabel({ validity_value: 1, validity_unit: 'HOURS' }) === '1 Hour'
    && purchase.validityLabel({ validity_value: 6, validity_unit: 'HOURS' }) === '6 Hours'
    && purchase.validityLabel({ validity_value: 1, validity_unit: 'DAYS' }) === '1 Day'
    && purchase.validityLabel({ validity_value: 2, validity_unit: 'CALENDAR_MONTH' }) === '2 Months');

  const hosts = purchase.paymentPassthroughHosts(['https://checkout.bka.sh/pay', 'http://10.0.0.9/x', 'cdn.example.net']);
  check('passthrough hosts: includes core portal hosts', hosts.includes('izandesk.duckdns.org') && hosts.includes('wifi.izan.zone'));
  check('passthrough hosts: extra checkout URL host added', hosts.includes('checkout.bka.sh') && hosts.includes('cdn.example.net'));
  check('passthrough hosts: bare IP literals skipped', !hosts.includes('10.0.0.9'));
}

async function sweepTests() {
  const originalConnect = db.pool.connect;
  const originalQuery = db.pool.query;

  // Advisory lock not acquired -> no sweep work, lock never unlocked.
  let calls = [];
  let released = 0;
  db.pool.connect = async () => ({
    query: async (sql, params) => { calls.push({ sql: String(sql), params: params || [] }); return { rows: [{ ok: false }] }; },
    release: () => { released++; },
  });
  db.pool.query = async (sql) => { calls.push({ sql: String(sql) }); return { rows: [] }; };
  try {
    const r = await hp.runHotspotSessionSweep();
    check('sweep: returns 0 when advisory lock is held elsewhere', r.expired === 0);
    check('sweep: does not query sessions without lock', !calls.some((c) => c.sql.includes('FROM hotspot_sessions')));
    check('sweep: does not unlock a lock it never held', !calls.some((c) => c.sql.includes('pg_advisory_unlock')));
    check('sweep: always releases lock client', released === 1);
  } finally { db.pool.connect = originalConnect; db.pool.query = originalQuery; }

  // Lock acquired -> due router-less session marked EXPIRED and unlocked.
  calls = []; released = 0;
  const now = new Date().toISOString();
  db.pool.connect = async () => ({
    query: async (sql, params) => { calls.push({ sql: String(sql), params: params || [] }); return { rows: [{ ok: true }] }; },
    release: () => { released++; },
  });
  db.pool.query = async (sql, params) => {
    calls.push({ sql: String(sql), params: params || [] });
    if (/FROM hotspot_sessions/.test(sql)) {
      return { rows: [{ id: 's1', status: 'ACTIVE', expires_at: now, router_id: null, router_username: null, mac_address: 'AA:BB:CC:DD:EE:FF', voucher_id: null }] };
    }
    return { rows: [] };
  };
  try {
    const r = await hp.runHotspotSessionSweep();
    check('sweep: expires due session when no router cleanup is needed', r.expired === 1);
    check('sweep: marks session EXPIRED', calls.some((c) => c.sql.includes("UPDATE hotspot_sessions SET status='EXPIRED'") && c.params[0] === 's1'));
    check('sweep: unlocks advisory lock', calls.some((c) => c.sql.includes('pg_advisory_unlock')));
    check('sweep: releases lock client after sweeping', released === 1);
  } finally { db.pool.connect = originalConnect; db.pool.query = originalQuery; }
}


async function testCompleteFailClosedTests() {
  const portalRouter = require('../dist/routes/hotspot-portal.js').default;
  const layer = portalRouter.stack.find((l) => l.route && l.route.path === '/test-complete');
  check('portal router: /test-complete registered', !!layer && layer.route.stack.length === 1);
  const handle = layer.route.stack[0].handle;
  const call = (env) => new Promise((resolve) => {
    const prevNode = process.env.NODE_ENV;
    const prevFlag = process.env.HOTSPOT_TEST_COMPLETE;
    if (env.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env.node;
    if (env.flag === undefined) delete process.env.HOTSPOT_TEST_COMPLETE; else process.env.HOTSPOT_TEST_COMPLETE = env.flag;
    const headers = {};
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) {
        resolve({ status: this.statusCode, body });
        return this;
      },
      setHeader(k, v) { headers[k] = v; },
    };
    const restore = () => {
      if (prevNode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNode;
      if (prevFlag === undefined) delete process.env.HOTSPOT_TEST_COMPLETE; else process.env.HOTSPOT_TEST_COMPLETE = prevFlag;
    };
    handle({ body: {}, headers: {}, method: 'POST', query: {} }, res, () => {}).catch(() => {}).finally?.(restore);
    // asyncHandler resolves synchronously before json() on disabled paths; still
    // restore env on a short timeout in case status/json never fires.
    setTimeout(() => { restore(); resolve({ status: 0, body: null }); }, 500).unref?.();
    const origJson = res.json.bind(res);
    res.json = (body) => { restore(); return origJson(body); };
  });
  try {
    let out = await call({ node: 'production', flag: 'true' });
    check('test-complete: disabled in production', out.status === 403);
    out = await call({ node: 'development', flag: undefined });
    check('test-complete: disabled unless HOTSPOT_TEST_COMPLETE opt-in', out.status === 403);
    out = await call({ node: 'development', flag: 'false' });
    check('test-complete: false flag stays disabled', out.status === 403);
  } finally {
    delete process.env.HOTSPOT_TEST_COMPLETE;
  }
}

async function hotspotProvisioningRegressionTests() {
  const mikrotik = require('../dist/integrations/mikrotik.js');
  const radius = require('../dist/integrations/radius.js');
  const origSyncPpp = mikrotik.mikrotikSyncPppSecret;
  const origEnsureWg = mikrotik.mikrotikEnsureWalledGarden;
  const origRedirect = mikrotik.mikrotikProvisionWalledGardenRedirect;
  const origHsDisable = mikrotik.mikrotikSetHotspotUserDisabled;
  const origCleanup = mikrotik.mikrotikCleanupBogusHotspotPppSecret;
  const origRadiusSync = radius.syncSubscriberToRadiusDb;

  const events = [];
  mikrotik.mikrotikSyncPppSecret = async () => { events.push('syncPpp'); return { ok: true }; };
  mikrotik.mikrotikEnsureWalledGarden = async () => { events.push('ensureWg'); return { ok: true }; };
  mikrotik.mikrotikProvisionWalledGardenRedirect = async () => { events.push('redirect'); return { ok: true }; };
  mikrotik.mikrotikSetHotspotUserDisabled = async (_r, u, d) => { events.push(`hsDisable:${u}:${d}`); return { ok: true, mode: 'API', action: 'updated', disabled: d, active_removed: 0 }; };
  mikrotik.mikrotikCleanupBogusHotspotPppSecret = async (_r, u, c) => { events.push(`cleanup:${u}:${c}`); return { ok: true, mode: 'API', removed: true }; };
  radius.syncSubscriberToRadiusDb = async (_s, opts) => { events.push(`radius:wg=${!!opts?.walledGarden}`); return { ok: true }; };

  const billing = require('../dist/integrations/billing.js');
  const hsRow = {
    id: 'hs-1', client_code: 'NUX-00209', full_name: 'Mim khatun', username: '01893091723',
    connection_type: 'HOTSPOT', provisioning_mode: 'ROUTER', router_id: 'r-1',
    package_name: 'hs888', package_profile_name: 'hs888', status: 'EXPIRED',
    suspension_stage: 'WALLED_GARDEN', walled_garden: true, suspension_source: 'POLICY',
    expiry_date: '2026-12-23', current_due: '0', auto_suspend_enabled: true,
    router_row_id: 'r-1', router_name: 'RB1100AHx4', router_host: '172.27.0.1',
    router_integration_mode: 'API', router_enabled: true,
  };
  const calls = [];
  const origQuery = db.pool.query;
  db.pool.query = async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    calls.push({ sql: s, params: params || [] });
    if (s.includes('FROM billing_policies')) return { rows: [{ grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true }] };
    if (s.includes('LEFT JOIN subscriber_billing_settings')) return { rows: [hsRow] };
    if (s.includes('SELECT * FROM subscribers WHERE id=$1')) return { rows: [hsRow] };
    if (s.includes('FROM subscribers s LEFT JOIN bandwidth_packages bp')) return { rows: [hsRow] };
    if (s.includes('current_earliest_due')) return { rows: [{ ...hsRow, current_earliest_due: null }] };
    if (s.includes('SELECT value FROM app_settings') || s.includes('FROM app_settings')) return { rows: [] };
    return { rows: [] };
  };
  try {
    const applied = await billing.applyProvisioningState('hs-1', {
      status: 'EXPIRED', stage: 'WALLED_GARDEN', walled_garden: true, reason: 'test',
    });
    check('hotspot apply: never calls mikrotikSyncPppSecret', !events.includes('syncPpp'));
    check('hotspot apply: never calls mikrotikEnsureWalledGarden', !events.includes('ensureWg'));
    check('hotspot apply: never calls mikrotikProvisionWalledGardenRedirect', !events.includes('redirect'));
    check('hotspot apply: disables hotspot user on router', events.includes('hsDisable:01893091723:true'));
    check('hotspot apply: cleans up bogus auto-walled PPP secret', events.includes('cleanup:01893091723:NUX-00209'));
    check('hotspot apply: radius sync receives walledGarden=false', events.includes('radius:wg=false'));
    const upd = calls.find((c) => c.sql.startsWith('UPDATE subscribers SET') && c.sql.includes('suspension_stage'));
    check('hotspot apply: coerces stage to ISOLATED and walled_garden to false', !!upd && upd.params.includes('ISOLATED') && upd.params.includes(false));
    check('hotspot apply: returns stale_ppp_cleanup result', applied?.results?.stale_ppp_cleanup?.removed === true);

    events.length = 0;
    const sweep = await billing.evaluateDuePolicies();
    const act = (sweep.actions || []).find((a) => a.subscriber_id === 'hs-1');
    check('hotspot sweep: self-heals stuck WALLED_GARDEN to ISOLATED', !!act && act.targetStage === 'ISOLATED' && act.walled_garden === false);
    check('hotspot sweep: never calls mikrotikSyncPppSecret', !events.includes('syncPpp'));
    check('hotspot sweep: disables hotspot user', events.includes('hsDisable:01893091723:true'));
  } finally {
    db.pool.query = origQuery;
    mikrotik.mikrotikSyncPppSecret = origSyncPpp;
    mikrotik.mikrotikEnsureWalledGarden = origEnsureWg;
    mikrotik.mikrotikProvisionWalledGardenRedirect = origRedirect;
    mikrotik.mikrotikSetHotspotUserDisabled = origHsDisable;
    mikrotik.mikrotikCleanupBogusHotspotPppSecret = origCleanup;
    radius.syncSubscriberToRadiusDb = origRadiusSync;
  }
}

(async () => {
  legacyParserTests();
  await radiusTests();
  await portalTokenTests();
  safeTargetTests();
  packageHelpersTests();
  await sweepTests();
  await testCompleteFailClosedTests();
  await hotspotProvisioningRegressionTests();
  console.log(`hotspot-hardening: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
