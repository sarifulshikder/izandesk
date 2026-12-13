/**
 * MikroTik automation job: keeps IzanDesk mirrored with direct API/REST
 * routers without manual button clicks.
 *
 * Per run, per router:
 *  1. Auto-import /ip/pool ranges that PPP profiles reference (minus the
 *     mikrotik.excluded_pools setting, which protects manually-deleted
 *     pools from being resurrected).
 *  2. Reconcile live PPP session IPs into IPAM allocations (existing
 *     conflicts are reported, never overwritten).
 *  3. Auto-discover PPP secrets that have no subscriber record: creates a
 *     flagged subscriber (auto_discovered=true) from the secret's own
 *     profile/password/IP. Flagged accounts are exempt from invoicing and
 *     due-policy enforcement until a human confirms them (clear the flag
 *     via subscriber edit), so automation can never disconnect or bill a
 *     real customer based on a guess. Each discovery raises a NOC alert.
 *
 * Toggles live in Settings (network category, mikrotik.auto_* keys).
 */
import net = require('net');
import { pool } from '../db';
import { getCached } from './settings';
import { emitNocAlert } from './noc-alerts';
import { withSchedulerRun } from './scheduler-observability';
import { tryAcquireSchedulerLock } from './billing';
import { auditLog } from './audit';
import { mikrotikListIpPools, mikrotikListPppProfiles, mikrotikListPppSecrets, mikrotikActiveSessions } from './mikrotik';
import { importMikrotikPoolsForRouter, reconcileMikrotikPoolsForRouter, ipInPoolRange } from '../routes/ipam';

/** Best-effort display name from a PPP username ('0187...@sajol' -> 'Sajol'). */
export function deriveDisplayName(username: string): string {
  const u = String(username || '').trim();
  const afterAt = u.includes('@') ? (u.split('@').pop() || '') : u;
  const cleaned = afterAt.replace(/^[^A-Za-z]+/, '').replace(/[_-]+$/, '').trim();
  if (!cleaned) return u || 'Unknown';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Pool names to auto-import: referenced by some PPP profile's
 * remote-address, minus operator exclusions. Hotspot/DHCP/camera pools
 * are unreferenced by PPP profiles and therefore never auto-imported.
 */
export function selectAutoImportPools(
  pools: Array<{ name: string }>,
  profiles: Array<{ remote_address?: string }>,
  excluded: string[],
): string[] {
  const referenced = new Set((profiles || []).map((p) => String(p?.remote_address || '').trim().toLowerCase()).filter(Boolean));
  const excl = new Set((excluded || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean));
  return (pools || []).map((p) => String(p.name)).filter((n) => referenced.has(n.toLowerCase()) && !excl.has(n.toLowerCase()));
}

async function settingFlag(key: string, def = true): Promise<boolean> {
  try {
    const v = await getCached(key, def);
    return !(v === false || v === 'false' || v === '0' || v === 0);
  } catch { return def; }
}

async function settingList(key: string): Promise<string[]> {
  try {
    const v = await getCached(key, '');
    return String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  } catch { return []; }
}

async function nextDiscoveredClientCode(): Promise<string> {
  const r = await pool.query("SELECT nextval('subscriber_client_code_seq')::int AS n");
  return `IZN-${String(Number(r.rows[0]?.n || 1)).padStart(5, '0')}`;
}

function expiryForPackage(pkg: any): string {
  const d = new Date();
  if (!pkg) { d.setDate(d.getDate() + 30); return d.toISOString().slice(0, 10); }
  const val = Math.max(1, Number(pkg.validity_value || 1));
  const unit = String(pkg.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  if (unit.includes('DAY')) d.setDate(d.getDate() + val);
  else if (unit.includes('WEEK')) d.setDate(d.getDate() + val * 7);
  else if (unit.includes('YEAR')) d.setFullYear(d.getFullYear() + val);
  else d.setMonth(d.getMonth() + val);
  return d.toISOString().slice(0, 10);
}

async function allocateDiscoveredIp(subscriberId: string, ip: string) {
  const pools = (await pool.query("SELECT * FROM ip_pools WHERE family='IPv4'")).rows;
  const p = pools.find((x: any) => ipInPoolRange(ip, String(x.cidr)));
  if (!p) return;
  const ex = (await pool.query('SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2', [p.id, ip])).rows[0];
  if (ex) {
    if (ex.status === 'FREE') {
      await pool.query(`UPDATE ip_addresses SET status='ALLOCATED', subscriber_id=$2, assigned_at=now(), released_at=NULL, updated_at=now() WHERE id=$1`, [ex.id, subscriberId]);
    }
    return;
  }
  await pool.query(`INSERT INTO ip_addresses(pool_id, ip, status, subscriber_id, assigned_at) VALUES($1,$2,'ALLOCATED',$3,now())`, [p.id, ip, subscriberId]);
}

async function discoverOrphanSubscribers(router: any) {
  const created: Array<{ subscriber_id: string; username: string; client_code: string; status: string; ip: string | null }> = [];
  const [secretsRaw, sessionsRaw] = await Promise.all([
    mikrotikListPppSecrets(router).catch(() => [] as any[]),
    mikrotikActiveSessions(router).catch(() => [] as any[]),
  ]);
  const secrets: any[] = Array.isArray(secretsRaw) ? secretsRaw : ((secretsRaw as any)?.secrets || []);
  const sessions: any[] = Array.isArray(sessionsRaw) ? sessionsRaw : ((sessionsRaw as any)?.sessions || []);
  const sessByUser = new Map<string, any>(sessions.map((s: any) => [String(s.name), s]));
  for (const secret of secrets) {
    const username = String(secret.name || '').trim();
    if (!username) continue;
    const service = String(secret.service || '').toLowerCase();
    if (service && service !== 'pppoe' && service !== 'any') continue;
    const exists = (await pool.query('SELECT id FROM subscribers WHERE username=$1 LIMIT 1', [username])).rows[0];
    if (exists) continue;
    const profileName = String(secret.profile || 'default');
    const pkg = (await pool.query('SELECT price, download_mbps, validity_value, validity_unit FROM bandwidth_packages WHERE name=$1 LIMIT 1', [profileName])).rows[0] || null;
    const expiry = expiryForPackage(pkg);
    const sess = sessByUser.get(username);
    const ipRaw = String(sess?.address || secret.remote_address || '').trim();
    const ip = ipRaw && net.isIP(ipRaw) ? ipRaw : null;
    const status = secret.disabled ? 'EXPIRED' : 'ACTIVE';
    let inserted: any = null;
    for (let attempt = 0; attempt < 4 && !inserted; attempt++) {
      try {
        inserted = (await pool.query(`INSERT INTO subscribers(
            client_code, full_name, subscriber_type, connection_type, username, password,
            package_name, bandwidth_mbps, monthly_bill, status, ip_address,
            expiry_date, due_date, auto_suspend_enabled, provisioning_mode, router_id,
            auto_discovered, auto_discovered_at
          ) VALUES($1,$2,'HOME','PPPOE',$3,$4,$5,$6,$7,$8,$9,$10,$10,false,'ROUTER',$11,true,now()) RETURNING *`,
          [await nextDiscoveredClientCode(), deriveDisplayName(username), username, String(secret.password || ''), profileName, pkg?.download_mbps ?? null, pkg?.price ?? null, status, ip, expiry, router.id])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') continue; // client_code race, or the subscriber appeared meanwhile
        throw e;
      }
    }
    if (!inserted) continue;
    if (ip) { try { await allocateDiscoveredIp(inserted.id, ip); } catch { /* best-effort */ } }
    created.push({ subscriber_id: inserted.id, username, client_code: inserted.client_code, status, ip });
    await auditLog({ actor_name: 'mikrotik-automation', actor_role: 'SYSTEM', action: 'SUBSCRIBER_AUTO_DISCOVERED', entity_type: 'subscriber', entity_id: String(inserted.id), details: { username, router: router.name, profile: profileName, ip, live_session: !!sess } }).catch(() => {});
    await emitNocAlert({ severity: 'WARNING', source: 'MIKROTIK-AUTO', title: `Auto-discovered subscriber: ${username}`, message: `PPP secret "${username}" exists on ${router.name} with no IzanDesk subscriber. Created record ${inserted.client_code} (${status}, auto-discovered — exempt from billing/enforcement until confirmed).`, details: { subscriber_id: inserted.id, username, router_id: router.id, ip }, dedupeMinutes: 10080 }).catch(() => {});
  }
  return created;
}

export async function runMikrotikAutomationJob() {
  const fallback = { imported: [] as any[], reconciled: [] as any[], discovered: [] as any[], errors: [] as any[] };
  // Queue workers and the interval fallback can both fire, and a slow router
  // run can overlap the next tick. The lock makes discovery idempotent across
  // API instances (without it, two runs could each create the same subscriber
  // before either commits its auto_discovered flag).
  const locked = await tryAcquireSchedulerLock('mikrotik-automation', 25 * 60 * 1000).catch(() => false);
  if (!locked) return { ...fallback, skipped: 'lock' } as any;
  const out = await withSchedulerRun('mikrotik-automation', async () => {
    const autoImport = await settingFlag('mikrotik.auto_import_pools', true);
    const autoReconcile = await settingFlag('mikrotik.auto_reconcile_addresses', true);
    const autoDiscover = await settingFlag('mikrotik.auto_discover_subscribers', true);
    const excluded = await settingList('mikrotik.excluded_pools');
    const routers = (await pool.query("SELECT * FROM network_routers WHERE integration_mode IN ('API','REST')")).rows;
    const imported: any[] = [];
    const reconciled: any[] = [];
    const discovered: any[] = [];
    const errors: any[] = [];
    for (const router of routers) {
      if (autoImport) {
        try {
          const [{ pools }, profiles] = await Promise.all([
            mikrotikListIpPools(router),
            mikrotikListPppProfiles(router).catch(() => [] as any[]),
          ]);
          const names = selectAutoImportPools(pools, profiles as any[], excluded);
          if (names.length) {
            const r = await importMikrotikPoolsForRouter(router, names, true);
            imported.push({ router: router.name, created: r.created, skipped: r.skipped, generated: r.generated });
          }
        } catch (e: any) { errors.push({ router: router.name, step: 'import', error: String(e?.message || e).slice(0, 200) }); }
      }
      if (autoReconcile) {
        try {
          const results = await reconcileMikrotikPoolsForRouter(router);
          for (const r of results) reconciled.push({ router: router.name, pool: r.pool, matched: r.matched, already: r.already, conflicts: r.conflicts.length, unmatched: r.unmatched.length });
        } catch (e: any) { errors.push({ router: router.name, step: 'reconcile', error: String(e?.message || e).slice(0, 200) }); }
      }
      if (autoDiscover) {
        try {
          const created = await discoverOrphanSubscribers(router);
          discovered.push(...created.map((c) => ({ ...c, router: router.name })));
        } catch (e: any) { errors.push({ router: router.name, step: 'discover', error: String(e?.message || e).slice(0, 200) }); }
      }
    }
    return { imported, reconciled, discovered, errors };
  });
  return out ?? fallback;
}
