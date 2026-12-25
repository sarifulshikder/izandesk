'use strict';
/* Regression tests for the hotspot captive-portal login (voucher + mobile/PIN):
 *  - voucher validation: unknown / cancelled / expired / first-use activation /
 *    reusable-until-expiry
 *  - mobile+PIN validation: unknown phone, wrong PIN, correct PIN, suspended,
 *    account expiry, and that the same message hides which numbers exist
 *  - MAC normalisation
 * Run: node tests/hotspot-portal.test.cjs (requires: pnpm --filter api build first) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'izandesk-test-secret-change-me';
const bcrypt = require('bcrypt');
const hp = require('../dist/integrations/hotspot-portal.js');
const db = require('../dist/db/index.js');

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

const future = new Date(Date.now() + 24 * 3600_000).toISOString();
const past = new Date(Date.now() - 3600_000).toISOString();
const PIN = 'test1234';
const PIN_HASH = bcrypt.hashSync(PIN, 10);

function macTests() {
  check('mac: lowercase colon form preserved', hp.normalizeMac('AA:BB:CC:DD:EE:FF') === 'aa:bb:cc:dd:ee:ff');
  check('mac: dash/space separators normalised', hp.normalizeMac('aa-bb-cc-dd-ee-ff') === 'aa:bb:cc:dd:ee:ff');
  check('mac: garbage left as-is', hp.normalizeMac('not-a-mac') === 'not-a-mac');
}

async function voucherTests() {
  // Unknown code
  let fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [] } }]);
  try {
    const r = await hp.validateVoucherForLogin('NOPE');
    check('voucher: unknown code rejected', r.ok === false && r.code === 'invalid_voucher');
  } finally { fake.restore(); }

  // Cancelled
  fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v4', code: 'JKL', status: 'CANCELLED' }] } }]);
  try {
    const r = await hp.validateVoucherForLogin('JKL');
    check('voucher: cancelled rejected', r.ok === false && r.code === 'cancelled');
  } finally { fake.restore(); }

  // Expired (also marks the row EXPIRED)
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v3', code: 'GHI', status: 'ACTIVE', activated_at: past, expires_at: past }] } },
    { when: (c) => has(c, "SET status='EXPIRED'"), return: { rows: [] } },
  ]);
  try {
    const r = await hp.validateVoucherForLogin('GHI');
    check('voucher: expired rejected', r.ok === false && r.code === 'expired_voucher');
    check('voucher: expired row marked EXPIRED', fake.calls.some((c) => has(c, "SET status='EXPIRED'")));
  } finally { fake.restore(); }

  // Unsold stock (AVAILABLE) must not be redeemable
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v0', code: 'FREE', status: 'AVAILABLE', activated_at: null, expires_at: null, duration_hours: 24, package_name: 'hs888' }] } },
  ]);
  try {
    const r = await hp.validateVoucherForLogin('FREE');
    check('voucher: unsold AVAILABLE stock rejected', r.ok === false && r.code === 'voucher_not_active');
  } finally { fake.restore(); }

  // Manually expired (EXPIRED status, even without expires_at) is rejected
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v5', code: 'MANUAL', status: 'EXPIRED', activated_at: null, expires_at: null, duration_hours: 24, package_name: 'hs888' }] } },
  ]);
  try {
    const r = await hp.validateVoucherForLogin('MANUAL');
    check('voucher: manually expired rejected', r.ok === false && r.code === 'expired_voucher');
  } finally { fake.restore(); }

  // First use activates and starts the validity window
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v1', code: 'ABC', status: 'SOLD', activated_at: null, expires_at: null, duration_hours: 24, package_name: 'hs888', plan_name: '1 Day' }] } },
    { when: (c) => has(c, "SET status='ACTIVE'"), return: { rows: [] } },
  ]);
  try {
    const r = await hp.validateVoucherForLogin('ABC');
    check('voucher: first use accepted', r.ok === true && r.auth_type === 'VOUCHER' && r.voucher_id === 'v1');
    check('voucher: first use profile from package', r.profile === 'hs888');
    check('voucher: session label never contains the code', typeof r.label === 'string' && !r.label.includes('ABC'));
    const act = fake.calls.find((c) => has(c, "SET status='ACTIVE'"));
    check('voucher: first use stamps activation + expiry', !!act && has(act, 'activated_at=now()') && has(act, "status='SOLD'"));
  } finally { fake.restore(); }

  // Reusable until expiry: already-active, still valid -> allowed, no re-activation
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_vouchers'), return: { rows: [{ id: 'v2', code: 'DEF', status: 'ACTIVE', activated_at: past, expires_at: future, duration_hours: 24, package_name: 'hs888' }] } },
  ]);
  try {
    const r = await hp.validateVoucherForLogin('DEF');
    check('voucher: reusable re-login accepted', r.ok === true && r.voucher_id === 'v2');
    check('voucher: reusable re-login does not re-activate', !fake.calls.some((c) => has(c, "SET status='ACTIVE'")));
    check('voucher: reusable keeps existing expiry', r.expires_at && new Date(r.expires_at).getTime() > Date.now());
  } finally { fake.restore(); }
}

async function mobileTests() {
  const user = { id: 'u1', phone: '01700000000', pin_hash: PIN_HASH, name: 'Test', profile: 'hs888', plan_name: 'Plan', status: 'ACTIVE', valid_until: null };

  // Unknown phone
  let fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [] } }]);
  try {
    const r = await hp.validateMobilePinForLogin('01999999999', PIN, {});
    check('mobile: unknown phone rejected', r.ok === false && r.code === 'invalid_credentials');
  } finally { fake.restore(); }

  // Wrong PIN — rejected, and shares the unknown-phone message (no enumeration)
  fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [user] } }]);
  try {
    const r = await hp.validateMobilePinForLogin('01700000000', 'wrong-pin', {});
    check('mobile: wrong PIN rejected', r.ok === false && r.code === 'invalid_credentials');
  } finally { fake.restore(); }
  const unknownMsg = (await (function () {
    const f = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [] } }]);
    return hp.validateMobilePinForLogin('01999999999', PIN, {}).finally(() => f.restore());
  })());
  const wrongMsg = (await (function () {
    const f = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [user] } }]);
    return hp.validateMobilePinForLogin('01700000000', 'wrong-pin', {}).finally(() => f.restore());
  })());
  check('mobile: unknown-phone and wrong-PIN share one message', !!unknownMsg && unknownMsg.error === wrongMsg.error);

  // Correct PIN
  fake = makeDb([
    { when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [user] } },
    { when: (c) => has(c, 'UPDATE hotspot_portal_users'), return: { rows: [] } },
  ]);
  try {
    const r = await hp.validateMobilePinForLogin('01700000000', PIN, { mac: 'AA:BB:CC:DD:EE:FF', ip: '172.31.1.5' });
    check('mobile: correct PIN accepted', r.ok === true && r.auth_type === 'MOBILE' && r.portal_user_id === 'u1');
    check('mobile: profile from registry', r.profile === 'hs888');
    check('mobile: phone echoed', r.phone === '01700000000');
    const upd = fake.calls.find((c) => has(c, 'UPDATE hotspot_portal_users'));
    check('mobile: last-login + mac/ip recorded', !!upd && has(upd, 'last_login_at=now()') && has(upd, 'last_mac=') && has(upd, 'last_ip='));
  } finally { fake.restore(); }

  // Suspended
  fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [{ ...user, status: 'SUSPENDED' }] } }]);
  try {
    const r = await hp.validateMobilePinForLogin('01700000000', PIN, {});
    check('mobile: suspended rejected', r.ok === false && r.code === 'suspended');
  } finally { fake.restore(); }

  // Account expired (valid_until in the past)
  fake = makeDb([{ when: (c) => has(c, 'FROM hotspot_portal_users'), return: { rows: [{ ...user, valid_until: past }] } }]);
  try {
    const r = await hp.validateMobilePinForLogin('01700000000', PIN, {});
    check('mobile: expired account rejected', r.ok === false && r.code === 'account_expired');
  } finally { fake.restore(); }
}

(async () => {
  macTests();
  await voucherTests();
  await mobileTests();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
