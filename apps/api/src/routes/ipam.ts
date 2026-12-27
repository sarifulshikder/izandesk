import { Router } from 'express';
import net = require('net');
import { pool } from '../db';
import { asyncHandler, hasNetworkRead, hasNetworkWrite } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';
import { mikrotikSyncPppSecret, mikrotikListIpPools, mikrotikListPppProfiles, mikrotikActiveSessions, mikrotikListPppSecrets } from '../integrations/mikrotik';
import { getCached, invalidateCache } from '../integrations/settings';

/**
 * IP address management (IPAM).
 *
 * Pools hold an operator-defined CIDR; individual addresses track allocation
 * to subscribers. Rows are kept after release (status RELEASED) so allocation
 * history survives, and allocation syncs `subscribers.ip_address` so RADIUS /
 * MikroTik provisioning keeps using the same field it always did.
 */
const router: Router = Router();

let _ipamSchemaOk = false;
async function ensureIpamSchema() {
  if (_ipamSchemaOk) return;
  await pool.query(`
    ALTER TABLE ip_pools ADD COLUMN IF NOT EXISTS mikrotik_pool_name text;
    ALTER TABLE ip_pools ADD COLUMN IF NOT EXISTS pool_type text NOT NULL DEFAULT 'GENERIC';
    ALTER TABLE ip_pools ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'MANUAL';
    ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
    ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS last_seen_source text;
    ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS hostname text;
    CREATE TABLE IF NOT EXISTS ipam_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      pool_id uuid REFERENCES ip_pools(id) ON DELETE SET NULL,
      address_id uuid REFERENCES ip_addresses(id) ON DELETE SET NULL,
      ip text,
      action text NOT NULL,
      actor_id uuid,
      actor_name text,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_ipam_events_created_at ON ipam_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ipam_events_ip ON ipam_events(ip);
    CREATE INDEX IF NOT EXISTS idx_ip_addresses_status ON ip_addresses(status);
    CREATE INDEX IF NOT EXISTS idx_ip_addresses_last_seen ON ip_addresses(last_seen_at DESC);
  `).catch(() => {});
  _ipamSchemaOk = true;
}
router.use((_req, _res, next) => { ensureIpamSchema().then(() => next()).catch(next); });

/** After an IP allocation change, push the new remote-address to the
 *  subscriber's directly-managed MikroTik (API/REST mode) so the next PPP
 *  login uses it. Best-effort: the DB state is already committed and the
 *  next provisioning sync (edit/renew/audit-fix) will retry. */
async function getAllIpv4Pools() {
  return (await pool.query(`SELECT * FROM ip_pools WHERE family='IPv4' ORDER BY created_at ASC`)).rows;
}
function izPoolsForMikrotikName(izPools: any[], mtPool: any) {
  const mtName = String(mtPool?.name || '').toLowerCase();
  return izPools.filter((p) => {
    const izName = String(p.name || '').toLowerCase();
    const mk = String(p.mikrotik_pool_name || '').toLowerCase();
    if (mk && mtName && mk === mtName) return true;
    if (mtName && izName === mtName) return true;
    if (mtName && new RegExp(`^${mtName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`).test(izName)) return true;
    return false;
  });
}

async function ipamEvent(evt: { pool_id?: string|null; address_id?: string|null; ip?: string|null; action: string; req?: any; details?: any }) {
  await ensureIpamSchema();
  await pool.query(`INSERT INTO ipam_events(pool_id,address_id,ip,action,actor_id,actor_name,details) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [evt.pool_id || null, evt.address_id || null, evt.ip || null, evt.action, evt.req?.user?.id || null, evt.req?.user?.name || evt.req?.user?.email || null, JSON.stringify(evt.details || {})]).catch(() => {});
}

async function resyncSubscriberIp(subscriberId: string) {
  try {
    const sub = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
    if (!sub?.router_id || String(sub.provisioning_mode || '').toUpperCase() !== 'ROUTER') return;
    if (String(sub.connection_type || '').toUpperCase() === 'HOTSPOT') return;
    const router = (await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id])).rows[0];
    if (!router || !['API', 'REST'].includes(String(router.integration_mode || '').toUpperCase())) return;
    await mikrotikSyncPppSecret(router, sub);
  } catch { /* best-effort; DB state is authoritative */ }
}

function guardRead(req: any, res: any) {
  if (hasNetworkRead(req)) return true;
  res.status(403).json({ message: 'Network access is restricted to staff accounts' });
  return false;
}
function guardWrite(req: any, res: any) {
  if (hasNetworkWrite(req)) return true;
  res.status(403).json({ message: 'IPAM changes require SUPER_ADMIN or NOC_ENGINEER' });
  return false;
}

function ipv4ToInt(ip: string): number | null {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}
function intToIpv4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}
/** Parse `a.b.c.d/prefix` into the usable host range. Network/broadcast are excluded for /30 and larger. */
export function parseIpv4Cidr(cidr: string) {
  const m = String(cidr || '').trim().match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  if (!m) return null;
  const base = ipv4ToInt(m[1]);
  const prefix = Number(m[2]);
  if (base === null || prefix < 1 || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const network = base - (base % size);
  const broadcast = network + size - 1;
  const first = prefix >= 31 ? network : network + 1;
  const last = prefix >= 31 ? broadcast : broadcast - 1;
  return { network, broadcast, first, last, prefix, size, networkIp: intToIpv4(network) };
}
/** Parse an IPv6 CIDR for pool definitions. Ranges are never enumerated
 *  (a /48 is astronomically large); entries are added manually or as
 *  delegated prefixes via POST /pools/:id/addresses. */
export function parseIpv6Cidr(cidr: string) {
  const m = String(cidr || '').trim().match(/^([0-9a-fA-F:]+)\/(\d{1,3})$/);
  if (!m || !net.isIPv6(m[1])) return null;
  const prefix = Number(m[2]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
  return { address: m[1].toLowerCase(), prefix };
}
export function poolFamilyOf(pool: any): 'IPv4' | 'IPv6' {
  const f = String(pool?.family || (String(pool?.cidr || '').includes(':') ? 'IPv6' : 'IPv4')).toUpperCase();
  return f === 'IPV6' ? 'IPv6' : 'IPv4';
}

function ipInCidr(ip: string, cidr: string): boolean {
  const n = ipv4ToInt(ip);
  const c = parseIpv4Cidr(cidr);
  if (n === null || !c) return false;
  return n >= c.network && n <= c.broadcast;
}

/**
 * Parse a pool definition as either CIDR (`10.0.0.0/24`) or an explicit
 * start-end range (`10.0.0.2-10.0.0.254`, the MikroTik pool format) or a
 * single address. Returns host bounds (first/last for generation),
 * containment bounds (lo/hi), and the canonical stored text.
 */
export function parsePoolRange(v: string): { first: number; last: number; lo: number; hi: number; size: number; canonical: string } | null {
  const t = String(v || '').trim();
  const rm = t.match(/^(\d{1,3}(?:\.\d{1,3}){3})-(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (rm) {
    const a = ipv4ToInt(rm[1]), b = ipv4ToInt(rm[2]);
    if (a === null || b === null || b < a) return null;
    return { first: a, last: b, lo: a, hi: b, size: b - a + 1, canonical: `${intToIpv4(a)}-${intToIpv4(b)}` };
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(t)) {
    const a = ipv4ToInt(t);
    if (a === null) return null;
    return { first: a, last: a, lo: a, hi: a, size: 1, canonical: intToIpv4(a) };
  }
  const c = parseIpv4Cidr(t);
  if (!c) return null;
  return { first: c.first, last: c.last, lo: c.network, hi: c.broadcast, size: c.size, canonical: `${c.networkIp}/${c.prefix}` };
}

export function ipInPoolRange(ip: string, poolCidr: string): boolean {
  const n = ipv4ToInt(ip);
  const r = parsePoolRange(poolCidr);
  return n !== null && !!r && n >= r.lo && n <= r.hi;
}

/** True when `ip` falls inside any of the supplied RouterOS pool ranges. */
export function ipInAnyPoolRange(ip: string, ranges: string[]): boolean {
  return (Array.isArray(ranges) ? ranges : []).some((r) => ipInPoolRange(String(ip || '').trim(), String(r || '').trim()));
}

/** Live RouterOS /ip/pool ranges configured on a direct router. These are
 *  dynamic assignment ranges; subscriber static IPs must stay outside them so
 *  a pool-assigned session can never collide with a statically assigned user. */
async function loadRouterDynamicRanges(router: any): Promise<{ ranges: string[]; known: boolean }> {
  if (!router || !['API', 'REST'].includes(String(router.integration_mode || '').toUpperCase())) return { ranges: [], known: false };
  try {
    const { pools } = await mikrotikListIpPools(router);
    const ranges = (pools || []).flatMap((p: any) => p.ranges || []).map((x: any) => String(x || '').trim()).filter(Boolean);
    return { ranges, known: true };
  } catch {
    return { ranges: [], known: false };
  }
}

function sortFreeCandidates(rows: any[], preferLowest: boolean): any[] {
  return rows.slice().sort((a: any, b: any) => {
    const ai = ipv4ToInt(String(a.ip || '')) ?? 0;
    const bi = ipv4ToInt(String(b.ip || '')) ?? 0;
    return preferLowest ? ai - bi : bi - ai;
  });
}

/** FREE IPAM rows on the subscriber's router pool(s) that are not covered by
 *  the router's dynamic pool ranges. When the router cannot be queried we
 *  prefer the highest addresses, which keeps new static allocations in the
 *  upper band until the router state is known again. */
async function collectStaticIpCandidates(router: any, dynamicRanges: string[], poolRangesKnown: boolean, excludeIps: Set<string> = new Set()) {
  const pools = (await pool.query(
    `SELECT * FROM ip_pools WHERE family='IPv4' AND is_active=true AND (router_id=$1 OR router_id IS NULL)
     ORDER BY CASE WHEN router_id=$1 THEN 0 ELSE 1 END, created_at ASC`,
    [router.id])).rows;
  const candidates: Array<{ id: string; ip: string; pool_id: string }> = [];
  const seen = new Set<string>();
  const excluded = String((await getCached('mikrotik.excluded_pools', '').catch(() => '')) || '').split(/[\n,]/).map(s=>s.trim().toLowerCase()).filter(Boolean);
  for (const p of pools) {
    if (excluded.includes(String(p.name||'').toLowerCase())) continue;
    const rows = (await pool.query(`SELECT id, ip FROM ip_addresses WHERE pool_id=$1 AND status='FREE'`, [p.id])).rows;
    const eligible = rows.filter((r: any) => {
      const ip = String(r.ip || '').trim();
      if (!ip || seen.has(ip) || excludeIps.has(ip)) return false;
      return !ipInAnyPoolRange(ip, dynamicRanges);
    });
    for (const r of sortFreeCandidates(eligible, poolRangesKnown)) {
      const ip = String(r.ip || '').trim();
      if (seen.has(ip)) continue;
      seen.add(ip);
      candidates.push({ id: String(r.id), ip, pool_id: String(p.id) });
    }
  }
  return candidates;
}

/** Assign a free static IPAM address (outside the RouterOS dynamic pool band)
 *  to a direct-router subscriber that has none. Transactional: locks the
 *  subscriber row and claims a still-FREE IP row atomically so two
 *  concurrent creations can never be handed the same address. */
export async function ensureSubscriberStaticIp(
  subscriberId: string,
  opts: { router?: any; dynamicRanges?: string[]; poolRangesKnown?: boolean } = {},
): Promise<{ allocated: boolean; ip: string | null; pool_id?: string; reason?: string }> {
  const sid = String(subscriberId || '').trim();
  if (!sid) return { allocated: false, ip: null, reason: 'missing_subscriber' };
  const sub = (await pool.query('SELECT id, ip_address, router_id, provisioning_mode, connection_type FROM subscribers WHERE id=$1', [sid])).rows[0];
  if (!sub) return { allocated: false, ip: null, reason: 'not_found' };
  const existing = String(sub.ip_address || '').trim();
  if (existing && net.isIP(existing)) return { allocated: false, ip: existing, reason: 'already_assigned' };
  if (['HOTSPOT', 'DHCP'].includes(String(sub.connection_type || '').toUpperCase())) return { allocated: false, ip: null, reason: 'not_ppp_connection' };
  if (String(sub.provisioning_mode || '').toUpperCase() !== 'ROUTER' || !sub.router_id) return { allocated: false, ip: null, reason: 'not_router_mode' };
  let router = opts.router;
  if (!router) router = (await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id])).rows[0] || null;
  if (!router || !['API', 'REST'].includes(String(router.integration_mode || '').toUpperCase())) return { allocated: false, ip: null, reason: 'not_direct_router' };
  let dynamicRanges = opts.dynamicRanges;
  let poolRangesKnown = opts.poolRangesKnown;
  if (!dynamicRanges) {
    const loaded = await loadRouterDynamicRanges(router);
    dynamicRanges = loaded.ranges;
    poolRangesKnown = loaded.known;
  }
  if (poolRangesKnown === undefined) poolRangesKnown = true;
  const candidates = await collectStaticIpCandidates(router, dynamicRanges, poolRangesKnown);
  if (!candidates.length) return { allocated: false, ip: null, reason: 'no_free_static_ip' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = (await client.query('SELECT id, ip_address FROM subscribers WHERE id=$1 FOR UPDATE', [sid])).rows[0];
    if (!locked) { await client.query('ROLLBACK'); return { allocated: false, ip: null, reason: 'not_found' }; }
    const lockedIp = String(locked.ip_address || '').trim();
    if (lockedIp && net.isIP(lockedIp)) { await client.query('COMMIT'); return { allocated: false, ip: lockedIp, reason: 'already_assigned' }; }
    for (const cand of candidates) {
      const other = (await client.query('SELECT 1 FROM subscribers WHERE ip_address=$1 AND id<>$2 LIMIT 1', [cand.ip, sid])).rows[0];
      if (other) continue;
      const claimed = (await client.query(
        `UPDATE ip_addresses SET status='ALLOCATED', subscriber_id=$2, assigned_at=now(), released_at=NULL,
           note=COALESCE(note, 'Auto-assigned static IP'), updated_at=now()
         WHERE id=$1 AND status='FREE' RETURNING *`, [cand.id, sid])).rows[0];
      if (!claimed) continue;
      await client.query('UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1', [sid, claimed.ip]);
      await client.query('COMMIT');
      return { allocated: true, ip: String(claimed.ip), pool_id: cand.pool_id };
    }
    await client.query('ROLLBACK');
    return { allocated: false, ip: null, reason: 'no_free_static_ip' };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Move a subscriber whose current IP overlaps the router's dynamic pool into
 *  a free static-band address. Releases the old IPAM row (when owned by this
 *  subscriber) and claims the new one in one transaction. */
export async function relocateSubscriberStaticIp(
  subscriberId: string,
  opts: { router?: any; dynamicRanges?: string[]; poolRangesKnown?: boolean } = {},
): Promise<{ moved: boolean; old_ip: string | null; ip: string | null; reason?: string }> {
  const sid = String(subscriberId || '').trim();
  if (!sid) return { moved: false, old_ip: null, ip: null, reason: 'missing_subscriber' };
  const sub = (await pool.query('SELECT id, ip_address, router_id, provisioning_mode FROM subscribers WHERE id=$1', [sid])).rows[0];
  if (!sub) return { moved: false, old_ip: null, ip: null, reason: 'not_found' };
  const oldIp = String(sub.ip_address || '').trim();
  if (!oldIp || !net.isIP(oldIp)) {
    const r = await ensureSubscriberStaticIp(sid, opts);
    return { moved: r.allocated, old_ip: oldIp || null, ip: r.ip, reason: r.reason };
  }
  if (String(sub.provisioning_mode || '').toUpperCase() !== 'ROUTER' || !sub.router_id) return { moved: false, old_ip: oldIp, ip: oldIp, reason: 'not_router_mode' };
  let router = opts.router;
  if (!router) router = (await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id])).rows[0] || null;
  if (!router || !['API', 'REST'].includes(String(router.integration_mode || '').toUpperCase())) return { moved: false, old_ip: oldIp, ip: oldIp, reason: 'not_direct_router' };
  let dynamicRanges = opts.dynamicRanges;
  let poolRangesKnown = opts.poolRangesKnown;
  if (!dynamicRanges) {
    const loaded = await loadRouterDynamicRanges(router);
    dynamicRanges = loaded.ranges;
    poolRangesKnown = loaded.known;
  }
  if (poolRangesKnown === undefined) poolRangesKnown = true;
  const candidates = await collectStaticIpCandidates(router, dynamicRanges, poolRangesKnown, new Set([oldIp]));
  if (!candidates.length) return { moved: false, old_ip: oldIp, ip: oldIp, reason: 'no_free_static_ip' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = (await client.query('SELECT id, ip_address FROM subscribers WHERE id=$1 FOR UPDATE', [sid])).rows[0];
    if (!locked || String(locked.ip_address || '').trim() !== oldIp) {
      await client.query('ROLLBACK');
      return { moved: false, old_ip: oldIp, ip: locked ? String(locked.ip_address || '').trim() || null : null, reason: 'changed_concurrently' };
    }
    for (const cand of candidates) {
      const other = (await client.query('SELECT 1 FROM subscribers WHERE ip_address=$1 AND id<>$2 LIMIT 1', [cand.ip, sid])).rows[0];
      if (other) continue;
      const claimed = (await client.query(
        `UPDATE ip_addresses SET status='ALLOCATED', subscriber_id=$2, assigned_at=now(), released_at=NULL,
           note=COALESCE(note, 'Auto-assigned static IP'), updated_at=now()
         WHERE id=$1 AND status='FREE' RETURNING *`, [cand.id, sid])).rows[0];
      if (!claimed) continue;
      await client.query(
        `UPDATE ip_addresses SET status='FREE', subscriber_id=NULL, released_at=now(), updated_at=now()
         WHERE ip=$2 AND subscriber_id=$1 AND status='ALLOCATED'`, [sid, oldIp]);
      await client.query('UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1', [sid, claimed.ip]);
      await client.query('COMMIT');
      return { moved: true, old_ip: oldIp, ip: String(claimed.ip) };
    }
    await client.query('ROLLBACK');
    return { moved: false, old_ip: oldIp, ip: oldIp, reason: 'no_free_static_ip' };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* Pools                                                               */
/* ------------------------------------------------------------------ */

router.get('/pools', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const rows = (await pool.query(`
    SELECT p.*, nr.name AS router_name,
      COUNT(a.id)::int AS address_total,
      COUNT(a.id) FILTER (WHERE a.status='ALLOCATED')::int AS address_allocated,
      COUNT(a.id) FILTER (WHERE a.status='FREE')::int AS address_free,
      COUNT(a.id) FILTER (WHERE a.status='RESERVED')::int AS address_reserved,
      COUNT(a.id) FILTER (WHERE a.status='IN_USE_DYNAMIC')::int AS address_in_use,
      COUNT(a.id) FILTER (WHERE a.status='BLOCKED')::int AS address_blocked
    FROM ip_pools p
    LEFT JOIN network_routers nr ON nr.id=p.router_id
    LEFT JOIN ip_addresses a ON a.pool_id=p.id
    GROUP BY p.id, nr.name
    ORDER BY p.is_active DESC, p.name ASC`)).rows;
  res.json({ ok: true, data: rows });
}));

router.post('/pools', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const cidr = String(b.cidr || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  const family: 'IPv4' | 'IPv6' = String(b.family || (cidr.includes(':') ? 'IPv6' : 'IPv4')).toUpperCase() === 'IPV6' ? 'IPv6' : 'IPv4';
  const parsed4 = family === 'IPv4' ? parseIpv4Cidr(cidr) : null;
  const parsedRange = family === 'IPv4' && !parsed4 ? parsePoolRange(cidr) : null;
  const parsed6 = family === 'IPv6' ? parseIpv6Cidr(cidr) : null;
  if (family === 'IPv4' && !parsed4 && !parsedRange) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR (e.g. 10.10.0.0/24) or range (e.g. 10.10.0.2-10.10.0.254)' });
  if (family === 'IPv6' && !parsed6) return res.status(400).json({ message: 'cidr must be a valid IPv6 CIDR (e.g. 2001:db8::/48)' });
  if (parsed4 && parsed4.size > 65536) return res.status(400).json({ message: 'Pool is too large (max /16 = 65,536 addresses)' });
  if (parsedRange && parsedRange.size > 65536) return res.status(400).json({ message: 'Range is too large (max 65,536 addresses)' });
  if (parsed6 && parsed6.prefix < 32) return res.status(400).json({ message: 'IPv6 pool prefix must be /32 or longer' });
  const canonicalCidr = family === 'IPv6' ? `${parsed6!.address}/${parsed6!.prefix}` : parsedRange ? parsedRange.canonical : `${parsed4!.networkIp}/${parsed4!.prefix}`;
  const delegatedPrefixLength = b.delegated_prefix_length === '' || b.delegated_prefix_length == null
    ? (family === 'IPv6' ? parsed6!.prefix : null) : Number(b.delegated_prefix_length);
  if (delegatedPrefixLength != null && (!Number.isInteger(delegatedPrefixLength) || delegatedPrefixLength < 0 || delegatedPrefixLength > 128)) {
    return res.status(400).json({ message: 'delegated_prefix_length must be an integer 0-128' });
  }
  const gw = b.gateway ? String(b.gateway).trim() : null;
  if (gw && !(family === 'IPv6' ? net.isIPv6(gw) : ipv4ToInt(gw) !== null)) return res.status(400).json({ message: `gateway must be a valid ${family} address` });
  const poolType = String(b.pool_type || 'GENERIC').toUpperCase();
  const mkPoolName = b.mikrotik_pool_name || null;
  const r = await pool.query(`INSERT INTO ip_pools(name, cidr, gateway, dns1, dns2, vlan, router_id, description, is_active, family, delegated_prefix_length, pool_type, mikrotik_pool_name)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (name) DO UPDATE SET cidr=EXCLUDED.cidr,
      gateway=EXCLUDED.gateway, dns1=EXCLUDED.dns1, dns2=EXCLUDED.dns2, vlan=EXCLUDED.vlan,
      router_id=EXCLUDED.router_id, description=EXCLUDED.description, is_active=EXCLUDED.is_active,
      family=EXCLUDED.family, delegated_prefix_length=EXCLUDED.delegated_prefix_length, pool_type=EXCLUDED.pool_type, mikrotik_pool_name=EXCLUDED.mikrotik_pool_name, updated_at=now()
    RETURNING *`,
    [name, canonicalCidr, gw, b.dns1 || null, b.dns2 || null,
     b.vlan === '' || b.vlan == null ? null : Number(b.vlan), b.router_id || null, b.description || null, b.is_active !== false,
     family, delegatedPrefixLength, poolType, mkPoolName]);
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_SAVE', entity_type: 'ip_pool', entity_id: r.rows[0].id, details: { name, cidr: r.rows[0].cidr } });
  res.status(201).json({ ok: true, pool: r.rows[0] });
}));

router.put('/pools/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const cur = (await pool.query('SELECT * FROM ip_pools WHERE id=$1', [req.params.id])).rows[0];
  if (!cur) return res.status(404).json({ message: 'Pool not found' });
  let cidr = cur.cidr;
  if (b.cidr !== undefined) {
    const family = poolFamilyOf(cur);
    const raw = String(b.cidr || '');
    let canonical: string | null = null;
    if (family === 'IPv6') {
      const p6 = parseIpv6Cidr(raw);
      if (!p6 || p6.prefix < 32) return res.status(400).json({ message: 'cidr must be a valid IPv6 CIDR (/32 or longer)' });
      canonical = `${p6.address}/${p6.prefix}`;
    } else {
      const pr = parsePoolRange(raw);
      if (!pr) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR or range (start-end)' });
      if (pr.size > 65536) return res.status(400).json({ message: 'Pool is too large (max 65,536 addresses)' });
      canonical = pr.canonical;
    }
    const used = (await pool.query(`SELECT COUNT(*)::int AS c FROM ip_addresses WHERE pool_id=$1`, [req.params.id])).rows[0].c;
    if (used > 0 && canonical !== cur.cidr) {
      return res.status(409).json({ message: 'Cannot change CIDR while addresses exist in this pool' });
    }
    cidr = canonical;
  }
  const r = await pool.query(`UPDATE ip_pools SET name=COALESCE($2,name), cidr=$3, gateway=$4, dns1=$5, dns2=$6,
      vlan=$7, router_id=$8, description=$9, is_active=COALESCE($10,is_active), pool_type=COALESCE($11,pool_type), mikrotik_pool_name=COALESCE($12,mikrotik_pool_name), updated_at=now()
    WHERE id=$1 RETURNING *`,
    [req.params.id, b.name ? String(b.name).trim() : null, cidr,
     b.gateway === undefined ? cur.gateway : (b.gateway || null),
     b.dns1 === undefined ? cur.dns1 : (b.dns1 || null),
     b.dns2 === undefined ? cur.dns2 : (b.dns2 || null),
     b.vlan === undefined ? cur.vlan : (b.vlan === '' || b.vlan == null ? null : Number(b.vlan)),
     b.router_id === undefined ? cur.router_id : (b.router_id || null),
     b.description === undefined ? cur.description : (b.description || null),
     b.is_active === undefined ? null : !!b.is_active,
     b.pool_type ? String(b.pool_type).toUpperCase() : null,
     b.mikrotik_pool_name === undefined ? cur.mikrotik_pool_name : (b.mikrotik_pool_name || null)]);
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_UPDATE', entity_type: 'ip_pool', entity_id: req.params.id, details: { name: r.rows[0].name } });
  res.json({ ok: true, pool: r.rows[0] });
}));

router.delete('/pools/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const allocated = (await pool.query(`SELECT COUNT(*)::int AS c FROM ip_addresses WHERE pool_id=$1 AND status='ALLOCATED'`, [req.params.id])).rows[0].c;
  if (allocated > 0) return res.status(409).json({ message: `Pool has ${allocated} allocated address(es); release them first` });
  const cur = (await pool.query('SELECT id, name, description FROM ip_pools WHERE id=$1', [req.params.id])).rows[0];
  if (!cur) return res.status(404).json({ message: 'Pool not found' });
  const r = await pool.query('DELETE FROM ip_pools WHERE id=$1 RETURNING id, name', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Pool not found' });
  // Record the source MikroTik pool in the auto-import exclusion list so the
  // 30-minute automation does not resurrect a pool the operator just deleted.
  let excludedAdded: string | null = null;
  try {
    const descMatch = String(cur.description || '').match(/Matched from MikroTik pool (.+?) on /);
    const sourceName = descMatch?.[1] || String(cur.name || '').replace(/-\d+$/, '');
    const current = String((await getCached('mikrotik.excluded_pools', '6Mbps').catch(() => '6Mbps')) || '')
      .split(',').map((x: string) => x.trim()).filter(Boolean);
    if (sourceName && !current.some((x: string) => x.toLowerCase() === sourceName.toLowerCase())) {
      current.push(sourceName);
      await pool.query(`INSERT INTO settings(key, category, value, updated_by) VALUES('mikrotik.excluded_pools','network',$1::jsonb,$2)
        ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [JSON.stringify(current.join(',')), (req as any).user?.email || 'system']);
      invalidateCache();
      excludedAdded = sourceName;
    }
  } catch { /* exclusion is best-effort; the delete itself already committed */ }
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_DELETE', entity_type: 'ip_pool', entity_id: req.params.id, details: { name: r.rows[0].name, excluded_from_auto_import: excludedAdded } });
  res.json({ ok: true, excluded_from_auto_import: excludedAdded });
}));

/** Expand the pool CIDR into address rows (idempotent). */
router.post('/pools/:id/generate', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const p = (await pool.query('SELECT * FROM ip_pools WHERE id=$1', [req.params.id])).rows[0];
  if (!p) return res.status(404).json({ message: 'Pool not found' });
  if (poolFamilyOf(p) === 'IPv6') return res.status(400).json({ message: 'IPv6 pools are not enumerated; add addresses or delegated prefixes via POST /pools/:id/addresses' });
  const parsed = parsePoolRange(p.cidr);
  if (!parsed) return res.status(400).json({ message: 'Pool CIDR/range is not valid' });
  const gateway = p.gateway && ipInPoolRange(p.gateway, p.cidr) ? p.gateway : null;
  const ips: string[] = [];
  for (let n = parsed.first; n <= parsed.last; n++) {
    const ip = intToIpv4(n);
    if (gateway && ip === gateway) continue;
    ips.push(ip);
  }
  let created = 0;
  // Insert in chunks to keep the statement size bounded.
  for (let i = 0; i < ips.length; i += 500) {
    const chunk = ips.slice(i, i + 500);
    const chunkSql = chunk.map((_, j) => `($1,$${j + 2},'FREE')`).join(',');
    const r = await pool.query(`INSERT INTO ip_addresses(pool_id, ip, status) VALUES ${chunkSql} ON CONFLICT (pool_id, ip) DO NOTHING`, [p.id, ...chunk]);
    created += r.rowCount || 0;
  }
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_GENERATE', entity_type: 'ip_pool', entity_id: p.id, details: { created, cidr: p.cidr } });
  res.json({ ok: true, created, pool: p });
}));

/**
 * Add explicit entries to a pool (the IPv6 path, and manual IPv4 entries).
 * Body: { addresses: string[], prefixes?: string[] } — prefixes are stored
 * as delegation entries (e.g. a subscriber /56 inside a /48 pool).
 */
router.post('/pools/:id/addresses', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const p = (await pool.query('SELECT * FROM ip_pools WHERE id=$1', [req.params.id])).rows[0];
  if (!p) return res.status(404).json({ message: 'Pool not found' });
  const family = poolFamilyOf(p);
  const b = req.body || {};
  const rawList = [...(Array.isArray(b.addresses) ? b.addresses : []), ...(Array.isArray(b.prefixes) ? b.prefixes : [])]
    .map((v: any) => String(v ?? '').trim()).filter(Boolean);
  if (!rawList.length) return res.status(400).json({ message: 'addresses (or prefixes) array is required' });
  const valid = (v: string) => family === 'IPv6'
    ? (net.isIPv6(v) || !!parseIpv6Cidr(v))
    : ipv4ToInt(v) !== null;
  const entries = [...new Set(rawList)];
  const invalid = entries.filter((v) => !valid(v));
  if (invalid.length) return res.status(400).json({ message: `Invalid ${family} entr${invalid.length === 1 ? 'y' : 'ies'}: ${invalid.slice(0, 5).join(', ')}` });
  if (entries.length > 5000) return res.status(400).json({ message: 'At most 5,000 entries per request' });
  let created = 0;
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500);
    const chunkSql = chunk.map((_, j) => `($1,$${j + 2},'FREE')`).join(',');
    const r = await pool.query(`INSERT INTO ip_addresses(pool_id, ip, status) VALUES ${chunkSql} ON CONFLICT (pool_id, ip) DO NOTHING`, [p.id, ...chunk]);
    created += r.rowCount || 0;
  }
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_ADDRESSES', entity_type: 'ip_pool', entity_id: p.id, details: { created, family } });
  res.json({ ok: true, created, requested: entries.length, pool: p });
}));

/* ------------------------------------------------------------------ */
/* Addresses                                                           */
/* ------------------------------------------------------------------ */

router.get('/addresses', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const params: any[] = [];
  const where: string[] = [];
  if (req.query.pool_id) { params.push(req.query.pool_id); where.push(`a.pool_id=$${params.length}`); }
  if (req.query.status) { params.push(String(req.query.status).toUpperCase()); where.push(`a.status=$${params.length}`); }
  if (req.query.source) { params.push(String(req.query.source).toUpperCase()); where.push(`a.source=$${params.length}`); }
  if (req.query.q) {
    params.push(`%${String(req.query.q).toLowerCase()}%`);
    where.push(`(a.ip LIKE $${params.length} OR lower(COALESCE(s.full_name,'')) LIKE $${params.length} OR lower(COALESCE(s.client_code,'')) LIKE $${params.length} OR lower(COALESCE(s.username,'')) LIKE $${params.length})`);
  }
  const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
  const offset = Math.max(0, parseInt(String(req.query.offset || '0'), 10) || 0);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countR = await pool.query(`SELECT COUNT(*)::int AS total FROM ip_addresses a LEFT JOIN subscribers s ON s.id=a.subscriber_id ${whereSql}`, params);
  const r = await pool.query(`
    SELECT a.*, p.name AS pool_name, p.cidr, p.mikrotik_pool_name, p.pool_type, s.full_name AS subscriber_name, s.client_code, s.username
    FROM ip_addresses a
    JOIN ip_pools p ON p.id=a.pool_id
    LEFT JOIN subscribers s ON s.id=a.subscriber_id
    ${whereSql}
    ORDER BY inet(a.ip) ASC NULLS LAST, a.ip ASC LIMIT ${limit} OFFSET ${offset}`, params);
  res.json({ ok: true, data: r.rows, total: countR.rows[0]?.total || 0, limit, offset });
}));

/**
 * Allocate an address. Body: { subscriber_id, pool_id?, ip?, reserve? }.
 * Without `ip` the lowest free address in the pool is taken.
 */
router.post('/addresses/allocate', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const subscriberId = String(b.subscriber_id || '').trim();
  if (!subscriberId) return res.status(400).json({ message: 'subscriber_id is required' });
  const sub = (await pool.query('SELECT id, full_name, client_code, username, provisioning_mode, router_id FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });

  // A static subscriber address must never come from a direct router's dynamic
  // /ip/pool range, otherwise a pool-assigned session can collide with the
  // static owner. Collect the relevant router dynamic ranges up front and
  // reject/skip addresses inside them.
  const routerForSub = (String(sub.provisioning_mode || '').toUpperCase() === 'ROUTER' && sub.router_id)
    ? (await pool.query('SELECT * FROM network_routers WHERE id=$1', [sub.router_id])).rows[0] || null
    : null;
  const routerForPool = b.pool_id
    ? (await pool.query('SELECT nr.* FROM ip_pools p JOIN network_routers nr ON nr.id=p.router_id WHERE p.id=$1', [b.pool_id])).rows[0] || null
    : null;
  const dynamicRanges = Array.from(new Set([
    ...(await loadRouterDynamicRanges(routerForSub)).ranges,
    ...(routerForPool && String(routerForPool.id) !== String(routerForSub?.id || '') ? (await loadRouterDynamicRanges(routerForPool)).ranges : []),
  ]));
  if (b.ip && net.isIPv4(String(b.ip).trim()) && ipInAnyPoolRange(String(b.ip).trim(), dynamicRanges)) {
    return res.status(409).json({ message: `IP ${String(b.ip).trim()} is inside the router dynamic pool range (${dynamicRanges.join(', ')}); choose an address outside the dynamic pool` });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let addr: any = null;
    if (b.ip) {
      const poolRow = b.pool_id
        ? (await client.query('SELECT * FROM ip_pools WHERE id=$1', [b.pool_id])).rows[0]
        : (await client.query(`SELECT * FROM ip_pools WHERE cidr NOT LIKE '%-%' AND $1::inet <<= cidr::inet ORDER BY created_at LIMIT 1`, [b.ip])).rows[0]
          || (await client.query(`SELECT * FROM ip_pools WHERE cidr LIKE '%-%' AND family='IPv4'`)).rows.find((pp: any) => ipInPoolRange(String(b.ip), pp.cidr));
      if (!poolRow) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'No pool contains this IP; create a pool first' }); }
      if (net.isIPv4(String(b.ip).trim()) && poolRow.router_id && String(poolRow.router_id) !== String(routerForSub?.id || '')) {
        const poolRouter = (await client.query('SELECT * FROM network_routers WHERE id=$1', [poolRow.router_id])).rows[0];
        const poolRanges = (await loadRouterDynamicRanges(poolRouter)).ranges;
        if (ipInAnyPoolRange(String(b.ip).trim(), poolRanges)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ message: `IP ${String(b.ip).trim()} is inside the router dynamic pool range (${poolRanges.join(', ')}); choose an address outside the dynamic pool` });
        }
      }
      await client.query(`INSERT INTO ip_addresses(pool_id, ip, status) VALUES($1,$2,'FREE') ON CONFLICT (pool_id, ip) DO NOTHING`, [poolRow.id, b.ip]);
      addr = (await client.query(`SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2 FOR UPDATE`, [poolRow.id, b.ip])).rows[0];
      if (addr && addr.status === 'ALLOCATED' && addr.subscriber_id !== subscriberId) {
        await client.query('ROLLBACK');
        return res.status(409).json({ message: `IP ${b.ip} is already allocated` });
      }
    } else {
      if (!b.pool_id) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'pool_id or ip is required' }); }
      const freeRows = (await client.query(
        `SELECT * FROM ip_addresses WHERE pool_id=$1 AND status='FREE' ORDER BY ip ASC LIMIT 500 FOR UPDATE SKIP LOCKED`,
        [b.pool_id])).rows;
      addr = freeRows.find((row: any) => {
        const ip = String(row.ip || '').trim();
        return !(net.isIPv4(ip) && ipInAnyPoolRange(ip, dynamicRanges));
      }) || null;
      if (!addr) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'No free static address outside the router dynamic pool in this pool; pick another pool or specify an address outside the dynamic ranges' }); }
    }
    if (!addr) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Address not found' }); }
    const status = b.reserve ? 'RESERVED' : 'ALLOCATED';
    const upd = (await client.query(`UPDATE ip_addresses SET status=$2, subscriber_id=$3, assigned_at=now(),
        released_at=NULL, note=$4, updated_at=now() WHERE id=$1 RETURNING *`,
      [addr.id, status, subscriberId, b.note || null])).rows[0];
    if (!b.reserve) {
      if (net.isIPv6(upd.ip)) {
        await client.query('UPDATE subscribers SET ipv6_address=$2, updated_at=now() WHERE id=$1', [subscriberId, upd.ip]);
      } else {
        await client.query('UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1', [subscriberId, upd.ip]);
      }
    }
    await client.query('COMMIT');
    if (!b.reserve) await resyncSubscriberIp(subscriberId);
    await auditLog({ ...reqActor(req), action: 'IPAM_ALLOCATE', entity_type: 'ip_address', entity_id: upd.id, details: { ip: upd.ip, subscriber_id: subscriberId, status } });
    res.status(201).json({ ok: true, address: upd, subscriber: sub });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

router.post('/addresses/:id/release', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const addr = (await client.query('SELECT * FROM ip_addresses WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    if (!addr) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Address not found' }); }
    const upd = (await client.query(`UPDATE ip_addresses SET status='FREE', subscriber_id=NULL, released_at=now(),
        updated_at=now() WHERE id=$1 RETURNING *`, [addr.id])).rows[0];
    if (addr.subscriber_id) {
      if (net.isIPv6(addr.ip)) {
        await client.query(`UPDATE subscribers SET ipv6_address=NULL, updated_at=now() WHERE id=$1 AND ipv6_address=$2`, [addr.subscriber_id, addr.ip]);
      } else {
        await client.query(`UPDATE subscribers SET ip_address=NULL, updated_at=now() WHERE id=$1 AND ip_address=$2`, [addr.subscriber_id, addr.ip]);
      }
    }
    await client.query('COMMIT');
    if (addr.subscriber_id) await resyncSubscriberIp(addr.subscriber_id);
    await auditLog({ ...reqActor(req), action: 'IPAM_RELEASE', entity_type: 'ip_address', entity_id: addr.id, details: { ip: addr.ip, subscriber_id: addr.subscriber_id } });
    res.json({ ok: true, address: upd });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

router.post('/addresses/:id/reserve', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const r = await pool.query(`UPDATE ip_addresses SET status='RESERVED', subscriber_id=NULL, note=COALESCE($2,note), source='MANUAL', updated_at=now()
    WHERE id=$1 AND status <> 'ALLOCATED' RETURNING *`, [req.params.id, req.body?.note || null]);
  if (!r.rows[0]) return res.status(409).json({ message: 'Address is allocated or does not exist; release it first' });
  await ipamEvent({ pool_id: r.rows[0].pool_id, address_id: r.rows[0].id, ip: r.rows[0].ip, action: 'RESERVE', req, details: { note: req.body?.note || null } });
  res.json({ ok: true, address: r.rows[0] });
}));

router.post('/addresses/:id/block', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const r = await pool.query(`UPDATE ip_addresses SET status='BLOCKED', subscriber_id=NULL, note=COALESCE($2,note), source='MANUAL', updated_at=now()
    WHERE id=$1 AND status <> 'ALLOCATED' RETURNING *`, [req.params.id, req.body?.note || null]);
  if (!r.rows[0]) return res.status(409).json({ message: 'Address is allocated or does not exist; release it first' });
  await ipamEvent({ pool_id: r.rows[0].pool_id, address_id: r.rows[0].id, ip: r.rows[0].ip, action: 'BLOCK', req, details: { note: req.body?.note || null } });
  res.json({ ok: true, address: r.rows[0] });
}));

router.post('/addresses/:id/unblock', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const r = await pool.query(`UPDATE ip_addresses SET status='FREE', subscriber_id=NULL, released_at=now(), updated_at=now()
    WHERE id=$1 AND status IN ('BLOCKED','RESERVED','IN_USE_DYNAMIC') RETURNING *`, [req.params.id]);
  if (!r.rows[0]) return res.status(409).json({ message: 'Address not found or cannot be freed in current state' });
  await ipamEvent({ pool_id: r.rows[0].pool_id, address_id: r.rows[0].id, ip: r.rows[0].ip, action: 'FREE', req, details: {} });
  res.json({ ok: true, address: r.rows[0] });
}));

router.get('/addresses/:id/history', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`SELECT * FROM ipam_events WHERE address_id=$1 OR ($2::text IS NOT NULL AND ip=$2) ORDER BY created_at DESC LIMIT 100`, [req.params.id, req.query.ip || null]);
  res.json({ ok: true, data: r.rows });
}));

router.get('/subscriber/:id', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`SELECT a.*, p.name as pool_name, p.cidr, p.pool_type FROM ip_addresses a JOIN ip_pools p ON p.id=a.pool_id WHERE a.subscriber_id=$1 ORDER BY a.updated_at DESC LIMIT 20`, [req.params.id]);
  res.json({ ok: true, data: r.rows });
}));

router.post('/subscriber/:id/release', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const rows = (await pool.query(`SELECT * FROM ip_addresses WHERE subscriber_id=$1 AND status='ALLOCATED'`, [req.params.id])).rows;
  let released = 0;
  for (const addr of rows) {
    await pool.query(`UPDATE ip_addresses SET status='FREE', subscriber_id=NULL, released_at=now(), updated_at=now() WHERE id=$1`, [addr.id]);
    if (net.isIPv6(addr.ip)) await pool.query(`UPDATE subscribers SET ipv6_address=NULL, updated_at=now() WHERE id=$1 AND ipv6_address=$2`, [req.params.id, addr.ip]);
    else await pool.query(`UPDATE subscribers SET ip_address=NULL, updated_at=now() WHERE id=$1 AND ip_address=$2`, [req.params.id, addr.ip]);
    await ipamEvent({ pool_id: addr.pool_id, address_id: addr.id, ip: addr.ip, action: 'RELEASE', req, details: { subscriber_id: req.params.id } });
    released++;
  }
  if (released) await resyncSubscriberIp(String(req.params.id));
  res.json({ ok: true, released });
}));

router.post('/scan-mikrotik', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const routerRow = await loadDirectRouter(String(req.body?.router_id || ''));
  if (!routerRow) return res.status(400).json({ message: 'router_id of a direct API/REST MikroTik router is required' });
  const [secrets, sessionsRaw] = await Promise.all([
    mikrotikListPppSecrets(routerRow).catch(() => [] as any[]),
    mikrotikActiveSessions(routerRow).catch(() => [] as any[]),
  ]);
  const sessions: any[] = Array.isArray(sessionsRaw) ? sessionsRaw : ((sessionsRaw as any)?.sessions || []);
  const subs = (await pool.query(`SELECT id, client_code, full_name, username, ip_address, status, router_id FROM subscribers WHERE deleted_at IS NULL AND UPPER(COALESCE(connection_type,''))='PPPOE'`)).rows;
  const allocRows = (await pool.query(`SELECT a.*, p.name as pool_name FROM ip_addresses a JOIN ip_pools p ON p.id=a.pool_id WHERE a.status='ALLOCATED'`)).rows;
  const subByUser = new Map(subs.map((s:any)=>[String(s.username||'').toLowerCase(), s]));
  const subById = new Map(subs.map((s:any)=>[String(s.id), s]));
  const allocBySub = new Map<string, any[]>();
  for (const a of allocRows) { const k=String(a.subscriber_id||''); if(!k) continue; (allocBySub.get(k) || allocBySub.set(k,[]).get(k)!).push(a); }
  const allocByIp = new Map(allocRows.map((a:any)=>[String(a.ip), a]));

  const issues: any[] = [];
  for (const sec of secrets as any[]) {
    const username = String(sec.name||'').trim();
    const secretIp = String(sec['remote-address']||sec.remote_address||'').trim();
    const sub = subByUser.get(username.toLowerCase());
    const sess = sessions.find((s:any)=>String(s.name||'').trim().toLowerCase()===username.toLowerCase());
    const sessIp = String(sess?.address||'').trim();
    if (secretIp && net.isIPv4(secretIp)) {
      if (!sub) issues.push({ type:'SECRET_IP_NO_SUBSCRIBER', username, secretIp, sessionIp:sessIp||null });
      else {
        if (String(sub.ip_address||'') !== secretIp) issues.push({ type:'SECRET_IP_DB_MISMATCH', username, subscriber_id:sub.id, client_code:sub.client_code, name:sub.full_name, secretIp, subscriber_ip:sub.ip_address||null, sessionIp:sessIp||null });
        const a = allocByIp.get(secretIp);
        if (!a) issues.push({ type:'SECRET_IP_NOT_ALLOCATED', username, subscriber_id:sub?.id, client_code:sub?.client_code, secretIp });
        else if (sub && String(a.subscriber_id) !== String(sub.id)) issues.push({ type:'SECRET_IP_ALLOCATED_TO_OTHER', username, subscriber_id:sub.id, secretIp, allocated_to:a.subscriber_id, allocated_name:a.subscriber_name });
      }
    }
    if (sessIp && net.isIPv4(sessIp) && sub && sub.ip_address && String(sub.ip_address) !== sessIp) {
      issues.push({ type:'ACTIVE_IP_DIFFERS_FROM_DB', username, subscriber_id:sub.id, client_code:sub.client_code, name:sub.full_name, sessionIp:sessIp, subscriber_ip:sub.ip_address });
    }
  }
  for (const sub of subs) {
    const a = allocBySub.get(String(sub.id)) || [];
    if (a.length > 1) issues.push({ type:'MULTIPLE_ALLOCATIONS', subscriber_id:sub.id, client_code:sub.client_code, username:sub.username, ips:a.map((x:any)=>x.ip) });
    if (sub.ip_address && !a.find((x:any)=>String(x.ip)===String(sub.ip_address))) {
      issues.push({ type:'SUBSCRIBER_IP_NOT_ALLOCATED', subscriber_id:sub.id, client_code:sub.client_code, username:sub.username, subscriber_ip:sub.ip_address });
    }
  }
  res.json({ ok:true, router:{id:routerRow.id,name:routerRow.name}, counts:{secrets:secrets.length,sessions:sessions.length,subscribers:subs.length,allocated:allocRows.length,issues:issues.length}, issues: issues.slice(0,500) });
}));

router.get('/export.csv', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const r = await pool.query(`
    SELECT a.ip, a.status, a.source, a.last_seen_at, a.hostname, p.name AS pool_name, p.cidr, p.pool_type, p.mikrotik_pool_name,
           s.client_code, s.full_name AS subscriber_name, s.username
    FROM ip_addresses a
    JOIN ip_pools p ON p.id=a.pool_id
    LEFT JOIN subscribers s ON s.id=a.subscriber_id
    ORDER BY p.name ASC, inet(a.ip) ASC NULLS LAST, a.ip ASC LIMIT 20000`);
  const cols = ['ip','status','source','last_seen_at','hostname','pool_name','cidr','pool_type','mikrotik_pool_name','client_code','subscriber_name','username'];
  const esc = (v:any) => '"' + String(v ?? '').replace(/"/g,'""') + '"';
  const lines = [cols.join(',')].concat(r.rows.map((row:any)=>cols.map(c=>esc(row[c])).join(',')));
  res.setHeader('Content-Type','text/csv; charset=utf-8');
  res.setHeader('Content-Disposition','attachment; filename="ipam-export.csv"');
  res.send(lines.join('\n'));
}));

router.post('/addresses/bulk', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const action = String(b.action || '').toUpperCase();
  const ids = Array.isArray(b.ids) ? b.ids.map((x:any)=>String(x)).filter(Boolean).slice(0,500) : [];
  if (!ids.length) return res.status(400).json({ message: 'ids required' });
  let updated = 0;
  for (const id of ids) {
    if (action === 'RESERVE') {
      const r = await pool.query(`UPDATE ip_addresses SET status='RESERVED', subscriber_id=NULL, source='MANUAL', updated_at=now() WHERE id=$1 AND status <> 'ALLOCATED' RETURNING id,ip,pool_id`, [id]);
      if (r.rows[0]) { updated++; await ipamEvent({ pool_id:r.rows[0].pool_id, address_id:r.rows[0].id, ip:r.rows[0].ip, action:'RESERVE', req, details:{bulk:true} }); }
    } else if (action === 'BLOCK') {
      const r = await pool.query(`UPDATE ip_addresses SET status='BLOCKED', subscriber_id=NULL, source='MANUAL', updated_at=now() WHERE id=$1 AND status <> 'ALLOCATED' RETURNING id,ip,pool_id`, [id]);
      if (r.rows[0]) { updated++; await ipamEvent({ pool_id:r.rows[0].pool_id, address_id:r.rows[0].id, ip:r.rows[0].ip, action:'BLOCK', req, details:{bulk:true} }); }
    } else if (action === 'FREE') {
      const r = await pool.query(`UPDATE ip_addresses SET status='FREE', subscriber_id=NULL, released_at=now(), updated_at=now() WHERE id=$1 AND status IN ('BLOCKED','RESERVED','IN_USE_DYNAMIC') RETURNING id,ip,pool_id`, [id]);
      if (r.rows[0]) { updated++; await ipamEvent({ pool_id:r.rows[0].pool_id, address_id:r.rows[0].id, ip:r.rows[0].ip, action:'FREE', req, details:{bulk:true} }); }
    } else {
      return res.status(400).json({ message: 'action must be RESERVE, BLOCK, or FREE' });
    }
  }
  await auditLog({ ...reqActor(req), action: 'IPAM_BULK_ACTION', entity_type: 'ip_address', entity_id: null, details: { action, requested: ids.length, updated } });
  res.json({ ok: true, action, requested: ids.length, updated });
}));

router.get('/events', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '50'), 10) || 50));
  const r = await pool.query(`SELECT e.*, p.name AS pool_name FROM ipam_events e LEFT JOIN ip_pools p ON p.id=e.pool_id ORDER BY e.created_at DESC LIMIT $1`, [limit]).catch(()=>({rows:[]}));
  res.json({ ok: true, data: r.rows });
}));

/* ------------------------------------------------------------------ */
/* Conflicts / reconciliation                                          */
/* ------------------------------------------------------------------ */

router.get('/conflicts', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const [duplicateSubscriberIps, duplicateAllocations, unmanaged, duplicateIpv6] = await Promise.all([
    pool.query(`SELECT ip_address, COUNT(*)::int AS count, array_agg(client_code || ' (' || full_name || ')') AS subscribers
      FROM subscribers WHERE COALESCE(ip_address,'') <> '' GROUP BY ip_address HAVING COUNT(*) > 1 ORDER BY count DESC`),
    pool.query(`SELECT ip, COUNT(*)::int AS count, array_agg(DISTINCT COALESCE(s.client_code, a.subscriber_id::text)) AS subscribers
      FROM ip_addresses a LEFT JOIN subscribers s ON s.id=a.subscriber_id
      WHERE a.status='ALLOCATED' GROUP BY ip HAVING COUNT(DISTINCT COALESCE(a.subscriber_id::text,'')) > 1`),
    pool.query(`SELECT s.id, s.client_code, s.full_name, s.ip_address FROM subscribers s
      WHERE COALESCE(s.ip_address,'') <> '' AND NOT EXISTS (
        SELECT 1 FROM ip_addresses a WHERE a.ip=s.ip_address AND a.subscriber_id=s.id AND a.status='ALLOCATED')
      ORDER BY s.client_code LIMIT 500`),
    pool.query(`SELECT ipv6_address, COUNT(*)::int AS count, array_agg(client_code || ' (' || full_name || ')') AS subscribers
      FROM subscribers WHERE COALESCE(ipv6_address,'') <> '' GROUP BY ipv6_address HAVING COUNT(*) > 1 ORDER BY count DESC`).catch(()=>({rows:[]})),
  ]);
  res.json({
    ok: true,
    duplicate_subscriber_ips: duplicateSubscriberIps.rows,
    duplicate_allocations: duplicateAllocations.rows,
    unmanaged_subscriber_ips: unmanaged.rows,
    duplicate_ipv6_addresses: duplicateIpv6.rows,
    summary: {
      duplicate_subscriber_ips: duplicateSubscriberIps.rows.length,
      duplicate_allocations: duplicateAllocations.rows.length,
      unmanaged_subscriber_ips: unmanaged.rows.length,
      duplicate_ipv6_addresses: duplicateIpv6.rows.length,
    },
  });
}));

/* ------------------------------------------------------------------ */
/* MikroTik pool matching                                              */
/* ------------------------------------------------------------------ */

async function loadDirectRouter(routerId: string) {
  if (!routerId) return null;
  const r = (await pool.query('SELECT * FROM network_routers WHERE id=$1', [routerId])).rows[0];
  if (!r) return null;
  if (!['API', 'REST'].includes(String(r.integration_mode || '').toUpperCase())) return null;
  return r;
}

router.get('/mikrotik-pools', asyncHandler(async (req, res) => {
  if (!guardRead(req, res)) return;
  const router = await loadDirectRouter(String(req.query.router_id || ''));
  if (!router) return res.status(400).json({ message: 'router_id of a direct API/REST MikroTik router is required' });
  const [{ pools, used }, profiles] = await Promise.all([
    mikrotikListIpPools(router),
    mikrotikListPppProfiles(router).catch(() => [] as any[]),
  ]);
  const existing = (await pool.query('SELECT name, cidr, family FROM ip_pools')).rows;
  const allocByIp = new Map<string, string>();
  for (const r of (await pool.query(`SELECT a.ip, s.client_code FROM ip_addresses a JOIN subscribers s ON s.id=a.subscriber_id WHERE a.status='ALLOCATED'`)).rows) {
    allocByIp.set(String(r.ip), String(r.client_code || ''));
  }
  const enriched = pools.map((p) => {
    const frags = p.ranges.map((r) => parsePoolRange(r)).filter(Boolean) as Array<NonNullable<ReturnType<typeof parsePoolRange>>>;
    const matched = existing.find((e: any) => String(e.name).toLowerCase() === p.name.toLowerCase())
      || existing.find((e: any) => {
        const ef = parsePoolRange(e.cidr);
        return !!ef && frags.some((f) => f.lo <= ef.hi && ef.lo <= f.hi);
      });
    const prof = (profiles as any[]).find((x: any) => x.remote_address === p.name);
    const usedIn = used
      .filter((u) => { const n = ipv4ToInt(u.address); return n !== null && frags.some((f) => n >= f.lo && n <= f.hi); })
      .map((u) => ({ address: u.address, owner: u.owner, ipam_subscriber: allocByIp.get(u.address) || null }));
    return { ...p, gateway_hint: prof?.local_address || null, matched_pool: matched ? matched.name : null, used: usedIn, used_count: usedIn.length };
  });
  res.json({ ok: true, router: { id: router.id, name: router.name }, pools: enriched });
}));

export async function importMikrotikPoolsForRouter(router: any, poolNames: string[], generate: boolean) {
  const [{ pools }, profiles] = await Promise.all([
    mikrotikListIpPools(router),
    mikrotikListPppProfiles(router).catch(() => [] as any[]),
  ]);
  const selected = pools.filter((p: any) => poolNames.includes(p.name));
  if (!selected.length) return { created: [] as Array<{ name: string; cidr: string }>, skipped: [] as string[], generated: 0, notFound: true };
  const created: Array<{ name: string; cidr: string }> = [];
  const skipped: string[] = [];
  let generated = 0;
  for (const p of selected) {
    const prof = (profiles as any[]).find((x: any) => x.remote_address === p.name);
    const gatewayHint = prof?.local_address || null;
    for (let i = 0; i < p.ranges.length; i++) {
      const parsed = parsePoolRange(p.ranges[i]);
      const poolName = p.ranges.length > 1 ? `${p.name}-${i + 1}` : p.name;
      if (!parsed) { skipped.push(`${poolName} (unparseable range ${p.ranges[i]})`); continue; }
      const exists = (await pool.query('SELECT id FROM ip_pools WHERE cidr=$1', [parsed.canonical])).rows[0];
      if (exists) { skipped.push(`${poolName} (range already in IzanDesk)`); continue; }
      const gwN = gatewayHint ? ipv4ToInt(gatewayHint) : null;
      const gw = (gwN !== null && gwN >= parsed.lo && gwN <= parsed.hi) ? gatewayHint : null;
      const ins = await pool.query(
        `INSERT INTO ip_pools(name, cidr, gateway, router_id, description, is_active, family)
         VALUES($1,$2,$3,$4,$5,$6,'IPv4') ON CONFLICT (name) DO NOTHING RETURNING *`,
        [poolName, parsed.canonical, gw, router.id, `Matched from MikroTik pool ${p.name} on ${router.name}`, !p.disabled]);
      if (!ins.rows[0]) { skipped.push(`${poolName} (pool name already exists)`); continue; }
      created.push({ name: poolName, cidr: parsed.canonical });
      if (generate && parsed.size <= 65536) {
        const ips: string[] = [];
        for (let n = parsed.first; n <= parsed.last; n++) {
          const ip = intToIpv4(n);
          if (gw && ip === gw) continue;
          ips.push(ip);
        }
        for (let j = 0; j < ips.length; j += 500) {
          const chunk = ips.slice(j, j + 500);
          const chunkSql = chunk.map((_, k) => `($1,$${k + 2},'FREE')`).join(',');
          const r = await pool.query(`INSERT INTO ip_addresses(pool_id, ip, status) VALUES ${chunkSql} ON CONFLICT (pool_id, ip) DO NOTHING`, [ins.rows[0].id, ...chunk]);
          generated += r.rowCount || 0;
        }
      }
    }
  }
  return { created, skipped, generated, notFound: false };
}

router.post('/sync-mikrotik', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const routerRow = await loadDirectRouter(String(b.router_id || ''));
  if (!routerRow) return res.status(400).json({ message: 'router_id of a direct API/REST MikroTik router is required' });
  const dryRun = !!b.dry_run;
  const [{ pools, used }, secrets, sessionsRaw, profiles] = await Promise.all([
    mikrotikListIpPools(routerRow),
    mikrotikListPppSecrets(routerRow).catch(() => [] as any[]),
    mikrotikActiveSessions(routerRow).catch(() => [] as any[]),
    mikrotikListPppProfiles(routerRow).catch(() => [] as any[]),
  ]);
  const sessions: any[] = Array.isArray(sessionsRaw) ? sessionsRaw : ((sessionsRaw as any)?.sessions || []);
  const report: any = { router: { id: routerRow.id, name: routerRow.name }, dry_run: dryRun, pools_created: [], pools_existing: [], addresses_marked_used: 0, addresses_marked_static: 0, conflicts: [], unmanaged_static_ips: [], totals: { mikrotik_pools: pools.length, mikrotik_used: used.length, secrets: secrets.length, active_sessions: sessions.length } };

  for (const p of pools) {
    const prof = (profiles as any[]).find((x: any) => x.remote_address === p.name);
    const gatewayHint = prof?.local_address || null;
    const poolType = /hotspot|hs/i.test(String(p.name)) ? 'HOTSPOT' : (/pppoe|pool-v/i.test(String(p.name)) ? 'PPP_DYNAMIC' : (/dhcp|lan/i.test(String(p.name)) ? 'DHCP' : 'GENERIC'));
    for (let i = 0; i < p.ranges.length; i++) {
      const parsed = parsePoolRange(p.ranges[i]);
      if (!parsed) continue;
      const canonical = parsed.canonical;
      const existing = (await pool.query('SELECT * FROM ip_pools WHERE cidr=$1 LIMIT 1', [canonical])).rows[0];
      const gwN = gatewayHint ? ipv4ToInt(gatewayHint) : null;
      const gw = (gwN !== null && gwN >= parsed.lo && gwN <= parsed.hi) ? gatewayHint : null;
      if (existing) {
        report.pools_existing.push({ name: p.name, cidr: canonical, pool_id: existing.id });
        if (!dryRun) {
          await pool.query(`UPDATE ip_pools SET router_id=COALESCE(router_id,$2), mikrotik_pool_name=COALESCE(mikrotik_pool_name,$3), pool_type=CASE WHEN pool_type='GENERIC' THEN $4 ELSE pool_type END, gateway=COALESCE(gateway,$5), updated_at=now() WHERE id=$1`,
            [existing.id, routerRow.id, p.name, poolType, gw]).catch(()=>{});
        }
        continue;
      }
      const name = p.ranges.length > 1 ? `${p.name}-${i + 1}` : p.name;
      report.pools_created.push({ name, cidr: canonical, mikrotik_pool_name: p.name });
      if (dryRun) continue;
      const ins = await pool.query(
        `INSERT INTO ip_pools(name,cidr,gateway,router_id,description,is_active,family,mikrotik_pool_name,pool_type)
         VALUES($1,$2,$3,$4,$5,$6,'IPv4',$7,$8) ON CONFLICT (name) DO NOTHING RETURNING *`,
        [name, canonical, gw, routerRow.id, `Synced from MikroTik pool ${p.name} on ${routerRow.name}`, !p.disabled, p.name, poolType]);
      let row = ins.rows[0];
      if (!row) row = (await pool.query('SELECT * FROM ip_pools WHERE name=$1', [name])).rows[0];
      if (row && parsed.size <= 4096) {
        const ips: string[] = [];
        for (let n = parsed.first; n <= parsed.last; n++) { const ip = intToIpv4(n); if (gw && ip === gw) continue; ips.push(ip); }
        for (let j = 0; j < ips.length; j += 500) {
          const chunk = ips.slice(j, j + 500);
          const vals = chunk.map((_, k) => `($1,$${k + 2},'FREE','MIKROTIK_SYNC')`).join(',');
          await pool.query(`INSERT INTO ip_addresses(pool_id,ip,status,source) VALUES ${vals} ON CONFLICT (pool_id, ip) DO NOTHING`, [row.id, ...chunk]);
        }
      } else if (row) {
        await pool.query(`UPDATE ip_pools SET meta = COALESCE(meta,'{}'::jsonb) || $2::jsonb WHERE id=$1`, [row.id, JSON.stringify({ large_range: true, size: parsed.size, note: 'Rows not auto-expanded; generate manually if needed.' })]).catch(()=>{});
      }
    }
  }

  const allPools = await getAllIpv4Pools();
  const activeByIp = new Map<string, any>();
  for (const s of sessions) { const ip = String(s.address || '').trim(); if (ip) activeByIp.set(ip, s); }

  const seenUsedKeys = new Set<string>(); // pool_id|ip
  // mark used dynamic addresses
  for (const u of used) {
    const ip = String(u.address || '').trim();
    const n = ipv4ToInt(ip);
    if (n === null) continue;
    const mtPool = pools.find((p: any) => p.name === String((u as any).pool || ''));
    const candidates = izPoolsForMikrotikName(allPools, mtPool || { name: String((u as any).pool || ''), ranges: [] });
    let targetPool: any = null;
    for (const c of candidates) { const r = parsePoolRange(c.cidr); if (r && n >= r.lo && n <= r.hi) { targetPool = c; break; } }
    if (!targetPool) {
      // try any matching pool by range
      for (const c of allPools) { const r = parsePoolRange(c.cidr); if (r && n >= r.lo && n <= r.hi) { targetPool = c; break; } }
    }
    if (!targetPool) continue;
    const existing = (await pool.query('SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2', [targetPool.id, ip])).rows[0];
    const sess = activeByIp.get(ip);
    const owner = String((u as any).owner || '');
    seenUsedKeys.add(`${targetPool.id}|${ip}`);
    if (existing) {
      if (['ALLOCATED', 'RESERVED', 'BLOCKED'].includes(String(existing.status))) {
        if (!dryRun) await pool.query(`UPDATE ip_addresses SET last_seen_at=now(), last_seen_source=$2, hostname=COALESCE($3,hostname), updated_at=now() WHERE id=$1`, [existing.id, sess ? 'ACTIVE_SESSION' : 'POOL_USED', owner || null]).catch(()=>{});
        continue;
      }
      if (!dryRun) await pool.query(`UPDATE ip_addresses SET status='IN_USE_DYNAMIC', source='MIKROTIK_SYNC', last_seen_at=now(), last_seen_source=$2, hostname=COALESCE($3,hostname), note=COALESCE(note,$4), updated_at=now() WHERE id=$1`,
        [existing.id, sess ? 'ACTIVE_SESSION' : 'POOL_USED', owner || null, owner ? `Used by ${owner}` : null]).catch(()=>{});
      report.addresses_marked_used++;
    } else {
      if (!dryRun) await pool.query(`INSERT INTO ip_addresses(pool_id,ip,status,source,last_seen_at,last_seen_source,hostname,note) VALUES($1,$2,'IN_USE_DYNAMIC','MIKROTIK_SYNC',now(),$3,$4,$5) ON CONFLICT (pool_id,ip) DO NOTHING`,
        [targetPool.id, ip, sess ? 'ACTIVE_SESSION' : 'POOL_USED', owner || null, owner ? `Used by ${owner}` : null]).catch(()=>{});
      report.addresses_marked_used++;
    }
  }

  if (!dryRun) {
    const routerPoolIds = allPools.filter((p:any)=>String(p.router_id)===String(routerRow.id)).map((p:any)=>p.id);
    if (routerPoolIds.length) {
      const stale = (await pool.query(`SELECT id,pool_id,ip FROM ip_addresses WHERE pool_id = ANY($1::uuid[]) AND status='IN_USE_DYNAMIC'`, [routerPoolIds])).rows;
      let cleared=0;
      for (const row of stale) {
        if (seenUsedKeys.has(`${row.pool_id}|${row.ip}`)) continue;
        await pool.query(`UPDATE ip_addresses SET status='FREE', last_seen_source='SYNC_CLEARED', updated_at=now() WHERE id=$1 AND status='IN_USE_DYNAMIC'`, [row.id]).catch(()=>{});
        cleared++;
      }
      report.stale_dynamic_cleared = cleared;
    }
  }

  // static secrets
  for (const sec of secrets as any[]) {
    const ip = String(sec['remote-address'] || sec.remote_address || '').trim();
    const username = String(sec.name || '').trim();
    if (!ip || !net.isIPv4(ip) || !username) continue;
    const sub = (await pool.query('SELECT id, ip_address, username FROM subscribers WHERE username=$1 LIMIT 1', [username])).rows[0];
    const n = ipv4ToInt(ip); if (n === null) continue;
    let targetPool: any = null;
    for (const c of allPools) { const r = parsePoolRange(c.cidr); if (r && n >= r.lo && n <= r.hi) { targetPool = c; break; } }
    if (!targetPool) { report.unmanaged_static_ips.push({ username, ip, reason: 'No matching IPAM pool' }); continue; }
    const existing = (await pool.query('SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2', [targetPool.id, ip])).rows[0];
    if (existing && existing.status === 'ALLOCATED' && sub && String(existing.subscriber_id) === String(sub.id)) { report.addresses_marked_static++; continue; }
    if (existing && existing.status === 'ALLOCATED' && existing.subscriber_id && (!sub || String(existing.subscriber_id) !== String(sub.id))) { report.conflicts.push({ ip, username, reason: 'IP already allocated to different subscriber in IPAM' }); continue; }
    if (existing && existing.status === 'RESERVED') { report.conflicts.push({ ip, username, reason: 'IP reserved in IPAM' }); continue; }
    if (!dryRun) {
      if (existing) await pool.query(`UPDATE ip_addresses SET status='ALLOCATED', subscriber_id=$2, assigned_at=now(), released_at=NULL, source='MIKROTIK_SECRET', last_seen_at=now(), last_seen_source='PPP_SECRET', updated_at=now() WHERE id=$1`, [existing.id, sub?.id || null]);
      else await pool.query(`INSERT INTO ip_addresses(pool_id,ip,status,subscriber_id,assigned_at,source,last_seen_at,last_seen_source) VALUES($1,$2,'ALLOCATED',$3,now(),'MIKROTIK_SECRET',now(),'PPP_SECRET') ON CONFLICT (pool_id,ip) DO NOTHING`, [targetPool.id, ip, sub?.id || null]);
      if (sub && !sub.ip_address) await pool.query(`UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1 AND (ip_address IS NULL OR ip_address='')`, [sub.id, ip]);
      await ipamEvent({ pool_id: targetPool.id, ip, action: 'SYNC_STATIC_SECRET', req, details: { username, subscriber_id: sub?.id || null } });
    }
    report.addresses_marked_static++;
  }

  await auditLog({ ...reqActor(req), action: 'IPAM_MIKROTIK_SYNC', entity_type: 'network_router', entity_id: String(routerRow.id), details: { dry_run: dryRun, totals: report.totals, pools_created: report.pools_created.length, used: report.addresses_marked_used, static: report.addresses_marked_static, conflicts: report.conflicts.length } });
  res.json({ ok: true, report });
}));

router.post('/mikrotik-pools/import', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const router = await loadDirectRouter(String(b.router_id || ''));
  if (!router) return res.status(400).json({ message: 'router_id of a direct API/REST MikroTik router is required' });
  const names = (Array.isArray(b.pool_names) ? b.pool_names : []).map((x: any) => String(x));
  if (!names.length) return res.status(400).json({ message: 'pool_names array is required' });
  const r = await importMikrotikPoolsForRouter(router, names, !!b.generate);
  if (r.notFound) return res.status(400).json({ message: 'No matching MikroTik pools found on that router' });
  const { created, skipped, generated } = r;
  await auditLog({ ...reqActor(req), action: 'IPAM_MIKROTIK_IMPORT', entity_type: 'ip_pool', entity_id: String(router.id), details: { router: router.name, created: created.map((c) => c.name), skipped, generated } });
  res.json({ ok: true, created, skipped, generated });
}));


/** Pure decision for one live session during pool reconciliation. */
export function reconcileDecision(
  existing: { status: string; subscriber_id?: string | null } | null,
  subscriberId: string,
  subscriberCurrentIp: string | null | undefined,
  sessionIp: string,
): 'allocate' | 'already' | 'conflict-other' | 'conflict-subscriber-ip' {
  if (existing) {
    if (existing.status === 'ALLOCATED' && existing.subscriber_id === subscriberId) return 'already';
    if (existing.status === 'ALLOCATED' || existing.status === 'RESERVED') return 'conflict-other';
  }
  if (subscriberCurrentIp && subscriberCurrentIp !== sessionIp) return 'conflict-subscriber-ip';
  return 'allocate';
}


export async function reconcileMikrotikPoolsForRouter(router: any, onlyPool: string | null = null) {
  const [{ pools: mtPools }, sessionsRaw] = await Promise.all([
    mikrotikListIpPools(router),
    mikrotikActiveSessions(router).catch(() => [] as any[]),
  ]);
  const sessions: any[] = Array.isArray(sessionsRaw) ? sessionsRaw : ((sessionsRaw as any)?.sessions || []);
  const izPools = (await pool.query(`SELECT * FROM ip_pools WHERE family='IPv4'`)).rows;
  const results: any[] = [];
  for (const izPool of izPools) {
    const range = parsePoolRange(izPool.cidr);
    if (!range) continue;
    // Match by exact name, by imported multi-range suffix (pool-1/pool-2 for
    // MikroTik pool "pool"), or by CIDR containment in a MikroTik range.
    // Exact-name-only matching silently never reconciled imported
    // multi-range pools.
    const mtPool = mtPools.find((x: any) => {
      const mtName = String(x.name || '').toLowerCase();
      const izName = String(izPool.name || '').toLowerCase();
      if (mtName === izName) return true;
      if (new RegExp(`^${mtName.replace(/[.*+?^${'${}'}()|[\]\\]/g, '\\$&')}-\\d+$`).test(izName)) return true;
      return (x.ranges || []).some((rng: string) => {
        const pr = parsePoolRange(rng);
        return !!pr && range.lo >= pr.lo && range.hi <= pr.hi;
      });
    }) || null;
    if (!mtPool) continue;
    if (onlyPool && mtPool.name !== onlyPool && izPool.name !== onlyPool) continue;
    let matched = 0, already = 0;
    const conflicts: any[] = [];
    const unmatched: any[] = [];
    for (const sess of sessions) {
      const ip = String(sess.address || '').trim();
      const n = ipv4ToInt(ip);
      if (n === null || n < range.lo || n > range.hi) continue;
      const username = String(sess.name || '').trim();
      const sub = username
        ? (await pool.query('SELECT id, username, ip_address FROM subscribers WHERE username=$1 LIMIT 1', [username])).rows[0]
        : null;
      if (!sub) { unmatched.push({ username, address: ip }); continue; }
      const existing = (await pool.query('SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2', [izPool.id, ip])).rows[0] || null;
      const decision = reconcileDecision(existing, String(sub.id), sub.ip_address || null, ip);
      if (decision === 'already') { already++; continue; }
      if (decision === 'conflict-other') {
        const other = existing.subscriber_id
          ? (await pool.query('SELECT client_code, username FROM subscribers WHERE id=$1', [existing.subscriber_id])).rows[0]
          : null;
        conflicts.push({ address: ip, username, reason: `already ${existing.status} to ${other?.client_code || other?.username || 'another subscriber'}` });
        continue;
      }
      if (decision === 'conflict-subscriber-ip') {
        conflicts.push({ address: ip, username, reason: `subscriber already has static IP ${sub.ip_address}` });
        continue;
      }
      // A live session address from the router's dynamic pool is not a static
      // assignment. Recording it as the subscriber's permanent IP would put a
      // static user inside the dynamic pool and re-create collisions.
      if (ipInAnyPoolRange(ip, mtPool.ranges || [])) {
        unmatched.push({ username, address: ip, reason: 'dynamic pool address; static assignment required' });
        continue;
      }
      // Allocate atomically: claim only a still-FREE row (or insert-if-absent).
      // A concurrent manual allocation between the read above and this write
      // must surface as a conflict, never a silent double-handout.
      let claimed: any = null;
      if (existing) {
        claimed = (await pool.query(`UPDATE ip_addresses SET status='ALLOCATED', subscriber_id=$2, assigned_at=now(), released_at=NULL, updated_at=now() WHERE id=$1 AND status='FREE' RETURNING id`, [existing.id, sub.id])).rows[0] || null;
      } else {
        claimed = (await pool.query(`INSERT INTO ip_addresses(pool_id, ip, status, subscriber_id, assigned_at) VALUES($1,$2,'ALLOCATED',$3,now()) ON CONFLICT (pool_id, ip) DO NOTHING RETURNING id`, [izPool.id, ip, sub.id])).rows[0] || null;
      }
      if (!claimed) {
        conflicts.push({ address: ip, username, reason: 'address was allocated concurrently; left for manual review' });
        continue;
      }
      if (!sub.ip_address) {
        await pool.query('UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1', [sub.id, ip]);
      }
      matched++;
      await resyncSubscriberIp(String(sub.id));
    }
    results.push({ pool: izPool.name, cidr: izPool.cidr, matched, already, conflicts, unmatched });
  }
  return results;
}

router.post('/mikrotik-pools/reconcile', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const b = req.body || {};
  const router = await loadDirectRouter(String(b.router_id || ''));
  if (!router) return res.status(400).json({ message: 'router_id of a direct API/REST MikroTik router is required' });
  const onlyPool = b.pool_name ? String(b.pool_name) : null;
  const results = await reconcileMikrotikPoolsForRouter(router, onlyPool);
  await auditLog({ ...reqActor(req), action: 'IPAM_MIKROTIK_RECONCILE', entity_type: 'ip_pool', entity_id: String(router.id), details: { router: router.name, results: results.map((r) => ({ pool: r.pool, matched: r.matched, already: r.already, conflicts: r.conflicts.length, unmatched: r.unmatched.length })) } });
  res.json({ ok: true, router: { id: router.id, name: router.name }, results });
}));

export default router;
