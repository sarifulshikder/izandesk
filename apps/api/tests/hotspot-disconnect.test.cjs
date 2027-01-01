'use strict';
/* Regression tests for hotspot session disconnect:
 *  - detailed helper reports removed count and router errors instead of
 *    reporting success for zero sessions or hiding router failures
 *  - boolean wrapper keeps sweep semantics (reachable router => true)
 *  - POST /api/subscribers/:id/disconnect returns accurate removed/disconnected
 *    state and does not mark local sessions offline when nothing was removed
 * Run: node tests/hotspot-disconnect.test.cjs (requires: pnpm --filter api build first) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';
const express = require('express');
const db = require('../dist/db/index.js');
const hp = require('../dist/integrations/hotspot-portal.js');
const mikrotik = require('../dist/integrations/mikrotik.js');
const manager = require('../dist/integrations/mikrotik-manager.js');
const subscribersRouter = require('../dist/routes/subscribers.js').default;

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }

const ROUTER = { id: 'r1', name: 'test-router', integration_mode: 'API', host: '10.0.0.1', api_port: 8728 };
const MAC = 'AA:BB:CC:DD:EE:FF';
const NORMALIZED_MAC = 'aa:bb:cc:dd:ee:ff';

async function withMikrotik(mocks, fn) {
  const originalAcquire = manager.acquireMikrotikApi;
  const originalRelease = manager.releaseMikrotikApi;
  const originalPrint = mikrotik.rosPrint;
  const releases = [];
  manager.acquireMikrotikApi = mocks.acquire;
  manager.releaseMikrotikApi = async (...args) => { releases.push(args); };
  mikrotik.rosPrint = mocks.rosPrint || (async () => []);
  try {
    return await fn(releases);
  } finally {
    manager.acquireMikrotikApi = originalAcquire;
    manager.releaseMikrotikApi = originalRelease;
    mikrotik.rosPrint = originalPrint;
  }
}

async function helperTests() {
  // Missing inputs: detailed helper surfaces the real reason; boolean wrapper
  // preserves legacy "nothing to do" true semantics for callers/sweep.
  let r = await hp.disconnectHotspotMacDetailed(null, MAC);
  check('helper: missing router is an error', r.ok === false && r.removed === 0 && /router/i.test(r.error || ''));
  r = await hp.disconnectHotspotMacDetailed(ROUTER, '');
  check('helper: missing mac is an error', r.ok === false && r.removed === 0 && /mac/i.test(r.error || ''));
  check('wrapper: no router still returns true (legacy semantics)', await hp.disconnectHotspotMac(null, MAC) === true);
  check('wrapper: no mac still returns true (legacy semantics)', await hp.disconnectHotspotMac(ROUTER, '') === true);

  // Router reachable, zero active sessions: ok=true removed=0 (not removed=1).
  let writes = [];
  let seenFilter = null;
  await withMikrotik({
    acquire: async () => ({ write: async (...args) => { writes.push(args); } }),
    rosPrint: async (_api, path, args) => { seenFilter = { path, args }; return []; },
  }, async (releases) => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: zero active sessions => ok true removed 0', r.ok === true && r.removed === 0 && !r.error);
    check('helper: queries normalized MAC filter', seenFilter?.path === '/ip/hotspot/active/print' && seenFilter?.args?.[0] === `?mac-address=${NORMALIZED_MAC}`);
    check('helper: no remove write when zero active', writes.length === 0);
    check('helper: releases api with success', releases.length === 1 && releases[0][2] === true);
  });

  // Two active sessions => removes both and reports removed=2.
  writes = [];
  await withMikrotik({
    acquire: async () => ({ write: async (...args) => { writes.push(args); } }),
    rosPrint: async () => [{ '.id': '*1' }, { '.id': '*2' }],
  }, async (releases) => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: removes every active session', r.ok === true && r.removed === 2);
    check('helper: sends remove for each active id', writes.length === 2 && writes[0][1][0] === '=.id=*1' && writes[1][1][0] === '=.id=*2');
    check('helper: releases api with success after removals', releases.length === 1 && releases[0][2] === true);
  });

  // Router unreachable (acquire throws / returns null).
  await withMikrotik({
    acquire: async () => { throw new Error('connect ECONNREFUSED'); },
  }, async (releases) => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: acquire failure returns error', r.ok === false && r.removed === 0 && /ECONNREFUSED/.test(r.error || ''));
    check('helper: no release when acquire failed', releases.length === 0);
    check('wrapper: acquire failure returns false', await hp.disconnectHotspotMac(ROUTER, MAC) === false);
  });
  await withMikrotik({
    acquire: async () => null,
  }, async () => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: null connection returns unreachable', r.ok === false && r.removed === 0 && /unreachable/i.test(r.error || ''));
  });

  // Active print throws => router error, no false success.
  await withMikrotik({
    acquire: async () => ({ write: async () => {} }),
    rosPrint: async () => { throw new Error('ROS timeout'); },
  }, async (releases) => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: active print failure returns error', r.ok === false && r.removed === 0 && /ROS timeout/.test(r.error || ''));
    check('helper: releases errored api as failed', releases.length === 1 && releases[0][2] === false);
  });

  // Partial removal failure reports actual removed count and error.
  let n = 0;
  await withMikrotik({
    acquire: async () => ({
      write: async () => { n++; if (n === 2) throw new Error('remove denied'); },
    }),
    rosPrint: async () => [{ '.id': '*1' }, { '.id': '*2' }],
  }, async () => {
    r = await hp.disconnectHotspotMacDetailed(ROUTER, MAC);
    check('helper: partial removal reports removed=1 and error', r.ok === false && r.removed === 1 && /remove denied/.test(r.error || ''));
  });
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

async function withRouteApp(handlers, fn) {
  const fake = makeDb(handlers);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'admin', email: 'admin@example.com', role: 'SUPER_ADMIN' };
    next();
  });
  app.use('/api/subscribers', subscribersRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await fn(server.address().port, fake.calls);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fake.restore();
  }
}

async function postDisconnect(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/subscribers/sub1/disconnect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({}),
  });
  return { status: res.status, body: await res.json() };
}

function hotspotRow(overrides = {}) {
  return {
    id: 'sub1', client_code: 'C1', full_name: 'Hotspot User', username: null,
    mac_address: MAC, router_id: 'r1', provisioning_mode: 'ROUTER',
    connection_type: 'HOTSPOT', deleted_at: null, ...overrides,
  };
}

function routeHandlers({ sub = hotspotRow(), router = ROUTER, session = null, noRouter = false } = {}) {
  return [
    { when: (c) => c.sql.startsWith('SELECT id, client_code, full_name, username, mac_address, router_id, provisioning_mode, connection_type, deleted_at FROM subscribers WHERE id=$1'), return: { rows: [sub] } },
    { when: (c) => c.sql.toLowerCase().startsWith('select * from network_routers where id=$1'), return: { rows: noRouter ? [] : [router] } },
    { when: (c) => c.sql.includes('FROM subscriber_sessions WHERE subscriber_id=$1 OR'), return: { rows: session ? [session] : [] } },
  ];
}

async function routeTests() {
  // Reachable router, zero active hotspots: HTTP 200, disconnected=false,
  // removed=0, and local subscriber_sessions must not be marked offline.
  await withMikrotik({
    acquire: async () => ({ write: async () => {} }),
    rosPrint: async () => [],
  }, async () => {
    await withRouteApp([...routeHandlers(), {
      when: (c) => c.sql.startsWith('UPDATE subscriber_sessions SET status=\'OFFLINE\''), return: { rows: [] },
    }], async (port, calls) => {
      const r = await postDisconnect(port);
      check('route: zero active => 200 ok with disconnected false', r.status === 200 && r.body.ok === true && r.body.disconnected === false);
      check('route: zero active => removed 0', r.body.removed === 0 && r.body.router_result?.removed === 0 && r.body.router_result?.ok === true);
      check('route: zero active => message says no active session', /no active session/i.test(r.body.message || ''));
      check('route: zero active => local sessions untouched', !calls.some((c) => c.sql.startsWith('UPDATE subscriber_sessions')));
    });

    // One active session removed => disconnected=true, removed=1, sessions updated.
    await withMikrotik({
      acquire: async () => ({ write: async () => {} }),
      rosPrint: async () => [{ '.id': '*1' }],
    }, async () => {
      await withRouteApp([...routeHandlers({ router: ROUTER, session: { mac_address: MAC, router_id: 'r1' } }), {
        when: (c) => c.sql.startsWith('UPDATE subscriber_sessions SET status=\'OFFLINE\''), return: { rows: [] },
      }], async (port, calls) => {
        const r = await postDisconnect(port);
        check('route: removed session => 200 disconnected true removed 1', r.status === 200 && r.body.ok === true && r.body.disconnected === true && r.body.removed === 1);
        check('route: removed session message includes count', /\(1\)/.test(r.body.message || ''));
        check('route: removed session marks local sessions offline', calls.some((c) => c.sql.startsWith('UPDATE subscriber_sessions SET status=\'OFFLINE\'')));
      });
    });

    // Router unreachable => 502 and no false success.
    await withMikrotik({
      acquire: async () => { throw new Error('connect ECONNREFUSED'); },
    }, async () => {
      await withRouteApp(routeHandlers(), async (port, calls) => {
        const r = await postDisconnect(port);
        check('route: unreachable => 502 ok false disconnected false', r.status === 502 && r.body.ok === false && r.body.disconnected === false);
        check('route: unreachable => surfaces router error', /ECONNREFUSED/.test(r.body.message || ''));
        check('route: unreachable => router_result carries error', r.body.router_result?.ok === false && /ECONNREFUSED/.test(r.body.router_result?.error || ''));
        check('route: unreachable => local sessions untouched', !calls.some((c) => c.sql.startsWith('UPDATE subscriber_sessions')));
      });
    });
  });

  // Hotspot subscriber without router gets a hotspot-specific 422 message
  // rather than the misleading "Subscriber has no username".
  await withRouteApp(routeHandlers({ sub: hotspotRow({ router_id: null }), noRouter: true }), async (port) => {
    const r = await postDisconnect(port);
    check('route: hotspot without router => 422', r.status === 422 && r.body.ok === false);
    check('route: hotspot without router => accurate message', /no router configured for this hotspot/i.test(r.body.message || '') && !/no username/i.test(r.body.message || ''));
  });

  // Hotspot subscriber without MAC still returns 400 before touching router.
  await withRouteApp(routeHandlers({ sub: hotspotRow({ mac_address: null }) }), async (port) => {
    const r = await postDisconnect(port);
    check('route: hotspot without mac => 400', r.status === 400 && /MAC address/i.test(r.body.message || ''));
  });
}

(async () => {
  await helperTests();
  await routeTests();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
