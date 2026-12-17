/**
 * Static subscriber IP enforcement for direct API/REST MikroTik routers.
 *
 * Prevents the duplicate-IP failure mode where a PPPoE secret without a
 * remote-address receives an address from the router's dynamic pool that
 * collides with another subscriber's statically assigned IP:
 *   - every router-mode subscriber gets a static IPAM address outside the
 *     router's dynamic /ip/pool ranges (allocated if missing);
 *   - existing static IPs that overlap a dynamic pool range are relocated to
 *     the static band;
 *   - PPP secret remote-address values are compared against the DB and
 *     repaired with a targeted update (never touching profile/password);
 *   - active sessions on the wrong IP (or holding another subscriber's static
 *     IP) are disconnected so they reconnect with the correct address.
 *
 * Runs as part of the scheduled MikroTik automation job and is idempotent:
 * when everything matches it only performs the initial reads.
 */
import net = require('net');
import { pool } from '../db';
import { emitNocAlert } from './noc-alerts';
import { auditLog } from './audit';
import {
  mikrotikActiveSessions,
  mikrotikDisconnectPppUser,
  mikrotikListIpPools,
  mikrotikListPppSecrets,
  mikrotikSetPppSecretRemoteAddresses,
} from './mikrotik';
import {
  ensureSubscriberStaticIp,
  ipInAnyPoolRange,
  relocateSubscriberStaticIp,
} from '../routes/ipam';

function normalizeIp(v: any): string | null {
  const s = String(v ?? '').trim();
  if (!s || !net.isIP(s)) return null;
  return s;
}

function sessionList(raw: any): any[] {
  return Array.isArray(raw) ? raw : (Array.isArray(raw?.sessions) ? raw.sessions : []);
}

export async function enforceStaticIpsForRouter(router: any) {
  const result: {
    router: string;
    router_id: string;
    allocated: Array<{ username: string; ip: string }>;
    relocated: Array<{ username: string; from: string; to: string }>;
    secrets_fixed: Array<{ username: string; from: string; to: string }>;
    sessions_disconnected: Array<{ username: string; reason: string; removed: number }>;
    unresolved_duplicates: Array<{ address: string; usernames: string[] }>;
    errors: Array<{ username?: string; step: string; error: string }>;
  } = {
    router: String(router?.name || ''),
    router_id: String(router?.id || ''),
    allocated: [],
    relocated: [],
    secrets_fixed: [],
    sessions_disconnected: [],
    unresolved_duplicates: [],
    errors: [],
  };

  const [secretsRaw, activeRaw, poolInfo] = await Promise.all([
    mikrotikListPppSecrets(router),
    mikrotikActiveSessions(router),
    mikrotikListIpPools(router),
  ]);
  const secrets: any[] = Array.isArray(secretsRaw) ? secretsRaw : [];
  const sessions = sessionList(activeRaw);
  const secretByName = new Map<string, any>(secrets.map((s: any) => [String(s.name || ''), s]));
  const dynamicRanges: string[] = (poolInfo?.pools || [])
    .flatMap((p: any) => p.ranges || [])
    .map((x: any) => String(x || '').trim())
    .filter(Boolean);

  const subs: any[] = (await pool.query(
    `SELECT s.* FROM subscribers s
     WHERE s.router_id=$1 AND UPPER(COALESCE(s.provisioning_mode,''))='ROUTER'
       AND UPPER(COALESCE(s.connection_type,'')) NOT IN ('HOTSPOT','DHCP')
       AND COALESCE(s.username,'')<>''
     ORDER BY s.created_at ASC`,
    [router.id],
  )).rows;

  // 1. Ensure every managed subscriber has a static IP outside the dynamic pool.
  for (const sub of subs) {
    const username = String(sub.username || '').trim();
    const status = String(sub.status || '').toUpperCase();
    const hasSecret = secretByName.has(username);
    const currentIp = normalizeIp(sub.ip_address);

    if (!currentIp) {
      if (!(hasSecret || status === 'ACTIVE' || status === 'PENDING')) continue;
      try {
        const r = await ensureSubscriberStaticIp(String(sub.id), { router, dynamicRanges, poolRangesKnown: true });
        if (r.ip) {
          sub.ip_address = r.ip;
          if (r.allocated) result.allocated.push({ username, ip: r.ip });
        } else {
          result.errors.push({ username, step: 'allocate', error: String(r.reason || 'no static IP available') });
        }
      } catch (e: any) {
        result.errors.push({ username, step: 'allocate', error: String(e?.message || e).slice(0, 200) });
      }
    } else if (ipInAnyPoolRange(currentIp, dynamicRanges)) {
      try {
        const r = await relocateSubscriberStaticIp(String(sub.id), { router, dynamicRanges, poolRangesKnown: true });
        if (r.moved && r.ip) {
          sub.ip_address = r.ip;
          result.relocated.push({ username, from: String(r.old_ip || currentIp), to: r.ip });
        } else {
          result.errors.push({ username, step: 'relocate', error: String(r.reason || 'could not relocate IP out of dynamic pool') });
        }
      } catch (e: any) {
        result.errors.push({ username, step: 'relocate', error: String(e?.message || e).slice(0, 200) });
      }
    }
  }

  // 2. Repair PPP secret remote-address without touching profile/password.
  const updates: Array<{ username: string; ip: string | null }> = [];
  for (const sub of subs) {
    const username = String(sub.username || '').trim();
    const sec = secretByName.get(username);
    if (!sec) continue;
    const ip = normalizeIp(sub.ip_address);
    const current = String(sec.remote_address || '').trim();
    if (ip) {
      if (current !== ip) updates.push({ username, ip });
    } else if (['ACTIVE', 'PENDING'].includes(String(sub.status || '').toUpperCase()) && current) {
      // Allocation failed / no static IP: clear a stale pinned address instead
      // of leaving the secret on someone else's static IP.
      updates.push({ username, ip: null });
    }
  }
  if (updates.length) {
    try {
      const synced = await mikrotikSetPppSecretRemoteAddresses(router, updates);
      result.secrets_fixed.push(...(synced.changed || []));
      for (const err of synced.errors || []) result.errors.push({ step: 'sync_secret', error: err });
    } catch (e: any) {
      result.errors.push({ step: 'sync_secrets', error: String(e?.message || e).slice(0, 200) });
    }
  }

  // 3. Disconnect sessions on wrong addresses / colliding with a static owner.
  const expectedByUser = new Map<string, string>();
  const usersByIp = new Map<string, string[]>();
  for (const sub of subs) {
    const username = String(sub.username || '').trim();
    const ip = normalizeIp(sub.ip_address);
    if (!username || !ip) continue;
    expectedByUser.set(username, ip);
    const arr = usersByIp.get(ip) || [];
    arr.push(username);
    usersByIp.set(ip, arr);
  }
  const duplicateIps = new Set<string>();
  for (const [ip, users] of usersByIp) {
    if (users.length > 1) {
      duplicateIps.add(ip);
      result.unresolved_duplicates.push({ address: ip, usernames: users });
    }
  }
  const ownerByIp = new Map<string, string>();
  for (const [ip, users] of usersByIp) {
    if (!duplicateIps.has(ip) && users.length === 1) ownerByIp.set(ip, users[0]);
  }

  const toDisconnect = new Map<string, string>();
  for (const sess of sessions) {
    const name = String(sess?.name || '').trim();
    const addr = String(sess?.address || '').trim();
    if (!name) continue;
    const expected = expectedByUser.get(name);
    if (expected && addr && addr !== expected) {
      toDisconnect.set(name, `session on wrong IP ${addr}; expected static IP ${expected}`);
      continue;
    }
    const owner = addr ? ownerByIp.get(addr) : null;
    if (owner && owner !== name) {
      toDisconnect.set(name, `session holds static IP ${addr} owned by ${owner}`);
    }
  }
  // Report duplicate active sessions that will not be resolved by the
  // disconnects above (e.g. both sessions have no static owner).
  const activeByIp = new Map<string, string[]>();
  for (const sess of sessions) {
    const name = String(sess?.name || '').trim();
    const addr = String(sess?.address || '').trim();
    if (!name || !addr) continue;
    const arr = activeByIp.get(addr) || [];
    arr.push(name);
    activeByIp.set(addr, arr);
  }
  for (const [ip, names] of activeByIp) {
    if (names.length < 2 || duplicateIps.has(ip)) continue;
    const remaining = names.filter((n) => !toDisconnect.has(n));
    if (remaining.length > 1) result.unresolved_duplicates.push({ address: ip, usernames: remaining });
  }

  for (const [username, reason] of toDisconnect) {
    try {
      const d = await mikrotikDisconnectPppUser(router, username);
      result.sessions_disconnected.push({ username, reason, removed: Number(d?.removed || 0) });
    } catch (e: any) {
      result.errors.push({ username, step: 'disconnect', error: String(e?.message || e).slice(0, 200) });
    }
  }

  const changed = result.allocated.length + result.relocated.length + result.secrets_fixed.length + result.sessions_disconnected.length;
  if (changed || result.errors.length || result.unresolved_duplicates.length) {
    const summary = {
      router: result.router,
      allocated: result.allocated,
      relocated: result.relocated,
      secrets_fixed: result.secrets_fixed,
      sessions_disconnected: result.sessions_disconnected,
      unresolved_duplicates: result.unresolved_duplicates,
      errors: result.errors,
    };
    await auditLog({
      actor_name: 'mikrotik-automation',
      actor_role: 'SYSTEM',
      action: 'PPP_STATIC_IP_ENFORCED',
      entity_type: 'router',
      entity_id: String(router.id),
      details: {
        router: result.router,
        allocated: result.allocated.length,
        relocated: result.relocated.length,
        secrets_fixed: result.secrets_fixed.length,
        sessions_disconnected: result.sessions_disconnected.length,
        unresolved_duplicates: result.unresolved_duplicates.length,
        errors: result.errors.length,
      },
    }).catch(() => {});
    const severity = (result.errors.length || result.unresolved_duplicates.length) ? 'WARNING' : 'INFO';
    const parts: string[] = [];
    if (result.allocated.length) parts.push(`allocated ${result.allocated.length} static IP(s)`);
    if (result.relocated.length) parts.push(`relocated ${result.relocated.length} out of dynamic pool`);
    if (result.secrets_fixed.length) parts.push(`synced ${result.secrets_fixed.length} PPP secret(s)`);
    if (result.sessions_disconnected.length) parts.push(`disconnected ${result.sessions_disconnected.length} wrong-IP session(s)`);
    if (result.unresolved_duplicates.length) parts.push(`${result.unresolved_duplicates.length} unresolved duplicate(s)`);
    if (result.errors.length) parts.push(`${result.errors.length} error(s)`);
    await emitNocAlert({
      severity,
      source: 'MIKROTIK-AUTO',
      title: `Static IP enforcement: ${router.name}`,
      message: `Router ${router.name}: ${parts.join('; ') || 'no changes'}.`,
      details: summary,
      dedupeMinutes: 30,
    }).catch(() => {});
  }

  return result;
}
