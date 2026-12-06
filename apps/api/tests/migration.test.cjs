'use strict';
/* Migration mapping/validation helpers: column aliases, SRZone name split,
 * lenient date parsing and status mapping.
 * Run: node tests/migration.test.cjs (requires: pnpm --filter api build first) */
const mig = require('../dist/integrations/migration.js');

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }

// Generic alias matching is case/space/punctuation insensitive.
const g = mig.mapRow({ 'Full Name': 'A B', Login: 'ab@x', Package: 'P1', 'Monthly Bill': '500' }, 'GENERIC');
check('generic full_name alias', g.mapped.full_name === 'A B');
check('generic username alias', g.mapped.username === 'ab@x');
check('generic package alias', g.mapped.package_name === 'P1');
check('generic bill alias', String(g.mapped.monthly_bill) === '500');

// SRZone exports split names and uses auth_password/profile_name.
const s = mig.mapRow({ firstname: 'Md', lastname: 'Tarek', username: 'idc078@tarek', auth_password: '1234', profile_name: 'RSL_20Mbps', expiration: '2026-12-06 10:30:00' }, 'SRZONE');
check('srzon full_name is combined', s.mapped.full_name === 'Md Tarek');
check('srzon password from auth_password', s.mapped.password === '1234');
check('srzon package from profile_name', s.mapped.package_name === 'RSL_20Mbps');
check('srzon expiry mapped', s.mapped.expiry_date === '2026-12-06 10:30:00');

// Lenient dates: ISO, day-first, Excel serial.
check('date ISO', mig.parseDateLoose('2026-12-06') === '2026-12-06');
check('date datetime', mig.parseDateLoose('2026-12-06 10:30:00') === '2026-12-06');
check('date YYYY/MM/DD', mig.parseDateLoose('2026/12/06') === '2026-12-06');
check('date DD/MM/YYYY', mig.parseDateLoose('06/12/2026') === '2026-12-06');
check('date excel serial', /^\d{4}-\d{2}-\d{2}$/.test(String(mig.parseDateLoose(46000))));
check('date empty', mig.parseDateLoose('') === null);

// Status mapping, including SRZone numeric codes.
check('status active', mig.mapStatus('Active', 'GENERIC').status === 'ACTIVE');
check('status suspended', mig.mapStatus('disabled', 'GENERIC').status === 'SUSPENDED');
check('status srzon 1', mig.mapStatus('1', 'SRZONE').status === 'ACTIVE');
check('status srzon 2', mig.mapStatus('2', 'SRZONE').status === 'EXPIRED');
check('status unknown warns', mig.mapStatus('weird', 'GENERIC').recognized === false);

// Detection returns a known preset with a positive score.
const d = mig.detectSource(['login', 'password', 'tariff', 'phone']);
check('detect known source', Object.prototype.hasOwnProperty.call(mig.SOURCE_PRESETS, d.source) && d.score > 0);

// Summary counting.
const sum = mig.summarize([
  { action: 'CREATE', warnings: [] }, { action: 'CREATE', warnings: ['x'] },
  { action: 'SKIP', warnings: [] }, { action: 'ERROR', warnings: [] },
]);
check('summary totals', sum.total === 4 && sum.CREATE === 2 && sum.SKIP === 1 && sum.ERROR === 1 && sum.warnings === 1);

console.log(`migration helpers: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
