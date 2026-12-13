import { Router } from 'express';
import crypto = require('crypto');
import { pool } from '../db';
import { asyncHandler, networkGuard } from './helpers';
import { getCached } from '../integrations/settings';
import { decryptSecretValue } from '../security/secret-store';
import { emitNocAlert } from '../integrations/noc-alerts';
import { withSchedulerRun } from '../integrations/scheduler-observability';

const router: Router = Router();
// Per-user sliding-window throttle for mutating ACS actions. Connection
// requests and config writes are controlled operations; bursts get 429.
const acsWriteBuckets = new Map<string, { count: number; reset: number }>();
function acsWriteGuard(req: any, res: any, next: any) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const limit = Math.max(1, Number(process.env.ACS_WRITE_LIMIT_PER_MIN) || 10);
  const key = String(req.user?.id || 'anon');
  const now = Date.now();
  let b = acsWriteBuckets.get(key);
  if (!b || now >= b.reset) { b = { count: 0, reset: now + 60_000 }; acsWriteBuckets.set(key, b); }
  if (b.count >= limit) {
    return res.status(429).json({ ok: false, message: 'ACS mutation rate limit reached — wait a minute and retry.', retry_after_sec: Math.max(1, Math.ceil((b.reset - now) / 1000)) });
  }
  b.count++;
  return next();
}

// The link route is defined above the guards: BILLING_OPERATOR passes the read
// guard but is in this route's requireRole allowlist, so it can link devices (F4).
router.post('/devices/:id/link', requireRole(['SUPER_ADMIN','NOC_ENGINEER','BILLING_OPERATOR']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const subscriberId = req.body?.subscriber_id || null;
  if (subscriberId) {
    // Link only when the target subscriber actually exists (acs_devices.subscriber_id is FK).
    const sub = await pool.query('SELECT id FROM subscribers WHERE id=$1', [subscriberId]).catch(() => ({ rows: [] as any[] }));
    if (!sub.rows[0]) return res.status(400).json({ ok: false, message: 'No subscriber with that id' });
  }
  await pool.query(
    `INSERT INTO acs_devices(genieacs_id, subscriber_id, updated_at) VALUES($1,$2,now())
      ON CONFLICT (genieacs_id) DO UPDATE SET subscriber_id=EXCLUDED.subscriber_id, updated_at=now()`,
    [id, subscriberId]
  );
  await logAction({ device_id: id, action: 'LINK_SUBSCRIBER', payload: { subscriber_id: subscriberId }, status: 'DONE', created_by: (req as any).user?.id });
  res.json({ ok: true });
}));

router.use(acsWriteGuard);
router.use(networkGuard);

function requireRole(roles: string[]) {
  return (req: any, res: any, next: any) => {
    const role = String(req.user?.role || '');
    if (!roles.includes(role)) return res.status(403).json({ ok: false, message: 'Forbidden' });
    next();
  };
}

async function getAcsConfig() {
  const [sUrl, sUser, sPass] = await Promise.all([
    getCached('acs.genieacs_url', ''),
    getCached('acs.genieacs_user', ''),
    getCached('acs.genieacs_pass', ''),
  ]);
  const base = String(sUrl || process.env.GENIEACS_URL || process.env.ACS_URL || '').trim().replace(/\/$/, '');
  const user = String(sUser || process.env.GENIEACS_USER || process.env.ACS_USER || '').trim();
  const pass = String(sPass || process.env.GENIEACS_PASS || process.env.ACS_PASS || '');
  return { base, user, pass, configured: !!base, source: sUrl ? 'settings' : (process.env.GENIEACS_URL || process.env.ACS_URL ? 'env' : 'none') };
}

async function acsFetch(p: string, init: any = {}) {
  const cfg = await getAcsConfig();
  if (!cfg.base) throw new Error('GenieACS/TR-069 ACS is not configured. Set GenieACS URL in Settings > ACS / TR-069 or via GENIEACS_URL env.');
  const url = cfg.base + p;
  const headers: any = { ...(init.headers || {}) };
  if (init.body && headers['Content-Type'] == null) headers['Content-Type'] = 'application/json';
  if (cfg.user) headers['Authorization'] = 'Basic ' + Buffer.from(`${cfg.user}:${cfg.pass}`).toString('base64');
  const timeoutMs = Math.max(1000, Number(process.env.ACS_TIMEOUT_MS) || 10000);
  const timeoutSignal = (AbortSignal as any)?.timeout ? (AbortSignal as any).timeout(timeoutMs) : undefined;
  const r = await fetch(url, { ...init, headers, signal: timeoutSignal } as any);
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    const msg = typeof data === 'string' ? data : (data?.message || data?.error || JSON.stringify(data) || `ACS error ${r.status}`);
    const err: any = new Error(msg);
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

function pv(v: any): any {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if ('_value' in v) return (v as any)._value;
    // Object nodes ({_object,_writable}) without a value must never leak
    // into API/UI payloads as renderable objects.
    return undefined;
  }
  return v;
}
function pmeta(v: any) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as any;
    return { value: pv(v), type: o._type, timestamp: o._timestamp, object: o._object, writable: o._writable };
  }
  return { value: v };
}

export const SENSITIVE_PARAM_RE = /(password|passwd|passphrase|preshared|pre-shared|secret|private[_-]?key)/i;

export function isSensitiveParamPath(path: string): boolean {
  return SENSITIVE_PARAM_RE.test(String(path || ''));
}

/** Mask values of sensitive parameters (PPPoE/Wi-Fi passwords) for audit logs. */
export function maskParameterValues(parameterValues: any[]): any[] {
  return (parameterValues || []).map((p: any) => Array.isArray(p)
    ? [String(p[0]), isSensitiveParamPath(String(p[0])) ? '***' : p[1], p[2] || 'xsd:string']
    : p);
}

/**
 * Refuse to let even privileged staff repoint a CPE at a rogue ACS:
 * identity/credential paths under ManagementServer are never settable
 * through the generic set-params API. Periodic-inform tuning stays allowed.
 */
export function isBlockedSetParamPath(path: string): boolean {
  return /(^|\.)ManagementServer\.(URL|Username|Password|ConnectionRequestUsername|ConnectionRequestPassword)(\.|$)/i.test(String(path || ''));
}

/** Deep-copy a GenieACS device document with credential values masked. */
export function scrubDeviceSecrets(node: any, depth = 0): any {
  if (depth > 25 || node == null) return node;
  if (Array.isArray(node)) return node.map((x) => scrubDeviceSecrets(x, depth + 1));
  if (typeof node === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(node)) {
      // GenieACS stores setParameterValues as [[path, value, type], ...] where
      // the credential is in the value, not the key. Mask by path too.
      if (k === 'parameterValues' && Array.isArray(v)) { out[k] = maskParameterValues(v); continue; }
      if (SENSITIVE_PARAM_RE.test(k)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && '_value' in (v as any)) out[k] = { ...(v as any), _value: '***' };
        else if (typeof v === 'string') out[k] = '***';
        else out[k] = v;
      } else {
        out[k] = scrubDeviceSecrets(v, depth + 1);
      }
    }
    return out;
  }
  return node;
}

/** Only senior network roles may see cached CPE credential parameter values. */
export function canSeeAcsSecrets(req: any): boolean {
  return ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(req?.user?.role || ''));
}

export function flattenParams(node: any, prefix = '', out: Array<{ path: string; value: any; type?: string; timestamp?: string; writable?: boolean; object?: boolean }> = [], depth = 0, opts: { maskSensitive?: boolean } = {}): any[] {
  if (!node || typeof node !== 'object' || depth > 20) return out;
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('_')) continue;
    const path = prefix ? `${prefix}${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as any;
      const hasValue = '_value' in o;
      const isObj = o._object === true || (!hasValue && Object.keys(o).some(x => !x.startsWith('_')));
      if (hasValue || o._type || o._timestamp) {
        out.push({ path, value: opts.maskSensitive && isSensitiveParamPath(path) ? '***' : pv(v), type: o._type, timestamp: o._timestamp, writable: o._writable, object: o._object });
      }
      if (isObj) {
        const nextPrefix = path.endsWith('.') ? path : path + '.';
        flattenParams(v, nextPrefix, out, depth + 1, opts);
      }
    } else {
      out.push({ path, value: v });
    }
  }
  return out;
}

export function getPath(obj: any, path: string): any {
  if (!obj) return undefined;
  const parts = path.replace(/\.$/, '').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

export function collectInstances(parent: any): Array<{ key: string; node: any }> {
  if (!parent || typeof parent !== 'object') return [];
  return Object.entries(parent)
    .filter(([k, v]) => /^\d+$/.test(k) && v && typeof v === 'object')
    .map(([k, v]) => ({ key: k, node: v }));
}

function bytesHuman(n: any) {
  const x = Number(n || 0);
  if (!Number.isFinite(x)) return String(n ?? '-');
  const units = ['B','KB','MB','GB','TB'];
  let i = 0, v = Math.abs(x);
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(2)} ${units[i]}`;
}

export function buildDiagnostics(device: any) {
  const flat = flattenParams(device);
  const hosts: any[] = [];
  const hostPaths = ['InternetGatewayDevice.LANDevice.1.Hosts.Host', 'Device.Hosts.Host'];
  for (const hp of hostPaths) {
    for (const { key, node } of collectInstances(getPath(device, hp))) {
      const row = {
        index: key,
        hostname: pv(node?.HostName) ?? pv(node?.PhysAddress) ?? null,
        ip: pv(node?.IPAddress) ?? null,
        mac: pv(node?.MACAddress) ?? pv(node?.PhysAddress) ?? null,
        interface: pv(node?.InterfaceType) ?? pv(node?.Layer1Interface) ?? null,
        active: pv(node?.Active),
        address_source: pv(node?.AddressSource) ?? null,
        source_path: hp,
      };
      if (row.ip || row.mac || row.hostname) hosts.push(row);
    }
  }

  const wifiAssociations: any[] = [];
  // TR-098 AssociatedDevice under each WLANConfiguration instance
  for (const { key, node } of collectInstances(getPath(device, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration'))) {
    const ssid = pv(node?.SSID);
    const enabled = pv(node?.Enable);
    for (const { key: ak, node: an } of collectInstances(node?.AssociatedDevice)) {
      wifiAssociations.push({
        wlan_index: key, ssid, radio_enabled: enabled,
        mac: pv(an?.AssociatedDeviceMACAddress) ?? pv(an?.MACAddress) ?? null,
        ip: pv(an?.AssociatedDeviceIPAddress) ?? null,
        authenticated: pv(an?.AssociatedDeviceAuthenticationState),
        signal_strength: pv(an?.X_TP_RSSI) ?? pv(an?.SignalStrength) ?? pv(an?.RSSI) ?? null,
        tx_rate: pv(an?.LastDataTransmitRate) ?? pv(an?.X_TP_LastDataTransmitRate) ?? null,
        rx_rate: pv(an?.LastDataDownlinkRate) ?? null,
        source_path: `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${key}.AssociatedDevice.${ak}`,
      });
    }
  }
  // TR-181-ish fallback
  for (const { key, node } of collectInstances(getPath(device, 'Device.WiFi.AccessPoint'))) {
    const ssid = pv(node?.SSIDReference) ?? pv(node?.SSID);
    for (const { key: ak, node: an } of collectInstances(node?.AssociatedDevice)) {
      wifiAssociations.push({ ap_index: key, ssid, mac: pv(an?.MACAddress), signal_strength: pv(an?.SignalStrength), tx_rate: pv(an?.LastDataDownlinkRate), rx_rate: pv(an?.LastDataUplinkRate), source_path: `Device.WiFi.AccessPoint.${key}.AssociatedDevice.${ak}` });
    }
  }

  const interfaces: any[] = [];
  const wanPpp = getPath(device, 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1');
  const wanIp = getPath(device, 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1');
  const wanCommon = getPath(device, 'InternetGatewayDevice.WANDevice.1.WANCommonInterfaceConfig');
  const pickStats = (node: any, name: string, source_path: string) => {
    if (!node) return;
    const stats = node.Stats || node;
    const row = {
      name,
      source_path,
      connection_status: pv(node.ConnectionStatus) ?? pv(node.Status) ?? null,
      external_ip: pv(node.ExternalIPAddress) ?? null,
      uptime: pv(node.Uptime) ?? null,
      bytes_sent: pv(stats.BytesSent) ?? pv(stats.X_TP_BytesSent) ?? pv(stats.EthernetBytesSent) ?? null,
      bytes_received: pv(stats.BytesReceived) ?? pv(stats.X_TP_BytesReceived) ?? pv(stats.EthernetBytesReceived) ?? null,
      packets_sent: pv(stats.PacketsSent) ?? pv(stats.EthernetPacketsSent) ?? null,
      packets_received: pv(stats.PacketsReceived) ?? pv(stats.EthernetPacketsReceived) ?? null,
      errors_sent: pv(stats.X_TP_ErrorsSent) ?? pv(stats.ErrorsSent) ?? null,
      errors_received: pv(stats.X_TP_ErrorsReceived) ?? pv(stats.ErrorsReceived) ?? null,
      timestamp: (stats.BytesSent?._timestamp || stats.BytesReceived?._timestamp || node.ConnectionStatus?._timestamp || null),
    };
    if (row.bytes_sent != null || row.bytes_received != null || row.connection_status || row.external_ip) interfaces.push(row);
  };
  pickStats(wanPpp, 'WAN PPP', 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1');
  pickStats(wanIp, 'WAN IP', 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1');
  if (wanCommon) pickStats(wanCommon, 'WAN Common', 'InternetGatewayDevice.WANDevice.1.WANCommonInterfaceConfig');

  // WLAN radio/config info
  const wifiRadios: any[] = [];
  for (const { key, node } of collectInstances(getPath(device, 'InternetGatewayDevice.LANDevice.1.WLANConfiguration'))) {
    wifiRadios.push({
      index: key,
      ssid: pv(node?.SSID),
      enabled: pv(node?.Enable),
      channel: pv(node?.Channel),
      auto_channel: pv(node?.AutoChannelEnable),
      standard: pv(node?.Standard),
      bssid: pv(node?.BSSID),
      beacon_type: pv(node?.BeaconType),
      total_associations: pv(node?.TotalAssociations) ?? pv(node?.AssociatedDeviceNumberOfEntries),
      transmit_power: pv(node?.TransmitPower) ?? pv(node?.X_TP_TransmitPower),
      stats: {
        bytes_sent: pv(node?.Stats?.BytesSent),
        bytes_received: pv(node?.Stats?.BytesReceived),
        errors_sent: pv(node?.Stats?.ErrorsSent),
        errors_received: pv(node?.Stats?.ErrorsReceived),
      },
      source_path: `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${key}`,
    });
  }

  const issues: string[] = [];
  const activeHosts = hosts.filter(h => h.active === true || h.active === 1 || String(h.active).toLowerCase() === 'true' || h.ip);
  if (!hosts.length) issues.push('No host/client entries found in cached parameters. Run a diagnostic refresh (Hosts/Wi-Fi/Stats) and fetch again after the CPE responds.');
  for (const it of interfaces) {
    if (it.connection_status && !/connected|up/i.test(String(it.connection_status))) issues.push(`${it.name} status: ${it.connection_status}`);
    if (Number(it.errors_received || 0) > 1000 || Number(it.errors_sent || 0) > 1000) issues.push(`${it.name} has elevated error counters (RX ${it.errors_received || 0}, TX ${it.errors_sent || 0})`);
  }
  for (const w of wifiRadios) {
    if (w.enabled === false || String(w.enabled).toLowerCase() === 'false') issues.push(`Wi-Fi radio ${w.index} (${w.ssid || 'SSID'}) is disabled`);
  }

  return {
    generated_at: new Date().toISOString(),
    counts: { hosts: hosts.length, active_hosts: activeHosts.length, wifi_associations: wifiAssociations.length, wifi_radios: wifiRadios.length },
    hosts,
    wifi_associations: wifiAssociations,
    wifi_radios: wifiRadios,
    interfaces,
    issues,
    parameter_count: flat.length,
  };
}

export function qs(params: Record<string, any>) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    // connection_request must be sent even when empty — GenieACS triggers the
    // CPE connection on presence (url.searchParams.has('connection_request')).
    if (v == null || (v === '' && k !== 'connection_request')) continue;
    u.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  }
  const s = u.toString();
  return s ? `?${s}` : '';
}

export function pickDeviceSummary(d: any) {
  const g = (path: string) => {
    try { return path.split('.').reduce((o: any, k) => (o && o[k] != null ? o[k] : undefined), d); } catch { return undefined; }
  };
  const val = (x: any) => (x && typeof x === 'object' ? ('_value' in x ? x._value : undefined) : x);
  const id = d?._id || d?.id || '';
  const serial = val(g('_deviceId._SerialNumber')) || val(g('DeviceID.SerialNumber')) || val(g('InternetGatewayDevice.DeviceInfo.SerialNumber')) || val(g('Device.DeviceInfo.SerialNumber'));
  const oui = val(g('_deviceId._OUI')) || val(g('DeviceID.OUI'));
  const productClass = val(g('_deviceId._ProductClass')) || val(g('DeviceID.ProductClass'));
  const manufacturer = val(g('_deviceId._Manufacturer')) || val(g('DeviceID.Manufacturer')) || val(g('InternetGatewayDevice.DeviceInfo.Manufacturer')) || val(g('Device.DeviceInfo.Manufacturer'));
  const modelName = val(g('InternetGatewayDevice.DeviceInfo.ModelName')) || val(g('Device.DeviceInfo.ModelName')) || productClass;
  const software = val(g('InternetGatewayDevice.DeviceInfo.SoftwareVersion')) || val(g('Device.DeviceInfo.SoftwareVersion'));
  const hardware = val(g('InternetGatewayDevice.DeviceInfo.HardwareVersion')) || val(g('Device.DeviceInfo.HardwareVersion'));
  const ip = val(g('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress')) || val(g('InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.ExternalIPAddress')) || val(g('Device.IP.Interface.1.IPv4Address.1.IPAddress'));
  const crUrl = val(g('InternetGatewayDevice.ManagementServer.ConnectionRequestURL')) || val(g('Device.ManagementServer.ConnectionRequestURL'));
  const lastInform = val(g('_lastInform')) || d?._lastInform || null;
  const tags = Array.isArray(d?._tags) ? d._tags : [];
  return {
    id,
    serial_number: serial ?? null,
    oui: oui ?? null,
    product_class: productClass ?? null,
    manufacturer: manufacturer ?? null,
    model_name: modelName ?? null,
    software_version: software ?? null,
    hardware_version: hardware ?? null,
    ip_address: ip ?? null,
    connection_request_url: crUrl ?? null,
    last_inform_at: lastInform ?? null,
    tags,
  };
}

async function logAction(args: { device_id: string; action: string; task_name?: string; task_id?: string; payload?: any; result?: any; status?: string; error_message?: string; created_by?: string }) {
  try {
    const dev = await pool.query('SELECT id FROM acs_devices WHERE genieacs_id = $1 LIMIT 1', [args.device_id]).catch(()=>({rows:[] as any[]}));
    await pool.query(
      `INSERT INTO acs_device_actions(acs_device_id, device_id, action, task_name, task_id, payload, result, status, error_message, created_by, created_at, updated_at)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,now(),now())`,
      [dev.rows[0]?.id || null, args.device_id, args.action, args.task_name || null, args.task_id || null, JSON.stringify(args.payload || {}), JSON.stringify(args.result || {}), args.status || 'QUEUED', args.error_message || null, args.created_by || null]
    );
  } catch {}
}

export async function upsertAcsDevice(summary: any) {
  if (!summary?.id) return;
  try {
    await pool.query(
      `INSERT INTO acs_devices(genieacs_id, serial_number, oui, product_class, manufacturer, model_name, software_version, hardware_version, connection_request_url, ip_address, last_inform_at, tags, raw_summary, status, updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,CASE WHEN $11::timestamptz IS NOT NULL THEN 'ONLINE' ELSE 'UNKNOWN' END, now())
       ON CONFLICT (genieacs_id) DO UPDATE SET
         serial_number=COALESCE(EXCLUDED.serial_number, acs_devices.serial_number),
         oui=COALESCE(EXCLUDED.oui, acs_devices.oui),
         product_class=COALESCE(EXCLUDED.product_class, acs_devices.product_class),
         manufacturer=COALESCE(EXCLUDED.manufacturer, acs_devices.manufacturer),
         model_name=COALESCE(EXCLUDED.model_name, acs_devices.model_name),
         software_version=COALESCE(EXCLUDED.software_version, acs_devices.software_version),
         hardware_version=COALESCE(EXCLUDED.hardware_version, acs_devices.hardware_version),
         connection_request_url=COALESCE(EXCLUDED.connection_request_url, acs_devices.connection_request_url),
         ip_address=COALESCE(EXCLUDED.ip_address, acs_devices.ip_address),
         last_inform_at=COALESCE(EXCLUDED.last_inform_at, acs_devices.last_inform_at),
         tags=EXCLUDED.tags,
         raw_summary=EXCLUDED.raw_summary,
         status=CASE WHEN EXCLUDED.last_inform_at IS NOT NULL AND EXCLUDED.last_inform_at > now() - interval '24 hours' THEN 'ONLINE'
             WHEN acs_devices.last_inform_at IS NOT NULL THEN 'STALE'
             ELSE 'UNKNOWN' END,
         updated_at=now()`,
      [summary.id, summary.serial_number, summary.oui, summary.product_class, summary.manufacturer, summary.model_name, summary.software_version, summary.hardware_version, summary.connection_request_url, summary.ip_address, summary.last_inform_at, JSON.stringify(summary.tags || []), JSON.stringify(summary)]
    );
  } catch {}
}

router.get('/status', asyncHandler(async (_req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, baseUrl: null, reachable: false, source: cfg.source });
  try {
    // lightweight probe
    await acsFetch('/devices/?limit=1&projection=_id');
    res.json({ ok: true, configured: true, baseUrl: cfg.base, reachable: true, source: cfg.source });
  } catch (e: any) {
    res.json({ ok: false, configured: true, baseUrl: cfg.base, reachable: false, source: cfg.source, message: e.message });
  }
}));

router.get('/devices', asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, data: [], message: 'GenieACS not configured. Set it in Settings > ACS / TR-069 or via GENIEACS_URL env.' });
  let queryObj: any = {};
  if (req.query.query) {
    try { queryObj = JSON.parse(String(req.query.query)); } catch { return res.status(400).json({ ok: false, configured: true, message: 'Invalid query JSON' }); }
  }
  const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
  const projection = req.query.projection ? String(req.query.projection) : undefined;
  try {
    const params: any = { query: queryObj, limit };
    if (projection) params.projection = projection;
    const data = await acsFetch(`/devices/${qs(params)}`);
    const arr = Array.isArray(data) ? data : (data?.data || []);
    const summaries = arr.map(pickDeviceSummary);
    // best-effort cache/upsert
    for (const s of summaries) await upsertAcsDevice(s);
    // merge local mapping info
    const ids = summaries.map((s: any) => s.id).filter(Boolean);
    let local: any[] = [];
    if (ids.length) {
      const lr = await pool.query(
        `SELECT d.*, s.full_name AS subscriber_name, s.client_code, s.username AS subscriber_username
         FROM acs_devices d LEFT JOIN subscribers s ON s.id = d.subscriber_id
         WHERE d.genieacs_id = ANY($1::text[])`, [ids]
      ).catch(()=>({rows:[] as any[]}));
      local = lr.rows || [];
    }
    const localBy = new Map(local.map((r: any) => [r.genieacs_id, r]));
    const merged = summaries.map((s: any) => ({ ...s, local: localBy.get(s.id) || null }));
    res.json({ ok: true, configured: true, data: merged, raw_count: arr.length });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, configured: true, message: e.message }); }
}));

router.get('/devices/:id', asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured. Set it in Settings > ACS / TR-069 or via GENIEACS_URL env.' });
  const id = String(req.params.id);
  try {
    const data = await acsFetch(`/devices/${qs({ query: { _id: id } })}`);
    const device = Array.isArray(data) ? data[0] : data;
    if (!device) return res.status(404).json({ ok: false, message: 'Device not found in ACS' });
    const summary = pickDeviceSummary(device);
    await upsertAcsDevice(summary);
    const lr = await pool.query(
      `SELECT d.*, s.full_name AS subscriber_name, s.client_code, s.username AS subscriber_username
       FROM acs_devices d LEFT JOIN subscribers s ON s.id = d.subscriber_id WHERE d.genieacs_id=$1`, [id]
    ).catch(()=>({rows:[] as any[]}));
    const diagnostics = buildDiagnostics(device);
    const includeFlat = String(req.query.flat || '') === '1' || String(req.query.flat || '') === 'true';
    const canSee = canSeeAcsSecrets(req);
    res.json({ ok: true, configured: true, data: canSee ? device : scrubDeviceSecrets(device), summary, local: lr.rows[0] || null, diagnostics, flat_params: includeFlat ? flattenParams(device, '', [], 0, { maskSensitive: !canSee }) : undefined });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, configured: true, message: e.message }); }
}));

router.get('/devices/:id/diagnostics', asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured' });
  const id = String(req.params.id);
  const data = await acsFetch(`/devices/${qs({ query: { _id: id } })}`);
  const device = Array.isArray(data) ? data[0] : data;
  if (!device) return res.status(404).json({ ok: false, message: 'Device not found in ACS' });
  res.json({ ok: true, diagnostics: buildDiagnostics(device), summary: pickDeviceSummary(device) });
}));

router.get('/devices/:id/parameters', asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured' });
  const id = String(req.params.id);
  const search = String(req.query.search || '').toLowerCase();
  const limit = Math.min(5000, Math.max(1, parseInt(String(req.query.limit || '2000'), 10) || 2000));
  const data = await acsFetch(`/devices/${qs({ query: { _id: id } })}`);
  const device = Array.isArray(data) ? data[0] : data;
  if (!device) return res.status(404).json({ ok: false, message: 'Device not found in ACS' });
  let flat = flattenParams(device, '', [], 0, { maskSensitive: !canSeeAcsSecrets(req) });
  if (search) flat = flat.filter(p => p.path.toLowerCase().includes(search) || String(p.value ?? '').toLowerCase().includes(search));
  res.json({ ok: true, total: flat.length, data: flat.slice(0, limit) });
}));

router.post('/devices/:id/diagnostic-refresh', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const profile = String(req.body?.profile || 'standard'); // basic|standard|full|auto
  const custom = Array.isArray(req.body?.parameterNames) ? req.body.parameterNames.map(String) : [];
  const sets: Record<string, string[]> = {
    basic: [
      'InternetGatewayDevice.DeviceInfo.',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.',
      'Device.DeviceInfo.',
    ],
    standard: [
      'InternetGatewayDevice.DeviceInfo.',
      'InternetGatewayDevice.LANDevice.1.Hosts.',
      'InternetGatewayDevice.LANDevice.1.WLANConfiguration.',
      'InternetGatewayDevice.WANDevice.1.WANCommonInterfaceConfig.',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.',
      'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.',
      'Device.Hosts.',
      'Device.WiFi.',
      'Device.IP.',
      'Device.Ethernet.',
    ],
    full: [
      'InternetGatewayDevice.',
      'Device.',
    ],
    auto: [
      'InternetGatewayDevice.',
      'Device.',
    ],
  };
  const names = custom.length ? custom : (sets[profile] || sets.standard);
  const tasks: any[] = [];
  let connectionRequested = false;
  for (const name of names) {
    const body = name.endsWith('.') ? { name: 'refreshObject', objectName: name } : { name: 'getParameterValues', parameterNames: [name] };
    try {
      const q = connectionRequested ? '' : qs({ connection_request: '' });
      const t = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${q}`, { method: 'POST', body: JSON.stringify(body) });
      if (!connectionRequested) connectionRequested = true;
      tasks.push({ ok: true, task: t, request: body });
    } catch (e: any) {
      tasks.push({ ok: false, error: e.message, request: body });
    }
  }
  await logAction({ device_id: id, action: 'DIAGNOSTIC_REFRESH', task_name: profile, payload: { profile, parameterNames: names }, result: { tasks: tasks.length, ok: tasks.filter(t=>t.ok).length }, status: tasks.some(t=>t.ok) ? 'QUEUED' : 'FAILED', created_by: (req as any).user?.id });
  res.json({ ok: true, queued: tasks.filter(t=>t.ok).length, failed: tasks.filter(t=>!t.ok).length, tasks, note: 'Tasks queued in GenieACS. Wait for the CPE to respond (inform/connection request), then reload device diagnostics/parameters to see updated live data.' });
}));

router.post('/devices/:id/discover-parameters', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const paths = Array.isArray(req.body?.parameterPaths) && req.body.parameterPaths.length
    ? req.body.parameterPaths.map(String)
    : ['InternetGatewayDevice.', 'Device.'];
  const nextLevel = req.body?.nextLevel === true;
  const tasks: any[] = [];
  let connectionRequested = false;
  for (const parameterPath of paths) {
    const body: any = { name: 'getParameterNames', parameterPath };
    if (nextLevel) body.nextLevel = true;
    try {
      const q = connectionRequested ? '' : qs({ connection_request: '' });
      const t = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${q}`, { method: 'POST', body: JSON.stringify(body) });
      if (!connectionRequested) connectionRequested = true;
      tasks.push({ ok: true, task: t, request: body });
    } catch (e: any) {
      tasks.push({ ok: false, error: e.message, request: body });
    }
  }
  await logAction({ device_id: id, action: 'DISCOVER_PARAMETERS', task_name: 'getParameterNames', payload: { parameterPaths: paths, nextLevel }, result: { tasks: tasks.length, ok: tasks.filter(t=>t.ok).length }, status: tasks.some(t=>t.ok) ? 'QUEUED' : 'FAILED', created_by: (req as any).user?.id });
  res.json({ ok: true, queued: tasks.filter(t=>t.ok).length, failed: tasks.filter(t=>!t.ok).length, tasks, note: 'Parameter discovery queued. After the CPE responds, reload Full Output/Diagnostics to see discovered parameters and supported paths.' });
}));

router.post('/devices/:id/refresh', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const objectName = String(req.body?.objectName || '');
  // Prefer refreshObject for broad roots (InternetGatewayDevice. by default).
  const taskBody = objectName ? { name: 'refreshObject', objectName } : { name: 'refreshObject', objectName: String(req.body?.root || 'InternetGatewayDevice.') };
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify(taskBody) });
    await logAction({ device_id: id, action: 'REFRESH', task_name: taskBody.name, task_id: data?._id, payload: taskBody, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) {
    await logAction({ device_id: id, action: 'REFRESH', task_name: taskBody.name, payload: taskBody, status: 'FAILED', error_message: e.message, created_by: (req as any).user?.id });
    res.status(e.status || 502).json({ ok: false, message: e.message });
  }
}));

router.post('/devices/:id/reboot', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'reboot' }) });
    await logAction({ device_id: id, action: 'REBOOT', task_name: 'reboot', task_id: data?._id, payload: { name: 'reboot' }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) {
    await logAction({ device_id: id, action: 'REBOOT', task_name: 'reboot', status: 'FAILED', error_message: e.message, created_by: (req as any).user?.id });
    res.status(e.status || 502).json({ ok: false, message: e.message });
  }
}));

router.post('/devices/:id/factory-reset', requireRole(['SUPER_ADMIN']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  if (String(req.body?.confirm || '') !== 'FACTORY_RESET') return res.status(400).json({ ok: false, message: 'Confirmation required: set confirm="FACTORY_RESET"' });
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'factoryReset' }) });
    await logAction({ device_id: id, action: 'FACTORY_RESET', task_name: 'factoryReset', task_id: data?._id, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) {
    await logAction({ device_id: id, action: 'FACTORY_RESET', task_name: 'factoryReset', status: 'FAILED', error_message: e.message, created_by: (req as any).user?.id });
    res.status(e.status || 502).json({ ok: false, message: e.message });
  }
}));

router.post('/devices/:id/get-params', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const names = Array.isArray(req.body?.parameterNames) ? req.body.parameterNames : (req.body?.parameterName ? [req.body.parameterName] : []);
  if (!names.length) return res.status(400).json({ ok: false, message: 'parameterNames[] or parameterName required' });
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'getParameterValues', parameterNames: names }) });
    await logAction({ device_id: id, action: 'GET_PARAMS', task_name: 'getParameterValues', task_id: data?._id, payload: { parameterNames: names }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.post('/devices/:id/set-params', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  let parameterValues = req.body?.parameterValues;
  if (!Array.isArray(parameterValues) || !parameterValues.length) return res.status(400).json({ ok: false, message: 'parameterValues is required (e.g. [["Path", "value", "xsd:string"]])' });
  parameterValues = parameterValues.map((p: any) => Array.isArray(p) ? [String(p[0]), p[1] == null ? '' : String(p[1]), String(p[2] || 'xsd:string')] : p);
  const blockedPaths = parameterValues.map((p: any) => String(p[0])).filter((pth: string) => isBlockedSetParamPath(pth));
  if (blockedPaths.length) return res.status(400).json({ ok: false, message: `Refusing to change ACS identity paths: ${blockedPaths.join(', ')}` });
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'setParameterValues', parameterValues }) });
    await logAction({ device_id: id, action: 'SET_PARAMS', task_name: 'setParameterValues', task_id: data?._id, payload: { parameterValues: maskParameterValues(parameterValues) }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) {
    await logAction({ device_id: id, action: 'SET_PARAMS', task_name: 'setParameterValues', payload: { parameterValues: maskParameterValues(parameterValues) }, status: 'FAILED', error_message: e.message, created_by: (req as any).user?.id });
    res.status(e.status || 502).json({ ok: false, message: e.message });
  }
}));

router.post('/devices/:id/add-object', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const objectName = String(req.body?.objectName || '');
  if (!objectName) return res.status(400).json({ ok: false, message: 'objectName is required' });
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'addObject', objectName }) });
    await logAction({ device_id: id, action: 'ADD_OBJECT', task_name: 'addObject', task_id: data?._id, payload: { objectName }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.post('/devices/:id/delete-object', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const objectName = String(req.body?.objectName || '');
  if (!objectName) return res.status(400).json({ ok: false, message: 'objectName is required' });
  try {
    const data = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'deleteObject', objectName }) });
    await logAction({ device_id: id, action: 'DELETE_OBJECT', task_name: 'deleteObject', task_id: data?._id, payload: { objectName }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, task: data });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

// Wi-Fi convenience (backward-compatible)
router.post('/wifi', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const deviceId = String(b.device_id || b.deviceId || '').trim();
  const ssid = b.ssid;
  const password = b.password;
  if (!deviceId) return res.status(400).json({ ok: false, message: 'device_id is required' });
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS/TR-069 ACS not configured. Set GenieACS URL in Settings > ACS / TR-069 or via GENIEACS_URL env.' });
  const params: any[] = [];
  const ssidPath = b.ssid_path || 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID';
  const passPath = b.password_path || b.key_path || 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase';
  if (ssid != null && ssid !== '') params.push([ssidPath, String(ssid), 'xsd:string']);
  if (password != null && password !== '') params.push([passPath, String(password), 'xsd:string']);
  if (!params.length) return res.status(400).json({ ok: false, message: 'ssid and/or password required' });
  try {
    const task = { name: 'setParameterValues', parameterValues: params };
    const data = await acsFetch(`/devices/${encodeURIComponent(deviceId)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify(task) });
    await logAction({ device_id: deviceId, action: 'WIFI_UPDATE', task_name: 'setParameterValues', task_id: data?._id, payload: { parameterValues: maskParameterValues(params) }, result: data, status: 'QUEUED', created_by: (req as any).user?.id });
    res.json({ ok: true, device_id: deviceId, task: data });
  } catch (e: any) {
    await logAction({ device_id: deviceId, action: 'WIFI_UPDATE', task_name: 'setParameterValues', status: 'FAILED', error_message: e.message, created_by: (req as any).user?.id });
    res.status(e.status || 502).json({ ok: false, message: e.message });
  }
}));

/* ------------------------------------------------------------------ */
/* One-click router restore + GenieACS auto-recovery provisioning      */
/* ------------------------------------------------------------------ */

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(String(expected || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/**
 * Internal credential lookup called by the GenieACS auto-recovery
 * provision (server-side, inside the GenieACS container) on CPE inform.
 * Mounted WITHOUT staff auth in main.ts — protected instead by the shared
 * ACS_PROVISION_TOKEN secret, and it only ever returns credentials for a
 * device already linked to a subscriber in IzanDesk.
 */
export async function resolveAcsProvisionToken(): Promise<string> {
  const envToken = String(process.env.ACS_PROVISION_TOKEN || '').trim();
  if (envToken) return envToken;
  // Direct DB read (not the settings cache): the token may have been set
  // after boot, and this lookup is rare (once per CPE inform).
  try {
    const row = (await pool.query("SELECT value FROM settings WHERE key='acs.provision_token' LIMIT 1")).rows[0];
    const v = row?.value;
    return String(typeof v === 'string' ? v : JSON.stringify(v ?? '')).replace(/^"|"$/g, '').trim();
  } catch { return ''; }
}

export async function handleAcsProvisionLookup(req: any, res: any) {
  const token = await resolveAcsProvisionToken();
  if (!token || token.length < 16) return res.status(501).json({ ok: false, message: 'ACS provision token is not configured (env ACS_PROVISION_TOKEN or Settings > ACS, min 16 chars)' });
  const provided = String(req.headers['x-acs-provision-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!safeTokenEqual(provided, token)) return res.status(401).json({ ok: false, message: 'invalid token' });
  const serial = String(req.query?.serial || '').trim();
  if (!serial) return res.status(400).json({ ok: false, message: 'serial query parameter is required' });
  // Exact match only: the previous `genieacs_id LIKE %serial%` let the
  // provision-token holder probe substrings and harvest an arbitrary linked
  // subscriber's PPPoE password. A substring is not a device identity.
  const dev = (await pool.query(
    `SELECT subscriber_id FROM acs_devices WHERE serial_number = $1 OR genieacs_id = $1 LIMIT 1`,
    [serial],
  )).rows[0];
  if (!dev?.subscriber_id) return res.status(404).json({ ok: false, message: 'device not linked to a subscriber' });
  const sub = (await pool.query('SELECT username, password, client_code FROM subscribers WHERE id=$1 LIMIT 1', [dev.subscriber_id])).rows[0];
  if (!sub) return res.status(404).json({ ok: false, message: 'linked subscriber not found' });
  res.json({ ok: true, pppoe_username: sub.username, pppoe_password: decryptSecretValue(String(sub.password || '')), client_code: sub.client_code || null });
}

/**
 * GenieACS provision (server-side JS) installed by the auto-recovery
 * feature. On every CPE inform it looks the device up in IzanDesk by
 * serial and re-applies PPPoE credentials when they differ — which is
 * exactly what happens after a factory reset. Uses a synchronous child
 * `node -e` HTTP call because the GenieACS provision context is sync.
 */
export function buildProvisionScript(token: string, baseUrl: string): string {
  const lines = [
    "// IzanDesk auto-recovery provision (managed by IzanDesk ACS page).",
    "// On CPE inform: fetch subscriber PPPoE credentials from IzanDesk by",
    "// serial and re-apply them when the CPE lost its config (factory reset).",
    "const ACS_TOKEN = '__ACS_TOKEN__';",
    "const ACS_BASE = '__ACS_BASE__';",
    "function paramVal(path) {",
    "  try {",
    "    const r = declare.getParameterValues(1, [path]);",
    "    if (!r || !r.length) return null;",
    "    const f = Array.isArray(r) ? r[0] : r;",
    "    if (f == null) return null;",
    "    if (typeof f === 'object') return f.value !== undefined ? f.value : (f._value !== undefined ? f._value : null);",
    "    return f;",
    "  } catch (e) { return null; }",
    "}",
    "function trySet(path, value, type) {",
    "  try { declare.setParameterValues(1, [[path, String(value), type || 'xsd:string']]); return true; } catch (e) { return false; }",
    "}",
    "function fetchCredsSync(serial) {",
    "  try {",
    "    const cp = require('child_process');",
    "    const code = 'const http=require(\"http\");http.get(process.argv[1],{headers:{\"x-acs-provision-token\":process.argv[2]}},res=>{let d=\"\";res.on(\"data\",c=>d+=c);res.on(\"end\",()=>process.stdout.write(d))}).on(\"error\",e=>{process.stderr.write(e.message);process.exit(2)});';",
    "    const out = cp.execFileSync(process.execPath, ['-e', code, ACS_BASE + '/api/acs/internal/provision?serial=' + encodeURIComponent(serial), ACS_TOKEN], { timeout: 8000 }).toString();",
    "    const j = JSON.parse(out);",
    "    return j && j.ok ? j : null;",
    "  } catch (e) { return null; }",
    "}",
    "function applyCreds(creds) {",
    "  const u = String(creds.pppoe_username || ''); const p = String(creds.pppoe_password || '');",
    "  if (!u) return;",
    "  const wan98 = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';",
    "  const cur98 = paramVal(wan98 + '.Username');",
    "  if (cur98 !== null && String(cur98) !== u) { trySet(wan98 + '.Username', u); trySet(wan98 + '.Password', p); trySet(wan98 + '.Enable', 'true', 'xsd:boolean'); }",
    "  const wan181 = 'Device.PPP.Interface.1';",
    "  const cur181 = paramVal(wan181 + '.Username');",
    "  if (cur181 !== null && String(cur181) !== u) { trySet(wan181 + '.Username', u); trySet(wan181 + '.Password', p); trySet(wan181 + '.Enable', 'true', 'xsd:boolean'); }",
    "}",
    "function getSerial() {",
    "  try { if (typeof device !== 'undefined' && device && device._deviceId && device._deviceId._SerialNumber) return device._deviceId._SerialNumber._value || null; } catch (e) {}",
    "  try { if (this && this._deviceId && this._deviceId._SerialNumber) return this._deviceId._SerialNumber._value || null; } catch (e) {}",
    "  return paramVal('InternetGatewayDevice.DeviceInfo.SerialNumber') || paramVal('Device.DeviceInfo.SerialNumber');",
    "}",
    "const serial = getSerial();",
    "if (serial) { const creds = fetchCredsSync(String(serial)); if (creds) applyCreds(creds); }",
  ];
  return lines.join('\n').split('__ACS_TOKEN__').join(token).split('__ACS_BASE__').join(baseUrl);
}

// GenieACS NBI verified live: provisions are PUT as raw script text,
// presets are PUT as JSON; both are create-or-update (idempotent reinstall).
async function nbiPutProvision(name: string, script: string) {
  return acsFetch(`/provisions/${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: script });
}
async function nbiPutPreset(name: string, preset: any) {
  return acsFetch(`/presets/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify(preset) });
}

router.post('/install-auto-recovery', requireRole(['SUPER_ADMIN']), asyncHandler(async (req, res) => {
  const token = await resolveAcsProvisionToken();
  if (!token || token.length < 16) return res.status(501).json({ ok: false, message: 'ACS provision token is not configured (set ACS_PROVISION_TOKEN in docker/.env or Settings > ACS > provision token, 32+ chars).' });
  const baseUrl = String(req.body?.base_url || 'http://api:4000').replace(/\/$/, '');
  const provisionName = 'izandesk-auto-recovery';
  const script = buildProvisionScript(token, baseUrl);
  let provisionRes: any = null;
  try {
    provisionRes = await nbiPutProvision(provisionName, script);
    await nbiPutPreset(provisionName, { weight: 900, events: ['inform'], configurations: [], actions: [{ task: { name: 'provision', provision: provisionName } }] });
  } catch (e: any) {
    return res.status(e.status || 502).json({ ok: false, message: `GenieACS rejected the auto-recovery install: ${e.message}` });
  }
  await logAction({ device_id: '(fleet)', action: 'INSTALL_AUTO_RECOVERY', task_name: 'provision', payload: { provision: provisionName, preset: provisionName, base_url: baseUrl }, result: { provision: provisionRes?._id || provisionName }, status: 'DONE', created_by: (req as any).user?.id });
  res.json({ ok: true, provision: provisionName, preset: provisionName, base_url: baseUrl, note: 'Installed in GenieACS. On each CPE inform the provision looks up the linked subscriber in IzanDesk and re-applies PPPoE credentials when they differ (e.g. after a factory reset). Verify with the first real device inform; failures appear in that device faults.' });
}));

/**
 * One-click recovery for "customer factory-reset their router": pushes the
 * linked subscriber's PPPoE credentials (from their IzanDesk record) plus
 * optional Wi-Fi changes to the CPE via TR-069, then reboots it. Paths are
 * chosen from the device model actually present in its GenieACS document
 * (TR-098 and/or TR-181). ManagementServer identity paths are never touched.
 */
router.post('/devices/:id/restore-config', requireRole(['SUPER_ADMIN', 'NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const b = req.body || {};
  const dev = (await pool.query('SELECT * FROM acs_devices WHERE genieacs_id=$1 LIMIT 1', [id])).rows[0];
  if (!dev?.subscriber_id) return res.status(400).json({ ok: false, message: 'Device is not linked to a subscriber yet. Link it on the Overview tab first, then run Restore router config.' });
  const sub = (await pool.query('SELECT * FROM subscribers WHERE id=$1 LIMIT 1', [dev.subscriber_id])).rows[0];
  if (!sub) return res.status(404).json({ ok: false, message: 'Linked subscriber record not found' });
  const pppUser = String(b.pppoe_username || sub.username || '').trim();
  const pppPass = b.pppoe_password != null && String(b.pppoe_password) !== '' ? String(b.pppoe_password) : decryptSecretValue(String(sub.password || ''));
  const ssid = b.ssid != null && String(b.ssid).trim() !== '' ? String(b.ssid).trim() : null;
  const wifiPass = b.wifi_password != null && String(b.wifi_password) !== '' ? String(b.wifi_password) : null;
  if (!pppUser || !pppPass) return res.status(400).json({ ok: false, message: 'No PPPoE credentials available: the subscriber record has no password saved. Type the PPPoE username/password here, or set the subscriber password first.' });
  let device: any = null;
  try {
    const data: any = await acsFetch(`/devices/${qs({ query: { _id: id } })}`);
    device = Array.isArray(data) ? data[0] : data;
  } catch (e: any) { return res.status(e.status || 502).json({ ok: false, message: `Could not read device from GenieACS: ${e.message}` }); }
  if (!device) return res.status(404).json({ ok: false, message: 'Device not found in ACS' });
  const params: any[] = [];
  const push = (path: string, value: any, type = 'xsd:string') => { params.push([path, value, type]); };
  const has = (path: string) => getPath(device, path) !== undefined;
  // TR-098 (InternetGatewayDevice.*)
  if (has('InternetGatewayDevice.WANDevice')) {
    const wan = 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1';
    if (has(`${wan}.Username`) || has(wan)) { push(`${wan}.Username`, pppUser); push(`${wan}.Password`, pppPass); push(`${wan}.Enable`, 'true', 'xsd:boolean'); }
    for (const i of [1, 2]) {
      const w = `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${i}`;
      if (has(w)) {
        if (ssid) push(`${w}.SSID`, ssid);
        if (wifiPass) push(`${w}.KeyPassphrase`, wifiPass);
        if (has(`${w}.Enable`)) push(`${w}.Enable`, 'true', 'xsd:boolean');
      }
    }
    if (has('InternetGatewayDevice.ManagementServer.PeriodicInformEnable')) { push('InternetGatewayDevice.ManagementServer.PeriodicInformEnable', 'true', 'xsd:boolean'); push('InternetGatewayDevice.ManagementServer.PeriodicInformInterval', '3600', 'xsd:unsignedInt'); }
  }
  // TR-181 (Device.*)
  if (has('Device.PPP') || has('Device.WiFi')) {
    const wan = 'Device.PPP.Interface.1';
    if (has(`${wan}.Username`) || has('Device.PPP.Interface')) { push(`${wan}.Username`, pppUser); push(`${wan}.Password`, pppPass); push(`${wan}.Enable`, 'true', 'xsd:boolean'); }
    for (const i of [1, 2]) {
      const ssidObj = `Device.WiFi.SSID.${i}`;
      const apObj = `Device.WiFi.AccessPoint.${i}`;
      if (has(ssidObj)) {
        if (ssid) push(`${ssidObj}.SSID`, ssid);
        if (wifiPass) push(`${ssidObj}.KeyPassphrase`, wifiPass);
      } else if (has(apObj)) {
        if (ssid) push(`${apObj}.SSID`, ssid);
        if (wifiPass) push(`${apObj}.KeyPassphrase`, wifiPass);
      }
      if (has(`${apObj}.Enable`)) push(`${apObj}.Enable`, 'true', 'xsd:boolean');
    }
    if (has('Device.ManagementServer.PeriodicInformEnable')) { push('Device.ManagementServer.PeriodicInformEnable', 'true', 'xsd:boolean'); push('Device.ManagementServer.PeriodicInformInterval', '3600', 'xsd:unsignedInt'); }
  }
  const blockedLocal = params.map((p: any) => String(p[0])).filter((pth: string) => isBlockedSetParamPath(pth));
  if (blockedLocal.length) return res.status(400).json({ ok: false, message: `Internal error: blocked paths generated (${blockedLocal.join(', ')})` });
  if (!params.length) return res.status(400).json({ ok: false, message: 'Could not find WAN PPPoE parameters on this device model. Run Discover device settings first, then check the parameter names.' });
  let task: any = null;
  try {
    task = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify({ name: 'setParameterValues', parameterValues: params }) });
  } catch (e: any) { return res.status(e.status || 502).json({ ok: false, message: `Could not queue config task in GenieACS: ${e.message}` }); }
  let rebootTask: any = null;
  if (b.reboot !== false) {
    rebootTask = await acsFetch(`/devices/${encodeURIComponent(id)}/tasks`, { method: 'POST', body: JSON.stringify({ name: 'reboot' }) }).catch(() => null);
  }
  const applied = params.map((p: any) => String(p[0]));
  await logAction({ device_id: id, action: 'RESTORE_CONFIG', task_name: 'setParameterValues', task_id: task?._id, payload: { applied, reboot_queued: !!rebootTask, parameterValues: maskParameterValues(params) }, result: task, status: 'QUEUED', created_by: (req as any).user?.id });
  res.json({ ok: true, subscriber: { username: pppUser, client_code: sub.client_code || null }, applied: applied.map((pth: string) => isSensitiveParamPath(pth) ? `${pth} = ***` : pth), task, reboot_task: rebootTask, note: 'Config queued in GenieACS and delivered when the CPE next informs (a connection request was sent now). If this was a factory-reset router that also lost its ACS URL, the device must inform once before tasks can be delivered — ask the customer to power-cycle it.' });
}));

router.get('/devices/:id/tasks', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured' });
  try {
    const data = await acsFetch(`/tasks/${qs({ query: { device: id } })}`);
    const arr = Array.isArray(data) ? data : [];
    // Tasks carry queued setParameterValues payloads (Wi-Fi/PPPoE passwords).
    res.json({ ok: true, data: arr.map((t: any) => scrubDeviceSecrets(t)) });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.delete('/tasks/:taskId', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const taskId = String(req.params.taskId);
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured' });
  try {
    const data = await acsFetch(`/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    res.json({ ok: true, data });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.get('/faults', asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, data: [] });
  let queryObj: any = {};
  if (req.query.query) { try { queryObj = JSON.parse(String(req.query.query)); } catch { queryObj = {}; } }
  if (req.query.device) queryObj.device = String(req.query.device);
  try {
    const data = await acsFetch(`/faults/${qs({ query: queryObj })}`);
    res.json({ ok: true, data: Array.isArray(data) ? data : [] });
  } catch (e: any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.delete('/faults/:id', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured' });
  const id = String(req.params.id);
  try { const data = await acsFetch(`/faults/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(()=>({})); res.json({ ok: true, data }); }
  catch (e:any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.get('/presets', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (_req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, data: [] });
  try {
    const data = await acsFetch('/presets/');
    res.json({ ok: true, data: (Array.isArray(data) ? data : []).map((p: any) => scrubDeviceSecrets(p)) });
  } catch (e:any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.get('/provisions', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (_req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, data: [] });
  try { const data = await acsFetch('/provisions/'); res.json({ ok: true, data: Array.isArray(data) ? data : [] }); }
  catch (e:any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.get('/files', asyncHandler(async (_req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.json({ ok: true, configured: false, data: [] });
  try { const data = await acsFetch('/files/'); res.json({ ok: true, data: Array.isArray(data) ? data : [] }); }
  catch (e:any) { res.status(e.status || 502).json({ ok: false, message: e.message }); }
}));

router.get('/devices/:id/local', asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const actions = await pool.query('SELECT * FROM acs_device_actions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 100', [id]).catch(()=>({rows:[] as any[]}));
  const local = await pool.query(`SELECT d.*, s.full_name AS subscriber_name, s.client_code FROM acs_devices d LEFT JOIN subscribers s ON s.id=d.subscriber_id WHERE d.genieacs_id=$1`, [id]).catch(()=>({rows:[] as any[]}));
  res.json({ ok: true, local: local.rows[0] || null, actions: (actions.rows || []).map((a: any) => scrubDeviceSecrets(a)) });
}));

router.get('/actions', asyncHandler(async (req, res) => {
  const deviceId = req.query.device_id ? String(req.query.device_id) : null;
  const r = deviceId
    ? await pool.query('SELECT * FROM acs_device_actions WHERE device_id=$1 ORDER BY created_at DESC LIMIT 200', [deviceId]).catch(()=>({rows:[] as any[]}))
    : await pool.query('SELECT * FROM acs_device_actions ORDER BY created_at DESC LIMIT 200').catch(()=>({rows:[] as any[]}));
  res.json({ ok: true, data: (r.rows || []).map((a: any) => scrubDeviceSecrets(a)) });
}));

/**
 * Reconcile QUEUED acs_device_actions against GenieACS. GenieACS removes a
 * task from the queue once the CPE executes it, so: task still listed ->
 * still queued; task gone + device informed after queueing -> COMPLETED;
 * task gone with no inform since -> inconclusive (leave queued until 24h);
 * still QUEUED after 24h -> STALE (expired in the queue or completion can
 * no longer be evidenced). Bulk rows without a task_id only get the 24h rule.
 */
export async function reconcileAcsTasks(): Promise<{ checked: number; completed: number; stale: number; stillQueued: number }> {
  const summary = { checked: 0, completed: 0, stale: 0, stillQueued: 0 };
  const rows = (await pool.query(`
    SELECT a.id, a.device_id, a.task_id, a.created_at, d.last_inform_at
    FROM acs_device_actions a
    LEFT JOIN acs_devices d ON d.id = a.acs_device_id
    WHERE a.status = 'QUEUED' AND a.created_at < now() - interval '1 minute'
    ORDER BY a.created_at ASC LIMIT 200`)).rows;
  if (!rows.length) return summary;
  const byDevice = new Map<string, any[]>();
  for (const r of rows) {
    if (!byDevice.has(r.device_id)) byDevice.set(r.device_id, []);
    byDevice.get(r.device_id)!.push(r);
  }
  for (const [deviceId, acts] of byDevice) {
    let liveTaskIds: Set<string> | null = null;
    try {
      const data = await acsFetch(`/tasks/${qs({ query: { device: deviceId } })}`);
      liveTaskIds = new Set((Array.isArray(data) ? data : []).map((t: any) => String(t._id || t.id || '')));
    } catch { liveTaskIds = null; }
    for (const a of acts) {
      summary.checked++;
      const ageMs = Date.now() - new Date(a.created_at).getTime();
      const informedSince = a.last_inform_at && new Date(a.last_inform_at).getTime() >= new Date(a.created_at).getTime();
      if (ageMs > 24 * 3600 * 1000) {
        // Checked first: a device informing today proves nothing about a
        // task queued yesterday — it almost certainly expired unexecuted.
        await pool.query(`UPDATE acs_device_actions SET status='STALE', error_message=COALESCE(error_message, 'No completion evidence 24h after queueing; task expired in GenieACS or device never informed'), updated_at=now() WHERE id=$1 AND status='QUEUED'`, [a.id]);
        summary.stale++;
      } else if (a.task_id && liveTaskIds && !liveTaskIds.has(String(a.task_id)) && informedSince) {
        await pool.query(`UPDATE acs_device_actions SET status='COMPLETED', updated_at=now() WHERE id=$1 AND status='QUEUED'`, [a.id]);
        summary.completed++;
      } else {
        summary.stillQueued++;
      }
    }
  }
  return summary;
}

export async function syncAcsDevices(): Promise<number> {
  const data = await acsFetch(`/devices/${qs({ limit: 500, projection: '_id,_deviceId,_lastInform,InternetGatewayDevice.DeviceInfo,Device.DeviceInfo,InternetGatewayDevice.ManagementServer,Device.ManagementServer,_tags' })}`);
  const arr = Array.isArray(data) ? data : [];
  let count = 0;
  for (const d of arr) { const s = pickDeviceSummary(d); await upsertAcsDevice(s); count++; }
  return count;
}

/** Periodic job: sync device summaries + alert NOC about linked CPEs silent >36h. */
export async function runAcsDeviceSyncJob(): Promise<{ synced: number; staleAlerts: number; reconciled?: any; errors?: string[] }> {
  const fallback = { synced: 0, staleAlerts: 0 };
  const out = await withSchedulerRun('acs-device-sync', async () => {
    const cfg = await getAcsConfig();
    if (!cfg.configured) return fallback;
    const errors: string[] = [];
    let synced = 0;
    try { synced = await syncAcsDevices(); } catch (e: any) { errors.push(`device sync: ${e?.message || e}`); }
    let reconciled: any = null;
    try { reconciled = await reconcileAcsTasks(); } catch (e: any) { errors.push(`task reconcile: ${e?.message || e}`); }
    let staleAlerts = 0;
    try {
      const stale = (await pool.query(`
        SELECT d.genieacs_id, d.serial_number, d.model_name, d.last_inform_at, s.client_code, s.username, s.id AS subscriber_id
        FROM acs_devices d JOIN subscribers s ON s.id = d.subscriber_id
        WHERE d.last_inform_at IS NULL OR d.last_inform_at < now() - interval '36 hours'
        ORDER BY d.last_inform_at NULLS FIRST
        LIMIT 100`)).rows;
      for (const r of stale) {
        const who = r.client_code || r.username || r.serial_number || r.genieacs_id;
        const row = await emitNocAlert({ severity: 'WARNING', source: 'ACS', title: `CPE silent >36h: ${who}`, message: `Linked home router ${r.model_name || ''} (serial ${r.serial_number || '-'}) for ${who} has not informed GenieACS since ${r.last_inform_at || 'ever'}. Check the customer router/ONT is powered and online.`, details: { device_id: r.genieacs_id, serial_number: r.serial_number, model_name: r.model_name, subscriber_id: r.subscriber_id, client_code: r.client_code }, dedupeMinutes: 1440 }).catch(() => null);
        if (row) staleAlerts++;
      }
    } catch (e: any) { errors.push(`stale alerts: ${e?.message || e}`); }
    // Failure-shaped result: withSchedulerRun records ERROR + backoff instead
    // of a false-green OK when the GenieACS sync actually failed.
    return { synced, staleAlerts, reconciled, ...(errors.length ? { errors } : {}) };
  });
  return out ?? fallback;
}

let __acsHealthCache: { at: number; value: { configured: boolean; reachable: boolean; baseUrl: string | null } } | null = null;
export async function getAcsHealthCached(): Promise<{ configured: boolean; reachable: boolean; baseUrl: string | null }> {
  const now = Date.now();
  if (__acsHealthCache && now - __acsHealthCache.at < 30000) return __acsHealthCache.value;
  let value = { configured: false, reachable: false, baseUrl: null as string | null };
  try {
    const cfg = await getAcsConfig();
    value = { configured: cfg.configured, reachable: false, baseUrl: cfg.base || null };
    if (cfg.configured) {
      const probe = acsFetch('/devices/?limit=1&projection=_id').catch(() => null);
      const r = await Promise.race([probe, new Promise((res) => setTimeout(() => res(null), 3000))]);
      value.reachable = r !== null && r !== undefined;
    }
  } catch {}
  __acsHealthCache = { at: now, value };
  return value;
}

router.post('/sync', requireRole(['SUPER_ADMIN','NOC_ENGINEER']), asyncHandler(async (_req, res) => {
  const cfg = await getAcsConfig();
  if (!cfg.configured) return res.status(501).json({ ok: false, configured: false, message: 'GenieACS not configured. Set it in Settings > ACS / TR-069 or via GENIEACS_URL env.' });
  const synced = await syncAcsDevices();
  res.json({ ok: true, synced });
}));

/** Customer-portal helpers. These intentionally expose only status and Wi-Fi
 *  updates for devices explicitly linked to the authenticated subscriber. */
export async function getPortalAcsStatus(subscriberId: string) {
  const cfg = await getAcsConfig();
  const devices = await pool.query(
    `SELECT genieacs_id, serial_number, manufacturer, model_name, status, last_inform_at
     FROM acs_devices WHERE subscriber_id=$1 ORDER BY updated_at DESC LIMIT 10`,
    [subscriberId],
  ).catch(() => ({ rows: [] as any[] }));
  if (!cfg.configured) return { ok: true, configured: false, reachable: false, devices: devices.rows || [] };
  try {
    await acsFetch('/devices/?limit=1&projection=_id');
    return { ok: true, configured: true, reachable: true, devices: devices.rows || [] };
  } catch (e: any) {
    return { ok: true, configured: true, reachable: false, devices: devices.rows || [], message: e?.message };
  }
}

/** Operator-facing CPE/Wi-Fi snapshot for the subscriber diagnostics panel. */
export async function getAcsDiagnosticsForSubscriber(subscriberId: string) {
  const devices = (await pool.query(
    `SELECT genieacs_id, serial_number, manufacturer, model_name, status, last_inform_at
     FROM acs_devices WHERE subscriber_id=$1 ORDER BY updated_at DESC LIMIT 5`,
    [subscriberId],
  ).catch(() => ({ rows: [] as any[] }))).rows;
  const cfg = await getAcsConfig().catch(() => ({ configured: false } as any));
  const base = { configured: !!cfg.configured, devices: [] as any[] };
  if (!cfg.configured || !devices.length) return { ...base, linked: devices };
  const out: any[] = [];
  for (const d of devices.slice(0, 2)) {
    try {
      const data = await acsFetch(`/devices/${qs({ query: { _id: d.genieacs_id } })}`);
      const device = Array.isArray(data) ? data[0] : data;
      if (!device) { out.push({ ...d, error: 'Not found in GenieACS' }); continue; }
      out.push({ ...d, diagnostics: buildDiagnostics(device), summary: pickDeviceSummary(device) });
    } catch (e: any) {
      out.push({ ...d, error: String(e?.message || e || 'ACS query failed') });
    }
  }
  return { ...base, linked: devices, devices: out };
}

export async function updatePortalSubscriberWifi(subscriberId: string, input: any) {
  const deviceId = String(input?.device_id || input?.deviceId || '').trim();
  if (!deviceId) {
    const err: any = new Error('device_id is required'); err.status = 400; throw err;
  }
  const owned = await pool.query('SELECT 1 FROM acs_devices WHERE genieacs_id=$1 AND subscriber_id=$2', [deviceId, subscriberId]);
  if (!owned.rows[0]) {
    const err: any = new Error('This device is not linked to your account'); err.status = 403; throw err;
  }
  const cfg = await getAcsConfig();
  if (!cfg.configured) {
    const err: any = new Error('GenieACS/TR-069 is not configured'); err.status = 501; throw err;
  }
  const params: any[] = [];
  const ssid = input?.ssid;
  const password = input?.password;
  if (ssid != null && String(ssid).trim()) {
    const value = String(ssid).trim();
    if (value.length > 32) { const err: any = new Error('SSID is too long'); err.status = 400; throw err; }
    params.push(['InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID', value, 'xsd:string']);
  }
  if (password != null && String(password)) {
    const value = String(password);
    if (value.length < 8 || value.length > 63) { const err: any = new Error('Wi-Fi password must be 8-63 characters'); err.status = 400; throw err; }
    params.push(['InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase', value, 'xsd:string']);
  }
  if (!params.length) {
    const err: any = new Error('ssid and/or password required'); err.status = 400; throw err;
  }
  try {
    const task = { name: 'setParameterValues', parameterValues: params };
    const data = await acsFetch(`/devices/${encodeURIComponent(deviceId)}/tasks${qs({ connection_request: '' })}`, { method: 'POST', body: JSON.stringify(task) });
    await logAction({
      device_id: deviceId,
      action: 'WIFI_UPDATE',
      task_name: 'setParameterValues',
      task_id: data?._id,
      payload: { parameterValues: maskParameterValues(params) },
      result: data,
      status: 'QUEUED',
      created_by: `portal:${subscriberId}`,
    });
    return { ok: true, device_id: deviceId, task: data };
  } catch (e: any) {
    await logAction({ device_id: deviceId, action: 'WIFI_UPDATE', task_name: 'setParameterValues', status: 'FAILED', error_message: e?.message, created_by: `portal:${subscriberId}` }).catch(() => {});
    throw e;
  }
}

export default router;
