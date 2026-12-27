import dgram from 'dgram';
import dns from 'dns';
import crypto from 'crypto';
import { pool } from '../db';
import { decryptSecretValue } from '../security/secret-store';
import { recordPollMetric } from '../infra/metrics';

export async function syncNasForRouter(router: any, oldHost?: string | null) {
  if (!router) return;
  const mode = String(router.integration_mode || '').toUpperCase();
  const host = String(router.host || '').trim();
  const secret = decryptSecretValue(router.radius_secret);
  const shortname = String(router.nas_identifier || router.name || '').trim() || null;
  const desc = router.id ? `IzanDesk router ${router.id}` : 'IzanDesk router';

  // Remove old managed NAS entry if host changed — scoped by description so we
  // never wipe another router's or an operator's manually created row.
  if (oldHost && oldHost !== host) {
    if (router.id) {
      await pool.query('DELETE FROM nas WHERE nasname=$1 AND description=$2', [oldHost, desc]);
    } else {
      await pool.query('DELETE FROM nas WHERE nasname=$1', [oldHost]);
    }
  }

  if (mode === 'RADIUS' && host && secret && router.is_enabled !== false) {
    const existing = await pool.query('SELECT id, description FROM nas WHERE nasname=$1 LIMIT 1', [host]).catch(() => ({ rows: [] as any[] }));
    const ex = existing.rows[0];
    if (ex && ex.description && String(ex.description).startsWith('IzanDesk router ') && ex.description !== desc) {
      throw new Error(`NAS host ${host} is already managed by ${ex.description}`);
    }
    await pool.query(`INSERT INTO nas(nasname, shortname, type, ports, secret, description)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (nasname) DO UPDATE SET shortname=EXCLUDED.shortname, type=EXCLUDED.type, ports=EXCLUDED.ports, secret=EXCLUDED.secret, description=EXCLUDED.description`,
      [host, shortname, 'other', router.coa_port ? Number(router.coa_port) : 3799, secret, desc]);
  } else if (host) {
    // If not an active RADIUS NAS, remove only this router's managed NAS entry.
    if (router.id) {
      await pool.query('DELETE FROM nas WHERE nasname=$1 AND description=$2', [host, desc]);
    } else {
      await pool.query('DELETE FROM nas WHERE nasname=$1', [host]);
    }
  }
  return { ok: true, nasname: host, mode };
}

export async function removeNasForRouter(router: any) {
  if (!router) return;
  const host = String(router.host || '').trim();
  const desc = router.id ? `IzanDesk router ${router.id}` : null;
  if (!host) return;
  if (desc) {
    await pool.query('DELETE FROM nas WHERE nasname=$1 AND description=$2', [host, desc]);
  } else {
    await pool.query('DELETE FROM nas WHERE nasname=$1', [host]);
  }
}

export async function syncAllRadiusNas() {
  const r = await pool.query("SELECT * FROM network_routers WHERE integration_mode='RADIUS'");
  let synced = 0;
  let removed = 0;
  const errors: Array<{ router_id: string; name: string; error: string }> = [];
  const activeDescriptions = new Set<string>();

  for (const row of r.rows) {
    const isActive = row.is_enabled !== false && Boolean(String(row.host || '').trim()) && Boolean(decryptSecretValue(row.radius_secret));
    try {
      await syncNasForRouter(row);
      if (isActive) {
        synced++;
        if (row.id) activeDescriptions.add(`IzanDesk router ${row.id}`);
      } else {
        removed++;
      }
    } catch (e: any) {
      errors.push({ router_id: String(row.id || ''), name: String(row.name || row.host || ''), error: e?.message || String(e) });
    }
  }

  // Prune stale managed entries whose router was deleted or switched away from RADIUS.
  const managed = await pool.query("SELECT id, description FROM nas WHERE description LIKE 'IzanDesk router %'").catch(() => ({ rows: [] as any[] }));
  for (const m of managed.rows) {
    if (!activeDescriptions.has(String(m.description || ''))) {
      await pool.query('DELETE FROM nas WHERE id=$1', [m.id]).catch(() => {});
      removed++;
    }
  }

  return { synced, removed, total_radius_routers: r.rows.length, errors };
}

/** Address list a router admin must define to enforce parental filtering.
 *  Disabled users are placed in this list via a Mikrotik-Address-List reply. */
export const PARENTAL_CONTROL_ADDRESS_LIST = process.env.PARENTAL_CONTROL_ADDRESS_LIST || 'izn-parental-control';

export async function syncSubscriberToRadiusDb(sub: any, opts: { walledGarden?: boolean; restrictedRateLimit?: string; addressList?: string; fupRateLimit?: string | null; fupExceeded?: boolean; parentalAddressList?: string } = {}) {
  const username = String(sub.username || '').trim();
  if (!username) return { skipped: true, reason: 'no username' };
  const profile = String(sub.profile_name || sub.package_name || 'default');
  const ip = sub.ip_address || null;
  const suspended = sub.status === 'SUSPENDED' || sub.status === 'TERMINATED' || sub.status === 'EXPIRED';
  // Walled-garden restriction is NOT hard suspension. ISOLATED + suspended must reject,
  // not fall back to cleartext (created-EXPIRED / expired-isolated users must not authenticate).
  const walled = !!(opts.walledGarden || sub.walled_garden || sub.suspension_stage === 'WALLED_GARDEN');
  const needsPassword = !(suspended && !walled);

  // All radcheck/radreply/radusergroup writes commit atomically under a
  // per-username advisory lock. The old sequence (delete all, then insert)
  // left auth-outage windows and could interleave two concurrent syncs into
  // a mixed suspended/active state. The preserved-password lookup also runs
  // inside the transaction, before any delete.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`izandesk-radius:${username}`]);
    let password = String(sub.password || '');
    if (needsPassword && !password.trim()) {
      const ex = (await client.query("SELECT value FROM radcheck WHERE username=$1 AND attribute='Cleartext-Password' LIMIT 1", [username])).rows[0];
      password = String(ex?.value || '');
    }
    if (needsPassword && !password.trim()) {
      // Never sync a shared fallback password ('changeme' made every such
      // subscriber authenticate with the same known secret). Fail loudly so
      // callers record radius_sync ok:false and retry once a real password
      // is recorded.
      throw new Error(`Refusing to sync RADIUS user ${username}: no recorded password`);
    }

    await client.query('DELETE FROM radcheck WHERE username=$1', [username]);
    await client.query('DELETE FROM radreply WHERE username=$1', [username]);
    await client.query('DELETE FROM radusergroup WHERE username=$1', [username]);

    if (suspended && !walled) {
      await client.query("INSERT INTO radcheck(username,attribute,op,value) VALUES($1,'Auth-Type',':=','Reject')", [username]);
    } else {
      await client.query("INSERT INTO radcheck(username,attribute,op,value) VALUES($1,'Cleartext-Password',':=',$2)", [username, password]);
    }
    if (profile) await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Group',':=',$2)", [username, profile]);
    if (ip) await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Framed-IP-Address',':=',$2)", [username, String(ip)]);
    // IPv6: static subscriber address and/or delegated prefix (e.g. /56) when
    // the subscriber record carries them (IPAM v6 pools / manual assignment).
    const ipv6Addr = sub.ipv6_address ? String(sub.ipv6_address).trim() : '';
    const ipv6Prefix = sub.ipv6_prefix ? String(sub.ipv6_prefix).trim() : '';
    if (ipv6Prefix) await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Delegated-IPv6-Prefix',':=',$2)", [username, ipv6Prefix]);
    if (ipv6Addr) await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Framed-IPv6-Address',':=',$2)", [username, ipv6Addr]);
    const fup = !suspended && !walled && (opts.fupExceeded || !!opts.fupRateLimit) && opts.fupRateLimit ? String(opts.fupRateLimit) : null;
    if (walled && !suspended) {
      const addrList = opts.addressList || 'izn-walled-garden';
      const rl = opts.restrictedRateLimit || '2M/2M';
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Address-List',':=',$2)", [username, addrList]);
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Rate-Limit',':=',$2)", [username, rl]);
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Reply-Message',':=',$2)", [username, 'Account restricted: please pay outstanding dues to restore service']);
    } else if (fup) {
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Rate-Limit',':=',$2)", [username, fup]);
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Reply-Message',':=',$2)", [username, 'FUP/data cap reached: speed reduced until next billing cycle']);
    }
    // Parental control: a dedicated address list the router uses for filtered
    // access. Billing restrictions (walled garden / suspension) take precedence,
    // so the two never compete for the same Mikrotik-Address-List attribute.
    const parental = !suspended && !walled && !!(opts.parentalAddressList || sub.parental_control_enabled);
    const parentalList = parental ? (opts.parentalAddressList || PARENTAL_CONTROL_ADDRESS_LIST) : null;
    if (parentalList) {
      await client.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Address-List',':=',$2)", [username, parentalList]);
    }
    await client.query("INSERT INTO radusergroup(username,groupname,priority) VALUES($1,$2,1)", [username, profile || 'default']);
    await client.query('COMMIT');
    return { ok: true, username, profile, walled_garden: walled && !suspended, suspended: suspended && !walled, fup_applied: !!fup, fup_rate_limit: fup,
      parental_control: parental, parental_address_list: parentalList };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Remove all RADIUS artifacts for a username (used when a subscriber is deleted or renamed). */
export async function removeSubscriberFromRadiusDb(username: string) {
  const u = String(username || '').trim();
  if (!u) return { ok: true, skipped: true, reason: 'no username' };
  await pool.query('DELETE FROM radcheck WHERE username=$1', [u]);
  await pool.query('DELETE FROM radreply WHERE username=$1', [u]);
  await pool.query('DELETE FROM radusergroup WHERE username=$1', [u]);
  await pool.query('DELETE FROM radius_users WHERE username=$1', [u]).catch(() => {});
  return { ok: true, username: u };
}

function encodeAttr(type: number, value: Buffer) {
  const b = Buffer.alloc(2 + value.length);
  b[0] = type; b[1] = b.length; value.copy(b, 2); return b;
}
function encodeStringAttr(type: number, str: string) { return encodeAttr(type, Buffer.from(str, 'utf8')); }

function encodeMikrotikVsa(vendorType: number, value: string) {
  const vsaVal = Buffer.concat([Buffer.from([vendorType]), Buffer.alloc(1), Buffer.from(String(value), 'utf8')]);
  vsaVal[1] = vsaVal.length;
  const vendor = Buffer.alloc(4); vendor.writeUInt32BE(14988, 0);
  return encodeAttr(26, Buffer.concat([vendor, vsaVal]));
}

export async function sendCoaPacket(opts: { host: string; port: number; secret: string; username: string; action: 'DISCONNECT'|'COA'; attributes?: Record<string,string> }) {
  const plainSecret = decryptSecretValue(opts.secret);
  const code = opts.action === 'DISCONNECT' ? 40 : 43; // Disconnect-Request / CoA-Request
  const id = crypto.randomInt(1, 255);
  const attrs: Buffer[] = [];
  attrs.push(encodeStringAttr(1, opts.username)); // User-Name
  if (opts.attributes) {
    for (const [k, v] of Object.entries(opts.attributes)) {
      if (v == null || v === '') continue;
      const key = String(k);
      if (key === 'Mikrotik-Rate-Limit' || key === 'rate-limit') attrs.push(encodeMikrotikVsa(8, String(v)));
      else if (key === 'Mikrotik-Address-List' || key === 'address-list') attrs.push(encodeMikrotikVsa(19, String(v)));
      else if (key === 'Mikrotik-Group' || key === 'group') attrs.push(encodeMikrotikVsa(3, String(v)));
    }
  }
  const body = Buffer.concat(attrs);
  const len = 20 + body.length;
  const head = Buffer.alloc(4); head[0] = code; head[1] = id; head.writeUInt16BE(len, 2);
  const zeroAuth = Buffer.alloc(16, 0);
  // RFC 3576: Request Authenticator = MD5(Code+ID+Length+16 zero octets+Attributes+Secret)
  const requestAuth = crypto.createHash('md5').update(Buffer.concat([head, zeroAuth, body, Buffer.from(plainSecret, 'utf8')])).digest();
  const packet = Buffer.concat([head, requestAuth, body]);

  // Resolve once so replies can be bound to the NAS address. Accepting any
  // UDP packet with code 41/44 lets a local attacker spoof successful CoA.
  const resolved = await dns.promises.lookup(opts.host, { all: true }).catch(() => [{ address: opts.host }]);
  const addresses = new Set(resolved.map((r: any) => String(r.address)));
  const target = resolved[0]?.address || opts.host;

  const once = () => new Promise<{ok:boolean; code?:number; error?:string}>((resolve) => {
    const sock = dgram.createSocket('udp4');
    let settled = false;
    const finish = (result: {ok:boolean; code?:number; error?:string}) => {
      if (settled) return;
      settled = true;
      clearTimeout(to);
      try { sock.close(); } catch {}
      resolve(result);
    };
    const to = setTimeout(() => finish({ ok: false, error: 'timeout (no CoA/Disconnect response from NAS)' }), 3000);
    sock.on('message', (msg: Buffer, rinfo) => {
      if (!addresses.has(rinfo.address)) return; // ignore spoofed source
      if (msg.length < 20) return;
      const length = msg.readUInt16BE(2);
      if (length !== msg.length || msg[1] !== id) return;
      const responseAuth = msg.subarray(4, 20);
      const attrs = msg.subarray(20, length);
      const expected = crypto.createHash('md5').update(Buffer.concat([
        msg.subarray(0, 4), requestAuth, attrs, Buffer.from(plainSecret, 'utf8'),
      ])).digest();
      if (responseAuth.length !== expected.length || !crypto.timingSafeEqual(responseAuth, expected)) return;
      const rcode = msg[0]; // 41 Disconnect-ACK, 42 Disconnect-NAK, 44 CoA-ACK, 45 CoA-NAK
      const expectedCode = opts.action === 'DISCONNECT' ? 41 : 44;
      finish({ ok: rcode === expectedCode, code: rcode });
    });
    sock.on('error', (e) => finish({ ok: false, error: e.message }));
    sock.send(packet, opts.port, target, (err) => { if (err) finish({ ok: false, error: err.message }); });
  });

  let last: any = null;
  for (let i = 0; i < 2; i++) {
    last = await once();
    if (last.ok) return last;
  }
  return last;
}

export async function probeRadiusNas(router: any): Promise<{ ok: boolean; reachable: boolean; code?: number; error?: string }> {
  const host = String(router?.host || '').trim();
  const secret = decryptSecretValue(router?.radius_secret).trim();
  const port = Number(router?.coa_port || 3799);
  if (!host || !secret) return { ok: false, reachable: false, error: 'Missing NAS host or radius_secret' };
  const started = Date.now();
  const res = await sendCoaPacket({
    host,
    port,
    secret,
    username: '__izandesk_reachability_probe__',
    action: 'DISCONNECT',
  });
  // Any valid RADIUS response (ACK/NAK) proves the NAS is reachable and
  // authenticated the shared secret. Timeout/network errors mean unreachable.
  const reachable = res.code === 41 || res.code === 42 || res.code === 44 || res.code === 45 || res.ok === true;
  recordPollMetric('radius', reachable, Date.now() - started);
  return { ok: reachable, reachable, code: res.code, error: reachable ? undefined : res.error };
}
