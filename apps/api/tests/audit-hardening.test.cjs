'use strict';
/* Pure-logic regressions from the 2026-12 deep audit:
 * hotspot scoping, staff-scope denial, IPv6 IPAM parsing, multi-window FUP,
 * OLT reboot/deauthorize command generation, ExcelJS CSV/serial helpers.
 * Run after `pnpm --filter api build`. */
const hotspot = require('../dist/routes/hotspot.js');
const ipam = require('../dist/routes/ipam.js');
const scope = require('../dist/routes/subscriber-scope.js');
const billing = require('../dist/integrations/billing.js');
const oltProv = require('../dist/integrations/olt-provisioning.js');
const excel = require('../dist/integrations/excel.js');
const helpers = require('../dist/routes/helpers.js');
const usage = require('../dist/integrations/usage.js');

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL:', name); }
}

async function main() {
  // Hotspot voucher ownership (reseller scoping)
  check('unassigned voucher is claimable by a reseller', hotspot.voucherOwnedBy({ reseller_id: null }, 'r1') === true);
  check('own voucher passes', hotspot.voucherOwnedBy({ reseller_id: 'r1' }, 'r1') === true);
  check('other reseller voucher blocked', hotspot.voucherOwnedBy({ reseller_id: 'r2' }, 'r1') === false);
  check('unrestricted staff (null uuid) passes', hotspot.voucherOwnedBy({ reseller_id: 'r2' }, null) === true);

  // Scoped staff denial
  check('AREA-scoped billing operator is scoped', scope.isScopedStaffUser({ user: { role: 'BILLING_OPERATOR', scopeType: 'AREA' } }) === true);
  check('ZONE-scoped technician is scoped', scope.isScopedStaffUser({ user: { role: 'TECHNICIAN', scopeType: 'ZONE' } }) === true);
  check('unscoped billing operator is not scoped', scope.isScopedStaffUser({ user: { role: 'BILLING_OPERATOR', scopeType: 'ALL' } }) === false);
  check('super admin never scoped-denied', scope.isScopedStaffUser({ user: { role: 'SUPER_ADMIN', scopeType: 'AREA' } }) === false);
  check('no user record is not scoped (role guards handle it)', scope.isScopedStaffUser({ user: {} }) === false);

  // IPv6 IPAM parsing
  const v6 = ipam.parseIpv6Cidr('2001:DB8::/48');
  check('IPv6 CIDR parses + lowercases', !!v6 && v6.address === '2001:db8::' && v6.prefix === 48);
  check('IPv4 masquerading as IPv6 pool rejected', ipam.parseIpv6Cidr('10.0.0.0/24') === null);
  check('bogus IPv6 rejected', ipam.parseIpv6Cidr('2001:db8:::1/48') === null);
  check('pool family from cidr', ipam.poolFamilyOf({ cidr: '2001:db8::/48' }) === 'IPv6' && ipam.poolFamilyOf({ cidr: '10.0.0.0/24' }) === 'IPv4');
  check('pool family column wins', ipam.poolFamilyOf({ family: 'IPv6', cidr: '2001:db8::/48' }) === 'IPv6');

  // Multi-window FUP
  const baseSub = { status: 'ACTIVE', suspension_stage: 'NONE', walled_garden: false, fup_exempt: false, data_cap_gb: 100, fup_speed_mbps: 5 };
  const GB = 1e9;
  let d = billing.decideFupState(baseSub, 50 * GB, {});
  check('under monthly cap: no FUP', d.shouldFup === false && d.over === false);
  d = billing.decideFupState({ ...baseSub, fup_daily_cap_gb: 2 }, 50 * GB, { dailyUsedBytes: 3 * GB });
  check('over daily cap: FUP', d.shouldFup === true && d.overDaily === true);
  d = billing.decideFupState({ ...baseSub, fup_weekly_cap_gb: 20 }, 50 * GB, { weeklyUsedBytes: 21 * GB });
  check('over weekly cap: FUP', d.shouldFup === true && d.overWeekly === true);
  d = billing.decideFupState({ ...baseSub, fup_block_after_gb: 80 }, 90 * GB, {});
  check('over block tier: shouldBlock + FUP', d.shouldBlock === true && d.shouldFup === true && d.overBlock === true);
  d = billing.decideFupState({ ...baseSub, fup_rollover_enabled: true, fup_rollover_bytes: 60 * GB }, 120 * GB, {});
  check('rollover raises effective monthly cap', d.effectiveCapBytes === 160 * GB && d.shouldFup === false);
  d = billing.decideFupState({ ...baseSub, fup_rollover_enabled: true, fup_rollover_bytes: 60 * GB }, 161 * GB, {});
  check('past effective cap: FUP', d.shouldFup === true);
  d = billing.decideFupState({ ...baseSub, fup_block_after_gb: 80 }, 90 * GB, { forceAction: 'CLEAR' });
  check('force CLEAR clears block tier too', d.shouldFup === false && d.shouldBlock === false);
  d = billing.decideFupState({ ...baseSub, fup_daily_cap_gb: 2, status: 'EXPIRED' }, 50 * GB, { dailyUsedBytes: 99 * GB });
  check('billing restriction beats daily FUP', d.shouldFup === false && d.billingRestricted === true);
  check('rollover compute caps at one month', usage.computeRolloverBytes(100, 10 * GB) === 90 * GB && usage.computeRolloverBytes(100, 0) === 100 * GB && usage.computeRolloverBytes(100, 500 * GB) === 0);

  // OLT reboot/deauthorize generation
  const req = { board: 0, port: 1, onuId: 3, serial: 'SN1' };
  const rb = oltProv.buildRebootOnuCommands('HUAWEI', req);
  check('Huawei reboot commands', rb.vendor === 'HUAWEI' && rb.commands.some((c) => c.includes('ont reboot 1 3')));
  const db = oltProv.buildDeauthorizeOnuCommands('ZTE', req);
  check('ZTE deauthorize commands', db.commands.some((c) => c.includes('no onu 3')));
  check('SIMULATED reboot is explicit no-op', oltProv.buildRebootOnuCommands('SIMULATED', req).commands.length === 0);
  const gen = oltProv.buildRebootOnuCommands('FIBERHOME', req);
  check('unmapped vendor falls back to reviewed generic', gen.vendor === 'GENERIC' && gen.commands[0].includes('Generic OLT reboot'));

  // Excel helpers
  const aoa = excel.parseCsvText('name,note\r\n"a,b","say ""hi"""\r\nx,y\n');
  check('CSV quoting parses', aoa.length === 3 && aoa[1][0] === 'a,b' && aoa[1][1] === 'say "hi"');
  check('Excel serial 44927 = 2023-01-01', excel.excelSerialToYmd(44927) === '2023-01-01');

  // BDCOM dialect (bench-verified on P3310C, 2026-12-10)
  check('MAC dotted format', oltProv.formatMacDotted('4c:ae:1c:a8:c8:10') === '4cae.1ca8.c810' && oltProv.formatMacDotted('junk') === '');
  const bdAuth = oltProv.buildAuthorizeOnuCommands('BDCOM', { port: 1, onuId: 22, mac: '4c:ae:1c:a8:c8:10' });
  check('BDCOM authorize bind-onu', bdAuth.commands.includes('epon bind-onu mac 4cae.1ca8.c810 22') && bdAuth.commands.includes('interface epon0/1'));
  const bdDeauth = oltProv.buildDeauthorizeOnuCommands('BDCOM', { port: 1, onuId: 22, mac: '4c:ae:1c:a8:c8:10' });
  check('BDCOM deauthorize no bind-onu (mac only, no LLID)', bdDeauth.commands.some((c) => c.includes('no epon bind-onu mac 4cae.1ca8.c810')) && bdAuth.commands.includes('write all'));
  const bdReboot = await oltProv.rebootOnu({ vendor: 'BDCOM', host: '127.0.0.1' }, { port: 1, onuId: 22 }, 'DRY_RUN');
  check('BDCOM reboot explicitly unsupported', bdReboot.ok === false && bdReboot.error === 'unsupported');
  const pon = oltProv.parsePonPort('EPON0/1', null, null);
  check('parsePonPort EPON', pon.board === 0 && pon.port === 1);
  const pon2 = oltProv.parsePonPort('0/1/3', null, null);
  check('parsePonPort slash form', pon2.board === 0 && pon2.port === 1);

  // OLT sanitize: enable_password never leaves the API
  const sanitized = helpers.sanitizeOlt({ name: 'x', password: 'p', enable_password: 'e', snmp_community: 'c' });
  check('sanitizeOlt strips secrets', !('enable_password' in sanitized) && !('password' in sanitized) && sanitized.has_enable_password === true && sanitized.has_password === true);

  // Discovery slot dedupe: renamed device must update the slot row, not duplicate it
  const oltRoutes = require('../dist/routes/olt.js');
  const dupRows = [
    { serial_number: 'EPON01ONU7', status: 'ONLINE', subscriber_id: null, updated_at: '2026-11-14T09:08:44Z' },
    { serial_number: 'EPON01ONU7_Milon', status: 'ONLINE', subscriber_id: null, updated_at: '2026-11-18T12:08:41Z' },
  ];
  check('pickSlotKeeper: exact live serial wins', oltRoutes.pickSlotKeeper(dupRows, 'EPON01ONU7_Milon')?.serial_number === 'EPON01ONU7_Milon');
  check('pickSlotKeeper: linked row wins over unlinked newer', oltRoutes.pickSlotKeeper([
    { serial_number: 'NEW', subscriber_id: 'sub-1', updated_at: '2026-11-14T00:00:00Z' },
    { serial_number: 'OLD', subscriber_id: null, updated_at: '2026-11-19T00:00:00Z' },
  ], 'OTHER')?.serial_number === 'NEW');
  check('pickSlotKeeper: latest wins among unlinked', oltRoutes.pickSlotKeeper(dupRows, 'RENAMED_AGAIN')?.serial_number === 'EPON01ONU7_Milon');
  check('pickSlotKeeper: empty -> null', oltRoutes.pickSlotKeeper([], 'X') === null);

  // IPAM range pools (MikroTik-style start-end ranges)
  const pr = ipam.parsePoolRange('172.30.1.2-172.30.1.254');
  check('parsePoolRange start-end', !!pr && pr.first === pr.lo && pr.last === pr.hi && pr.size === 253 && pr.canonical === '172.30.1.2-172.30.1.254');
  const pc = ipam.parsePoolRange('10.5.6.0/24');
  check('parsePoolRange CIDR delegates', !!pc && pc.lo < pc.first && pc.hi > pc.last && pc.canonical === '10.5.6.0/24');
  check('ipInPoolRange bounds', ipam.ipInPoolRange('172.30.1.84', '172.30.1.2-172.30.1.254') === true && ipam.ipInPoolRange('172.30.1.1', '172.30.1.2-172.30.1.254') === false && ipam.ipInPoolRange('10.5.6.7', '10.5.6.0/24') === true);
  check('parsePoolRange rejects inverted range', ipam.parsePoolRange('10.0.0.9-10.0.0.2') === null);

  // Reconcile decisions (MikroTik used-address sync)
  check('reconcile: free row allocates', ipam.reconcileDecision({ status: 'FREE', subscriber_id: null }, 'sub1', null, '172.30.1.50') === 'allocate');
  check('reconcile: absent row allocates', ipam.reconcileDecision(null, 'sub1', null, '172.30.1.50') === 'allocate');
  check('reconcile: same subscriber already allocated', ipam.reconcileDecision({ status: 'ALLOCATED', subscriber_id: 'sub1' }, 'sub1', '172.30.1.50', '172.30.1.50') === 'already');
  check('reconcile: allocated to other conflicts', ipam.reconcileDecision({ status: 'ALLOCATED', subscriber_id: 'other' }, 'sub1', null, '172.30.1.50') === 'conflict-other');
  check('reconcile: subscriber static IP elsewhere conflicts', ipam.reconcileDecision(null, 'sub1', '10.9.9.9', '172.30.1.50') === 'conflict-subscriber-ip');

    // Mongo backup section helpers (GenieACS dump inside pg_dump backups)
  const mongoBackup = require('../dist/integrations/mongo-backup.js');
  const bundled = mongoBackup.appendMongoSection('SQL;', '{"data":{"devices":[1,2]}}');
  const split = mongoBackup.extractMongoSection(bundled);
  check('mongo section append/extract roundtrip', split.sql === 'SQL;' && split.mongoJson === '{"data":{"devices":[1,2]}}');
  check('extract without marker returns sql only', mongoBackup.extractMongoSection('SQL;').mongoJson === null && mongoBackup.extractMongoSection('SQL;').sql === 'SQL;');

  // MikroTik automation pure helpers
  const mtAuto = require('../dist/integrations/mikrotik-automation.js');
  check('deriveDisplayName strips phone prefix and domain', mtAuto.deriveDisplayName('01874220772@sajol') === 'Sajol' && mtAuto.deriveDisplayName('idc088@rabbi') === 'Rabbi');
  check('deriveDisplayName bare username unchanged', mtAuto.deriveDisplayName('Ac007Sohag') === 'Ac007Sohag');
  check('selectAutoImportPools referenced-only minus excluded', JSON.stringify(mtAuto.selectAutoImportPools([{name:'pool-v777'},{name:'6Mbps'},{name:'Hotspot'}], [{remote_address:'pool-v777'},{remote_address:'6Mbps'}], ['6Mbps'])) === JSON.stringify(['pool-v777']));

console.log(`audit-hardening: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
