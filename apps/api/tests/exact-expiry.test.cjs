'use strict';
/* Regression tests for exact date-and-time subscriber expiry:
 *  - business-timezone (Asia/Dhaka) wall-clock preservation in computeNewExpiry
 *  - early renewal before 11:30 AM keeps next 11:30 AM; post-expiry resets from now
 *  - month-end clamping (Jan 31 + 1 month -> Feb 28/29)
 *  - immediate WALLED_GARDEN cutoff at exact expiry_at (even on same calendar day)
 *  - expireSubscriberAtCutoff idempotency & stale-job protection
 *  - describePortalState & isValidityExpired exact vs legacy date-only fallback
 * Run: node tests/exact-expiry.test.cjs (requires: pnpm --filter api build first) */
const billing = require('../dist/integrations/billing.js');
const portalPayments = require('../dist/integrations/portal-payments.js');
const settings = require('../dist/integrations/settings.js');
const db = require('../dist/db/index.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}
const has = (call, fragment) => call.sql.includes(fragment);

function makeDb(handlers) {
  const calls = [];
  const originalQuery = db.pool.query;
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
    return { rows: [], rowCount: 0 };
  };
  db.pool.query = runner;
  db.pool.connect = async () => ({ query: runner, release: () => {} });
  return { calls, restore: () => { db.pool.query = originalQuery; db.pool.connect = originalConnect; } };
}

const settingsHandlers = [
  { when: (c) => has(c, 'SELECT key, value FROM settings'), return: { rows: [] } },
  { when: (c) => has(c, 'INSERT INTO settings'), return: { rows: [] } },
];

async function testParseBusinessDateTime() {
  const naive = settings.parseBusinessDateTime('2027-02-01T11:30', 'Asia/Dhaka');
  check('parseBusinessDateTime: naive Dhaka 11:30 -> 05:30Z', naive && naive.toISOString() === '2027-02-01T05:30:00.000Z');
  const explicit = settings.parseBusinessDateTime('2027-02-01T05:30:00.000Z', 'Asia/Dhaka');
  check('parseBusinessDateTime: explicit Z respected', explicit && explicit.toISOString() === '2027-02-01T05:30:00.000Z');
  const invalid = settings.parseBusinessDateTime('2027-02-30T11:30', 'Asia/Dhaka');
  check('parseBusinessDateTime: invalid Feb 30 rejected', invalid === null);
}

async function testComputeNewExpiryExactTime() {
  settings.invalidateCache();
  const fake = makeDb(settingsHandlers);
  try {
    // 1. Fresh/expired renewal at 11:30 AM Dhaka -> next month at 11:30 AM Dhaka
    const renewAt1130 = new Date('2027-01-01T05:30:00.000Z'); // 11:30 AM Asia/Dhaka
    let r = await billing.computeNewExpiry(
      { expiry_date: '2026-12-01', expiry_at: '2026-12-01T05:30:00.000Z' },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      renewAt1130,
    );
    check('fresh 11:30 AM -> newExpiry 2027-02-01', r.newExpiry === '2027-02-01');
    check('fresh 11:30 AM -> exact newExpiryAt 2027-02-01T05:30:00.000Z', r.newExpiryAt === '2027-02-01T05:30:00.000Z');

    // 2. DAYS +30 at 11:30 AM Dhaka
    r = await billing.computeNewExpiry(
      { expiry_date: '2026-12-01', expiry_at: '2026-12-01T05:30:00.000Z' },
      { validity_unit: 'DAYS', validity_value: 30 },
      undefined,
      renewAt1130,
    );
    check('DAYS +30 at 11:30 AM -> 2027-01-31T05:30:00.000Z', r.newExpiry === '2027-01-31' && r.newExpiryAt === '2027-01-31T05:30:00.000Z');

    // 3. Early renewal BEFORE 11:30 AM on expiry day (09:00 AM Dhaka) keeps next 11:30 AM
    const before1130 = new Date('2027-02-01T03:00:00.000Z'); // 09:00 AM Asia/Dhaka
    r = await billing.computeNewExpiry(
      { expiry_date: '2027-02-01', expiry_at: '2027-02-01T05:30:00.000Z' },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      before1130,
    );
    check('early renewal before 11:30 AM keeps 2027-03-01 11:30 AM Dhaka', r.newExpiry === '2027-03-01' && r.newExpiryAt === '2027-03-01T05:30:00.000Z');

    // 4. Post-expiry renewal AFTER 11:30 AM (02:45 PM Dhaka while walled-gardened) resets to 02:45 PM
    const after1130 = new Date('2027-02-01T08:45:00.000Z'); // 14:45 Asia/Dhaka
    r = await billing.computeNewExpiry(
      { expiry_date: '2027-02-01', expiry_at: '2027-02-01T05:30:00.000Z', status: 'EXPIRED', suspension_stage: 'WALLED_GARDEN' },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      after1130,
    );
    check('post-expiry renewal at 14:45 sets next 14:45 Dhaka', r.newExpiry === '2027-03-01' && r.newExpiryAt === '2027-03-01T08:45:00.000Z');

    // 5. Midnight UTC boundary (01:15 AM Dhaka = 19:15Z prev UTC day) stays on Dhaka day
    const dhakaAfterMidnight = new Date('2027-01-01T19:15:00.000Z'); // 2027-01-02 01:15 AM Asia/Dhaka
    r = await billing.computeNewExpiry(
      { expiry_date: '2026-12-01' },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      dhakaAfterMidnight,
    );
    check('Dhaka 01:15 AM stays on 02-02 (no UTC day shift)', r.newExpiry === '2027-02-02' && r.newExpiryAt === '2027-02-01T19:15:00.000Z');

    // 6. Month-end clamping (Jan 31 11:30 AM + 1 month -> Feb 28 11:30 AM, never Mar 3)
    const jan31 = new Date('2027-01-31T05:30:00.000Z');
    r = await billing.computeNewExpiry(
      { expiry_date: '2026-12-01' },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      jan31,
    );
    check('Jan 31 + 1 month clamps to Feb 28 11:30 AM', r.newExpiry === '2027-02-28' && r.newExpiryAt === '2027-02-28T05:30:00.000Z');

    // 7. Active manual GRACE_PROMISE anchors renewal to the original expiry
    // (and wall-clock time) so promised days are not lost.
    const withinGraceNow = new Date('2027-02-10T06:00:00.000Z'); // 12:00 PM Dhaka
    r = await billing.computeNewExpiry(
      {
        expiry_date: '2027-02-01',
        expiry_at: '2027-02-01T05:30:00.000Z',
        status: 'EXPIRED',
        suspension_source: 'GRACE_PROMISE',
        grace_until: '2027-02-15T05:30:00.000Z',
      },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      withinGraceNow,
    );
    check('GRACE_PROMISE inside grace anchors to original expiry date/time', r.newExpiry === '2027-03-01' && r.newExpiryAt === '2027-03-01T05:30:00.000Z');

    // After grace_until expires, renewal restarts from now instead of the stale expiry.
    const afterGraceNow = new Date('2027-02-16T06:00:00.000Z'); // 12:00 PM Dhaka
    r = await billing.computeNewExpiry(
      {
        expiry_date: '2027-02-01',
        expiry_at: '2027-02-01T05:30:00.000Z',
        status: 'EXPIRED',
        suspension_source: 'GRACE_PROMISE',
        grace_until: '2027-02-15T05:30:00.000Z',
      },
      { validity_unit: 'CALENDAR_MONTH', validity_value: 1 },
      undefined,
      afterGraceNow,
    );
    check('GRACE_PROMISE after grace restarts from now', r.newExpiry === '2027-03-16' && r.newExpiryAt === '2027-03-16T06:00:00.000Z');
  } finally { fake.restore(); }
}

async function testPortalStateExactTimestamp() {
  settings.invalidateCache();
  const fake = makeDb(settingsHandlers);
  try {
    const todayDhaka = settings.ymdInTimezone(new Date(), 'Asia/Dhaka');
    const inTwoHours = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const sActiveToday = await portalPayments.describePortalState({
      status: 'ACTIVE', suspension_stage: 'NONE', expiry_date: todayDhaka, expiry_at: inTwoHours, current_due: 0,
    });
    check('portal state before exact expiry_at today is WARNING (not EXPIRED)', sActiveToday.normalized_state === 'WARNING');
    check('portal state includes expiry_at and seconds_remaining > 0', !!sActiveToday.expiry_at && sActiveToday.seconds_remaining > 0);

    const twoMinAgo = new Date(Date.now() - 120 * 1000).toISOString();
    const sExpiredToday = await portalPayments.describePortalState({
      status: 'ACTIVE', suspension_stage: 'NONE', expiry_date: todayDhaka, expiry_at: twoMinAgo, current_due: 0,
    });
    check('portal state past exact expiry_at today is EXPIRED', sExpiredToday.normalized_state === 'EXPIRED' && sExpiredToday.seconds_remaining === 0);
  } finally { fake.restore(); }
}

async function testEvaluateDuePoliciesImmediateWalledGarden() {
  settings.invalidateCache();
  const todayDhaka = settings.ymdInTimezone(new Date(), 'Asia/Dhaka');
  const twoMinAgo = new Date(Date.now() - 120 * 1000).toISOString();
  const subRow = {
    id: 'sub-exact-1', client_code: 'IZN-1', full_name: 'Exact User', username: 'exact1', password: 'pw',
    connection_type: 'PPPOE', provisioning_mode: 'RADIUS', router_id: null,
    status: 'ACTIVE', suspension_stage: 'NONE', suspension_source: 'NONE', walled_garden: false,
    expiry_date: todayDhaka, expiry_at: twoMinAgo, due_date: todayDhaka, grace_until: null,
    current_due: 0, auto_suspend_enabled: true, auto_discovered: false, ip_address: null,
  };
  const fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM billing_policies'), return: { rows: [{ grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true }] } },
    { when: (c) => has(c, 'LEFT JOIN subscriber_billing_settings'), return: { rows: [subRow] } },
    { when: (c) => has(c, 'current_earliest_due'), return: { rows: [{ ...subRow, current_earliest_due: null }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1'), return: { rows: [subRow] } },
    { when: (c) => has(c, 'FROM subscribers s LEFT JOIN bandwidth_packages bp'), return: { rows: [subRow] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 0 }] } },
  ]);
  try {
    const out = await billing.evaluateDuePolicies();
    const act = (out.actions || []).find((a) => a.subscriber_id === 'sub-exact-1');
    check('sweep: exact expiry_at on same day triggers immediately', !!act);
    check('sweep: immediate targetStatus=EXPIRED & targetStage=WALLED_GARDEN', act?.targetStatus === 'EXPIRED' && act?.targetStage === 'WALLED_GARDEN' && act?.walled_garden === true);
    const outbox = fake.calls.find((c) => has(c, 'INSERT INTO enforcement_outbox'));
    const payload = outbox ? JSON.parse(outbox.params[1] || '{}') : null;
    check('sweep: enforcement outbox gets walled_garden=true and captive=expired', payload?.walled_garden === true && payload?.captive === 'expired');
  } finally { fake.restore(); }

  // Subscriber with future expiry_at must NOT expire prematurely even if stale expiry_date is in the past (current_due=0)
  const futureSub = {
    ...subRow,
    id: 'sub-exact-future',
    expiry_date: '2026-01-01',
    due_date: '2026-01-01',
    expiry_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
  };
  const fake2 = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM billing_policies'), return: { rows: [{ grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true }] } },
    { when: (c) => has(c, 'LEFT JOIN subscriber_billing_settings'), return: { rows: [futureSub] } },
    { when: (c) => has(c, 'current_earliest_due'), return: { rows: [{ ...futureSub, current_earliest_due: null }] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 0 }] } },
  ]);
  try {
    const out = await billing.evaluateDuePolicies();
    const act = (out.actions || []).find((a) => a.subscriber_id === 'sub-exact-future');
    check('sweep: future expiry_at not overridden by stale past expiry_date when due=0', !act);
  } finally { fake2.restore(); }
}

async function testExpireSubscriberAtCutoff() {
  settings.invalidateCache();
  const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
  const pastIso = new Date(Date.now() - 5000).toISOString();
  const activeRenewed = {
    id: 'sub-renewed', username: 'ren1', password: 'pw', connection_type: 'PPPOE', provisioning_mode: 'RADIUS',
    status: 'ACTIVE', suspension_stage: 'NONE', suspension_source: 'NONE', walled_garden: false,
    expiry_date: '2027-03-01', expiry_at: futureIso, auto_suspend_enabled: true, deleted_at: null,
  };
  let fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM billing_policies'), return: { rows: [{ grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1 FOR UPDATE'), return: { rows: [activeRenewed] } },
  ]);
  try {
    const res = await billing.expireSubscriberAtCutoff('sub-renewed', { expectedExpiryAt: pastIso });
    check('expireSubscriberAtCutoff skips already-renewed subscriber', res.skipped === true && /renewed/i.test(res.reason));
    check('expireSubscriberAtCutoff does not mutate renewed subscriber', !fake.calls.some((c) => has(c, 'UPDATE subscribers SET status')));
  } finally { fake.restore(); }

  const dueSub = {
    id: 'sub-cutoff', client_code: 'C-CUT', full_name: 'Cut User', username: 'cut1', password: 'pw',
    connection_type: 'PPPOE', provisioning_mode: 'RADIUS',
    status: 'ACTIVE', suspension_stage: 'WARNING', suspension_source: 'POLICY', walled_garden: false,
    expiry_date: '2027-01-01', expiry_at: pastIso, current_due: 0, auto_suspend_enabled: true, deleted_at: null,
  };
  fake = makeDb([
    ...settingsHandlers,
    { when: (c) => has(c, 'FROM billing_policies'), return: { rows: [{ grace_days: 7, warning_days: 3, auto_suspend: true, isolate_on_suspend: true, enable_walled_garden: true }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1 FOR UPDATE'), return: { rows: [dueSub] } },
    { when: (c) => has(c, 'SELECT COALESCE(SUM(GREATEST(due_amount,0))'), return: { rows: [{ due: 0 }] } },
    { when: (c) => has(c, 'SELECT * FROM subscribers WHERE id=$1'), return: { rows: [dueSub] } },
    { when: (c) => has(c, 'FROM subscribers s LEFT JOIN bandwidth_packages bp'), return: { rows: [dueSub] } },
  ]);
  try {
    const res = await billing.expireSubscriberAtCutoff('sub-cutoff', { expectedExpiryAt: pastIso });
    check('expireSubscriberAtCutoff puts expired subscriber into immediate WALLED_GARDEN', res.ok === true && res.status === 'EXPIRED' && res.stage === 'WALLED_GARDEN' && res.walled_garden === true);
    check('expireSubscriberAtCutoff commits enforcement_outbox', fake.calls.some((c) => has(c, 'INSERT INTO enforcement_outbox')));
  } finally { fake.restore(); }
}

(async () => {
  await testParseBusinessDateTime();
  await testComputeNewExpiryExactTime();
  await testPortalStateExactTimestamp();
  await testEvaluateDuePoliciesImmediateWalledGarden();
  await testExpireSubscriberAtCutoff();
  console.log(`exact-expiry: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
