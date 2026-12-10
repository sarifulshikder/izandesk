'use strict';
/* NAT log normalize/ingest/lookup with a mocked pool. Run after build. */
const nat = require('../dist/integrations/nat-logs.js');
const db = require('../dist/db/index.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}
const has = (call, frag) => call.sql.includes(frag);

function mockPool() {
  const calls = [];
  const original = db.pool.query;
  db.pool.query = async function (text, params) {
    const call = { sql: String(text).replace(/\s+/g, ' ').trim(), params: params || [] };
    calls.push(call);
    if (has(call, 'FROM subscribers WHERE username')) return { rows: [{ id: 'sub-uuid-1' }] };
    if (has(call, 'FROM subscribers WHERE ip_address')) return { rows: [{ id: 'sub-uuid-2' }] };
    if (has(call, 'INSERT INTO nat_log_records')) return { rows: [], rowCount: 1 };
    if (has(call, 'FROM radacct')) return { rows: [{ radacctid: 7, username: 'u1' }] };
    if (has(call, 'FROM nat_log_records')) return { rows: [{ id: 'n1', public_ip: '203.0.113.9', public_port: 40001 }] };
    if (has(call, 'FROM settings')) return { rows: [] };
    return { rows: [] };
  };
  return { calls, restore: () => { db.pool.query = original; } };
}

async function main() {
  const ok = nat.normalizeNatRecord({ private_ip: '10.0.0.5', private_port: '51000', public_ip: '203.0.113.9', public_port: 40001, protocol: 'udp' });
  check('valid record normalizes', !!ok.record && ok.record.protocol === 'UDP' && ok.record.private_port === 51000);
  check('missing public_ip rejected', !!nat.normalizeNatRecord({ private_ip: '10.0.0.5', public_port: 1 }).error);
  check('out-of-range port rejected', !!nat.normalizeNatRecord({ private_ip: '10.0.0.5', public_ip: '1.2.3.4', public_port: 70000 }).error);
  check('bad timestamp rejected', !!nat.normalizeNatRecord({ private_ip: '10.0.0.5', public_ip: '1.2.3.4', public_port: 5, recorded_at: 'nope' }).error);

  process.env.NAT_LOG_INGEST_TOKEN = 'test-ingest-token-32-chars-long!!';
  check('ingest token accepted', nat.natIngestAuthorized({ headers: { 'x-nat-ingest-token': 'test-ingest-token-32-chars-long!!' } }) === true);
  check('wrong ingest token refused', nat.natIngestAuthorized({ headers: { 'x-nat-ingest-token': 'nope-nope-nope-nope-nope' } }) === false);
  check('missing ingest token refused', nat.natIngestAuthorized({ headers: {} }) === false);
  delete process.env.NAT_LOG_INGEST_TOKEN;
  check('unset env token never authorizes', nat.natIngestAuthorized({ headers: { 'x-nat-ingest-token': 'test-ingest-token-32-chars-long!!' } }) === false);

  const m = mockPool();
  try {
    const res = await nat.ingestNatRecords([
      { private_ip: '10.0.0.5', public_ip: '203.0.113.9', public_port: 40001, username: 'u1' },
      { private_ip: '10.0.0.6', public_ip: '203.0.113.9', public_port: 40002 },
      { private_ip: '', public_ip: '203.0.113.9', public_port: 40003 },
    ]);
    check('ingest inserts valid records', res.inserted === 2);
    check('ingest reports rejected index', res.rejected.length === 1 && res.rejected[0].index === 2);
    const inserts = m.calls.filter((c) => has(c, 'INSERT INTO nat_log_records'));
    check('username resolves subscriber before insert', inserts[0].params.includes('sub-uuid-1'));
    check('private ip resolves subscriber before insert', inserts[1].params.includes('sub-uuid-2'));

    const look = await nat.lookupNatRecords({ publicIp: '203.0.113.9', publicPort: 40001, at: '2026-12-10T10:00:00Z', windowMinutes: 5 });
    check('lookup returns records + radacct sessions', look.records.length === 1 && look.radacct_sessions.length === 1);
    check('lookup window param clamped into SQL params', m.calls.some((c) => has(c, 'FROM nat_log_records') && c.params.includes(5)));
  } finally {
    m.restore();
  }

  console.log(`nat-logs: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
