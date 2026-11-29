'use strict';
/* Named event-alert regression tests. Run after `pnpm --filter api build`. */
const events = require('../dist/integrations/event-alerts.js');
const noc = require('../dist/integrations/noc-alerts.js');
const settings = require('../dist/integrations/settings.js');
const db = require('../dist/db/index.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

const realEmit = noc.emitNocAlert;
const realCached = settings.getCached;
const realQuery = db.pool.query;

function capture() {
  const calls = [];
  noc.emitNocAlert = async (input) => { calls.push(input); return { id: `alert-${calls.length}` }; };
  settings.getCached = async () => true;
  return calls;
}

function restore() {
  noc.emitNocAlert = realEmit;
  settings.getCached = realCached;
  db.pool.query = realQuery;
  settings.invalidateCache();
}

async function specTests() {
  const calls = capture();
  try {
    await events.emitEventAlert('SUBSCRIBER_CREATED', 'SC-1001', { by: 'admin' });
    await events.emitEventAlert('SUBSCRIBER_EXPIRED', 'SC-1001');
    await events.emitEventAlert('SUBSCRIBER_SUSPENDED', 'SC-1001', { reason: 'manual' });
    await events.emitEventAlert('ROUTER_OFFLINE', 'MikroTik-1');
    await events.emitEventAlert('ROUTER_ONLINE', 'MikroTik-1');
    await events.emitEventAlert('OLT_OFFLINE', 'OLT-1');
    await events.emitEventAlert('SUBSCRIBER_OFFLINE', 'SC-1001');

    check('event alert: subscriber created is INFO', calls[0].severity === 'INFO');
    check('event alert: subscriber expired is WARNING', calls[1].severity === 'WARNING');
    check('event alert: subscriber suspended is WARNING', calls[2].severity === 'WARNING');
    check('event alert: router offline is CRITICAL', calls[3].severity === 'CRITICAL');
    check('event alert: router recovery is INFO', calls[4].severity === 'INFO');
    check('event alert: OLT offline is CRITICAL', calls[5].severity === 'CRITICAL');
    check('event alert: subscriber offline is INFO', calls[6].severity === 'INFO');
    check('event alert: stable source for dedupe', calls[0].source === 'SUBSCRIBER_LIFECYCLE' && calls[3].source === 'DEVICE_CONNECTIVITY');
    check('event alert: entity name is in the title', calls[3].title === 'Router offline: MikroTik-1');
    check('event alert: details carry the event key', calls[0].details.event === 'SUBSCRIBER_CREATED' && calls[0].details.by === 'admin');
    check('event alert: details become the Telegram message', String(calls[0].message).includes('by: admin') && String(calls[2].message).includes('reason: manual'));
    check('event alert: dedupe window is bounded', calls[6].dedupeMinutes === 120);
  } finally { restore(); }
}

async function toggleTest() {
  const calls = capture();
  try {
    settings.getCached = async (key) => key !== 'notifications.alert_subscriber_connectivity';
    await events.emitEventAlert('SUBSCRIBER_OFFLINE', 'SC-1001');
    await events.emitEventAlert('ROUTER_OFFLINE', 'MikroTik-1');
    check('event alert: muted category sends nothing', calls.length === 1 && calls[0].source === 'DEVICE_CONNECTIVITY');
  } finally { restore(); }
}

async function transitionTests() {
  const calls = capture();
  const sql = [];
  db.pool.query = async (text, params) => { sql.push({ text: String(text), params }); return { rowCount: 1 }; };
  try {
    const down = await events.emitConnectivityTransition('ROUTER_OFFLINE', 'ROUTER_ONLINE', 'ONLINE', 'OFFLINE', 'MikroTik-1');
    check('transition: online -> offline alerts once', down === 'ROUTER_OFFLINE' && calls.length === 1);

    const stillDown = await events.emitConnectivityTransition('ROUTER_OFFLINE', 'ROUTER_ONLINE', 'OFFLINE', 'OFFLINE', 'MikroTik-1');
    check('transition: repeated offline does not re-alert', stillDown === null && calls.length === 1);

    const up = await events.emitConnectivityTransition('ROUTER_OFFLINE', 'ROUTER_ONLINE', 'OFFLINE', 'ONLINE', 'MikroTik-1');
    check('transition: offline -> online emits recovery', up === 'ROUTER_ONLINE' && calls.length === 2);
    check('transition: recovery closes the open outage alert', /UPDATE\s+noc_alerts\s+SET\s+acknowledged=true/.test(sql[0]?.text || ''));
    check('transition: recovery matches source and title', sql[0]?.params?.[0] === 'DEVICE_CONNECTIVITY' && sql[0]?.params?.[1] === 'Router offline: MikroTik-1');

    const sub = await events.emitConnectivityTransition('SUBSCRIBER_OFFLINE', 'SUBSCRIBER_ONLINE', 'ONLINE', 'OFFLINE', 'SC-1001');
    check('transition: subscriber online -> offline alerts', sub === 'SUBSCRIBER_OFFLINE' && calls.length === 3);
    const baseline = await events.emitConnectivityTransition('OLT_OFFLINE', 'OLT_ONLINE', 'UNKNOWN', 'ONLINE', 'OLT-1');
    check('transition: unknown -> online is a baseline, not a recovery', baseline === null && calls.length === 3);

    const subUp = await events.emitConnectivityTransition('SUBSCRIBER_OFFLINE', 'SUBSCRIBER_ONLINE', 'OFFLINE', 'ONLINE', 'SC-1001', { subscriber_id: 'sub-1' });
    const recoverySql = sql[sql.length - 1];
    check('transition: subscriber recovery closes by stable id', subUp === 'SUBSCRIBER_ONLINE' && String(recoverySql?.params?.[2]).includes('sub-1'));
  } finally { restore(); }
}

(async () => {
  await specTests();
  await toggleTest();
  await transitionTests();
  console.log(`event-alerts regressions: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
