import { Router } from 'express';
import net = require('net');
import { pool } from '../db';
import { asyncHandler, hasNetworkRead, hasNetworkWrite } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';
import { mikrotikSyncPppSecret } from '../integrations/mikrotik';

/**
 * IP address management (IPAM).
 *
 * Pools hold an operator-defined CIDR; individual addresses track allocation
 * to subscribers. Rows are kept after release (status RELEASED) so allocation
 * history survives, and allocation syncs `subscribers.ip_address` so RADIUS /
 * MikroTik provisioning keeps using the same field it always did.
 */
const router: Router = Router();

/** After an IP allocation change, push the new remote-address to the
 *  subscriber's directly-managed MikroTik (API/REST mode) so the next PPP
 *  login uses it. Best-effort: the DB state is already committed and the
 *  next provisioning sync (edit/renew/audit-fix) will retry. */
async function resyncSubscriberIp(subscriberId: string) {
  try {
    const sub = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
    if (!sub?.router_id || String(sub.provisioning_mode || '').toUpperCase() !== 'ROUTER') return;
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
      COUNT(a.id) FILTER (WHERE a.status='RESERVED')::int AS address_reserved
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
  const parsed6 = family === 'IPv6' ? parseIpv6Cidr(cidr) : null;
  if (family === 'IPv4' && !parsed4) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR (e.g. 10.10.0.0/24)' });
  if (family === 'IPv6' && !parsed6) return res.status(400).json({ message: 'cidr must be a valid IPv6 CIDR (e.g. 2001:db8::/48)' });
  if (parsed4 && parsed4.size > 65536) return res.status(400).json({ message: 'Pool is too large (max /16 = 65,536 addresses)' });
  if (parsed6 && parsed6.prefix < 32) return res.status(400).json({ message: 'IPv6 pool prefix must be /32 or longer' });
  const canonicalCidr = family === 'IPv4' ? `${parsed4!.networkIp}/${parsed4!.prefix}` : `${parsed6!.address}/${parsed6!.prefix}`;
  const delegatedPrefixLength = b.delegated_prefix_length === '' || b.delegated_prefix_length == null
    ? (family === 'IPv6' ? parsed6!.prefix : null) : Number(b.delegated_prefix_length);
  if (delegatedPrefixLength != null && (!Number.isInteger(delegatedPrefixLength) || delegatedPrefixLength < 0 || delegatedPrefixLength > 128)) {
    return res.status(400).json({ message: 'delegated_prefix_length must be an integer 0-128' });
  }
  const gw = b.gateway ? String(b.gateway).trim() : null;
  if (gw && !(family === 'IPv6' ? net.isIPv6(gw) : ipv4ToInt(gw) !== null)) return res.status(400).json({ message: `gateway must be a valid ${family} address` });
  const r = await pool.query(`INSERT INTO ip_pools(name, cidr, gateway, dns1, dns2, vlan, router_id, description, is_active, family, delegated_prefix_length)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (name) DO UPDATE SET cidr=EXCLUDED.cidr,
      gateway=EXCLUDED.gateway, dns1=EXCLUDED.dns1, dns2=EXCLUDED.dns2, vlan=EXCLUDED.vlan,
      router_id=EXCLUDED.router_id, description=EXCLUDED.description, is_active=EXCLUDED.is_active,
      family=EXCLUDED.family, delegated_prefix_length=EXCLUDED.delegated_prefix_length, updated_at=now()
    RETURNING *`,
    [name, canonicalCidr, gw, b.dns1 || null, b.dns2 || null,
     b.vlan === '' || b.vlan == null ? null : Number(b.vlan), b.router_id || null, b.description || null, b.is_active !== false,
     family, delegatedPrefixLength]);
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
      const p4 = parseIpv4Cidr(raw);
      if (!p4) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR' });
      if (p4.size > 65536) return res.status(400).json({ message: 'Pool is too large (max /16)' });
      canonical = `${p4.networkIp}/${p4.prefix}`;
    }
    const used = (await pool.query(`SELECT COUNT(*)::int AS c FROM ip_addresses WHERE pool_id=$1`, [req.params.id])).rows[0].c;
    if (used > 0 && canonical !== cur.cidr) {
      return res.status(409).json({ message: 'Cannot change CIDR while addresses exist in this pool' });
    }
    cidr = canonical;
  }
  const r = await pool.query(`UPDATE ip_pools SET name=COALESCE($2,name), cidr=$3, gateway=$4, dns1=$5, dns2=$6,
      vlan=$7, router_id=$8, description=$9, is_active=COALESCE($10,is_active), updated_at=now()
    WHERE id=$1 RETURNING *`,
    [req.params.id, b.name ? String(b.name).trim() : null, cidr, b.gateway || null, b.dns1 || null, b.dns2 || null,
     b.vlan === '' || b.vlan == null ? null : Number(b.vlan), b.router_id || null,
     b.description === undefined ? cur.description : (b.description || null),
     b.is_active === undefined ? null : !!b.is_active]);
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_UPDATE', entity_type: 'ip_pool', entity_id: req.params.id, details: { name: r.rows[0].name } });
  res.json({ ok: true, pool: r.rows[0] });
}));

router.delete('/pools/:id', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const allocated = (await pool.query(`SELECT COUNT(*)::int AS c FROM ip_addresses WHERE pool_id=$1 AND status='ALLOCATED'`, [req.params.id])).rows[0].c;
  if (allocated > 0) return res.status(409).json({ message: `Pool has ${allocated} allocated address(es); release them first` });
  const r = await pool.query('DELETE FROM ip_pools WHERE id=$1 RETURNING id, name', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Pool not found' });
  await auditLog({ ...reqActor(req), action: 'IPAM_POOL_DELETE', entity_type: 'ip_pool', entity_id: req.params.id, details: { name: r.rows[0].name } });
  res.json({ ok: true });
}));

/** Expand the pool CIDR into address rows (idempotent). */
router.post('/pools/:id/generate', asyncHandler(async (req, res) => {
  if (!guardWrite(req, res)) return;
  const p = (await pool.query('SELECT * FROM ip_pools WHERE id=$1', [req.params.id])).rows[0];
  if (!p) return res.status(404).json({ message: 'Pool not found' });
  if (poolFamilyOf(p) === 'IPv6') return res.status(400).json({ message: 'IPv6 pools are not enumerated; add addresses or delegated prefixes via POST /pools/:id/addresses' });
  const parsed = parseIpv4Cidr(p.cidr);
  if (!parsed) return res.status(400).json({ message: 'Pool CIDR is not a valid IPv4 range' });
  const gateway = p.gateway && ipInCidr(p.gateway, p.cidr) ? p.gateway : null;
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
  if (req.query.q) {
    params.push(`%${String(req.query.q).toLowerCase()}%`);
    where.push(`(a.ip LIKE $${params.length} OR lower(COALESCE(s.full_name,'')) LIKE $${params.length} OR lower(COALESCE(s.client_code,'')) LIKE $${params.length} OR lower(COALESCE(s.username,'')) LIKE $${params.length})`);
  }
  const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
  const r = await pool.query(`
    SELECT a.*, p.name AS pool_name, p.cidr, s.full_name AS subscriber_name, s.client_code, s.username
    FROM ip_addresses a
    JOIN ip_pools p ON p.id=a.pool_id
    LEFT JOIN subscribers s ON s.id=a.subscriber_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY a.ip ASC LIMIT ${limit}`, params);
  res.json({ ok: true, data: r.rows });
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
  const sub = (await pool.query('SELECT id, full_name, client_code, username FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let addr: any = null;
    if (b.ip) {
      const poolRow = b.pool_id
        ? (await client.query('SELECT * FROM ip_pools WHERE id=$1', [b.pool_id])).rows[0]
        : (await client.query('SELECT * FROM ip_pools WHERE $1::inet <<= cidr::inet ORDER BY created_at LIMIT 1', [b.ip])).rows[0];
      if (!poolRow) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'No pool contains this IP; create a pool first' }); }
      await client.query(`INSERT INTO ip_addresses(pool_id, ip, status) VALUES($1,$2,'FREE') ON CONFLICT (pool_id, ip) DO NOTHING`, [poolRow.id, b.ip]);
      addr = (await client.query(`SELECT * FROM ip_addresses WHERE pool_id=$1 AND ip=$2 FOR UPDATE`, [poolRow.id, b.ip])).rows[0];
      if (addr && addr.status === 'ALLOCATED' && addr.subscriber_id !== subscriberId) {
        await client.query('ROLLBACK');
        return res.status(409).json({ message: `IP ${b.ip} is already allocated` });
      }
    } else {
      if (!b.pool_id) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'pool_id or ip is required' }); }
      addr = (await client.query(`SELECT * FROM ip_addresses WHERE pool_id=$1 AND status='FREE' ORDER BY ip ASC LIMIT 1 FOR UPDATE SKIP LOCKED`, [b.pool_id])).rows[0];
      if (!addr) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'No free address in this pool; expand the pool or release an address' }); }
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
  const r = await pool.query(`UPDATE ip_addresses SET status='RESERVED', subscriber_id=NULL, note=$2, updated_at=now()
    WHERE id=$1 AND status <> 'ALLOCATED' RETURNING *`, [req.params.id, req.body?.note || null]);
  if (!r.rows[0]) return res.status(409).json({ message: 'Address is allocated or does not exist; release it first' });
  res.json({ ok: true, address: r.rows[0] });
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

export default router;
