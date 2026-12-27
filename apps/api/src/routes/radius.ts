import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler, networkGuard } from './helpers';
import { syncSubscriberToRadiusDb, sendCoaPacket, probeRadiusNas } from '../integrations/radius';
import { auditLog, reqActor } from '../integrations/audit';

const router: Router = Router();
router.use(networkGuard);

// FreeRADIUS NAS clients table (secrets never returned)
router.get('/nas', asyncHandler(async (_req, res) => {
  const [nasRes, routerRes] = await Promise.all([
    pool.query('SELECT id, nasname, shortname, type, ports, server, description, (secret IS NOT NULL AND secret <> \'\') AS has_secret FROM nas ORDER BY nasname ASC'),
    pool.query("SELECT id, name, host, integration_mode, coa_port, nas_identifier, is_enabled, status, last_seen_at, last_error, (radius_secret IS NOT NULL AND radius_secret <> '') AS has_radius_secret FROM network_routers WHERE integration_mode='RADIUS' ORDER BY name ASC"),
  ]);
  const routersByDesc = new Map<string, any>();
  const routersByHost = new Map<string, any>();
  for (const rt of routerRes.rows) {
    routersByDesc.set(`IzanDesk router ${rt.id}`, rt);
    routersByHost.set(String(rt.host || '').trim(), rt);
  }
  const matchedRouterIds = new Set<string>();
  const data = nasRes.rows.map((n: any) => {
    const desc = String(n.description || '');
    const byDesc = routersByDesc.get(desc);
    const byHost = routersByHost.get(String(n.nasname || '').trim());
    const rt = byDesc || byHost || null;
    if (rt) matchedRouterIds.add(String(rt.id));
    let state: 'SYNCED' | 'OUT_OF_SYNC' | 'ORPHAN' | 'MANUAL' = 'MANUAL';
    if (rt) {
      const hostMatch = String(rt.host || '').trim() === String(n.nasname || '').trim();
      const portMatch = !n.ports || Number(n.ports) === Number(rt.coa_port || 3799);
      state = rt.is_enabled !== false && rt.has_radius_secret && hostMatch && portMatch ? 'SYNCED' : 'OUT_OF_SYNC';
    } else if (desc.startsWith('IzanDesk router ')) {
      state = 'ORPHAN';
    }
    return {
      ...n,
      state,
      router_id: rt?.id || null,
      router_name: rt?.name || null,
      router_status: rt?.status || null,
      router_enabled: rt ? rt.is_enabled !== false : null,
      last_seen_at: rt?.last_seen_at || null,
      last_error: rt?.last_error || null,
    };
  });
  const missing_routers = routerRes.rows
    .filter((rt: any) => rt.is_enabled !== false && !matchedRouterIds.has(String(rt.id)))
    .map((rt: any) => ({
      id: rt.id, name: rt.name, host: rt.host, coa_port: rt.coa_port || 3799,
      has_radius_secret: !!rt.has_radius_secret, status: rt.status,
    }));
  res.json({
    ok: true,
    data,
    missing_routers,
    summary: {
      total: data.length,
      synced: data.filter((x: any) => x.state === 'SYNCED').length,
      out_of_sync: data.filter((x: any) => x.state === 'OUT_OF_SYNC').length,
      orphans: data.filter((x: any) => x.state === 'ORPHAN').length,
      manual: data.filter((x: any) => x.state === 'MANUAL').length,
      missing: missing_routers.length,
    },
  });
}));

router.post('/nas/:id/probe', asyncHandler(async (req, res) => {
  const nasRes = await pool.query('SELECT id, nasname, ports, description FROM nas WHERE id=$1', [req.params.id]);
  const nas = nasRes.rows[0];
  if (!nas) return res.status(404).json({ message: 'NAS entry not found' });
  const desc = String(nas.description || '');
  const rtRes = await pool.query(
    `SELECT * FROM network_routers WHERE integration_mode='RADIUS' AND (host=$1 OR ('IzanDesk router ' || id::text)=$2) LIMIT 1`,
    [String(nas.nasname || '').trim(), desc],
  );
  const rt = rtRes.rows[0];
  if (!rt) return res.status(404).json({ message: 'No linked RADIUS router found for this NAS entry' });
  const probe = await probeRadiusNas(rt);
  if (probe.reachable) {
    await pool.query("UPDATE network_routers SET status='ONLINE', last_seen_at=now(), last_error=NULL, updated_at=now() WHERE id=$1", [rt.id]);
    return res.json({ ok: true, reachable: true, code: probe.code ?? null, message: `NAS ${nas.nasname}:${rt.coa_port || 3799} acknowledged CoA probe.` });
  }
  const errMsg = String(probe.error || 'RADIUS NAS unreachable').slice(0, 500);
  await pool.query("UPDATE network_routers SET status='OFFLINE', last_error=$2, updated_at=now() WHERE id=$1", [rt.id, errMsg]);
  return res.status(502).json({ ok: false, reachable: false, message: `NAS unreachable: ${errMsg}`, error: errMsg });
}));

router.delete('/nas/:id', asyncHandler(async (req, res) => {
  const cur = await pool.query('SELECT id, nasname, shortname, description FROM nas WHERE id=$1', [req.params.id]);
  if (!cur.rows[0]) return res.status(404).json({ message: 'NAS entry not found' });
  await pool.query('DELETE FROM nas WHERE id=$1', [req.params.id]);
  await auditLog({ ...reqActor(req), action: 'RADIUS_NAS_DELETED', entity_type: 'nas', entity_id: String(req.params.id), details: cur.rows[0] }).catch(() => {});
  res.json({ ok: true, deleted_id: req.params.id });
}));

// RADIUS users sync (radcheck/radreply)
router.get('/users', asyncHandler(async (req, res) => {
  // Never return the stored PPPoE password — it is a live network credential.
  const q = String(req.query.q || '').trim().toLowerCase();
  const statusFilter = String(req.query.status || '').trim().toUpperCase();
  const conds: string[] = [];
  const params: any[] = [];
  if (statusFilter) { params.push(statusFilter); conds.push(`ru.status = $${params.length}`); }
  if (q) {
    params.push(`%${q}%`);
    const p = `$${params.length}`;
    conds.push(`(lower(COALESCE(ru.username,'')) LIKE ${p} OR lower(COALESCE(s.full_name,'')) LIKE ${p} OR lower(COALESCE(s.client_code,'')) LIKE ${p} OR lower(COALESCE(ru.profile,'')) LIKE ${p})`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [r, sumRes] = await Promise.all([
    pool.query(`SELECT ru.id, ru.subscriber_id, ru.username, ru.profile, ru.framed_ip_address,
        ru.status, ru.last_synced_at, ru.last_error, ru.created_at, ru.updated_at,
        s.full_name, s.client_code, s.status as subscriber_status, s.package_name
      FROM radius_users ru LEFT JOIN subscribers s ON s.id=ru.subscriber_id
      ${where}
      ORDER BY ru.updated_at DESC LIMIT 500`, params),
    pool.query(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status='SYNCED')::int AS synced,
        COUNT(*) FILTER (WHERE status='DISABLED')::int AS disabled,
        COUNT(*) FILTER (WHERE status='ERROR')::int AS errors
      FROM radius_users`).catch(() => ({ rows: [{}] as any[] })),
  ]);
  res.json({ data: r.rows, summary: sumRes.rows[0] || { total: r.rows.length, synced: 0, disabled: 0, errors: 0 } });
}));

router.post('/sync', asyncHandler(async (req, res) => {
  const { subscriber_ids } = req.body || {};
  const subs = subscriber_ids?.length
    ? (await pool.query(`SELECT s.*, bp.profile_name FROM subscribers s LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name WHERE s.id = ANY($1::uuid[]) AND s.username IS NOT NULL AND s.username <> ''`, [subscriber_ids])).rows
    : (await pool.query(`SELECT s.*, bp.profile_name FROM subscribers s LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name WHERE s.username IS NOT NULL AND s.username <> ''`)).rows;
  const results: any[] = [];
  for (const s of subs) {
    const profile = s.profile_name || s.package_name || 'default';
    const status = s.status === 'ACTIVE' ? 'SYNCED' : s.status === 'SUSPENDED' ? 'DISABLED' : 'SYNCED';
    try {
      await syncSubscriberToRadiusDb(s);
      await pool.query(`INSERT INTO radius_users(subscriber_id,username,password,profile,framed_ip_address,status,last_synced_at,last_error)
        VALUES($1,$2,$3,$4,$5,$6,now(),NULL)
        ON CONFLICT (username) DO UPDATE SET subscriber_id=$1,password=COALESCE($3,radius_users.password),profile=$4,framed_ip_address=$5,status=$6,last_synced_at=now(),last_error=NULL,updated_at=now()
        RETURNING *`,
        [s.id, s.username, s.password || null, profile, s.ip_address || null, status]);
      results.push({ username: s.username, status, profile, db: 'radcheck/radreply/radusergroup updated' });
    } catch (e: any) {
      await pool.query(`INSERT INTO radius_users(subscriber_id,username,password,profile,framed_ip_address,status,last_synced_at,last_error)
        VALUES($1,$2,$3,$4,$5,'ERROR',now(),$6)
        ON CONFLICT (username) DO UPDATE SET status='ERROR', last_error=$6, updated_at=now()`,
        [s.id, s.username, s.password || null, profile, s.ip_address || null, e.message || String(e)]);
      results.push({ username: s.username, status: 'ERROR', error: e.message });
    }
  }
  res.json({ ok: true, synced: results.filter(r=>r.status!=='ERROR').length, results, note: 'Synced to FreeRADIUS SQL tables (radcheck/radreply/radusergroup) in IzanDesk DB. Ensure FreeRADIUS service is running and connected to this DB.' });
}));

// CoA / PoD (RFC 3576)
router.post('/coa', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.username || !b.action) return res.status(400).json({ message: 'username and action are required' });
  const action = String(b.action).toUpperCase(); // DISCONNECT, CHANGE_SPEED, RECONNECT
  if (!['DISCONNECT', 'CHANGE_SPEED', 'RECONNECT'].includes(action)) {
    return res.status(400).json({ message: 'action must be DISCONNECT, CHANGE_SPEED, or RECONNECT' });
  }
  const attrs = b.attributes || {};
  if (typeof attrs !== 'object' || Array.isArray(attrs)) {
    return res.status(400).json({ message: 'attributes must be a JSON object' });
  }
  let nasInfo = '';
  let routerId = b.router_id || null;
  let rt: any = null;
  if (routerId) {
    const rr = await pool.query('SELECT id, name, host, integration_mode, radius_secret, coa_port, nas_identifier FROM network_routers WHERE id=$1', [routerId]);
    rt = rr.rows[0];
    if (!rt) return res.status(404).json({ message: 'Selected router not found' });
    if (action !== 'RECONNECT' && !rt.radius_secret) {
      return res.status(400).json({ message: 'Selected router is not a RADIUS NAS (missing shared secret). Choose a RADIUS router.' });
    }
  }
  // If no router specified, try to pick a RADIUS NAS or subscriber's router
  if (!rt) {
    const sub = await pool.query('SELECT router_id, provisioning_mode FROM subscribers WHERE username=$1 LIMIT 1', [b.username]);
    if (sub.rows[0]?.router_id) {
      routerId = sub.rows[0].router_id;
      const rr = await pool.query('SELECT name, host, integration_mode, radius_secret, coa_port, nas_identifier FROM network_routers WHERE id=$1', [routerId]);
      rt = rr.rows[0];
    } else {
      const rr = await pool.query("SELECT name, host, integration_mode, radius_secret, coa_port, nas_identifier, id FROM network_routers WHERE integration_mode='RADIUS' AND is_enabled=true ORDER BY created_at LIMIT 1");
      rt = rr.rows[0]; if (rt) routerId = rt.id;
    }
  }

  let status = 'QUEUED'; let msg = ''; let coaResult: any = null;
  const canSend = rt && rt.host && rt.radius_secret && (action === 'DISCONNECT' || action === 'CHANGE_SPEED');
  if (canSend) {
    try {
      coaResult = await sendCoaPacket({ host: rt.host, port: Number(rt.coa_port || 3799), secret: String(rt.radius_secret), username: b.username, action: action === 'DISCONNECT' ? 'DISCONNECT' : 'COA', attributes: attrs });
      if (coaResult.ok) { status = 'EXECUTED'; msg = action === 'DISCONNECT' ? 'PoD Disconnect sent and acknowledged by NAS' : 'CoA sent and acknowledged by NAS'; }
      else { status = 'FAILED'; msg = `CoA/PoD sent but no ACK: ${coaResult.error || 'code ' + coaResult.code}`; }
    } catch (e: any) { status = 'FAILED'; msg = `CoA/PoD failed: ${e.message}`; }
  } else if (action === 'RECONNECT') {
    status = 'EXECUTED'; msg = 'Reconnect/profile refresh requested (re-auth via RADIUS on next session).';
  } else {
    status = 'FAILED'; msg = 'No target NAS with host+shared secret+CoA port found. Select a RADIUS router/NAS or assign subscriber to a RADIUS-enabled router.';
  }
  if (rt) nasInfo = ` via NAS ${rt.name} (${rt.host}:${rt.coa_port || 3799})`;
  const response_message = msg + nasInfo;

  const r = await pool.query(`INSERT INTO coa_requests(subscriber_id,username,router_id,action,attributes,status,response_message,executed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,now()) RETURNING *`,
    [b.subscriber_id || null, b.username, routerId || null, action, JSON.stringify(attrs), status, response_message]);
  if (action === 'DISCONNECT' && status === 'EXECUTED') {
    await pool.query("UPDATE subscriber_sessions SET status='OFFLINE', rx_bps=0, tx_bps=0, updated_at=now() WHERE username=$1", [b.username]);
  }
  await auditLog({ ...reqActor(req), action: 'RADIUS_COA_SENT', entity_type: 'radius_coa', entity_id: String(r.rows[0]?.id || b.username), details: { username: b.username, action, router_id: routerId, status } }).catch(() => {});
  res.json({ ok: status === 'EXECUTED', request: r.rows[0], message: response_message, coa: coaResult });
}));

router.get('/coa', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const statusFilter = String(req.query.status || '').trim().toUpperCase();
  const conds: string[] = [];
  const params: any[] = [];
  if (statusFilter) { params.push(statusFilter); conds.push(`c.status = $${params.length}`); }
  if (q) {
    params.push(`%${q}%`);
    const p = `$${params.length}`;
    conds.push(`(lower(COALESCE(c.username,'')) LIKE ${p} OR lower(COALESCE(s.full_name,'')) LIKE ${p} OR lower(COALESCE(r.name,'')) LIKE ${p})`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const r = await pool.query(`SELECT c.*, s.full_name, s.client_code, r.name as router_name FROM coa_requests c
    LEFT JOIN subscribers s ON s.id=c.subscriber_id LEFT JOIN network_routers r ON r.id=c.router_id
    ${where}
    ORDER BY c.created_at DESC LIMIT 100`, params);
  res.json({ data: r.rows });
}));

export default router;
