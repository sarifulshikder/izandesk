import { Router } from 'express';
import { pool } from '../db';
import { freshRadiusSessionSql, radiusSessionSeenAtSql } from '../integrations/usage';
import { asyncHandler, sanitizeRouter, sanitizeRouters, networkGuard, hasNetworkWrite, ValidationError } from './helpers';
import { mikrotikTest, mikrotikTelemetry, mikrotikActiveSessions, mikrotikSyncPackage, mikrotikListPppSecrets, mikrotikListPppProfiles, mikrotikListHotspotUsers, mikrotikListHotspotProfiles, mikrotikSyncPppSecret, mikrotikProvisionWalledGardenRedirect, mikrotikProfileSpeeds, mikrotikSetPppSecretDisabled } from '../integrations/mikrotik';
import { invalidateMikrotikApi } from '../integrations/mikrotik-manager';
import { mikrotikErrorMessage } from '../integrations/mikrotik-errors';
import { syncNasForRouter, removeNasForRouter, syncAllRadiusNas, probeRadiusNas } from '../integrations/radius';
import { hashPassword } from '../utils/password';
import { TELEMETRY_TTL_MS } from '../config/runtime';
import { encryptSecretValue } from '../security/secret-store';
import { isRedisReady, redisDel, redisGetJson, redisSetJson } from '../infra/redis';
import { adjustStreamClients } from '../infra/metrics';
import { getLiveSessionsSnapshot, subscribeLiveSessions } from '../integrations/live-sessions';
import { getRouterTelemetryHistory } from '../integrations/telemetry-history';
import { emitSubscriberEvent } from '../integrations/billing';
import { auditLog, reqActor } from '../integrations/audit';
import { ensureSubscriberStaticIp } from './ipam';
import { clearSnmpBaselines, snmpProbeRouter } from '../integrations/snmp-traffic';
import { ingestNatRecords, lookupNatRecords, natIngestAuthorized } from '../integrations/nat-logs';

const router: Router = Router();
// CGNAT/BNG collectors push NAT records with a shared ingest token
// (NAT_LOG_INGEST_TOKEN) instead of a staff JWT; everything else keeps the
// normal staff network guard.
router.use((req, res, next) => {
  if (req.path === '/nat-logs' && req.method === 'POST' && natIngestAuthorized(req)) return next();
  return networkGuard(req, res, next);
});

// Lite mode reuses the last RouterOS telemetry for a short window so simply
// opening the Routers page doesn't open a new API session on every navigation.
const telemetryCache = new Map<string, { at: number; data: any }>();
const telemetryInFlight = new Map<string, Promise<any>>();
let lastSessionsPollAt = 0;
const SESSIONS_POLL_TTL_MS = Math.max(0, Number(process.env.SESSIONS_POLL_TTL_MS || 30_000));

// Routers CRUD
// ?nopoll=1 (or db_only=1) returns stored DB state without live MikroTik telemetry/login.
router.get('/routers', asyncHandler(async (req, res) => {
  const nopoll = ['1', 'true', 'yes'].includes(String(req.query.nopoll || req.query.db_only || '').toLowerCase());
  const mode = String(req.query.integration_mode || req.query.mode || '').toUpperCase();
  const enabled = req.query.enabled;
  const where: string[] = [];
  const params: any[] = [];
  if (mode) { params.push(mode); where.push(`integration_mode = $${params.length}`); }
  if (enabled === 'true' || enabled === '1') where.push('is_enabled = true');
  const sql = `SELECT * FROM network_routers ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY integration_mode ASC, created_at DESC`;
  const r = await pool.query(sql, params);
  const rows: any[] = [];
  for (const row of r.rows) {
    let t: any = null;
    let fromCache = false;
    const imode = String(row.integration_mode || 'API').toUpperCase();
    if (nopoll) {
      t = { status: row.is_enabled ? (row.status || 'UNKNOWN') : 'DISABLED', last_seen_at: row.last_seen_at };
    } else if (row.is_enabled && (imode === 'API' || imode === 'REST')) {
      const redisTelKey = `iz:router:telemetry:${row.id}`;
      const cached = telemetryCache.get(row.id);
      if (TELEMETRY_TTL_MS && cached && Date.now() - cached.at < TELEMETRY_TTL_MS) {
        t = cached.data;
        fromCache = true;
      } else {
        const redisCached = TELEMETRY_TTL_MS ? await redisGetJson<any>(redisTelKey) : null;
        if (redisCached) {
          t = redisCached;
          telemetryCache.set(row.id, { at: Date.now(), data: redisCached });
          fromCache = true;
        } else {
          const inFlight = telemetryInFlight.get(row.id);
          if (inFlight) {
            try { t = await inFlight; fromCache = true; } catch { t = { status: row.status || 'UNKNOWN', last_seen_at: row.last_seen_at }; fromCache = true; }
          } else {
            const p = (async () => {
              try {
                const live = await mikrotikTelemetry(row);
                const data = { ...live, last_seen_at: new Date().toISOString() };
                if (TELEMETRY_TTL_MS) {
                  telemetryCache.set(row.id, { at: Date.now(), data });
                  await redisSetJson(redisTelKey, data, Math.ceil(TELEMETRY_TTL_MS / 1000));
                }
                return data;
              } catch (e: any) {
                const data = { status: 'OFFLINE', last_seen_at: row.last_seen_at, last_error: mikrotikErrorMessage(e, row) };
                if (TELEMETRY_TTL_MS) {
                  telemetryCache.set(row.id, { at: Date.now(), data });
                  await redisSetJson(redisTelKey, data, Math.ceil(TELEMETRY_TTL_MS / 1000));
                }
                return data;
              }
            })().finally(() => telemetryInFlight.delete(row.id));
            telemetryInFlight.set(row.id, p);
            t = await p;
          }
        }
      }
    } else if (row.is_enabled && imode === 'RADIUS') {
      // RADIUS NAS reachability is polled by the network collector (CoA probe).
      // Here we return stored status; avoid fabricating fresh ONLINE on reads.
      t = { status: row.status || 'UNKNOWN', last_seen_at: row.last_seen_at, last_error: row.last_error };
    } else {
      t = { status: 'DISABLED', last_seen_at: row.last_seen_at };
    }
    const merged = { ...row, ...t };
    if (!fromCache && !nopoll) {
      const rateAvailable = merged.rate_available !== false;
      const rxBps = rateAvailable ? (merged.rx_bps ?? null) : null;
      const txBps = rateAvailable ? (merged.tx_bps ?? null) : null;
      const nextStatus = merged.status || row.status;
      const nextError = String(nextStatus || '').toUpperCase() === 'ONLINE'
        ? null
        : (merged.last_error ?? row.last_error ?? null);
      merged.last_error = nextError;
      await pool.query('UPDATE network_routers SET cpu_load=$1,memory_used_mb=$2,memory_total_mb=$3,rx_bps=$4,tx_bps=$5,uptime_seconds=$6,status=$7,last_seen_at=COALESCE($8,last_seen_at),identity=COALESCE($9,identity),board_name=COALESCE($10,board_name),last_error=$11,updated_at=now() WHERE id=$12',
        [merged.cpu_load ?? row.cpu_load ?? null, merged.memory_used_mb ?? row.memory_used_mb ?? null, merged.memory_total_mb ?? row.memory_total_mb ?? null, rxBps, txBps, merged.uptime_seconds ?? row.uptime_seconds ?? null, nextStatus, merged.last_seen_at || null, merged.identity || null, merged.board_name || null, nextError ? String(nextError).slice(0, 500) : null, row.id]);
    }
    rows.push(merged);
  }
  const [sessStats, subStats, nasRows, globalAgg] = await Promise.all([
    pool.query(`SELECT router_id,
        COUNT(*)::int AS total_sessions,
        COUNT(*) FILTER (WHERE status='ONLINE' AND updated_at >= now() - interval '10 minutes')::int AS online_sessions,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(rx_bps,0) ELSE 0 END),0)::bigint AS agg_rx_bps,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(tx_bps,0) ELSE 0 END),0)::bigint AS agg_tx_bps
      FROM subscriber_sessions GROUP BY router_id`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT router_id, COUNT(*)::int AS assigned_subscribers FROM subscribers WHERE router_id IS NOT NULL GROUP BY router_id`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT nasname, shortname, ports, description FROM nas`).catch(() => ({ rows: [] as any[] })),
    pool.query(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status='ONLINE' AND updated_at >= now() - interval '10 minutes')::int AS online,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(rx_bps,0) ELSE 0 END),0)::bigint AS agg_rx_bps,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(tx_bps,0) ELSE 0 END),0)::bigint AS agg_tx_bps
      FROM subscriber_sessions`).catch(() => ({ rows: [{}] as any[] })),
  ]);
  const sessByRouter = new Map<string, any>(sessStats.rows.map((x: any) => [String(x.router_id), x]));
  const subsByRouter = new Map<string, number>(subStats.rows.map((x: any) => [String(x.router_id), Number(x.assigned_subscribers || 0)]));
  const nasByHost = new Map<string, any>(nasRows.rows.map((x: any) => [String(x.nasname || '').trim(), x]));
  const enriched = rows.map((row: any) => {
    const ss = sessByRouter.get(String(row.id)) || {};
    const nas = nasByHost.get(String(row.host || '').trim());
    const nasExpectedDesc = `IzanDesk router ${row.id}`;
    const nasSynced = Boolean(nas && (!nas.description || nas.description === nasExpectedDesc) && (!nas.ports || Number(nas.ports) === Number(row.coa_port || 3799)));
    return {
      ...row,
      online_sessions: Number(ss.online_sessions || 0),
      total_sessions: Number(ss.total_sessions || 0),
      agg_rx_bps: Number(ss.agg_rx_bps || 0),
      agg_tx_bps: Number(ss.agg_tx_bps || 0),
      assigned_subscribers: subsByRouter.get(String(row.id)) || 0,
      nas_synced: nasSynced,
    };
  });
  const ga = globalAgg.rows[0] || {};
  res.json({
    data: sanitizeRouters(enriched),
    summary: {
      online: Number(ga.online || 0),
      total: Number(ga.total || 0),
      aggRxBps: Number(ga.agg_rx_bps || 0),
      aggTxBps: Number(ga.agg_tx_bps || 0),
    },
  });
}));

router.get('/routers/:id', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  const row = r.rows[0];
  if (!row) return res.status(404).json({ message: 'Router not found' });
  const [sess, subs, nasRes] = await Promise.all([
    pool.query(`SELECT
        COUNT(*)::int AS total_sessions,
        COUNT(*) FILTER (WHERE status='ONLINE' AND updated_at >= now() - interval '10 minutes')::int AS online_sessions,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(rx_bps,0) ELSE 0 END),0)::bigint AS agg_rx_bps,
        COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(tx_bps,0) ELSE 0 END),0)::bigint AS agg_tx_bps
      FROM subscriber_sessions WHERE router_id=$1`, [req.params.id]),
    pool.query(`SELECT COUNT(*)::int AS assigned_subscribers FROM subscribers WHERE router_id=$1`, [req.params.id]).catch(()=>({ rows:[{ assigned_subscribers: 0 }] } as any)),
    pool.query(`SELECT id, nasname, shortname, type, ports, description FROM nas WHERE nasname=$1 OR description=$2 LIMIT 1`, [String(row.host || '').trim(), `IzanDesk router ${row.id}`]).catch(() => ({ rows: [] as any[] })),
  ]);
  const nasRow = nasRes.rows[0] || null;
  const nasSynced = Boolean(nasRow && nasRow.nasname === String(row.host || '').trim() && (!nasRow.ports || Number(nasRow.ports) === Number(row.coa_port || 3799)) && (!nasRow.description || nasRow.description === `IzanDesk router ${row.id}`));
  res.json({
    ...sanitizeRouter(row),
    nas_synced: nasSynced,
    nas_entry: nasRow,
    stats: { ...(sess.rows[0] || {}), ...(subs.rows[0] || {}) },
  });
}));

router.get('/routers/:id/history', asyncHandler(async (req, res) => {
  const hours = Math.max(1, Math.min(24 * 90, Number(req.query.hours || 24) || 24));
  const data = await getRouterTelemetryHistory(String(req.params.id), hours);
  res.json({ ok: true, hours, data });
}));

router.post('/routers', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const mode = String(b.integration_mode || 'API').toUpperCase();
  if (!b.name || !b.host) return res.status(400).json({ message: 'name and host are required' });
  if (!['API','REST','RADIUS'].includes(mode)) return res.status(400).json({ message: 'integration_mode must be API, REST, or RADIUS' });
  if (mode === 'RADIUS' && !b.radius_secret) return res.status(400).json({ message: 'radius_secret is required for RADIUS routers' });
  const portFields: Array<[string, any, number]> = [
    ['api_port', b.api_port, 8728],
    ['rest_port', b.rest_port, mode === 'REST' ? 443 : 0],
    ['coa_port', b.coa_port, 3799],
    ['snmp_port', b.snmp_port, 161],
  ];
  const ports: Record<string, number> = {};
  for (const [name, value, fallback] of portFields) {
    if (value == null && fallback === 0) continue;
    const port = Number(value ?? fallback);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError(`${name} must be an integer between 1 and 65535`);
    ports[name] = port;
  }
  const encPass = encryptSecretValue(b.password);
  const encRadius = mode === 'RADIUS' ? encryptSecretValue(b.radius_secret) : null;
  const encSnmpCommunity = b.snmp_community
    ? encryptSecretValue(String(b.snmp_community))
    : (b.snmp_enabled ? encryptSecretValue('public') : null);
  const r = await pool.query(`INSERT INTO network_routers(
      name,host,api_port,rest_port,username,password,router_type,ros_version,use_ssl,tls_verify,tls_ca_cert,site,is_enabled,status,integration_mode,radius_secret,coa_port,nas_identifier,snmp_enabled,snmp_community,snmp_port
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'UNKNOWN',$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
    [
      b.name,b.host,
      mode === 'RADIUS' ? null : (mode === 'REST' ? (b.api_port != null ? ports.api_port : null) : (ports.api_port ?? 8728)),
      mode === 'RADIUS' ? null : (b.rest_port != null ? ports.rest_port : (mode === 'REST' ? 443 : null)),
      b.username || (mode === 'RADIUS' ? '' : 'admin'),
      encPass,
      b.router_type || 'MIKROTIK',
      b.ros_version || 'v7',
      !!b.use_ssl,
      !!b.tls_verify,
      b.tls_ca_cert ? String(b.tls_ca_cert).trim() : null,
      b.site || null,
      b.is_enabled !== false,
      mode,
      encRadius,
      ports.coa_port,
      b.nas_identifier || null,
      !!b.snmp_enabled, encSnmpCommunity, ports.snmp_port,
    ]);
  const warnings: string[] = [];
  try { await syncNasForRouter(r.rows[0]); } catch (e: any) { warnings.push(`NAS sync failed: ${e?.message || e}`); }
  await auditLog({ ...reqActor(req), action: 'ROUTER_CREATED', entity_type: 'router', entity_id: r.rows[0].id, details: { name: b.name, host: b.host, integration_mode: mode, is_enabled: b.is_enabled !== false, warnings: warnings.length ? warnings : undefined } }).catch(() => {});
  // Auto-provision captive portal rules in background so slow/offline routers never block creation.
  if (['API','REST'].includes(mode) && b.is_enabled !== false) {
    const created = r.rows[0];
    void Promise.allSettled([
      mikrotikProvisionWalledGardenRedirect(created, { addressList: 'izn-expired', portalUrl: process.env.CAPTIVE_EXPIRY_PORTAL_URL || 'https://izandesk.duckdns.org/expired', tag: 'IzanDesk-Expired' }),
      mikrotikProvisionWalledGardenRedirect(created, { addressList: 'izn-walled-garden', portalUrl: process.env.WALLED_GARDEN_PORTAL_URL || 'https://izandesk.duckdns.org/walled-garden', tag: 'IzanDesk-WalledGarden' }),
    ]);
  }
  res.status(201).json({ ...sanitizeRouter(r.rows[0]), ...(warnings.length ? { warnings } : {}) });
}));

router.put('/routers/:id', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const cur = await pool.query('SELECT * FROM network_routers WHERE id=$1',[req.params.id]);
  if (!cur.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const c = cur.rows[0];
  const mode = String(b.integration_mode ?? c.integration_mode ?? 'API').toUpperCase();
  if (!['API','REST','RADIUS'].includes(mode)) return res.status(400).json({ message: 'integration_mode must be API, REST, or RADIUS' });
  if (mode === 'RADIUS' && !(b.radius_secret || c.radius_secret)) return res.status(400).json({ message: 'radius_secret is required for RADIUS routers' });
  const nextApiPort = mode === 'RADIUS'
    ? null
    : (Object.prototype.hasOwnProperty.call(b, 'api_port')
        ? (b.api_port === null || b.api_port === '' ? null : Number(b.api_port))
        : (c.api_port ?? (mode === 'API' ? 8728 : null)));
  const nextRestPort = mode === 'RADIUS'
    ? null
    : (Object.prototype.hasOwnProperty.call(b, 'rest_port')
        ? (b.rest_port === null || b.rest_port === '' ? null : Number(b.rest_port))
        : (c.rest_port ?? (mode === 'REST' ? 443 : null)));
  for (const [name, value] of [
    ['api_port', nextApiPort],
    ['rest_port', nextRestPort],
    ['coa_port', b.coa_port ?? c.coa_port ?? 3799],
    ['snmp_port', b.snmp_port ?? c.snmp_port ?? 161],
  ] as Array<[string, any]>) {
    if (value == null) continue;
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError(`${name} must be an integer between 1 and 65535`);
  }
  const nextEnabled = b.is_enabled !== undefined ? !!b.is_enabled : !!c.is_enabled;
  const nextSnmpEnabled = b.snmp_enabled !== undefined ? !!b.snmp_enabled : !!c.snmp_enabled;
  const encPass = b.password ? (encryptSecretValue(b.password) || '') : '';
  const encRadius = b.radius_secret ? (encryptSecretValue(b.radius_secret) || '') : '';
  const encSnmp = b.snmp_community
    ? (encryptSecretValue(String(b.snmp_community)) || '')
    : (nextSnmpEnabled && !c.snmp_community ? (encryptSecretValue('public') || '') : '');
  const r = await pool.query(`UPDATE network_routers SET
      name=$1,host=$2,api_port=$3,rest_port=$4,username=$5,password=COALESCE(NULLIF($6,''),password),
      router_type=$7,ros_version=$8,use_ssl=$9,tls_verify=$10,tls_ca_cert=COALESCE($11,tls_ca_cert),
      site=$12,is_enabled=$13,integration_mode=$14,
      radius_secret=CASE WHEN $14='RADIUS' THEN COALESCE(NULLIF($15,''), radius_secret) ELSE NULL END,
      coa_port=$16,nas_identifier=$17,
      snmp_enabled=$18,
      snmp_community=COALESCE(NULLIF($19,''),snmp_community),
      snmp_port=$20,updated_at=now()
    WHERE id=$21 RETURNING *`,
    [
      b.name??c.name,b.host??c.host,
      nextApiPort,
      nextRestPort,
      b.username??c.username,encPass,
      b.router_type??c.router_type,b.ros_version??c.ros_version,b.use_ssl??c.use_ssl,
      b.tls_verify!==undefined?!!b.tls_verify:!!c.tls_verify,
      b.tls_ca_cert!==undefined?(b.tls_ca_cert?String(b.tls_ca_cert).trim():''):null,
      b.site??c.site,nextEnabled,
      mode, encRadius, Number(b.coa_port ?? c.coa_port ?? 3799), b.nas_identifier ?? c.nas_identifier,
      nextSnmpEnabled,
      encSnmp,
      Math.min(65535, Math.max(1, Number(b.snmp_port ?? c.snmp_port ?? 161) || 161)),
      req.params.id
    ]);
  telemetryCache.delete(req.params.id);
  if (!r.rows[0].snmp_enabled) clearSnmpBaselines(String(req.params.id));
  await redisDel(`iz:router:telemetry:${req.params.id}`);
  await invalidateMikrotikApi(String(req.params.id)).catch(() => {});
  const warnings: string[] = [];
  try { await syncNasForRouter(r.rows[0], c.host); } catch (e: any) { warnings.push(`NAS sync failed: ${e?.message || e}`); }
  await auditLog({ ...reqActor(req), action: 'ROUTER_UPDATED', entity_type: 'router', entity_id: req.params.id, details: { name: r.rows[0].name, host: r.rows[0].host, integration_mode: mode, is_enabled: nextEnabled, warnings: warnings.length ? warnings : undefined } }).catch(() => {});
  // Only re-provision captive portal rules when connectivity/mode fields changed (background, non-blocking).
  const connectivityChanged =
    String(r.rows[0].host || '') !== String(c.host || '') ||
    mode !== String(c.integration_mode || 'API').toUpperCase() ||
    nextApiPort !== c.api_port ||
    nextRestPort !== c.rest_port ||
    Boolean(r.rows[0].use_ssl) !== Boolean(c.use_ssl) ||
    Boolean(r.rows[0].tls_verify) !== Boolean(c.tls_verify) ||
    Boolean(b.password) ||
    String(r.rows[0].username || '') !== String(c.username || '') ||
    (nextEnabled && !c.is_enabled);
  if (['API','REST'].includes(mode) && nextEnabled && connectivityChanged) {
    const updated = r.rows[0];
    void Promise.allSettled([
      mikrotikProvisionWalledGardenRedirect(updated, { addressList: 'izn-expired', portalUrl: process.env.CAPTIVE_EXPIRY_PORTAL_URL || 'https://izandesk.duckdns.org/expired', tag: 'IzanDesk-Expired' }),
      mikrotikProvisionWalledGardenRedirect(updated, { addressList: 'izn-walled-garden', portalUrl: process.env.WALLED_GARDEN_PORTAL_URL || 'https://izandesk.duckdns.org/walled-garden', tag: 'IzanDesk-WalledGarden' }),
    ]);
  }
  res.json({ ...sanitizeRouter(r.rows[0]), ...(warnings.length ? { warnings } : {}) });
}));

router.delete('/routers/:id', asyncHandler(async (req, res) => {
  const cur = await pool.query('SELECT * FROM network_routers WHERE id=$1',[req.params.id]);
  if (!cur.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const [subCnt, sessCnt] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS n FROM subscribers WHERE router_id=$1', [req.params.id]).catch(() => ({ rows: [{ n: 0 }] })),
    pool.query('SELECT COUNT(*)::int AS n FROM subscriber_sessions WHERE router_id=$1', [req.params.id]).catch(() => ({ rows: [{ n: 0 }] })),
  ]);
  await pool.query('DELETE FROM network_routers WHERE id=$1',[req.params.id]);
  telemetryCache.delete(req.params.id);
  clearSnmpBaselines(String(req.params.id));
  await redisDel(`iz:router:telemetry:${req.params.id}`);
  await invalidateMikrotikApi(String(req.params.id)).catch(() => {});
  const warnings: string[] = [];
  try { await removeNasForRouter(cur.rows[0]); } catch (e: any) { warnings.push(`NAS removal failed: ${e?.message || e}`); }
  await auditLog({ ...reqActor(req), action: 'ROUTER_DELETED', entity_type: 'router', entity_id: req.params.id, details: { name: cur.rows[0].name, host: cur.rows[0].host, affected_subscribers: Number(subCnt.rows[0]?.n || 0), removed_sessions: Number(sessCnt.rows[0]?.n || 0) } }).catch(() => {});
  res.json({
    ok: true,
    deleted_id: req.params.id,
    affected_subscribers: Number(subCnt.rows[0]?.n || 0),
    removed_sessions: Number(sessCnt.rows[0]?.n || 0),
    ...(warnings.length ? { warnings } : {}),
  });
}));

router.post('/routers/sync-radius-nas', asyncHandler(async (req, res) => {
  const result = await syncAllRadiusNas();
  await auditLog({ ...reqActor(req), action: 'RADIUS_NAS_SYNC', entity_type: 'nas', entity_id: 'all', details: result }).catch(() => {});
  res.json({ ok: true, ...result, note: 'RADIUS-mode routers synced to FreeRADIUS nas table. Restart/reload FreeRADIUS if clients are not picked up dynamically.' });
}));

router.post('/routers/:id/test', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1',[req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  const mode = String(row.integration_mode || 'API').toUpperCase();
  const clearCache = async () => {
    telemetryCache.delete(req.params.id);
    await redisDel(`iz:router:telemetry:${req.params.id}`).catch(() => {});
  };
  try {
    if (mode === 'API' || mode === 'REST') {
      const result = await mikrotikTest(row);
      await pool.query(`UPDATE network_routers SET status='ONLINE', last_seen_at=now(), last_error=NULL, identity=$1, updated_at=now() WHERE id=$2`, [result.identity || row.identity || row.name, req.params.id]);
      await clearCache();
      return res.json({ ok: true, message: `Real ${mode} connection successful. Identity: ${result.identity}`, identity: result.identity, integration_mode: mode });
    } else {
      if (!row.radius_secret) return res.status(400).json({ message: 'RADIUS shared secret is required' });
      const probe = await probeRadiusNas(row);
      if (probe.reachable) {
        await pool.query(`UPDATE network_routers SET status='ONLINE', last_seen_at=now(), last_error=NULL, identity=COALESCE(identity,$1), updated_at=now() WHERE id=$2`, [row.nas_identifier || row.name.replace(/\s+/g,'-').toUpperCase(), req.params.id]);
        await clearCache();
        return res.json({ ok: true, message: `RADIUS NAS reachable on CoA port ${row.coa_port||3799}.`, identity: row.nas_identifier || row.identity || row.name, integration_mode: mode, coa_port: row.coa_port || 3799, probe_code: probe.code ?? null });
      }
      const errMsg = String(probe.error || 'RADIUS NAS unreachable').slice(0, 500);
      await pool.query(`UPDATE network_routers SET status='OFFLINE', last_error=$2, updated_at=now() WHERE id=$1`, [req.params.id, errMsg]);
      await clearCache();
      return res.status(502).json({ ok: false, message: `RADIUS NAS unreachable: ${errMsg}`, integration_mode: mode, coa_port: row.coa_port || 3799 });
    }
  } catch (e: any) {
    await pool.query(`UPDATE network_routers SET status='OFFLINE', last_error=$2, updated_at=now() WHERE id=$1`, [req.params.id, mikrotikErrorMessage(e, row).slice(0, 500)]);
    await clearCache();
    return res.status(502).json({ ok: false, message: `Connection failed: ${mikrotikErrorMessage(e, row)}`, integration_mode: mode });
  }
}));

/** Verify SNMP v2c reachability and PPPoE interface discovery for a router. */
router.post('/routers/:id/snmp-test', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  const subs = (await pool.query(`SELECT username FROM subscribers WHERE username IS NOT NULL AND username <> ''`).catch(() => ({ rows: [] as any[] }))).rows;
  const usernames = new Set(subs.map((s: any) => String(s.username)));
  const override = req.body?.snmp_community ? String(req.body.snmp_community) : undefined;
  const probe = await snmpProbeRouter(row, usernames, override);
  if (!probe.ok) {
    return res.status(502).json({ ok: false, message: probe.error || 'SNMP probe failed', ...probe });
  }
  res.json({
    ok: true,
    message: `SNMP reachable: ${probe.interfaces} interface(s), ${probe.matched} subscriber PPPoE interface(s) matched.`,
    ...probe,
  });
}));

/** Pull PPP profile rate-limits into bandwidth packages for plan-vs-live checks. */
router.post('/routers/:id/sync-plan-speeds', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  if (!['API', 'REST'].includes(String(row.integration_mode || 'API').toUpperCase())) {
    return res.status(400).json({ message: 'Plan speed sync is supported only for direct API/REST MikroTik routers' });
  }
  const profiles = await mikrotikProfileSpeeds(row);
  let updated = 0;
  for (const p of profiles) {
    const res2 = await pool.query(
      'UPDATE bandwidth_packages SET download_mbps=$1, upload_mbps=$2, updated_at=now() WHERE name=$3',
      [p.down, p.up, p.name],
    ).catch(() => ({ rowCount: 0 }));
    updated += Number(res2.rowCount || 0);
  }
  await auditLog({ ...reqActor(req), action: 'ROUTER_PLAN_SPEEDS_SYNCED', entity_type: 'router', entity_id: req.params.id, details: { found: profiles.length, updated } }).catch(() => {});
  res.json({ ok: true, found: profiles.length, updated, profiles });
}));

// Bandwidth packages
router.get('/packages', asyncHandler(async (_req, res) => {
  const r = await pool.query('SELECT * FROM bandwidth_packages ORDER BY download_mbps ASC');
  res.json({ data: r.rows });
}));
router.post('/packages', asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ message: 'name is required' });
  const validityValue = b.validity_value === '' || b.validity_value == null ? null : Number(b.validity_value);
  const validityUnit = b.validity_unit ? String(b.validity_unit).toUpperCase() : null;
  const down = b.download_mbps === '' || b.download_mbps == null ? null : Number(b.download_mbps);
  const up = b.upload_mbps === '' || b.upload_mbps == null ? null : Number(b.upload_mbps);
  const r = await pool.query(`INSERT INTO bandwidth_packages(name,profile_name,download_mbps,upload_mbps,burst_download_mbps,burst_upload_mbps,burst_threshold_download_mbps,burst_threshold_upload_mbps,burst_time_sec,priority,queue_type,price,description,is_active,data_cap_gb,fup_speed_mbps,validity_value,validity_unit)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
    [b.name,b.profile_name||null,down,up,b.burst_download_mbps||null,b.burst_upload_mbps||null,b.burst_threshold_download_mbps||null,b.burst_threshold_upload_mbps||null,b.burst_time_sec||null,b.priority??8,b.queue_type||null,b.price||0,b.description||null,b.is_active!==false,b.data_cap_gb===''||b.data_cap_gb==null?null:Number(b.data_cap_gb),b.fup_speed_mbps===''||b.fup_speed_mbps==null?null:Number(b.fup_speed_mbps),validityValue,validityUnit]);
  res.status(201).json(r.rows[0]);
}));
router.put('/packages/:id', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const c = (await pool.query('SELECT * FROM bandwidth_packages WHERE id=$1',[req.params.id])).rows[0];
  if (!c) return res.status(404).json({ message: 'Package not found' });
  const validityValue = b.validity_value === '' ? null : (b.validity_value == null ? c.validity_value : Number(b.validity_value));
  const validityUnit = b.validity_unit === '' ? null : (b.validity_unit == null ? c.validity_unit : String(b.validity_unit).toUpperCase());
  const down = b.download_mbps === '' ? null : (b.download_mbps == null ? c.download_mbps : Number(b.download_mbps));
  const up = b.upload_mbps === '' ? null : (b.upload_mbps == null ? c.upload_mbps : Number(b.upload_mbps));
  const r = await pool.query(`UPDATE bandwidth_packages SET name=$1,profile_name=$2,download_mbps=$3,upload_mbps=$4,burst_download_mbps=$5,burst_upload_mbps=$6,burst_threshold_download_mbps=$7,burst_threshold_upload_mbps=$8,burst_time_sec=$9,priority=$10,queue_type=$11,price=$12,description=$13,is_active=$14,data_cap_gb=$15,fup_speed_mbps=$16,validity_value=$17,validity_unit=$18,updated_at=now() WHERE id=$19 RETURNING *`,
    [b.name??c.name,b.profile_name??c.profile_name,down,up,b.burst_download_mbps??c.burst_download_mbps,b.burst_upload_mbps??c.burst_upload_mbps,b.burst_threshold_download_mbps??c.burst_threshold_download_mbps,b.burst_threshold_upload_mbps??c.burst_threshold_upload_mbps,b.burst_time_sec??c.burst_time_sec,b.priority??c.priority,(b.queue_type === '' ? null : (b.queue_type ?? c.queue_type)),b.price??c.price,b.description??c.description,b.is_active??c.is_active, b.data_cap_gb==='' ? null : (b.data_cap_gb ?? c.data_cap_gb), b.fup_speed_mbps==='' ? null : (b.fup_speed_mbps ?? c.fup_speed_mbps), validityValue, validityUnit, req.params.id]);
  res.json(r.rows[0]);
}));
router.delete('/packages/:id', asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM bandwidth_packages WHERE id=$1',[req.params.id]);
  res.json({ ok: true });
}));

// Sync packages to routers (Simple Queues / Queue Trees / PPP profiles) - direct API/REST provisioning
router.post('/packages/sync', asyncHandler(async (req, res) => {
  const { router_ids, package_ids } = req.body || {};
  const routers = router_ids?.length
    ? (await pool.query("SELECT * FROM network_routers WHERE id = ANY($1::uuid[]) AND integration_mode IN ('API','REST') AND is_enabled=true",[router_ids])).rows
    : (await pool.query("SELECT * FROM network_routers WHERE is_enabled=true AND integration_mode IN ('API','REST')")).rows;
  const pkgs = package_ids?.length ? (await pool.query('SELECT * FROM bandwidth_packages WHERE id = ANY($1::uuid[])',[package_ids])).rows : (await pool.query('SELECT * FROM bandwidth_packages WHERE is_active=true')).rows;
  const results: any[] = [];
  for (const rt of routers) {
    for (const p of pkgs) {
      try {
        const syncRes = await mikrotikSyncPackage(rt, p);
        const remoteRef = syncRes.remote_ref || `${String(rt.integration_mode||'API').toLowerCase()}:${p.queue_type === 'QUEUE_TREE' ? `qt-${p.profile_name||p.name}` : `sq-${p.profile_name||p.name}`}`;
        await pool.query(`INSERT INTO router_package_sync(router_id,package_id,sync_status,last_synced_at,remote_ref,last_error)
          VALUES($1,$2,'SYNCED',now(),$3,NULL)
          ON CONFLICT (router_id,package_id) DO UPDATE SET sync_status='SYNCED', last_synced_at=now(), remote_ref=$3, last_error=NULL`,
          [rt.id,p.id,remoteRef]);
        results.push({ router: rt.name, mode: rt.integration_mode, package: p.name, queue_type: p.queue_type, remote_ref: remoteRef, status: 'SYNCED', real: true });
      } catch (e: any) {
        const remoteRef = `${String(rt.integration_mode||'API').toLowerCase()}:ERR`;
        await pool.query(`INSERT INTO router_package_sync(router_id,package_id,sync_status,last_synced_at,remote_ref,last_error)
          VALUES($1,$2,'FAILED',now(),$3,$4)
          ON CONFLICT (router_id,package_id) DO UPDATE SET sync_status='FAILED', last_synced_at=now(), remote_ref=$3, last_error=$4`,
          [rt.id,p.id,remoteRef, e.message || String(e)]);
        results.push({ router: rt.name, mode: rt.integration_mode, package: p.name, status: 'FAILED', error: e.message });
      }
    }
  }
  res.json({ ok: true, synced: results.filter(r=>r.status==='SYNCED').length, failed: results.filter(r=>r.status==='FAILED').length, results, note: 'Real provisioning to MikroTik API/REST attempted (PPP profile + optional simple queue). RADIUS-mode routers use AAA profiles via RADIUS sync.' });
}));

router.get('/packages/sync-status', asyncHandler(async (_req, res) => {
  const r = await pool.query(`SELECT s.*, r.name as router_name, r.integration_mode, p.name as package_name, p.download_mbps, p.upload_mbps, p.queue_type
    FROM router_package_sync s JOIN network_routers r ON r.id=s.router_id JOIN bandwidth_packages p ON p.id=s.package_id
    ORDER BY s.last_synced_at DESC NULLS LAST`);
  res.json({ data: r.rows });
}));

// MikroTik import (preview + import) for PPP/Hotspot users & profiles
function mbpsFromRateLimit(rate: any): number {
  const s = String(rate || '').trim();
  if (!s) return 0;
  const first = s.split(/\s+/)[0] || s;
  const pick = (x: string) => {
    const m = String(x || '').trim().match(/^([\d.]+)\s*([kKmMgG])?/);
    if (!m) return 0;
    const n = Number(m[1]); if (!Number.isFinite(n)) return 0;
    const u = (m[2] || '').toLowerCase();
    if (u === 'g') return Math.round(n * 1000);
    if (u === 'k') return Math.max(1, Math.round(n / 1000));
    return Math.round(n);
  };
  const parts = first.split('/');
  return Math.max(pick(parts[0] || ''), pick(parts[1] || parts[0] || '')) || 0;
}

router.get('/routers/:id/mikrotik/import-preview', asyncHandler(async (req, res) => {
  // The preview includes PPP secret passwords — restrict to network engineers.
  if (!hasNetworkWrite(req)) return res.status(403).json({ message: 'Insufficient permissions to view router secrets' });
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  const mode = String(row.integration_mode || 'API').toUpperCase();
  if (!['API', 'REST'].includes(mode)) return res.status(400).json({ message: 'Import is supported only for direct API/REST MikroTik routers' });
  const type = String(req.query.type || '').toLowerCase();
  try {
    if (type === 'ppp-secrets' || type === 'ppp_users' || type === 'ppp-users') {
      const items = await mikrotikListPppSecrets(row);
      const names = items.map((x: any) => x.name).filter(Boolean);
      const existing = names.length ? (await pool.query('SELECT username FROM subscribers WHERE username = ANY($1::text[])', [names])).rows.map((x: any) => x.username) : [];
      const set = new Set(existing);
      return res.json({ ok: true, type: 'ppp-secrets', count: items.length, items: items.map((x: any) => ({ ...x, exists: set.has(x.name) })) });
    }
    if (type === 'ppp-profiles' || type === 'ppp_profiles') {
      const items = await mikrotikListPppProfiles(row);
      const names = items.map((x: any) => x.name).filter(Boolean);
      const existing = names.length ? (await pool.query('SELECT name, profile_name FROM bandwidth_packages WHERE name = ANY($1::text[]) OR profile_name = ANY($1::text[])', [names])).rows : [];
      const set = new Set(existing.flatMap((x: any) => [x.name, x.profile_name]).filter(Boolean));
      return res.json({ ok: true, type: 'ppp-profiles', count: items.length, items: items.map((x: any) => ({ ...x, exists: set.has(x.name) })) });
    }
    if (type === 'hotspot-users' || type === 'hotspot_users') {
      const items = await mikrotikListHotspotUsers(row);
      const names = items.map((x: any) => x.name).filter(Boolean);
      const existing = names.length ? (await pool.query('SELECT username FROM subscribers WHERE username = ANY($1::text[])', [names])).rows.map((x: any) => x.username) : [];
      const set = new Set(existing);
      return res.json({ ok: true, type: 'hotspot-users', count: items.length, items: items.map((x: any) => ({ ...x, exists: set.has(x.name) })) });
    }
    if (type === 'hotspot-profiles' || type === 'hotspot_profiles') {
      const items = await mikrotikListHotspotProfiles(row);
      const names = items.map((x: any) => x.name).filter(Boolean);
      const existing = names.length ? (await pool.query('SELECT name, profile_name FROM bandwidth_packages WHERE name = ANY($1::text[]) OR profile_name = ANY($1::text[])', [names])).rows : [];
      const set = new Set(existing.flatMap((x: any) => [x.name, x.profile_name]).filter(Boolean));
      return res.json({ ok: true, type: 'hotspot-profiles', count: items.length, items: items.map((x: any) => ({ ...x, exists: set.has(x.name) })) });
    }
    return res.status(400).json({ message: 'type must be ppp-secrets, ppp-profiles, hotspot-users, or hotspot-profiles' });
  } catch (e: any) {
    return res.status(502).json({ ok: false, message: `Failed to fetch from MikroTik: ${e.message || e}` });
  }
}));

/* ------------------------------------------------------------------ */
/* PPPoE audit: compare router /ppp/secret against IzanDesk subscribers */
/* ------------------------------------------------------------------ */

router.get('/routers/:id/ppp-audit', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  const mode = String(row.integration_mode || 'API').toUpperCase();
  if (!['API', 'REST'].includes(mode)) return res.status(400).json({ message: 'PPPoE audit is supported only for direct API/REST MikroTik routers' });

  let secrets: any[];
  try {
    secrets = await mikrotikListPppSecrets(row);
  } catch (e: any) {
    return res.status(502).json({ ok: false, message: `Failed to fetch PPP secrets from MikroTik: ${e.message || e}` });
  }
  const names = secrets.map((s: any) => String(s.name)).filter(Boolean);
  const subs = (await pool.query(
    `SELECT s.id, s.client_code, s.full_name, s.username, s.status, s.connection_type, s.package_name, s.password, s.mac_address, s.ip_address,
            s.provisioning_mode, s.router_id, s.suspension_stage, s.walled_garden, bp.profile_name AS package_profile
     FROM subscribers s LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name
     WHERE s.username = ANY($1::text[]) OR (s.router_id=$2 AND COALESCE(s.provisioning_mode,'')='ROUTER' AND UPPER(COALESCE(s.connection_type,'')) <> 'HOTSPOT')`,
    [names.length ? names : [''], req.params.id])).rows;
  const byUsername = new Map<string, any>();
  for (const s of subs) if (s.username) byUsername.set(String(s.username), s);
  const seen = new Set<string>();
  const norm = (v: any) => String(v || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  const rows: any[] = [];
  const summary: Record<string, number> = {};
  const addIssue = (type: string) => { summary[type] = (summary[type] || 0) + 1; };

  for (const secret of secrets) {
    const name = String(secret.name);
    seen.add(name);
    const sub = byUsername.get(name);
    const issues: any[] = [];
    if (!sub) {
      issues.push({ type: 'MISSING_IN_APP', detail: 'PPP secret exists on the router but no subscriber has this username' });
    } else {
      const expectedProfile = String(sub.package_profile || sub.package_name || 'default');
      const routerProfile = String(secret.profile || '');
      const isWalledProfile = /walled/i.test(routerProfile);
      const subWalled = !!sub.walled_garden || String(sub.suspension_stage || '').toUpperCase() === 'WALLED_GARDEN';
      const subInactive = ['EXPIRED', 'SUSPENDED', 'TERMINATED'].includes(String(sub.status || '').toUpperCase());
      // The restricted profile is the intended state for unpaid/expired/walled
      // subscribers, so it is not a mismatch for them.
      const restrictedExpected = isWalledProfile && (subWalled || subInactive);
      if (routerProfile && expectedProfile !== 'default' && routerProfile !== expectedProfile && !restrictedExpected) {
        issues.push({ type: 'PROFILE_MISMATCH', detail: `Router profile "${secret.profile}" != package profile "${expectedProfile}"` });
      }
      // The inverse is a real problem: a walled/restricted subscriber still has
      // full-speed access on the router.
      if (subWalled && !isWalledProfile && routerProfile === expectedProfile) {
        issues.push({ type: 'RESTRICTION_NOT_APPLIED', detail: `Subscriber is walled-garden but router profile "${routerProfile}" is full speed` });
      }
      const hardBlocked = ['SUSPENDED', 'TERMINATED', 'EXPIRED'].includes(String(sub.status));
      const expectedDisabled = hardBlocked && !subWalled;
      if (!!secret.disabled !== expectedDisabled) {
        issues.push({ type: 'STATUS_MISMATCH', detail: `Router disabled=${!!secret.disabled} but subscriber ${sub.status}${subWalled ? ' (walled garden)' : ''} expects disabled=${expectedDisabled}` });
      }
      if (sub.mac_address && secret.caller_id && norm(sub.mac_address) !== norm(secret.caller_id)) {
        issues.push({ type: 'MAC_MISMATCH', detail: `Router caller-id ${secret.caller_id} != subscriber MAC ${sub.mac_address}` });
      }
      if (sub.password && secret.password && String(sub.password) !== String(secret.password)) {
        issues.push({ type: 'PASSWORD_MISMATCH', detail: 'Router PPP password differs from the stored subscriber secret' });
      }
      const expectedIp = String(sub.ip_address || '').trim();
      const routerIp = String(secret.remote_address || '').trim();
      if (expectedIp && routerIp !== expectedIp) {
        issues.push({ type: 'IP_MISMATCH', detail: `Router remote-address "${routerIp || '(dynamic pool)'}" != subscriber static IP "${expectedIp}"` });
      } else if (!expectedIp && ['ACTIVE', 'PENDING'].includes(String(sub.status || '').toUpperCase())) {
        issues.push({ type: 'NO_STATIC_IP', detail: 'Subscriber is active but has no static IP assigned' });
      }
    }
    for (const i of issues) addIssue(i.type);
    if (issues.length) {
      rows.push({
        username: name,
        subscriber_id: sub?.id || null,
        client_code: sub?.client_code || null,
        full_name: sub?.full_name || null,
        status: sub?.status || null,
        issues,
        router: { profile: secret.profile, disabled: !!secret.disabled, caller_id: secret.caller_id || null, remote_address: secret.remote_address || null },
        app: sub ? { package_name: sub.package_name, profile: sub.package_profile || null, status: sub.status, mac_address: sub.mac_address || null, ip_address: sub.ip_address || null } : null,
      });
    }
  }
  for (const s of subs) {
    if (!s.username || seen.has(String(s.username))) continue;
    if (String(s.provisioning_mode || '').toUpperCase() !== 'ROUTER' || String(s.router_id) !== String(req.params.id)) continue;
    if (String(s.connection_type || '').toUpperCase() === 'HOTSPOT') continue;
    const issue = { type: 'MISSING_ON_ROUTER', detail: 'Subscriber is assigned to this router but has no PPP secret' };
    addIssue(issue.type);
    rows.push({
      username: s.username, subscriber_id: s.id, client_code: s.client_code, full_name: s.full_name, status: s.status,
      issues: [issue], router: null,
      app: { package_name: s.package_name, profile: s.package_profile || null, status: s.status, mac_address: s.mac_address || null, ip_address: s.ip_address || null },
    });
  }
  res.json({ ok: true, router: { id: row.id, name: row.name }, router_secrets: secrets.length, matched_subscribers: subs.length, issues: rows.length, summary, rows });
}));

router.post('/routers/:id/ppp-audit/fix', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toUpperCase();
  const username = String(b.username || '').trim();
  if (!username) return res.status(400).json({ message: 'username is required' });
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  if (!['API', 'REST'].includes(String(row.integration_mode || 'API').toUpperCase())) {
    return res.status(400).json({ message: 'PPPoE audit fixes are supported only for direct API/REST MikroTik routers' });
  }
  let result: any;
  if (action === 'PUSH_TO_ROUTER') {
    const sub = (await pool.query(
      `SELECT s.*, bp.profile_name FROM subscribers s LEFT JOIN bandwidth_packages bp ON bp.name=s.package_name WHERE s.username=$1`, [username])).rows[0];
    if (!sub) return res.status(404).json({ message: 'No subscriber with this username' });
    if (String(sub.connection_type || '').toUpperCase() === 'HOTSPOT') {
      return res.status(400).json({ message: 'HOTSPOT subscribers cannot be pushed to /ppp/secret' });
    }
    result = await mikrotikSyncPppSecret(row, sub);
  } else if (action === 'ENABLE_ON_ROUTER' || action === 'DISABLE_ON_ROUTER') {
    result = await mikrotikSetPppSecretDisabled(row, username, action === 'DISABLE_ON_ROUTER');
  } else {
    return res.status(400).json({ message: 'action must be PUSH_TO_ROUTER, ENABLE_ON_ROUTER or DISABLE_ON_ROUTER' });
  }
  await auditLog({ ...reqActor(req), action: 'PPPOE_AUDIT_FIX', entity_type: 'router', entity_id: req.params.id, details: { username, fix: action, result } });
  res.json({ ok: true, result });
}));

router.post('/routers/:id/mikrotik/import', asyncHandler(async (req, res) => {
  const r = await pool.query('SELECT * FROM network_routers WHERE id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Router not found' });
  const row = r.rows[0];
  const mode = String(row.integration_mode || 'API').toUpperCase();
  if (!['API', 'REST'].includes(mode)) return res.status(400).json({ message: 'Import is supported only for direct API/REST MikroTik routers' });

  const b = req.body || {};
  const type = String(b.type || '').toLowerCase();
  const selected: string[] = Array.isArray(b.selected) ? b.selected.map((x: any) => String(x)) : [];
  const selectedSet = selected.length ? new Set(selected) : null;
  const opts = b.options || {};
  const skipExisting = opts.skip_existing !== false; // default true
  const provisionRouterMode = opts.provisioning_mode ? String(opts.provisioning_mode).toUpperCase() : 'ROUTER';

  const summary = { imported: 0, skipped: 0, failed: 0, errors: [] as any[] };

  try {
    if (type === 'ppp-profiles' || type === 'ppp_profiles') {
      const items = await mikrotikListPppProfiles(row);
      for (const it of items) {
        if (selectedSet && !selectedSet.has(it.name)) continue;
        try {
          const ex = await pool.query('SELECT id FROM bandwidth_packages WHERE name=$1 OR profile_name=$1 LIMIT 1', [it.name]);
          if (ex.rows[0]) { summary.skipped++; continue; }
          const speed = Math.max(1, mbpsFromRateLimit(it.rate_limit) || 1);
          await pool.query(`INSERT INTO bandwidth_packages(name,profile_name,download_mbps,upload_mbps,queue_type,priority,price,description,is_active)
            VALUES($1,$2,$3,$4,'SIMPLE',8,0,$5,true)`,
            [it.name, it.name, speed, speed, it.comment || `Imported from MikroTik ${row.name}`]);
          summary.imported++;
        } catch (e: any) { summary.failed++; summary.errors.push({ name: it.name, error: e.message }); }
      }
      return res.json({ ok: true, type: 'ppp-profiles', ...summary });
    }

    if (type === 'hotspot-profiles' || type === 'hotspot_profiles') {
      const items = await mikrotikListHotspotProfiles(row);
      for (const it of items) {
        if (selectedSet && !selectedSet.has(it.name)) continue;
        try {
          const ex = await pool.query('SELECT id FROM bandwidth_packages WHERE name=$1 OR profile_name=$1 LIMIT 1', [it.name]);
          if (ex.rows[0]) { summary.skipped++; continue; }
          const speed = Math.max(1, mbpsFromRateLimit(it.rate_limit) || 1);
          await pool.query(`INSERT INTO bandwidth_packages(name,profile_name,download_mbps,upload_mbps,queue_type,priority,price,description,is_active)
            VALUES($1,$2,$3,$4,'SIMPLE',8,0,$5,true)`,
            [it.name, it.name, speed, speed, it.comment || `Imported Hotspot profile from MikroTik ${row.name}`]);
          summary.imported++;
        } catch (e: any) { summary.failed++; summary.errors.push({ name: it.name, error: e.message }); }
      }
      return res.json({ ok: true, type: 'hotspot-profiles', ...summary });
    }

    if (type === 'ppp-secrets' || type === 'ppp_users' || type === 'ppp-users') {
      const items = await mikrotikListPppSecrets(row);
      const profiles = await pool.query('SELECT id,name,profile_name,download_mbps,price FROM bandwidth_packages');
      const byName = new Map<string, any>();
      for (const p of profiles.rows) { if (p.profile_name) byName.set(String(p.profile_name), p); if (p.name) byName.set(String(p.name), p); }
      for (const it of items) {
        if (selectedSet && !selectedSet.has(it.name)) continue;
        try {
          const ex = await pool.query('SELECT id FROM subscribers WHERE username=$1', [it.name]);
          if (ex.rows[0]) { if (skipExisting) { summary.skipped++; continue; } }
          const pkg = byName.get(String(it.profile || ''));
          const seq = await pool.query("SELECT nextval('subscriber_client_code_seq')::int AS n");
          const n = Number(seq.rows[0]?.n || Date.now() % 100000);
          const clientCode = `IZN-MT-${String(n).padStart(5, '0')}`;
          const status = it.disabled ? 'SUSPENDED' : 'ACTIVE';
          const uname = String(it.name).slice(0, 64);
          const imported = (await pool.query(`INSERT INTO subscribers(
              client_code, full_name, subscriber_type, connection_type, username, password, phone, email, nid_number,
              package_name, bandwidth_mbps, monthly_bill, status, address, ip_address, mac_address,
              provisioning_mode, router_id, portal_password
            ) VALUES($1,$2,'HOME','PPPOE',$3,$4,NULL,NULL,NULL,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, username, client_code, ip_address`,
            [clientCode, uname, uname, it.password || null, pkg?.name || it.profile || null, pkg?.download_mbps || null, Number(pkg?.price || 0), status,
             it.comment || `Imported from MikroTik ${row.name}`, it.remote_address || null, it.caller_id || null,
             provisionRouterMode === 'RADIUS' ? 'RADIUS' : 'ROUTER', provisionRouterMode === 'RADIUS' ? null : row.id,
             it.password ? await hashPassword(String(it.password)) : null])).rows[0];
          if (provisionRouterMode !== 'RADIUS' && !String(imported.ip_address || '').trim()) {
            try {
              const alloc = await ensureSubscriberStaticIp(String(imported.id), { router: row });
              if (alloc.ip) imported.ip_address = alloc.ip;
            } catch { /* best-effort; automation enforcement will retry */ }
          }
          await emitSubscriberEvent('SUBSCRIBER_CREATED', imported.id, {
            status, package: pkg?.name || it.profile || null,
            by: (req as any).user?.email || 'system', source: 'mikrotik_ppp_import', router_id: row.id,
          }).catch(() => null);
          summary.imported++;
        } catch (e: any) { summary.failed++; summary.errors.push({ name: it.name, error: e.message }); }
      }
      return res.json({ ok: true, type: 'ppp-secrets', ...summary, note: 'Imported subscribers are created in IzanDesk (client_code auto-generated). RADIUS sync/provisioning is not auto-run for imported rows; review and provision as needed.' });
    }

    if (type === 'hotspot-users' || type === 'hotspot_users') {
      const items = await mikrotikListHotspotUsers(row);
      for (const it of items) {
        if (selectedSet && !selectedSet.has(it.name)) continue;
        try {
          const ex = await pool.query('SELECT id FROM subscribers WHERE username=$1', [it.name]);
          if (ex.rows[0]) { if (skipExisting) { summary.skipped++; continue; } }
          const seq = await pool.query("SELECT nextval('subscriber_client_code_seq')::int AS n");
          const n = Number(seq.rows[0]?.n || Date.now() % 100000);
          const clientCode = `IZN-HS-${String(n).padStart(5, '0')}`;
          const status = it.disabled ? 'SUSPENDED' : 'ACTIVE';
          const uname = String(it.name).slice(0, 64);
          const imported = (await pool.query(`INSERT INTO subscribers(
              client_code, full_name, subscriber_type, connection_type, username, password, phone, email, nid_number,
              package_name, bandwidth_mbps, monthly_bill, status, address, mac_address,
              provisioning_mode, router_id, portal_password
            ) VALUES($1,$2,'HOTSPOT','HOTSPOT',$3,$4,NULL,NULL,NULL,$5,NULL,0,$6,$7,$8,$9,$10,$11) RETURNING id, username, client_code`,
            [clientCode, uname, uname, it.password || null, it.profile || null, status,
             it.comment || `Imported Hotspot user from MikroTik ${row.name}`, it.mac_address || null,
             provisionRouterMode === 'RADIUS' ? 'RADIUS' : 'ROUTER', provisionRouterMode === 'RADIUS' ? null : row.id,
             it.password ? await hashPassword(String(it.password)) : null])).rows[0];
          await emitSubscriberEvent('SUBSCRIBER_CREATED', imported.id, {
            status, package: it.profile || null,
            by: (req as any).user?.email || 'system', source: 'mikrotik_hotspot_import', router_id: row.id,
          }).catch(() => null);
          summary.imported++;
        } catch (e: any) { summary.failed++; summary.errors.push({ name: it.name, error: e.message }); }
      }
      return res.json({ ok: true, type: 'hotspot-users', ...summary, note: 'Hotspot users imported as subscribers (HOTSPOT). Voucher-based hotspot flows remain separate in Hotspot module.' });
    }

    return res.status(400).json({ message: 'type must be ppp-secrets, ppp-profiles, hotspot-users, or hotspot-profiles' });
  } catch (e: any) {
    return res.status(502).json({ ok: false, message: `Import failed: ${e.message || e}`, ...summary });
  }
}));

// Live sessions / throughput
// ?nopoll=1 (or db_only=1) returns the last known DB state without polling MikroTik/NAS.
// Use this for dashboard widgets to avoid continuous login attempts on routers.
router.get('/sessions', asyncHandler(async (req, res) => {
  const refresh = ['1', 'true', 'yes'].includes(String(req.query.refresh || req.query.poll || '').toLowerCase());
  const nopollReq = ['1', 'true', 'yes'].includes(String(req.query.nopoll || req.query.db_only || '').toLowerCase());
  const nopoll = nopollReq || (!refresh && SESSIONS_POLL_TTL_MS > 0 && Date.now() - lastSessionsPollAt < SESSIONS_POLL_TTL_MS);

  if (!nopoll) {
    lastSessionsPollAt = Date.now(); // optimistic: prevent concurrent request stampede
    const subs = await pool.query(`SELECT s.id, s.username, s.full_name, s.client_code, s.status, s.connection_type, s.ip_address, s.mac_address, s.provisioning_mode, s.router_id
      FROM subscribers s WHERE s.username IS NOT NULL AND s.username <> ''`);
    const allRouters = (await pool.query('SELECT * FROM network_routers ORDER BY created_at')).rows;
    const radiusRouters = allRouters.filter((r:any)=>String(r.integration_mode).toUpperCase()==='RADIUS' && r.is_enabled);
    const directRouters = allRouters.filter((r:any)=>['API','REST'].includes(String(r.integration_mode).toUpperCase()) && r.is_enabled);

    // Try real active PPP sessions from direct API/REST routers
    const realMap = new Map<string, {router_id:string; address?:string; caller_id?:string; uptime?:string; rx_bps?:number; tx_bps?:number; rx_bytes?:number; tx_bytes?:number}>();
    for (const rt of directRouters) {
      try {
        const actives = await mikrotikActiveSessions(rt);
        for (const a of (actives||[])) {
          if (a && a.name) realMap.set(String(a.name), {
            router_id: rt.id, address: a.address, caller_id: a.caller_id, uptime: a.uptime,
            rx_bps: Number(a.rx_bps||0), tx_bps: Number(a.tx_bps||0),
            rx_bytes: Number(a.rx_bytes||0), tx_bytes: Number(a.tx_bytes||0),
          });
        }
      } catch (_e) { /* unreachable/unsupported - fall through */ }
    }

    for (let i=0; i<subs.rows.length; i++) {
      const s = subs.rows[i];
      const uname = String(s.username);
      let rt: any = null;
      const real = realMap.get(uname);
      if (String(s.provisioning_mode||'').toUpperCase() === 'ROUTER' && s.router_id) {
        rt = directRouters.find((r:any)=>r.id===s.router_id) || allRouters.find((r:any)=>r.id===s.router_id) || null;
      } else if (real) {
        rt = allRouters.find((r:any)=>r.id===real.router_id) || null;
      } else if (String(s.provisioning_mode||'').toUpperCase() === 'RADIUS') {
        if (radiusRouters.length) rt = radiusRouters[i % radiusRouters.length];
        else rt = directRouters[i % Math.max(1,directRouters.length)] || allRouters[0] || null;
      } else {
        rt = directRouters[i % Math.max(1,directRouters.length)] || allRouters[0] || null;
      }
      if (!rt) continue;

      const isDirect = ['API','REST'].includes(String(rt.integration_mode||'').toUpperCase());
      let online = false; let ip = s.ip_address; let mac = s.mac_address; let uptimeSec = 0; let rx = 0; let tx = 0;
      let rxBytes = 0; let txBytes = 0;
      if (isDirect && real && real.router_id === rt.id) {
        online = true; ip = real.address || ip; mac = real.caller_id || mac;
        uptimeSec = parseUptimeSimple(real.uptime || '0s');
        rx = Number(real.rx_bps || 0); tx = Number(real.tx_bps || 0);
        rxBytes = Number(real.rx_bytes || 0); txBytes = Number(real.tx_bytes || 0);
      } else if (isDirect && String(s.provisioning_mode||'').toUpperCase() === 'ROUTER') {
        online = false; // direct router but not in active list
      } else if (String(s.provisioning_mode||'').toUpperCase() === 'RADIUS') {
        // RADIUS: session state is driven by accounting (radacct overlay below) / NAS; do not fabricate traffic
        online = false; rx = 0; tx = 0; uptimeSec = 0;
      } else {
        // Fallback: unknown without telemetry/accounting
        online = false; rx = 0; tx = 0; uptimeSec = 0;
      }
      // Cumulative byte columns hold counters (tx-byte → rx_bytes/download,
      // rx-byte → tx_bytes/upload); bps is kept in the rate columns only.
      await pool.query(`INSERT INTO subscriber_sessions(subscriber_id,router_id,username,ip_address,mac_address,rx_bps,tx_bps,rx_bytes,tx_bytes,status,uptime_sec,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
        ON CONFLICT (username, router_id) DO UPDATE SET subscriber_id=$1,ip_address=COALESCE($4,subscriber_sessions.ip_address),mac_address=COALESCE($5,subscriber_sessions.mac_address),
        rx_bps=COALESCE(NULLIF($6,0),CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.rx_bps ELSE 0 END),
        tx_bps=COALESCE(NULLIF($7,0),CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.tx_bps ELSE 0 END),
        rx_bytes=GREATEST(subscriber_sessions.rx_bytes,$8),tx_bytes=GREATEST(subscriber_sessions.tx_bytes,$9),status=$10,uptime_sec=$11,updated_at=now()`,
        [s.id, rt.id, uname, ip || null, mac || null, rx, tx, rxBytes, txBytes, online?'ONLINE':'OFFLINE', uptimeSec]);
    }
    // Overlay RADIUS accounting (radacct) for live sessions where available
    try {
      const acct = await pool.query(`SELECT DISTINCT ON (a.username) a.username, a.framedipaddress::text as ip_address, a.nasipaddress::text as nas_ip, a.acctstarttime, a.acctupdatetime, a.acctsessiontime, a.acctinputoctets, a.acctoutputoctets,
        ${radiusSessionSeenAtSql('a')} AS acct_seen_at
        FROM radacct a
        WHERE a.acctstoptime IS NULL AND ${freshRadiusSessionSql('a')}
        ORDER BY a.username, a.acctupdatetime DESC NULLS LAST, a.acctstarttime DESC`);
      for (const a of acct.rows) {
        const uname = String(a.username || '');
        if (!uname) continue;
        const sub = subs.rows.find((s:any)=>String(s.username)===uname);
        let rt = radiusRouters[0] || directRouters[0] || allRouters[0];
        if (sub && String(sub.provisioning_mode||'').toUpperCase() === 'ROUTER' && sub.router_id) rt = allRouters.find((r:any)=>r.id===sub.router_id) || rt;
        if (!rt) continue;
        const uptimeSec = Number(a.acctsessiontime || 0);
        // Keep the NAS timestamp so the 10-minute freshness cutoffs stay meaningful.
        const acctSeenAt = a.acct_seen_at || null;
        // acctoutputoctets = download (rx), acctinputoctets = upload (tx).
        await pool.query(`INSERT INTO subscriber_sessions(subscriber_id,router_id,username,ip_address,mac_address,rx_bps,tx_bps,rx_bytes,tx_bytes,status,uptime_sec,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'ONLINE',$10,COALESCE($11, now()))
          ON CONFLICT (username, router_id) DO UPDATE SET subscriber_id=COALESCE($1,subscriber_sessions.subscriber_id),ip_address=COALESCE($4,subscriber_sessions.ip_address),status='ONLINE',
          rx_bps=CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.rx_bps ELSE 0 END,
          tx_bps=CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.tx_bps ELSE 0 END,
          rx_bytes=GREATEST(subscriber_sessions.rx_bytes,$8),tx_bytes=GREATEST(subscriber_sessions.tx_bytes,$9),uptime_sec=$10,updated_at=COALESCE($11, now())`,
          [sub?.id || null, rt.id, uname, a.ip_address || sub?.ip_address || null, sub?.mac_address || null, 0, 0, Number(a.acctoutputoctets||0), Number(a.acctinputoctets||0), uptimeSec, acctSeenAt]);
      }
    } catch (_e) { /* radacct not available or no accounting yet */ }
    lastSessionsPollAt = Date.now();
  }

  const q = String(req.query.q || '').toLowerCase();
  const routerIdFilter = String(req.query.router_id || '').trim();
  const statusFilter = String(req.query.status || '').trim().toUpperCase();
  const limitRaw = parseInt(String(req.query.limit || '200'), 10);
  const limit = Math.min(1000, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 200));
  const qParams: any[] = [];
  const conds: string[] = [];
  if (routerIdFilter) { qParams.push(routerIdFilter); conds.push(`ss.router_id = $${qParams.length}`); }
  if (statusFilter === 'ONLINE' || statusFilter === 'OFFLINE') { qParams.push(statusFilter); conds.push(`ss.status = $${qParams.length}`); }
  if (q) {
    qParams.push(`%${q}%`);
    const p = `$${qParams.length}`;
    conds.push(`(lower(COALESCE(ss.username,'')) LIKE ${p}
      OR lower(COALESCE(s.full_name,'')) LIKE ${p}
      OR lower(COALESCE(s.client_code,'')) LIKE ${p}
      OR lower(COALESCE(ss.ip_address::text,'')) LIKE ${p}
      OR lower(COALESCE(r.name,'')) LIKE ${p})`);
  }
  const qWhere = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = (await pool.query(`SELECT ss.*, s.full_name, s.client_code, s.provisioning_mode, r.name as router_name, r.integration_mode
    FROM subscriber_sessions ss
    LEFT JOIN subscribers s ON s.id=ss.subscriber_id LEFT JOIN network_routers r ON r.id=ss.router_id
    ${qWhere}
    ORDER BY ss.status DESC, ss.updated_at DESC LIMIT ${limit}`, qParams)).rows;
  // Totals describe every stored session (scoped to router_id when requested), not the capped page.
  const aggParams: any[] = routerIdFilter ? [routerIdFilter] : [];
  const aggWhere = routerIdFilter ? 'WHERE router_id = $1' : '';
  const agg = (await pool.query(`SELECT COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status='ONLINE' AND updated_at >= now() - interval '10 minutes')::int AS online,
       COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(rx_bps,0) ELSE 0 END),0)::bigint AS aggRxBps,
       COALESCE(SUM(CASE WHEN updated_at >= now() - interval '10 minutes' THEN COALESCE(tx_bps,0) ELSE 0 END),0)::bigint AS aggTxBps
     FROM subscriber_sessions ${aggWhere}`, aggParams)).rows[0] || {};
  const safeRows = rows.map((x:any) => ({ ...x, uptime: formatUptimeSec(Number(x.uptime_sec || 0)) }));
  // NOTE: ONU↔subscriber auto-linking is intentionally NOT run here. It performs
  // SNMP/FDB lookups against every enabled OLT and can block this endpoint for
  // many seconds when an OLT is unreachable. Use POST /api/olt/auto-link explicitly.
  res.json({ data: safeRows, summary: { online: Number(agg.online || 0), total: Number(agg.total || safeRows.length), aggRxBps: Number(agg.aggRxBps || 0), aggTxBps: Number(agg.aggTxBps || 0) } });
}));

function parseUptimeSimple(s: string): number {
  let sec = 0; const re = /(\d+)(w|d|h|m|s)/g; let m: RegExpExecArray | null;
  while ((m = re.exec(s))) { const v = Number(m[1]); sec += m[2]==='w'?v*604800:m[2]==='d'?v*86400:m[2]==='h'?v*3600:m[2]==='m'?v*60:v; }
  return sec || 0;
}
function formatUptimeSec(sec: number): string {
  const s = Math.max(0, Number(sec || 0));
  if (!s) return '-';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// SSE live throughput stream (Redis Pub/Sub + shared snapshot cache with local fallback)
router.get('/sessions/stream', asyncHandler(async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  adjustStreamClients('sse', 1);
  let closed = false;
  let inFlight = false;
  let iv: NodeJS.Timeout | undefined;
  let unsub: (() => void) | null = null;

  const stop = () => {
    if (closed) return;
    closed = true;
    adjustStreamClients('sse', -1);
    if (iv) clearInterval(iv);
    if (unsub) { try { unsub(); } catch {} unsub = null; }
  };
  req.on('close', stop);

  const writePayload = (payload: any) => {
    if (closed || res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const send = async () => {
    if (closed || inFlight) return;
    inFlight = true;
    try {
      const payload = await getLiveSessionsSnapshot();
      writePayload(payload);
    } catch (e) {
      console.error('[network] SSE tick failed:', e);
      stop();
      try { res.end(); } catch {}
    } finally {
      inFlight = false;
    }
  };

  await send();
  if (!closed) {
    if (isRedisReady()) {
      unsub = await subscribeLiveSessions((payload) => writePayload(payload));
      iv = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) return;
        res.write(': keepalive\n\n');
      }, 15_000);
    } else {
      iv = setInterval(() => { void send().catch(() => stop()); }, 3000);
    }
  }
}));

/* ------------------------------------------------------------------ */
/* NAT/CGNAT logs (BTRC/LEA lookups + collector ingest)               */
/* ------------------------------------------------------------------ */

router.post('/nat-logs', asyncHandler(async (req, res) => {
  const tokenOk = natIngestAuthorized(req);
  if (!tokenOk && !hasNetworkWrite(req)) {
    return res.status(403).json({ message: 'NAT ingest requires a staff network-write account or the NAT_LOG_INGEST_TOKEN header' });
  }
  const body = req.body || {};
  const records = Array.isArray(body.records) ? body.records : (Array.isArray(body) ? body : [body]);
  if (!records.length) return res.status(400).json({ message: 'records array is required' });
  const nasId = body.nas_id || body.nasId || null;
  const prepared = records.map((r: any) => (r && !r.nas_id && nasId ? { ...r, nas_id: nasId } : r));
  const result = await ingestNatRecords(prepared);
  await auditLog({ ...reqActor(req), action: 'NAT_LOG_INGEST', entity_type: 'nat_log', entity_id: 'batch', details: { inserted: result.inserted, rejected: result.rejected.length, via_token: tokenOk } });
  res.status(201).json({ ok: true, ...result });
}));

router.get('/nat-logs/lookup', asyncHandler(async (req, res) => {
  const publicIp = String(req.query.public_ip || req.query.ip || '').trim();
  if (!publicIp) return res.status(400).json({ message: 'public_ip query parameter is required' });
  const portRaw = req.query.public_port != null && String(req.query.public_port) !== '' ? Number(req.query.public_port) : null;
  if (portRaw != null && (!Number.isInteger(portRaw) || portRaw < 0 || portRaw > 65535)) {
    return res.status(400).json({ message: 'public_port must be an integer 0-65535' });
  }
  try {
    const result = await lookupNatRecords({
      publicIp, publicPort: portRaw,
      at: req.query.at ? String(req.query.at) : undefined,
      windowMinutes: req.query.window_minutes ? Number(req.query.window_minutes) : undefined,
    });
    await auditLog({ ...reqActor(req), action: 'NAT_LOG_LOOKUP', entity_type: 'nat_log', entity_id: publicIp, details: { public_port: portRaw, at: result.at } });
    res.json({ ok: true, ...result });
  } catch (e: any) {
    res.status(400).json({ message: String(e?.message || 'invalid lookup') });
  }
}));

router.get('/nat-logs', asyncHandler(async (req, res) => {
  const params: any[] = [];
  const where: string[] = [];
  if (req.query.public_ip) { params.push(String(req.query.public_ip)); where.push(`n.public_ip=$${params.length}`); }
  if (req.query.private_ip) { params.push(String(req.query.private_ip)); where.push(`n.private_ip=$${params.length}`); }
  const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
  const rows = (await pool.query(
    `SELECT n.*, s.client_code, s.full_name FROM nat_log_records n LEFT JOIN subscribers s ON s.id=n.subscriber_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY n.recorded_at DESC LIMIT ${limit}`,
    params,
  )).rows;
  res.json({ ok: true, data: rows });
}));

export default router;
