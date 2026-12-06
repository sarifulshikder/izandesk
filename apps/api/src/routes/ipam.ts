import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler, hasNetworkRead, hasNetworkWrite } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';

/**
 * IP address management (IPAM).
 *
 * Pools hold an operator-defined CIDR; individual addresses track allocation
 * to subscribers. Rows are kept after release (status RELEASED) so allocation
 * history survives, and allocation syncs `subscribers.ip_address` so RADIUS /
 * MikroTik provisioning keeps using the same field it always did.
 */
const router: Router = Router();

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
  const parsed = parseIpv4Cidr(cidr);
  if (!parsed) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR (e.g. 10.10.0.0/24)' });
  if (parsed.size > 65536) return res.status(400).json({ message: 'Pool is too large (max /16 = 65,536 addresses)' });
  const gw = b.gateway ? String(b.gateway).trim() : null;
  if (gw && ipv4ToInt(gw) === null) return res.status(400).json({ message: 'gateway must be a valid IPv4 address' });
  const r = await pool.query(`INSERT INTO ip_pools(name, cidr, gateway, dns1, dns2, vlan, router_id, description, is_active)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (name) DO UPDATE SET cidr=EXCLUDED.cidr,
      gateway=EXCLUDED.gateway, dns1=EXCLUDED.dns1, dns2=EXCLUDED.dns2, vlan=EXCLUDED.vlan,
      router_id=EXCLUDED.router_id, description=EXCLUDED.description, is_active=EXCLUDED.is_active, updated_at=now()
    RETURNING *`,
    [name, `${parsed.networkIp}/${parsed.prefix}`, gw, b.dns1 || null, b.dns2 || null,
     b.vlan === '' || b.vlan == null ? null : Number(b.vlan), b.router_id || null, b.description || null, b.is_active !== false]);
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
    const parsed = parseIpv4Cidr(String(b.cidr || ''));
    if (!parsed) return res.status(400).json({ message: 'cidr must be a valid IPv4 CIDR' });
    if (parsed.size > 65536) return res.status(400).json({ message: 'Pool is too large (max /16)' });
    const used = (await pool.query(`SELECT COUNT(*)::int AS c FROM ip_addresses WHERE pool_id=$1`, [req.params.id])).rows[0].c;
    if (used > 0 && `${parsed.networkIp}/${parsed.prefix}` !== cur.cidr) {
      return res.status(409).json({ message: 'Cannot change CIDR while addresses exist in this pool' });
    }
    cidr = `${parsed.networkIp}/${parsed.prefix}`;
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
      await client.query('UPDATE subscribers SET ip_address=$2, updated_at=now() WHERE id=$1', [subscriberId, upd.ip]);
    }
    await client.query('COMMIT');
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
      await client.query(`UPDATE subscribers SET ip_address=NULL, updated_at=now() WHERE id=$1 AND ip_address=$2`, [addr.subscriber_id, addr.ip]);
    }
    await client.query('COMMIT');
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
  const [duplicateSubscriberIps, duplicateAllocations, unmanaged] = await Promise.all([
    pool.query(`SELECT ip_address, COUNT(*)::int AS count, array_agg(client_code || ' (' || full_name || ')') AS subscribers
      FROM subscribers WHERE COALESCE(ip_address,'') <> '' GROUP BY ip_address HAVING COUNT(*) > 1 ORDER BY count DESC`),
    pool.query(`SELECT ip, COUNT(*)::int AS count, array_agg(DISTINCT COALESCE(s.client_code, a.subscriber_id::text)) AS subscribers
      FROM ip_addresses a LEFT JOIN subscribers s ON s.id=a.subscriber_id
      WHERE a.status='ALLOCATED' GROUP BY ip HAVING COUNT(DISTINCT COALESCE(a.subscriber_id::text,'')) > 1`),
    pool.query(`SELECT s.id, s.client_code, s.full_name, s.ip_address FROM subscribers s
      WHERE COALESCE(s.ip_address,'') <> '' AND NOT EXISTS (
        SELECT 1 FROM ip_addresses a WHERE a.ip=s.ip_address AND a.subscriber_id=s.id AND a.status='ALLOCATED')
      ORDER BY s.client_code LIMIT 500`),
  ]);
  res.json({
    ok: true,
    duplicate_subscriber_ips: duplicateSubscriberIps.rows,
    duplicate_allocations: duplicateAllocations.rows,
    unmanaged_subscriber_ips: unmanaged.rows,
    summary: {
      duplicate_subscriber_ips: duplicateSubscriberIps.rows.length,
      duplicate_allocations: duplicateAllocations.rows.length,
      unmanaged_subscriber_ips: unmanaged.rows.length,
    },
  });
}));

export default router;
