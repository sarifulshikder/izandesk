import { RouterOSAPI } from 'node-routeros';
import { acquireMikrotikApi, releaseMikrotikApi, invalidateMikrotikApi } from './mikrotik-manager';
import { isTransientMikrotikError, normalizeMikrotikError } from './mikrotik-errors';
import * as https from 'https';
import * as net from 'net';
import { execFile } from 'child_process';
import { decryptSecretValue } from '../security/secret-store';
import { recordPollMetric } from '../infra/metrics';

export type RouterRow = any;


/** RouterOS API print with truthful errors: only a genuine "!empty"/missing
 *  result becomes an empty list. Transport/protocol failures THROW instead
 *  of masquerading as "no such entries" — the old `` turned
 *  a transient read failure into add/remove decisions on stale assumptions
 *  (notably wiping or duplicating PPP secrets). */
export async function rosPrint(api: any, path: string, params: any[] = []): Promise<any[]> {
  try {
    const out = params.length ? await api.write(path, params) : await api.write(path);
    return Array.isArray(out) ? out : [];
  } catch (e: any) {
    const m = String(e?.message || e || '');
    if (/!empty|no such item|no such command/i.test(m)) return [];
    throw e;
  }
}

const insecureAgent = new https.Agent({ rejectUnauthorized: false });
const strictAgentCache = new Map<string, https.Agent>();

// RouterOS /ppp/active reports cumulative byte counters. Rates are derived in
// process between polls; no per-session monitor-traffic commands are issued.
const SESSION_RATE_MIN_INTERVAL_MS = 1500;
const sessionByteBaselines = new Map<string, { at: number; rx_bytes: number; tx_bytes: number }>();
// Router aggregates use their own baselines so a telemetry poll can never
// consume the session collector's interval and turn the next byte delta into 0.
const routerAggregateByteBaselines = new Map<string, { at: number; rx_bytes: number; tx_bytes: number }>();
type RouterRateSnapshot = { rx_bps: number | null; tx_bps: number | null; rate_available: boolean };
const routerRateSnapshots = new Map<string, RouterRateSnapshot & { at: number }>();

function routerRateKey(r: RouterRow, name: string): string {
  return `${String(r?.id || r?.host || 'unknown')}|${String(name || '')}`;
}

function counterBytes(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Baseline is keyed by router id + session name and stores the poll timestamp. */
function deriveSessionRates(router: RouterRow, name: string, rxBytes: number, txBytes: number, at: number, track = true) {
  const key = routerRateKey(router, name);
  const prev = sessionByteBaselines.get(key);
  // A second poll within the same second (dashboard + collector) must not
  // consume the baseline: the next real poll needs a usable time interval.
  if (prev && at - prev.at < SESSION_RATE_MIN_INTERVAL_MS) {
    return { download_bps: 0, upload_bps: 0, download_delta_bytes: 0, upload_delta_bytes: 0, rate_available: false };
  }
  if (track) {
    sessionByteBaselines.set(key, { at, rx_bytes: rxBytes, tx_bytes: txBytes });
    if (sessionByteBaselines.size > 4000) {
      for (const [k, v] of sessionByteBaselines) if (at - v.at > 10 * 60 * 1000) sessionByteBaselines.delete(k);
    }
  }
  if (!prev) {
    return { download_bps: 0, upload_bps: 0, download_delta_bytes: 0, upload_delta_bytes: 0, rate_available: false };
  }
  const elapsed = (at - prev.at) / 1000;
  if (!(elapsed > 0) || txBytes < prev.tx_bytes || rxBytes < prev.rx_bytes) {
    // Counter reset (session reconnected): baseline is updated above; report no rate.
    return { download_bps: 0, upload_bps: 0, download_delta_bytes: 0, upload_delta_bytes: 0, rate_available: false };
  }
  const downloadDelta = txBytes - prev.tx_bytes; // tx-byte is traffic TO the client
  const uploadDelta = rxBytes - prev.rx_bytes;   // rx-byte is traffic FROM the client
  return {
    download_bps: Math.round((downloadDelta * 8) / elapsed),
    upload_bps: Math.round((uploadDelta * 8) / elapsed),
    download_delta_bytes: downloadDelta,
    upload_delta_bytes: uploadDelta,
    rate_available: true,
  };
}

function mapActiveSessions(router: RouterRow, arr: any[]) {
  const at = Date.now();
  return (Array.isArray(arr) ? arr : []).map((x: any) => {
    // RouterOS naming is from the router's perspective: tx-byte = download,
    // rx-byte = upload. Keep the raw fields as well as portal-friendly aliases.
    const rxCounter = counterBytes(x?.['rx-byte'] ?? x?.rx_byte ?? x?.rx_bytes);
    const txCounter = counterBytes(x?.['tx-byte'] ?? x?.tx_byte ?? x?.tx_bytes);
    const measured = deriveSessionRates(router, x?.name, rxCounter, txCounter, at);
    return {
      name: x?.name,
      address: x?.address,
      uptime: x?.uptime,
      caller_id: x?.['caller-id'] || x?.caller_id,
      service: x?.service,
      encoding: x?.encoding,
      'rx-byte': x?.['rx-byte'] ?? x?.rx_byte ?? null,
      'tx-byte': x?.['tx-byte'] ?? x?.tx_byte ?? null,
      rx_bytes: txCounter,
      tx_bytes: rxCounter,
      rx_delta_bytes: measured.download_delta_bytes,
      tx_delta_bytes: measured.upload_delta_bytes,
      rx_bps: measured.download_bps,
      tx_bps: measured.upload_bps,
      rate_available: measured.rate_available,
    };
  });
}

/** Raw /ppp/active read. No rate baselines are touched, so telemetry cannot
 *  steal the interval that the session collector needs for its byte deltas. */
async function readRawActiveSessions(r: RouterRow): Promise<any[]> {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any = await restFetch(o, '/ppp/active').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/active'); throw e; });
    return Array.isArray(arr) ? arr : [];
  }
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const arr: any = await rosPrint(api, '/ppp/active/print');
    ok = true;
    return Array.isArray(arr) ? arr : [];
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}

function deriveAggregateRates(router: RouterRow, arr: any[], at: number): RouterRateSnapshot {
  let downloadBps = 0;
  let uploadBps = 0;
  let available = 0;
  for (const x of arr) {
    const name = String(x?.name ?? x?.['.id'] ?? '');
    if (!name) continue;
    const key = routerRateKey(router, name);
    const rxCounter = counterBytes(x?.['rx-byte'] ?? x?.rx_byte ?? x?.rx_bytes);
    const txCounter = counterBytes(x?.['tx-byte'] ?? x?.tx_byte ?? x?.tx_bytes);
    const prev = routerAggregateByteBaselines.get(key);
    routerAggregateByteBaselines.set(key, { at, rx_bytes: rxCounter, tx_bytes: txCounter });
    if (!prev || at - prev.at < SESSION_RATE_MIN_INTERVAL_MS) continue;
    if (rxCounter < prev.rx_bytes || txCounter < prev.tx_bytes) continue; // session reconnected
    const elapsed = (at - prev.at) / 1000;
    // RouterOS tx-byte is traffic TO the client (download); rx-byte is upload.
    downloadBps += ((txCounter - prev.tx_bytes) * 8) / elapsed;
    uploadBps += ((rxCounter - prev.rx_bytes) * 8) / elapsed;
    available++;
  }
  for (const [k, v] of routerAggregateByteBaselines) if (at - v.at > 10 * 60 * 1000) routerAggregateByteBaselines.delete(k);
  if (!available) return { rx_bps: null, tx_bps: null, rate_available: false };
  return {
    rx_bps: Math.round(downloadBps),
    tx_bps: Math.round(uploadBps),
    rate_available: true,
  };
}

/** Aggregate measured rates for a router. Uses one /ppp/active read, never
 *  per-session monitor commands, and caches the result for very short windows.
 *  The first poll and any unavailable poll report rate_available:false instead
 *  of a fabricated zero. */
export async function mikrotikAggregateSessionRates(router: RouterRow): Promise<RouterRateSnapshot> {
  const key = String(router?.id || router?.host || 'unknown');
  const cached = routerRateSnapshots.get(key);
  if (cached && Date.now() - cached.at < 5000) {
    return { rx_bps: cached.rx_bps, tx_bps: cached.tx_bps, rate_available: cached.rate_available };
  }
  let sessions: any[] = [];
  try { sessions = await readRawActiveSessions(router); } catch { sessions = []; }
  const result = sessions.length
    ? deriveAggregateRates(router, sessions, Date.now())
    : { rx_bps: null, tx_bps: null, rate_available: false };
  routerRateSnapshots.set(key, { at: Date.now(), ...result });
  return result;
}

function httpsAgentFor(o: any): https.Agent {
  if (!o.tlsVerify) return insecureAgent;
  const ca = String(o.ca || '').trim();
  if (!ca) return new https.Agent({ rejectUnauthorized: true });
  let cached = strictAgentCache.get(ca);
  if (!cached) {
    cached = new https.Agent({ rejectUnauthorized: true, ca });
    if (strictAgentCache.size > 50) strictAgentCache.clear();
    strictAgentCache.set(ca, cached);
  }
  return cached;
}

function rosOpts(r: RouterRow, mode: 'API'|'REST') {
  const host = String(r.host || '').trim();
  const user = String(r.username || 'admin');
  const password = decryptSecretValue(r.password);
  const tlsVerify = !!r.tls_verify;
  const ca = String(r.tls_ca_cert || process.env.MIKROTIK_TLS_CA_CERT || '').trim();
  const timeout = 8;
  if (mode === 'REST') {
    const port = Number(r.rest_port || (r.use_ssl ? 443 : 80));
    const scheme = r.use_ssl ? 'https' : 'http';
    return { host, user, password, port, scheme, timeout, insecure: !!r.use_ssl && !tlsVerify, tlsVerify, ca };
  }
  const port = Number(r.api_port || (r.use_ssl ? 8729 : 8728));
  return { host, user, password, port, tls: !!r.use_ssl, tlsVerify, ca, timeout };
}

async function restFetch(o: any, path: string) {
  const url = `${o.scheme}://${o.host}:${o.port}/rest${path}`;
  const auth = Buffer.from(`${o.user}:${o.password}`).toString('base64');
  const init: any = { headers: { Authorization: `Basic ${auth}` }, signal: (AbortSignal as any).timeout(o.timeout * 1000) };
  if (o.scheme === 'https') {
    try {
      const undici = require('undici');
      if (undici?.Agent) {
        init.dispatcher = new undici.Agent({
          connect: o.tlsVerify
            ? { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) }
            : { rejectUnauthorized: false },
        });
      }
    } catch {
      return await restFetchHttps(o, path);
    }
  }
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`REST ${res.status}: ${await res.text().catch(()=>'')}`);
  return res.json();
}

function restFetchHttps(o: any, path: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${o.user}:${o.password}`).toString('base64');
    const req = https.request({ hostname: o.host, port: o.port, path: `/rest${path}`, method: 'GET', headers: { Authorization: `Basic ${auth}` }, agent: httpsAgentFor(o), timeout: o.timeout * 1000 }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(data || 'null')); } catch { resolve(data); }
        } else reject(new Error(`REST ${res.statusCode}: ${data}`));
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.end();
  });
}

export async function mikrotikTest(r: RouterRow) {
  const mode = String(r.integration_mode || 'API').toUpperCase() as 'API'|'REST';
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const data: any = await restFetch(o, '/system/identity').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/system/identity'); throw e; });
    return { ok: true, identity: data?.name || data?.identity || r.name, mode: 'REST' };
  }
  // A pooled API session can be stale even when it still reports `connected`.
  // Retry once on a transport-style failure after discarding the session, so a
  // transient socket drop is not reported as a dead router.
  for (let attempt = 0; attempt < 2; attempt++) {
    let api: RouterOSAPI | null = null;
    let released = false;
    try {
      api = await acquireMikrotikApi(r, 'API');
      const ident = await api.write('/system/identity/print');
      const name = (ident && ident[0] && (ident[0].name || ident[0]['name'])) || r.name;
      return { ok: true, identity: name, mode: 'API' };
    } catch (e: any) {
      if (api) {
        await releaseMikrotikApi(r, api, false, 'API').catch(() => {});
        released = true;
      }
      await invalidateMikrotikApi(String(r.id || r.host || 'unknown')).catch(() => {});
      if (attempt === 1 || !isTransientMikrotikError(e)) throw normalizeMikrotikError(e, r);
    } finally {
      if (api && !released) await releaseMikrotikApi(r, api, true, 'API').catch(() => {});
    }
  }
  throw new Error('MikroTik API test failed');
}

export async function mikrotikTelemetry(r: RouterRow) {
  const started = Date.now();
  const mode = String(r.integration_mode || 'API').toUpperCase();
  try {
    if (mode === 'REST') {
      const o = rosOpts(r, 'REST') as any;
      const [resource, ident] = await Promise.all([
        restFetch(o, '/system/resource').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/system/resource'); throw e; }),
        restFetch(o, '/system/identity').catch(async () => { try { if (o.scheme === 'https') return await restFetchHttps(o, '/system/identity'); } catch {} return {}; })
      ]);
      const reso: any = resource || {};
      const totalMem = Number(reso['total-memory'] || reso.total_memory || 0);
      const freeMem = Number(reso['free-memory'] || reso.free_memory || 0);
      const uptime = parseUptime(String(reso.uptime || '0s'));
      const rates = await mikrotikAggregateSessionRates(r).catch(() => ({ rx_bps: null, tx_bps: null, rate_available: false }));
      recordPollMetric('mikrotik', true, Date.now() - started);
      return {
        status: 'ONLINE',
        cpu_load: Number(reso['cpu-load'] || reso.cpu_load || 0),
        memory_total_mb: totalMem ? +(totalMem / 1024 / 1024).toFixed(2) : null,
        memory_used_mb: totalMem && freeMem ? +((totalMem - freeMem) / 1024 / 1024).toFixed(2) : null,
        uptime_seconds: uptime,
        identity: (ident as any).name || (ident as any).identity || r.identity,
        board_name: reso['board-name'] || reso.board_name || r.board_name,
        rx_bps: rates.rx_bps, tx_bps: rates.tx_bps, rate_available: rates.rate_available !== false,
      };
    }
    // Collect active-session rates BEFORE acquiring the pooled API connection:
    // that helper may borrow the same connection and would otherwise deadlock.
    const rates = await mikrotikAggregateSessionRates(r).catch(() => ({ rx_bps: null, tx_bps: null, rate_available: false }));
    const api = await acquireMikrotikApi(r, 'API');
    let ok = false;
    try {
      const [resource, ident] = await Promise.all([api.write('/system/resource/print'), rosPrint(api, '/system/identity/print')]);
      const reso: any = (resource && resource[0]) || {};
      const totalMem = Number(reso['total-memory'] || 0);
      const freeMem = Number(reso['free-memory'] || 0);
      const uptime = parseUptime(String(reso.uptime || '0s'));
      ok = true;
      recordPollMetric('mikrotik', true, Date.now() - started);
      return {
        status: 'ONLINE',
        cpu_load: Number(reso['cpu-load'] || 0),
        memory_total_mb: totalMem ? +(totalMem / 1024 / 1024).toFixed(2) : null,
        memory_used_mb: totalMem && freeMem ? +((totalMem - freeMem) / 1024 / 1024).toFixed(2) : null,
        uptime_seconds: uptime,
        identity: (ident && ident[0] && ident[0].name) || r.identity,
        board_name: reso['board-name'] || r.board_name,
        rx_bps: rates.rx_bps, tx_bps: rates.tx_bps, rate_available: rates.rate_available !== false,
      };
    } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  } catch (e) {
    recordPollMetric('mikrotik', false, Date.now() - started);
    throw e;
  }
}

async function restSend(o: any, method: string, path: string, body?: any) {
  const url = `${o.scheme}://${o.host}:${o.port}/rest${path}`;
  const auth = Buffer.from(`${o.user}:${o.password}`).toString('base64');
  const init: any = { method, headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' }, signal: (AbortSignal as any).timeout(o.timeout * 1000) };
  if (body !== undefined) init.body = JSON.stringify(body);
  if (o.scheme === 'https') {
    try {
      const undici = require('undici');
      if (undici?.Agent) {
        init.dispatcher = new undici.Agent({
          connect: o.tlsVerify
            ? { rejectUnauthorized: true, ...(o.ca ? { ca: o.ca } : {}) }
            : { rejectUnauthorized: false },
        });
      }
    } catch { return await restSendHttps(o, method, path, body); }
  }
  const res = await fetch(url, init);
  const text = await res.text().catch(()=> '');
  if (!res.ok) throw new Error(`REST ${res.status}: ${text}`);
  try { return text ? JSON.parse(text) : {}; } catch { return text; }
}
function restSendHttps(o: any, method: string, path: string, body?: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${o.user}:${o.password}`).toString('base64');
    const payload = body !== undefined ? JSON.stringify(body) : '';
    const req = https.request({ hostname: o.host, port: o.port, path: `/rest${path}`, method, headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, agent: httpsAgentFor(o), timeout: o.timeout * 1000 }, (res) => {
      let data = ''; res.on('data', c => data += c); res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve(data); } }
        else reject(new Error(`REST ${res.statusCode}: ${data}`));
      });
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(new Error('timeout')); }); if (payload) req.write(payload); req.end();
  });
}

export async function mikrotikActiveSessions(r: RouterRow) {
  // One /ppp/active read; rates come from cumulative counters against the
  // previous session-collector poll, never from per-session monitor commands.
  return mapActiveSessions(r, await readRawActiveSessions(r));
}

function toBool(v: any): boolean {
  if (v === true) return true;
  const s = String(v ?? '').toLowerCase();
  return s === 'yes' || s === 'true' || s === '1';
}

function parseRateLimitMbps(v: any): number {
  const s = String(v || '').trim();
  if (!s) return 0;
  // RouterOS rate-limit: rx/tx ... or variants like 10M/10M, 10M/10M 20M/20M ...
  const first = s.split(/\s+/)[0] || s;
  const parts = first.split('/');
  const pick = (x: string) => {
    const m = String(x || '').trim().match(/^([\d.]+)\s*([kKmMgG])?/);
    if (!m) return 0;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return 0;
    const u = (m[2] || '').toLowerCase();
    if (u === 'g') return Math.round(n * 1000);
    if (u === 'k') return Math.max(1, Math.round(n / 1000));
    return Math.round(n);
  };
  const a = pick(parts[0] || '');
  const b = pick(parts[1] || parts[0] || '');
  return Math.max(a, b) || a || b || 0;
}

export async function mikrotikListPppSecrets(r: RouterRow) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ppp/secret').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/secret'); throw e; }) as any;
    return (Array.isArray(arr) ? arr : []).map((x: any) => ({
      name: String(x.name || ''),
      password: String(x.password || ''),
      profile: String(x.profile || 'default'),
      service: String(x.service || 'any'),
      comment: String(x.comment || ''),
      disabled: toBool(x.disabled),
      remote_address: String(x['remote-address'] || x.remote_address || ''),
      local_address: String(x['local-address'] || x.local_address || ''),
      caller_id: String(x['caller-id'] || x.caller_id || ''),
    })).filter((x) => x.name);
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const arr: any[] = await rosPrint(api, '/ppp/secret/print');
    return (arr || []).map((x: any) => ({
      name: String(x.name || ''),
      password: String(x.password || ''),
      profile: String(x.profile || 'default'),
      service: String(x.service || 'any'),
      comment: String(x.comment || ''),
      disabled: toBool(x.disabled),
      remote_address: String(x['remote-address'] || ''),
      local_address: String(x['local-address'] || ''),
      caller_id: String(x['caller-id'] || ''),
    })).filter((x) => x.name);
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikListPppProfiles(r: RouterRow) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const mapItem = (x: any) => {
    const rateLimit = String(x['rate-limit'] || x.rate_limit || '');
    const mbps = parseRateLimitMbps(rateLimit);
    return {
      name: String(x.name || ''),
      rate_limit: rateLimit,
      local_address: String(x['local-address'] || x.local_address || ''),
      remote_address: String(x['remote-address'] || x.remote_address || ''),
      comment: String(x.comment || ''),
      download_mbps: mbps,
      upload_mbps: mbps,
    };
  };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ppp/profile').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/profile'); throw e; }) as any;
    return (Array.isArray(arr) ? arr : []).map(mapItem).filter((x) => x.name);
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const arr: any[] = await rosPrint(api, '/ppp/profile/print');
    return (arr || []).map(mapItem).filter((x) => x.name);
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export interface MikrotikIpPool { name: string; ranges: string[]; comment: string; disabled: boolean }
export interface MikrotikIpPoolUsed { address: string; owner: string; pool?: string }

/** List /ip/pool ranges (start-end pairs as configured on the device) plus
 *  currently used addresses. Used to match IzanDesk IPAM pools with the
 *  router's own pools instead of maintaining two divergent registries. */
export async function mikrotikListIpPools(r: RouterRow): Promise<{ pools: MikrotikIpPool[]; used: MikrotikIpPoolUsed[] }> {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const mapPool = (x: any): MikrotikIpPool => ({
    name: String(x.name || ''),
    ranges: String(x.ranges || '').split(',').map((s: string) => s.trim()).filter(Boolean),
    comment: String(x.comment || ''),
    disabled: toBool(x.disabled),
  });
  const mapUsed = (x: any): MikrotikIpPoolUsed => ({
    address: String(x.address || ''),
    owner: String(x.owner || x['owner-name'] || ''),
    pool: String(x.pool || ''),
  });
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ip/pool').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ip/pool'); throw e; }) as any;
    const used: any[] = await restFetch(o, '/ip/pool/used').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ip/pool/used'); throw e; }) as any;
    return { pools: (Array.isArray(arr) ? arr : []).map(mapPool).filter((p) => p.name), used: (Array.isArray(used) ? used : []).map(mapUsed) };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const arr: any[] = await rosPrint(api, '/ip/pool/print');
    const used: any[] = await rosPrint(api, '/ip/pool/used/print');
    return { pools: (arr || []).map(mapPool).filter((p) => p.name), used: (used || []).map(mapUsed) };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikListHotspotUsers(r: RouterRow) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const mapItem = (x: any) => ({
    name: String(x.name || ''),
    password: String(x.password || ''),
    profile: String(x.profile || 'default'),
    comment: String(x.comment || ''),
    disabled: toBool(x.disabled),
    limit_uptime: String(x['limit-uptime'] || x.limit_uptime || ''),
    limit_bytes_total: String(x['limit-bytes-total'] || x.limit_bytes_total || ''),
    limit_bytes_in: String(x['limit-bytes-in'] || x.limit_bytes_in || ''),
    limit_bytes_out: String(x['limit-bytes-out'] || x.limit_bytes_out || ''),
    mac_address: String(x['mac-address'] || x.mac_address || ''),
    server: String(x.server || ''),
    email: String(x.email || ''),
    address: String(x.address || ''),
  });
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ip/hotspot/user').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ip/hotspot/user'); throw e; }) as any;
    return (Array.isArray(arr) ? arr : []).map(mapItem).filter((x) => x.name);
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const arr: any[] = await rosPrint(api, '/ip/hotspot/user/print');
    return (arr || []).map(mapItem).filter((x) => x.name);
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikListHotspotProfiles(r: RouterRow) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const mapItem = (x: any) => {
    const rateLimit = String(x['rate-limit'] || x.rate_limit || '');
    const mbps = parseRateLimitMbps(rateLimit);
    return {
      name: String(x.name || ''),
      rate_limit: rateLimit,
      shared_users: String(x['shared-users'] || x.shared_users || ''),
      session_timeout: String(x['session-timeout'] || x.session_timeout || ''),
      idle_timeout: String(x['idle-timeout'] || x.idle_timeout || ''),
      address_pool: String(x['address-pool'] || x.address_pool || ''),
      comment: String(x.comment || ''),
      download_mbps: mbps,
      upload_mbps: mbps,
    };
  };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ip/hotspot/user/profile').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ip/hotspot/user/profile'); throw e; }) as any;
    return (Array.isArray(arr) ? arr : []).map(mapItem).filter((x) => x.name);
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const arr: any[] = await rosPrint(api, '/ip/hotspot/user/profile/print');
    return (arr || []).map(mapItem).filter((x) => x.name);
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

function pkgRateLimit(p: any) {
  const up = Number(p.upload_mbps ?? p.download_mbps ?? 0);
  const down = Number(p.download_mbps ?? p.upload_mbps ?? 0);
  const base = up > 0 && down > 0 ? `${up}M/${down}M` : '';
  const bu = p.burst_upload_mbps, bd = p.burst_download_mbps, btu = p.burst_threshold_upload_mbps, btd = p.burst_threshold_download_mbps, bt = p.burst_time_sec;
  if (bu && bd && btu && btd && bt) return `${bu}M/${bd}M ${btu}M/${btd}M ${bt}/${bt}`;
  return base;
}

export async function mikrotikSyncPackage(r: RouterRow, p: any) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const profileName = String(p.profile_name || p.name || '').trim();
  const rate = pkgRateLimit(p);
  if (!profileName) throw new Error('Package profile/name required');

  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    // PPP profile upsert
    const existing: any[] = await restFetch(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`); throw e; }) as any;
    let ref = profileName;
    if (Array.isArray(existing) && existing.length) {
      const id = existing[0]['.id'] || existing[0].id;
      await restSend(o, 'PATCH', `/ppp/profile/${id}`, { 'rate-limit': rate, comment: `IzanDesk:${p.name}` }).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/ppp/profile/${id}`,{ 'rate-limit': rate, comment: `IzanDesk:${p.name}` }); throw e; });
      ref = `ppp-profile:${profileName}`;
    } else {
      await restSend(o, 'PUT', `/ppp/profile`, { name: profileName, 'rate-limit': rate, comment: `IzanDesk:${p.name}` }).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ppp/profile`,{ name: profileName, 'rate-limit': rate, comment: `IzanDesk:${p.name}` }); throw e; });
      ref = `ppp-profile:${profileName}`;
    }
    // if SIMPLE queue requested, also try to ensure a simple queue template exists (optional)
    if (String(p.queue_type||'').toUpperCase() === 'SIMPLE') {
      try {
        const qs: any[] = await restFetch(o, `/queue/simple?name=${encodeURIComponent('pkg-'+profileName)}`) as any;
        const mu = Number(p.upload_mbps ?? p.download_mbps ?? 0);
        const md = Number(p.download_mbps ?? p.upload_mbps ?? 0);
        const maxLimit = mu > 0 && md > 0 ? `${mu}M/${md}M` : '0M/0M';
        if (Array.isArray(qs) && qs.length) {
          const qid = qs[0]['.id'] || qs[0].id;
          await restSend(o,'PATCH',`/queue/simple/${qid}`,{ 'max-limit': maxLimit, comment: `IzanDesk:${p.name}` }).catch(()=>{});
        } else {
          await restSend(o,'PUT',`/queue/simple`,{ name: 'pkg-'+profileName, target: '0.0.0.0/0', 'max-limit': maxLimit, comment: `IzanDesk:${p.name}`, disabled: 'yes' }).catch(()=>{});
        }
        ref += ',simple-queue:pkg-'+profileName;
      } catch {}
    }
    return { ok: true, remote_ref: ref, mode: 'REST' };
  }

  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  let timer: NodeJS.Timeout | undefined;
  const tmo = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('MikroTik sync timeout')), 20_000); });
  const aw = <T>(p: Promise<T>) => Promise.race([p, tmo]);
  try {
    let ref = profileName;
    const allProfiles: any[] = await aw(rosPrint(api, '/ppp/profile/print'));
    const existing = (allProfiles || []).find((x: any) => String(x.name) === profileName);
    if (existing) {
      await aw(api.write('/ppp/profile/set', [`=.id=${existing['.id']}`, `=rate-limit=${rate}`, `=comment=IzanDesk:${p.name}`]));
      ref = `ppp-profile:${profileName}`;
    } else {
      await aw(api.write('/ppp/profile/add', [`=name=${profileName}`, `=rate-limit=${rate}`, `=comment=IzanDesk:${p.name}`]));
      ref = `ppp-profile:${profileName}`;
    }
    if (String(p.queue_type||'').toUpperCase() === 'SIMPLE') {
      try {
        const qn = 'pkg-'+profileName;
        const mu = Number(p.upload_mbps ?? p.download_mbps ?? 0);
        const md = Number(p.download_mbps ?? p.upload_mbps ?? 0);
        const maxLimit = mu > 0 && md > 0 ? `${mu}M/${md}M` : '0M/0M';
        const allQs: any[] = await aw(rosPrint(api, '/queue/simple/print'));
        const q = (allQs || []).find((x: any) => String(x.name) === qn);
        if (q) await aw(api.write('/queue/simple/set', [`=.id=${q['.id']}`, `=max-limit=${maxLimit}`, `=comment=IzanDesk:${p.name}`]));
        else await aw(api.write('/queue/simple/add', [`=name=${qn}`, '=target=0.0.0.0/0', `=max-limit=${maxLimit}`, `=comment=IzanDesk:${p.name}`, '=disabled=yes']));
        ref += ',simple-queue:'+qn;
      } catch {}
    }
    return { ok: true, remote_ref: ref, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { if (timer) clearTimeout(timer); await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikSyncPppSecret(r: RouterRow, sub: any) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const username = String(sub.username || '').trim();
  if (!username) return { ok: false, skipped: true, reason: 'no username' };
  const password = String(sub.password || '');
  // SECURITY: never overwrite a device-side PPP secret password with an
  // empty DB value. Subscribers migrated without a recorded password own
  // a working CPE-side password; wiping the secret locks them out
  // (Pritom/Jwel incident, 2026-12-11). Empty DB password => preserve.
  const profile = String(sub.profile_name || sub.package_name || 'default') || 'default';
  const service = 'pppoe';
  const comment = `IzanDesk:${sub.client_code || sub.full_name || ''}`;
  // Walled-garden restricted users stay CONNECTED (online) to reach the portal; only hard-blocked users are disabled.
  const hardBlocked = (sub.status === 'SUSPENDED' || sub.status === 'TERMINATED' || sub.status === 'EXPIRED');
  const walled = !!(sub.walled_garden || sub.walled || String(sub.suspension_stage || '').toUpperCase() === 'WALLED_GARDEN');
  const disabled = (hardBlocked && !walled) ? 'yes' : 'no';
  // Per-user static IP (from IPAM allocation, synced onto the subscriber
  // record): pushed as the secret's remote-address so direct API/REST
  // routers assign exactly the allocated address — mirroring the RADIUS
  // Framed-IP-Address behavior. When the subscriber IP field is present but
  // empty (e.g. IPAM release), clear the device remote-address so the secret
  // does not keep pinning a released address. Partial objects without the
  // field leave the device value untouched. Invalid values are dropped,
  // never pushed.
  const hasIpField = !!(sub && typeof sub === 'object' && 'ip_address' in sub);
  const rawRemote = String(sub.ip_address || '').trim();
  const remoteAddress = hasIpField && rawRemote && net.isIP(rawRemote) ? rawRemote : '';

  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ppp/secret?name=${encodeURIComponent(username)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/secret?name=${encodeURIComponent(username)}`); throw e; }) as any;
    const body: any = { name: username, password, profile, service, comment, disabled };
    if (hasIpField && remoteAddress) body['remote-address'] = remoteAddress;
    const preservePassword = !password && Array.isArray(existing) && existing.length > 0;
    if (preservePassword) delete body.password;
    if (Array.isArray(existing) && existing.length) {
      const id = existing[0]['.id'] || existing[0].id;
      const hasExistingRemote = !!String(existing[0]['remote-address'] || existing[0].remote_address || '').trim();
      // RouterOS REST rejects clearing remote-address with "" / null. Recreate
      // the secret without the field, carrying over the existing password and
      // caller-id so authentication is not lost.
      if (hasIpField && !remoteAddress && hasExistingRemote) {
        const existingPw = String(existing[0].password || '');
        if (preservePassword && !existingPw) {
          return { ok: true, action: 'updated', mode: 'REST', warning: 'remote_address_clear_skipped' };
        }
        const recreate: any = { ...body };
        if (preservePassword) recreate.password = existingPw;
        const callerId = String(existing[0]['caller-id'] || existing[0].caller_id || '');
        if (callerId) recreate['caller-id'] = callerId;
        await restSend(o, 'DELETE', `/ppp/secret/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/secret/${id}`); throw e; });
        await restSend(o, 'PUT', `/ppp/secret`, recreate).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ppp/secret`,recreate); throw e; });
        return { ok: true, action: 'updated', mode: 'REST', remote_address_cleared: true, ...(preservePassword ? { password_preserved: true } : {}) };
      }
      await restSend(o, 'PATCH', `/ppp/secret/${id}`, body).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/ppp/secret/${id}`,body); throw e; });
      return { ok: true, action: 'updated', mode: 'REST', ...(preservePassword ? { password_preserved: true } : {}) };
    } else {
      // Never create a secret with an empty password: it can never
      // authenticate the real CPE and silently looks provisioned.
      if (!password) return { ok: false, reason: 'no password recorded for subscriber and no existing secret on router' };
      await restSend(o, 'PUT', `/ppp/secret`, body).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ppp/secret`,body); throw e; });
      return { ok: true, action: 'created', mode: 'REST' };
    }
  }

  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/secret/print');
    const existing = (all || []).find((x:any)=>String(x.name)===username);
    if (existing) {
      const preservePassword = !password;
      await api.write('/ppp/secret/set', [`=.id=${existing['.id']}`, ...(preservePassword ? [] : [`=password=${password}`]), `=profile=${profile}`, `=service=${service}`, `=comment=${comment}`, `=disabled=${disabled}`, ...(hasIpField ? (remoteAddress ? [`=remote-address=${remoteAddress}`] : ['=!remote-address=']) : [])]);
      return { ok: true, action: 'updated', mode: 'API', ...(preservePassword ? { password_preserved: true } : {}) };
    } else {
      if (!password) return { ok: false, reason: 'no password recorded for subscriber and no existing secret on router' };
      await api.write('/ppp/secret/add', [`=name=${username}`, `=password=${password}`, `=profile=${profile}`, `=service=${service}`, `=comment=${comment}`, `=disabled=${disabled}`, ...(hasIpField && remoteAddress ? [`=remote-address=${remoteAddress}`] : [])]);
      return { ok: true, action: 'created', mode: 'API' };
    }
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export interface PppRemoteAddressUpdate { username: string; ip: string | null }

/** Targeted sync of PPP secret remote-address values. Unlike
 *  mikrotikSyncPppSecret this never touches profile, password, disabled or
 *  comment, so drift reconciliation can repair static IP assignments without
 *  clobbering walled-garden/FUP/parental profiles. `ip: null` clears
 *  remote-address (API supports =!remote-address=; REST recreates the secret
 *  without the field because PATCH rejects empty/null values). */
export async function mikrotikSetPppSecretRemoteAddresses(r: RouterRow, updates: PppRemoteAddressUpdate[]) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const clean: Array<{ username: string; ip: string | null }> = [];
  const invalid: string[] = [];
  for (const u of updates || []) {
    const username = String(u?.username || '').trim();
    if (!username) continue;
    const raw = u?.ip == null ? '' : String(u.ip).trim();
    if (raw && !net.isIP(raw)) { invalid.push(`${username}:${raw}`); continue; }
    clean.push({ username, ip: raw || null });
  }
  const out: { ok: boolean; mode: string; changed: Array<{ username: string; from: string; to: string }>; not_found: string[]; invalid: string[]; errors: string[] } = {
    ok: true, mode, changed: [], not_found: [], invalid, errors: [],
  };
  if (!clean.length) return out;
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const all: any[] = await restFetch(o, '/ppp/secret').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/secret'); throw e; }) as any;
    const byName = new Map<string, any>((Array.isArray(all) ? all : []).map((x: any) => [String(x.name || ''), x]));
    for (const u of clean) {
      const sec = byName.get(u.username);
      if (!sec) { out.not_found.push(u.username); continue; }
      const current = String(sec['remote-address'] || sec.remote_address || '').trim();
      const desired = u.ip || '';
      if (current === desired) continue;
      const id = sec['.id'] || sec.id;
      try {
        if (desired) {
          await restSend(o, 'PATCH', `/ppp/secret/${id}`, { 'remote-address': desired }).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/ppp/secret/${id}`,{ 'remote-address': desired }); throw e; });
        } else {
          const recreate: any = {
            name: u.username,
            profile: sec.profile || 'default',
            service: sec.service || 'pppoe',
            comment: sec.comment || '',
            disabled: sec.disabled,
          };
          if (sec.password) recreate.password = sec.password;
          else if (!recreate.password) { out.errors.push(`${u.username}: cannot clear remote-address without secret password`); continue; }
          if (sec['caller-id']) recreate['caller-id'] = sec['caller-id'];
          await restSend(o, 'DELETE', `/ppp/secret/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/secret/${id}`); throw e; });
          await restSend(o, 'PUT', `/ppp/secret`, recreate).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ppp/secret`,recreate); throw e; });
        }
        out.changed.push({ username: u.username, from: current, to: desired });
      } catch (e: any) {
        out.errors.push(`${u.username}: ${String(e?.message || e).slice(0, 160)}`);
      }
    }
    if (out.errors.length) out.ok = false;
    return out;
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/secret/print');
    const byName = new Map<string, any>((all || []).map((x: any) => [String(x.name || ''), x]));
    for (const u of clean) {
      const sec = byName.get(u.username);
      if (!sec) { out.not_found.push(u.username); continue; }
      const current = String(sec['remote-address'] || '').trim();
      const desired = u.ip || '';
      if (current === desired) continue;
      await api.write('/ppp/secret/set', [`=.id=${sec['.id']}`, desired ? `=remote-address=${desired}` : '=!remote-address=']);
      out.changed.push({ username: u.username, from: current, to: desired });
    }
    return out;
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/**
 * Enable/disable a PPP secret without touching its profile or password.
 * Used by the PPPoE audit to reconcile router state with subscriber status.
 */
export async function mikrotikSetPppSecretDisabled(r: RouterRow, username: string, disabled: boolean) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return { ok: false, skipped: true, reason: 'no username' };
  const flag = disabled ? 'yes' : 'no';
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ppp/secret?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/secret?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    if (!Array.isArray(existing) || !existing.length) return { ok: true, action: 'not_found', mode: 'REST' };
    const id = existing[0]['.id'] || existing[0].id;
    await restSend(o, 'PATCH', `/ppp/secret/${id}`, { disabled: flag }).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'PATCH', `/ppp/secret/${id}`, { disabled: flag }); throw e; });
    return { ok: true, action: disabled ? 'disabled' : 'enabled', mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/secret/print');
    const existing = (all || []).find((x: any) => String(x.name) === uname);
    if (!existing) return { ok: true, action: 'not_found', mode: 'API' };
    await api.write('/ppp/secret/set', [`=.id=${existing['.id']}`, `=disabled=${flag}`]);
    return { ok: true, action: disabled ? 'disabled' : 'enabled', mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikRemovePppSecret(r: RouterRow, username: string) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return { ok: false, skipped: true };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ppp/secret?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/secret?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    if (Array.isArray(existing) && existing.length) {
      const id = existing[0]['.id'] || existing[0].id;
      await restSend(o, 'DELETE', `/ppp/secret/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/secret/${id}`); throw e; });
      return { ok: true, action: 'removed', mode: 'REST' };
    }
    return { ok: true, action: 'not_found', mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/secret/print');
    const existing = (all || []).find((x:any)=>String(x.name)===uname);
    if (existing) { await api.write('/ppp/secret/remove', [`=.id=${existing['.id']}`]); return { ok: true, action: 'removed', mode: 'API' }; }
    return { ok: true, action: 'not_found', mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/**
 * Hard-remove a PPP subscriber from a MikroTik: kill every /ppp/active session
 * for the username, then delete the /ppp/secret entry. Used when a subscriber
 * expires or is terminated, so the credentials no longer exist on the router
 * at all (reactivation re-creates the secret via mikrotikSyncPppSecret).
 */
/**
 * Enable or disable a MikroTik /ip/hotspot/user without ever touching /ppp/secret.
 * When disabling, active /ip/hotspot/active sessions for that username are dropped.
 */
export async function mikrotikSetHotspotUserDisabled(r: RouterRow, username: string, disabled: boolean) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return { ok: false, skipped: true, reason: 'no username' };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    let activeRemoved = 0;
    if (disabled) {
      const actives: any[] = await restFetch(o, `/ip/hotspot/active?user=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ip/hotspot/active?user=${encodeURIComponent(uname)}`); throw e; }) as any;
      for (const a of (Array.isArray(actives) ? actives : [])) {
        const id = a?.['.id'] || a?.id;
        if (!id) continue;
        try { await restSend(o, 'DELETE', `/ip/hotspot/active/${id}`).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'DELETE', `/ip/hotspot/active/${id}`); throw e; }); activeRemoved++; } catch {}
      }
    }
    const users: any[] = await restFetch(o, `/ip/hotspot/user?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ip/hotspot/user?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    if (!Array.isArray(users) || !users.length) {
      return { ok: true, mode: 'REST', action: 'not_found', disabled, ...(disabled ? { active_removed: activeRemoved } : {}) };
    }
    const id = users[0]['.id'] || users[0].id;
    await restSend(o, 'PATCH', `/ip/hotspot/user/${id}`, { disabled: disabled ? 'true' : 'false' }).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'PATCH', `/ip/hotspot/user/${id}`, { disabled: disabled ? 'true' : 'false' }); throw e; });
    return { ok: true, mode: 'REST', action: 'updated', disabled, ...(disabled ? { active_removed: activeRemoved } : {}) };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    let activeRemoved = 0;
    if (disabled) {
      const actives: any[] = await rosPrint(api, '/ip/hotspot/active/print');
      for (const m of (actives || []).filter((x: any) => String(x.user || x.name || '') === uname)) {
        try { await api.write('/ip/hotspot/active/remove', [`=.id=${m['.id']}`]); activeRemoved++; } catch {}
      }
    }
    const users: any[] = await rosPrint(api, '/ip/hotspot/user/print');
    const existing = (users || []).find((x: any) => String(x.name || '') === uname);
    if (!existing) {
      return { ok: true, mode: 'API', action: 'not_found', disabled, ...(disabled ? { active_removed: activeRemoved } : {}) };
    }
    await api.write('/ip/hotspot/user/set', [`=.id=${existing['.id']}`, `=disabled=${disabled ? 'yes' : 'no'}`]);
    return { ok: true, mode: 'API', action: 'updated', disabled, ...(disabled ? { active_removed: activeRemoved } : {}) };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/**
 * Remove a stray /ppp/secret ONLY when it unmistakably matches an auto-walled
 * secret that older IzanDesk code mistakenly created for a HOTSPOT subscriber:
 * exact username + profile='izn-walled-garden' + comment='IzanDesk:<clientCode>'.
 */
export async function mikrotikCleanupBogusHotspotPppSecret(r: RouterRow, username: string, clientCode: string) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  const code = String(clientCode || '').trim();
  if (!uname || !code) return { ok: true, skipped: true, reason: 'missing username or client_code' };
  const expectedComment = `IzanDesk:${code}`;
  const isBogus = (s: any) =>
    String(s?.name || '') === uname &&
    String(s?.profile || '') === 'izn-walled-garden' &&
    String(s?.comment || '') === expectedComment;

  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const secrets: any[] = await restFetch(o, `/ppp/secret?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/secret?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    const match = (Array.isArray(secrets) ? secrets : []).find(isBogus);
    if (!match) return { ok: true, mode: 'REST', removed: false };
    const id = match['.id'] || match.id;
    await restSend(o, 'DELETE', `/ppp/secret/${id}`).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'DELETE', `/ppp/secret/${id}`); throw e; });
    return { ok: true, mode: 'REST', removed: true, id };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const secrets: any[] = await rosPrint(api, '/ppp/secret/print');
    const match = (secrets || []).find(isBogus);
    if (!match) return { ok: true, mode: 'API', removed: false };
    await api.write('/ppp/secret/remove', [`=.id=${match['.id']}`]);
    return { ok: true, mode: 'API', removed: true, id: match['.id'] };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikPurgePppUser(r: RouterRow, username: string) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return { ok: false, skipped: true, reason: 'no username' };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const actives: any[] = await restFetch(o, `/ppp/active?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/active?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    let activeRemoved = 0;
    for (const a of (Array.isArray(actives) ? actives : [])) {
      const id = a?.['.id'] || a?.id;
      if (!id) continue;
      try { await restSend(o, 'DELETE', `/ppp/active/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/active/${id}`); throw e; }); activeRemoved++; } catch {}
    }
    const secrets: any[] = await restFetch(o, `/ppp/secret?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/secret?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    let secretAction = 'not_found';
    if (Array.isArray(secrets) && secrets.length) {
      const id = secrets[0]['.id'] || secrets[0].id;
      await restSend(o, 'DELETE', `/ppp/secret/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/secret/${id}`); throw e; });
      secretAction = 'removed';
    }
    return { ok: true, mode: 'REST', purged: true, active_removed: activeRemoved, secret: secretAction };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const actives: any[] = await rosPrint(api, '/ppp/active/print');
    let activeRemoved = 0;
    for (const m of (actives || []).filter((x:any)=>String(x.name)===uname)) {
      try { await api.write('/ppp/active/remove', [`=.id=${m['.id']}`]); activeRemoved++; } catch {}
    }
    const secrets: any[] = await rosPrint(api, '/ppp/secret/print');
    const existing = (secrets || []).find((x:any)=>String(x.name)===uname);
    let secretAction = 'not_found';
    if (existing) { await api.write('/ppp/secret/remove', [`=.id=${existing['.id']}`]); secretAction = 'removed'; }
    return { ok: true, mode: 'API', purged: true, active_removed: activeRemoved, secret: secretAction };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikEnsureWalledGarden(r: RouterRow, opts: { profileName?: string; rateLimit?: string } = {}) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const profileName = String(opts.profileName || 'izn-walled-garden').trim() || 'izn-walled-garden';
  const rate = String(opts.rateLimit || '2M/2M');
  const comment = 'IzanDesk:WalledGarden';
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`); throw e; }) as any;
    const body: any = { name: profileName, 'rate-limit': rate, comment };
    if (Array.isArray(existing) && existing.length) {
      const row = existing[0];
      if (String(row['rate-limit'] || '') === rate && String(row.comment || '') === comment) {
        return { ok: true, action: 'unchanged', profile: profileName, mode: 'REST' };
      }
      const id = row['.id'] || row.id;
      await restSend(o, 'PATCH', `/ppp/profile/${id}`, body).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/ppp/profile/${id}`,body); throw e; });
      return { ok: true, action: 'updated', profile: profileName, mode: 'REST' };
    }
    await restSend(o, 'PUT', `/ppp/profile`, body).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ppp/profile`,body); throw e; });
    return { ok: true, action: 'created', profile: profileName, mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/profile/print');
    const existing = (all || []).find((x:any)=>String(x.name)===profileName);
    if (existing) {
      if (String(existing['rate-limit'] || '') === rate && String(existing.comment || '') === comment) {
        return { ok: true, action: 'unchanged', profile: profileName, mode: 'API' };
      }
      await api.write('/ppp/profile/set', [`=.id=${existing['.id']}`, `=rate-limit=${rate}`, `=comment=${comment}`]);
    } else await api.write('/ppp/profile/add', [`=name=${profileName}`, `=rate-limit=${rate}`, `=comment=${comment}`]);
    return { ok: true, action: existing ? 'updated' : 'created', profile: profileName, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/** PPP profile used for direct-router (ROUTER mode) parental filtering.
 *  Router-side firewall rules should match this profile (or its -fup- variants). */
export const PARENTAL_CONTROL_PROFILE = process.env.PARENTAL_CONTROL_PROFILE || 'izn-parental-control';

/** Create/update the parental PPP profile. rate-limit is only set when given,
 *  so parental users are not throttled to the walled-garden default. */
export async function mikrotikEnsureParentalProfile(r: RouterRow, opts: { profileName?: string; rateLimit?: string } = {}) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const profileName = String(opts.profileName || PARENTAL_CONTROL_PROFILE).trim() || PARENTAL_CONTROL_PROFILE;
  const comment = 'IzanDesk:ParentalControl';
  const rate = String(opts.rateLimit || '');
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`)
      .catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/profile?name=${encodeURIComponent(profileName)}`); throw e; }) as any;
    const body: any = { name: profileName, comment };
    if (rate) body['rate-limit'] = rate;
    if (Array.isArray(existing) && existing.length) {
      const row = existing[0];
      if (String(row.comment || '') === comment && (!rate || String(row['rate-limit'] || '') === rate)) {
        return { ok: true, action: 'unchanged', profile: profileName, mode: 'REST' };
      }
      const id = row['.id'] || row.id;
      await restSend(o, 'PATCH', `/ppp/profile/${id}`, body).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'PATCH', `/ppp/profile/${id}`, body); throw e; });
      return { ok: true, action: 'updated', profile: profileName, mode: 'REST' };
    }
    await restSend(o, 'PUT', `/ppp/profile`, body).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'PUT', `/ppp/profile`, body); throw e; });
    return { ok: true, action: 'created', profile: profileName, mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/profile/print');
    const existing = (all || []).find((x: any) => String(x.name) === profileName);
    const extra = rate ? [`=rate-limit=${rate}`] : [];
    if (existing) {
      if (String(existing.comment || '') === comment && (!rate || String(existing['rate-limit'] || '') === rate)) {
        return { ok: true, action: 'unchanged', profile: profileName, mode: 'API' };
      }
      await api.write('/ppp/profile/set', [`=.id=${existing['.id']}`, `=comment=${comment}`, ...extra]);
    } else await api.write('/ppp/profile/add', [`=name=${profileName}`, `=comment=${comment}`, ...extra]);
    return { ok: true, action: existing ? 'updated' : 'created', profile: profileName, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikProvisionWalledGardenRedirect(r: RouterRow, opts: { addressList?: string; portalUrl?: string; portalHost?: string; portalPort?: number; dnsAllow?: string[]; tag?: string } = {}) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const list = String(opts.addressList || 'izn-walled-garden').trim() || 'izn-walled-garden';
  // Distinct comment tag per captive list so the expiry redirect (izn-expired
  // → /expired) and the dues walled-garden (izn-walled-garden → /walled-garden)
  // rules coexist on the same router without overwriting each other.
  const commentTag = String(opts.tag || 'IzanDesk-WalledGarden').replace(/[^A-Za-z0-9_-]/g, '') || 'IzanDesk-WalledGarden';
  const portalUrl = String(opts.portalUrl || process.env.WALLED_GARDEN_PORTAL_URL || 'https://izandesk.duckdns.org/walled-garden').trim();
  let portalHost = String(opts.portalHost || '').trim();
  let portalPort = Number(opts.portalPort || 80) || 80;
  try { const u = new URL(portalUrl); portalHost = portalHost || u.hostname; portalPort = opts.portalPort || Number(u.port || (u.protocol === 'https:' ? 443 : 80)); } catch {}
  if (!portalHost) portalHost = 'izandesk.duckdns.org';
  const dnsAllow = Array.isArray(opts.dnsAllow) ? opts.dnsAllow.filter(Boolean) : [portalHost];

  // RouterOS NAT `dst-address` / `to-addresses` require an IP address, not a
  // hostname — resolve the portal host via DNS. If resolution fails, fall
  // back to the raw host (some routers resolve internally) and record it.
  let portalIp = portalHost;
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/;
  if (!ipv4.test(portalHost)) {
    try {
      const dns = await import('node:dns');
      const { address } = await dns.promises.lookup(portalHost, { family: 4 });
      if (address) portalIp = address;
    } catch { /* keep hostname */ }
  }

  const portalIpValid = ipv4.test(portalIp);
  const results: any = { ok: true, mode, addressList: list, portalUrl, portalHost, portalIp, portalPort, steps: {} };
  const natRedirectMatches = (ex: any) =>
    Boolean(ex) &&
    String(ex.chain || '') === 'dstnat' &&
    String(ex['src-address-list'] || '') === list &&
    String(ex.protocol || '') === 'tcp' &&
    String(ex['dst-port'] || '') === '80' &&
    String(ex.action || '') === 'dst-nat' &&
    String(ex['to-addresses'] || '') === portalIp &&
    String(ex['to-ports'] || '') === '80' &&
    String(ex.comment || '') === commentTag + ':redirect-http' &&
    String(ex.disabled || 'false') !== 'true';
  const idOf = (x: any) => String(x?.['.id'] || x?.id || '');
  const planFilterMove = (order: string[], id: string, destId: string): boolean => {
    const from = order.indexOf(id);
    const to = order.indexOf(destId);
    if (from < 0 || to < 0 || from <= to) return false;
    order.splice(from, 1);
    order.splice(order.indexOf(destId), 0, id);
    return true;
  };

  const ensureRest = async (o:any) => {
    // 1) allow DNS for walled-garden users
    try {
      const fwf: any[] = await restFetch(o, `/ip/firewall/filter?comment=${encodeURIComponent(commentTag + ':dns')}`) as any;
      if (!Array.isArray(fwf) || !fwf.length) {
        await restSend(o, 'PUT', '/ip/firewall/filter', { chain: 'forward', 'src-address-list': list, protocol: 'udp', 'dst-port': '53', action: 'accept', comment: commentTag + ':dns' } as any).catch(()=>restSend(o,'PUT','/ip/firewall/filter',{ chain:'forward','src-address-list':list,protocol:'udp','dst-port':'53',action:'accept',comment: commentTag + ':dns' }));
      }
      results.steps.dns = { ok: true };
    } catch (e:any) { results.steps.dns = { ok:false, error:e.message }; }
    // 2) allow access to portal host (dst-nat accept + forward accept, ordered above drop-other)
    if (!portalIpValid) {
      results.steps.allowPortal = { ok: false, skipped: true, error: `portal host "${portalHost}" did not resolve to an IPv4 address` };
      results.steps.redirect = { ok: false, skipped: true, error: `portal host "${portalHost}" did not resolve to an IPv4 address` };
    } else {
      try {
        const nat1: any[] = await restFetch(o, `/ip/firewall/nat?comment=${encodeURIComponent(commentTag + ':allow-portal')}`) as any;
        if (!Array.isArray(nat1) || !nat1.length) {
          await restSend(o, 'PUT', '/ip/firewall/nat', { chain: 'dstnat', 'src-address-list': list, protocol: 'tcp', 'dst-port': '80,443', 'dst-address': portalIp, action: 'accept', comment: commentTag + ':allow-portal' });
        }
        const fwf1: any[] = await restFetch(o, `/ip/firewall/filter?comment=${encodeURIComponent(commentTag + ':portal-fw')}`) as any;
        if (!Array.isArray(fwf1) || !fwf1.length) {
          // RouterOS `filter/add` has no `place` parameter; add then move above drop-other.
          await restSend(o, 'PUT', '/ip/firewall/filter', { chain: 'forward', 'src-address-list': list, 'dst-address': portalIp, protocol: 'tcp', 'dst-port': '80,443', action: 'accept', comment: commentTag + ':portal-fw' } as any);
        }
        results.steps.allowPortal = { ok: true, portal_ip: portalIp };
      } catch (e:any) { results.steps.allowPortal = { ok:false, error:e.message }; }
      // 3) redirect HTTP to portal
      try {
        const nat2: any[] = await restFetch(o, `/ip/firewall/nat?comment=${encodeURIComponent(commentTag + ':redirect-http')}`) as any;
        const body:any = { chain: 'dstnat', 'src-address-list': list, protocol: 'tcp', 'dst-port': '80', action: 'dst-nat', 'to-addresses': portalIp, 'to-ports': '80', comment: commentTag + ':redirect-http' };
        if (Array.isArray(nat2) && nat2.length) {
          if (natRedirectMatches(nat2[0])) {
            results.steps.redirect = { ok: true, action: 'unchanged' };
          } else {
            await restSend(o, 'PATCH', `/ip/firewall/nat/${nat2[0]['.id']||nat2[0].id}`, body);
            results.steps.redirect = { ok: true, action: 'updated' };
          }
        } else {
          await restSend(o, 'PUT', '/ip/firewall/nat', body);
          results.steps.redirect = { ok: true, action: 'created' };
        }
      } catch (e:any) { results.steps.redirect = { ok:false, error:e.message }; }
    }
    // 4) optional drop other forwarded traffic for walled users (keeps isolation strong)
    try {
      const fwd: any[] = await restFetch(o, `/ip/firewall/filter?comment=${encodeURIComponent(commentTag + ':drop-other')}`) as any;
      if (!Array.isArray(fwd) || !fwd.length) {
        await restSend(o, 'PUT', '/ip/firewall/filter', { chain: 'forward', 'src-address-list': list, action: 'drop', comment: commentTag + ':drop-other' });
      }
      results.steps.dropOther = { ok: true, note: 'other forwarding dropped for walled-garden list (DNS/portal rules should be ordered above)' };
    } catch (e:any) { results.steps.dropOther = { ok:false, error:e.message }; }
    // 4b) dns redirect to router (forces captive/walled DNS through router resolver)
    try {
      for (const proto of ['udp', 'tcp']) {
        const c = `${commentTag}:dns-redirect-${proto}`;
        const ex: any[] = await restFetch(o, `/ip/firewall/nat?comment=${encodeURIComponent(c)}`) as any;
        if (!Array.isArray(ex) || !ex.length) {
          await restSend(o, 'PUT', '/ip/firewall/nat', { chain: 'dstnat', protocol: proto, 'src-address-list': list, 'dst-port': '53', action: 'redirect', 'to-ports': '53', comment: c } as any);
        }
      }
      results.steps.dnsRedirect = { ok: true };
    } catch (e:any) { results.steps.dnsRedirect = { ok:false, error:e.message }; }
    // 4c) fast TCP reject before drop (better UX than timeout for blocked HTTPS/TCP)
    try {
      const ex: any[] = await restFetch(o, `/ip/firewall/filter?comment=${encodeURIComponent(commentTag + ':reject-tcp-fast')}`) as any;
      if (!Array.isArray(ex) || !ex.length) {
        await restSend(o, 'PUT', '/ip/firewall/filter', { chain: 'forward', protocol: 'tcp', 'src-address-list': list, action: 'reject', 'reject-with': 'tcp-reset', comment: commentTag + ':reject-tcp-fast' } as any);
      }
      results.steps.rejectTcpFast = { ok: true };
    } catch (e:any) { results.steps.rejectTcpFast = { ok:false, error:e.message }; }
    // ordering: accept rules (dns + portal-fw) must sit above drop-other; reject-tcp-fast must sit before drop-other
    try {
      const fw: any[] = await restFetch(o, `/ip/firewall/filter`) as any;
      const list3 = (fw||[]).filter((x:any)=>String(x.comment||'').startsWith(commentTag + ':'));
      const drop = list3.find((x:any)=>String(x.comment)===commentTag+':drop-other');
      const dropId = idOf(drop);
      let moved = 0;
      if (dropId) {
        const order = (fw || []).map(idOf);
        const pfwId = idOf(list3.find((x:any)=>String(x.comment)===commentTag+':portal-fw'));
        const dnsId = idOf(list3.find((x:any)=>String(x.comment)===commentTag+':dns'));
        const rejId = idOf(list3.find((x:any)=>String(x.comment)===commentTag+':reject-tcp-fast'));
        if (rejId && planFilterMove(order, rejId, dropId)) { await restSend(o, 'POST', `/ip/firewall/filter/move`, { '.id': rejId, destination: dropId }); moved++; }
        const pfwDest = rejId || dropId;
        if (pfwId && planFilterMove(order, pfwId, pfwDest)) { await restSend(o, 'POST', `/ip/firewall/filter/move`, { '.id': pfwId, destination: pfwDest }); moved++; }
        const dnsDest = pfwId || rejId || dropId;
        if (dnsId && planFilterMove(order, dnsId, dnsDest)) { await restSend(o, 'POST', `/ip/firewall/filter/move`, { '.id': dnsId, destination: dnsDest }); moved++; }
      }
      results.steps.ordering = { ok: true, moved };
    } catch (e:any) { results.steps.ordering = { ok:false, error:e.message }; }
  };

  const ensureApi = async () => {
    const api = await acquireMikrotikApi(r, 'API');
    let __ok = true;
    try {
      const safe = async (cmd:string, params:string[]=[]) => { try { return await api.write(cmd, params); } catch(e:any){ if(String(e?.message||'').includes('!empty')||e?.errno==='UNKNOWNREPLY') return []; throw e; } };
      // dns allow
      try {
        const fw = await safe('/ip/firewall/filter/print') as any[]; const ex = (fw||[]).find((x:any)=>String(x.comment)===commentTag+':dns');
        if (!ex) await api.write('/ip/firewall/filter/add', [`=chain=forward`,`=src-address-list=${list}`,`=protocol=udp`,`=dst-port=53`,`=action=accept`,`=comment=${commentTag}:dns`]);
        results.steps.dns = { ok:true };
      } catch(e:any){ results.steps.dns={ok:false,error:e.message}; }
      // allow portal host (dst-nat accept + forward accept, ordered above drop-other)
      if (!portalIpValid) {
        results.steps.allowPortal = { ok: false, skipped: true, error: `portal host "${portalHost}" did not resolve to an IPv4 address` };
        results.steps.portalFw = { ok: false, skipped: true, error: `portal host "${portalHost}" did not resolve to an IPv4 address` };
        results.steps.redirect = { ok: false, skipped: true, error: `portal host "${portalHost}" did not resolve to an IPv4 address` };
      } else {
        try {
          const nat = await safe('/ip/firewall/nat/print') as any[]; const ex = (nat||[]).find((x:any)=>String(x.comment)===commentTag+':allow-portal');
          if (!ex) await api.write('/ip/firewall/nat/add', [`=chain=dstnat`,`=src-address-list=${list}`,`=protocol=tcp`,`=dst-port=80,443`,`=dst-address=${portalIp}`,`=action=accept`,`=comment=${commentTag}:allow-portal`]);
          // RouterOS `filter/add` has no `place` parameter; add then explicitly
          // `move` above `drop-other`. Do NOT swallow errors — surface them.
          const fw = await safe('/ip/firewall/filter/print') as any[]; const exf = (fw||[]).find((x:any)=>String(x.comment)===commentTag+':portal-fw');
          if (!exf) {
            const added: any = await api.write('/ip/firewall/filter/add', [`=chain=forward`,`=src-address-list=${list}`,`=dst-address=${portalIp}`,`=protocol=tcp`,`=dst-port=80,443`,`=action=accept`,`=comment=${commentTag}:portal-fw`]);
            results.steps.portalFw = { ok:true, action:'added', id: String(added?.[0]?.ret || added?.[0]?.['.id'] || '') || undefined };
          } else { results.steps.portalFw = { ok:true, action:'exists', id: String(exf['.id']||'') || undefined }; }
          results.steps.allowPortal = { ok:true, portal_ip: portalIp };
        } catch(e:any){ results.steps.allowPortal={ok:false,error:e.message}; results.steps.portalFw={ok:false,error:e.message}; }
        // redirect http
        try {
          const nat = await safe('/ip/firewall/nat/print') as any[]; const ex = (nat||[]).find((x:any)=>String(x.comment)===commentTag+':redirect-http');
          const params = [`=chain=dstnat`,`=src-address-list=${list}`,`=protocol=tcp`,`=dst-port=80`,`=action=dst-nat`,`=to-addresses=${portalIp}`,`=to-ports=80`,`=comment=${commentTag}:redirect-http`];
          if (ex) {
            if (natRedirectMatches(ex)) {
              results.steps.redirect = { ok: true, action: 'unchanged' };
            } else {
              await api.write('/ip/firewall/nat/set', [`=.id=${ex['.id']}`, ...params.slice(0)]);
              results.steps.redirect = { ok: true, action: 'updated' };
            }
          } else {
            await api.write('/ip/firewall/nat/add', params);
            results.steps.redirect = { ok: true, action: 'created' };
          }
        } catch(e:any){ results.steps.redirect={ok:false,error:e.message}; }
      }
      // drop other
      try {
        const fw = await safe('/ip/firewall/filter/print') as any[]; const ex = (fw||[]).find((x:any)=>String(x.comment)===commentTag+':drop-other');
        if (!ex) await api.write('/ip/firewall/filter/add', [`=chain=forward`,`=src-address-list=${list}`,`=action=drop`,`=comment=${commentTag}:drop-other`]);
        results.steps.dropOther = { ok:true };
      } catch(e:any){ results.steps.dropOther={ok:false,error:e.message}; }
      // dns redirect to router (forces captive/walled DNS through router resolver)
      try {
        const nat = await safe('/ip/firewall/nat/print') as any[];
        for (const proto of ['udp', 'tcp']) {
          const c = `${commentTag}:dns-redirect-${proto}`;
          const ex = (nat||[]).find((x:any)=>String(x.comment)===c);
          if (!ex) await api.write('/ip/firewall/nat/add', [`=chain=dstnat`,`=protocol=${proto}`,`=src-address-list=${list}`,`=dst-port=53`,`=action=redirect`,`=to-ports=53`,`=comment=${c}`]);
        }
        results.steps.dnsRedirect = { ok:true };
      } catch(e:any){ results.steps.dnsRedirect={ok:false,error:e.message}; }
      // fast TCP reject before drop (better UX than timeout for blocked HTTPS/TCP)
      try {
        const fw = await safe('/ip/firewall/filter/print') as any[];
        const ex = (fw||[]).find((x:any)=>String(x.comment)===commentTag+':reject-tcp-fast');
        if (!ex) {
          await api.write('/ip/firewall/filter/add', [`=chain=forward`,`=protocol=tcp`,`=src-address-list=${list}`,`=action=reject`,`=reject-with=tcp-reset`,`=comment=${commentTag}:reject-tcp-fast`]);
        }
        results.steps.rejectTcpFast = { ok:true };
      } catch(e:any){ results.steps.rejectTcpFast={ok:false,error:e.message}; }
      // ordering: accept rules (dns + portal-fw) must sit above drop-other; reject-tcp-fast must sit before drop-other
      try {
        const fw = await safe('/ip/firewall/filter/print') as any[];
        const drop = (fw||[]).find((x:any)=>String(x.comment)===commentTag+':drop-other');
        const dropId = idOf(drop);
        let moved = 0;
        if (dropId) {
          const order = (fw || []).map(idOf);
          const pfwId = idOf((fw||[]).find((x:any)=>String(x.comment)===commentTag+':portal-fw'));
          const dnsId = idOf((fw||[]).find((x:any)=>String(x.comment)===commentTag+':dns'));
          const rejId = idOf((fw||[]).find((x:any)=>String(x.comment)===commentTag+':reject-tcp-fast'));
          if (rejId && planFilterMove(order, rejId, dropId)) { await api.write('/ip/firewall/filter/move', [`=.id=${rejId}`, `=destination=${dropId}`]); moved++; }
          const pfwDest = rejId || dropId;
          if (pfwId && planFilterMove(order, pfwId, pfwDest)) { await api.write('/ip/firewall/filter/move', [`=.id=${pfwId}`, `=destination=${pfwDest}`]); moved++; }
          const dnsDest = pfwId || rejId || dropId;
          if (dnsId && planFilterMove(order, dnsId, dnsDest)) { await api.write('/ip/firewall/filter/move', [`=.id=${dnsId}`, `=destination=${dnsDest}`]); moved++; }
        }
        results.steps.ordering = { ok: true, moved };
      } catch(e:any){ results.steps.ordering={ok:false,error:e.message}; }
    } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
  };

  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    await ensureRest(o);
  } else if (mode === 'API') {
    await ensureApi();
  } else {
    return { ok: false, error: 'Router is not in API/REST mode; configure walled-garden redirect rules on NAS manually (address-list/firewall/nat/dns)', mode };
  }  const failedSteps = Object.entries(results.steps || {}).filter(([, v]: any) => v && v.ok === false).map(([k]) => k);
  if (failedSteps.length) { results.ok = false; results.failed_steps = failedSteps; }
  return results;
}

/** Add an IP to a firewall address-list (used for captive-portal redirect
 *  lists such as izn-expired / izn-walled-garden). Idempotent. */
export async function mikrotikAddressListAdd(r: RouterRow, opts: { list: string; address: string; comment?: string }) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const list = String(opts.list || '').trim();
  const address = String(opts.address || '').trim();
  if (!list || !address) throw new Error('list and address are required');
  const comment = String(opts.comment || `IzanDesk:${list}`);
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const fetchQ = () => restFetch(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}&address=${encodeURIComponent(address)}`)
      .catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}&address=${encodeURIComponent(address)}`); throw e; });
    const existing: any[] = await fetchQ() as any;
    if (Array.isArray(existing) && existing.length) return { ok: true, action: 'exists', list, address, mode: 'REST' };
    await restSend(o, 'PUT', '/ip/firewall/address-list', { list, address, comment }).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'PUT', '/ip/firewall/address-list', { list, address, comment }); throw e; });
    return { ok: true, action: 'added', list, address, mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    // print-all + filter in JS: query-style print with no match replies !empty,
    // which node-routeros surfaces as an UNKNOWNREPLY exception.
    const all: any[] = await rosPrint(api, '/ip/firewall/address-list/print');
    if ((all || []).some((x: any) => String(x.list) === list && String(x.address) === address)) return { ok: true, action: 'exists', list, address, mode: 'API' };
    await api.write('/ip/firewall/address-list/add', [`=list=${list}`, `=address=${address}`, `=comment=${comment}`]);
    return { ok: true, action: 'added', list, address, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/** Remove an IP from a firewall address-list (e.g. on reactivation/expiry
 *  purge). Idempotent. */
export async function mikrotikAddressListRemove(r: RouterRow, opts: { list: string; address: string }) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const list = String(opts.list || '').trim();
  const address = String(opts.address || '').trim();
  if (!list || !address) throw new Error('list and address are required');
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const existing: any[] = await restFetch(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}&address=${encodeURIComponent(address)}`)
      .catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}&address=${encodeURIComponent(address)}`); throw e; }) as any;
    if (!Array.isArray(existing) || !existing.length) return { ok: true, action: 'not_found', list, address, mode: 'REST' };
    const id = existing[0]['.id'] || existing[0].id;
    await restSend(o, 'DELETE', `/ip/firewall/address-list/${id}`).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'DELETE', `/ip/firewall/address-list/${id}`); throw e; });
    return { ok: true, action: 'removed', list, address, mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ip/firewall/address-list/print');
    const ex = (all || []).find((x: any) => String(x.list) === list && String(x.address) === address);
    if (!ex) return { ok: true, action: 'not_found', list, address, mode: 'API' };
    await api.write('/ip/firewall/address-list/remove', [`=.id=${ex['.id']}`]);
    return { ok: true, action: 'removed', list, address, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/**
 * Remove ALL entries in a list whose comment matches `commentPrefix`
 * (e.g. `IzanDesk:izn-expired:<username>`). Reactivation cleanup by IP alone
 * misses entries created under a previous dynamic session IP — those stale
 * entries later walled-garden whoever the pool assigns that IP to next.
 * Returns the removed addresses.
 */
export async function mikrotikAddressListRemoveByComment(r: RouterRow, opts: { list: string; commentPrefix: string }): Promise<{ ok: boolean; removed: string[]; mode?: string }> {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const list = String(opts.list || '').trim();
  const prefix = String(opts.commentPrefix || '').trim();
  if (!list || !prefix) throw new Error('list and commentPrefix are required');
  const matches = (x: any) => String(x.list) === list && String(x.comment || '').startsWith(prefix);
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const all: any[] = await restFetch(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}`)
      .catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ip/firewall/address-list?list=${encodeURIComponent(list)}`); throw e; }) as any;
    const hits = (Array.isArray(all) ? all : []).filter(matches);
    const removed: string[] = [];
    for (const ex of hits) {
      const id = ex['.id'] || ex.id;
      await restSend(o, 'DELETE', `/ip/firewall/address-list/${id}`).catch(async (e) => { if (o.scheme === 'https') return restSendHttps(o, 'DELETE', `/ip/firewall/address-list/${id}`); throw e; });
      removed.push(String(ex.address || ''));
    }
    return { ok: true, removed, mode: 'REST' };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ip/firewall/address-list/print');
    const hits = (all || []).filter(matches);
    const removed: string[] = [];
    for (const ex of hits) {
      await api.write('/ip/firewall/address-list/remove', [`=.id=${ex['.id']}`]);
      removed.push(String(ex.address || ''));
    }
    return { ok: true, removed, mode: 'API' };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/** Framed IP currently assigned to a PPP user on the router (from /ppp/active). */
export async function mikrotikActiveAddressForUser(r: RouterRow, username: string): Promise<string | null> {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return null;
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const rows: any[] = await restFetch(o, `/ppp/active?name=${encodeURIComponent(uname)}`)
      .catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/active?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    return Array.isArray(rows) && rows[0]?.address ? String(rows[0].address) : null;
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const rows: any[] = await rosPrint(api, '/ppp/active/print');
    const m = (rows || []).find((x: any) => String(x.name) === uname);
    return m?.address ? String(m.address) : null;
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

export async function mikrotikProvisionWireGuard(r: RouterRow, cfg: { ifName: string; listenPort?: number; privateKey?: string; address: string; peerName?: string; hubPublicKey: string; endpointHost: string; endpointPort: number; allowedAddress: string; keepalive?: number; presharedKey?: string; }) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const ifName = String(cfg.ifName || 'wg-izandesk').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 15) || 'wg-izandesk';
  const listenPort = Number(cfg.listenPort || 51820);
  const keepalive = Number(cfg.keepalive || 25);
  const address = String(cfg.address || '').trim();
  if (!address) throw new Error('WireGuard tunnel address is required');
  if (!cfg.hubPublicKey || !cfg.endpointHost) throw new Error('Hub public key and endpoint are required');

  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    // find or create interface
    const ifaces: any[] = await restFetch(o, `/interface/wireguard?name=${encodeURIComponent(ifName)}`).catch(async (e)=>{ if (o.scheme==='https') return restFetchHttps(o, `/interface/wireguard?name=${encodeURIComponent(ifName)}`); throw e; }) as any;
    let ifId: string | null = null;
    if (Array.isArray(ifaces) && ifaces.length) { ifId = ifaces[0]['.id'] || ifaces[0].id; }
    const ifBody: any = { name: ifName, 'listen-port': String(listenPort), mtu: '1420', comment: 'IzanDesk-WG' };
    if (cfg.privateKey) ifBody['private-key'] = cfg.privateKey;
    if (ifId) await restSend(o, 'PATCH', `/interface/wireguard/${ifId}`, ifBody).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/interface/wireguard/${ifId}`,ifBody); throw e; });
    else { const created: any = await restSend(o, 'PUT', `/interface/wireguard`, ifBody).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/interface/wireguard`,ifBody); throw e; }); ifId = created?.['.id'] || created?.ret || null; }

    // address
    const addrs: any[] = await restFetch(o, `/ip/address?interface=${encodeURIComponent(ifName)}`).catch(async (e)=>{ if (o.scheme==='https') return restFetchHttps(o, `/ip/address?interface=${encodeURIComponent(ifName)}`); throw e; }) as any;
    if (Array.isArray(addrs) && addrs.length) {
      const a = addrs.find((x:any)=>String(x.address).startsWith(address.split('/')[0])) || addrs[0];
      await restSend(o,'PATCH',`/ip/address/${a['.id']||a.id}`,{ address, interface: ifName, comment: 'IzanDesk-WG' }).catch(()=>{});
    } else {
      await restSend(o,'PUT',`/ip/address`,{ address, interface: ifName, comment: 'IzanDesk-WG' }).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/ip/address`,{ address, interface: ifName, comment: 'IzanDesk-WG' }); throw e; });
    }

    // peer
    const peers: any[] = await restFetch(o, `/interface/wireguard/peers?interface=${encodeURIComponent(ifName)}`).catch(async (e)=>{ if (o.scheme==='https') return restFetchHttps(o, `/interface/wireguard/peers?interface=${encodeURIComponent(ifName)}`); throw e; }) as any;
    const peerBody: any = { interface: ifName, 'public-key': cfg.hubPublicKey, 'endpoint-address': cfg.endpointHost, 'endpoint-port': String(cfg.endpointPort), 'allowed-address': cfg.allowedAddress, 'persistent-keepalive': `${keepalive}s`, comment: 'IzanDesk-Hub' };
    if (cfg.presharedKey) peerBody['preshared-key'] = cfg.presharedKey;
    const existingPeer = Array.isArray(peers) ? (peers.find((p:any)=>String(p['public-key']||p.public_key)===String(cfg.hubPublicKey)) || peers[0]) : null;
    if (existingPeer) await restSend(o,'PATCH',`/interface/wireguard/peers/${existingPeer['.id']||existingPeer.id}`, peerBody).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PATCH',`/interface/wireguard/peers/${existingPeer['.id']||existingPeer.id}`, peerBody); throw e; });
    else await restSend(o,'PUT',`/interface/wireguard/peers`, peerBody).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'PUT',`/interface/wireguard/peers`, peerBody); throw e; });

    // get router public key for hub
    const ifaces2: any[] = await restFetch(o, `/interface/wireguard?name=${encodeURIComponent(ifName)}`) as any;
    const pub = Array.isArray(ifaces2) && ifaces2[0] ? (ifaces2[0]['public-key'] || ifaces2[0].public_key || null) : null;
    return { ok: true, mode: 'REST', interface: ifName, router_public_key: pub };
  }

  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const safe = async (cmd: string, params: string[] = []) => { try { return await api.write(cmd, params); } catch (e:any) { if (String(e?.message||'').includes('!empty') || e?.errno==='UNKNOWNREPLY') return []; throw e; } };
    const ifaces: any[] = await safe('/interface/wireguard/print') as any;
    let iface = (ifaces||[]).find((x:any)=>String(x.name)===ifName);
    if (iface) {
      const set = [`=.id=${iface['.id']}`, `=listen-port=${listenPort}`, '=mtu=1420', '=comment=IzanDesk-WG'];
      if (cfg.privateKey) set.push(`=private-key=${cfg.privateKey}`);
      await api.write('/interface/wireguard/set', set);
    } else {
      const add = [`=name=${ifName}`, `=listen-port=${listenPort}`, '=mtu=1420', '=comment=IzanDesk-WG'];
      if (cfg.privateKey) add.push(`=private-key=${cfg.privateKey}`);
      await api.write('/interface/wireguard/add', add);
      const ifaces2: any[] = await safe('/interface/wireguard/print') as any;
      iface = (ifaces2||[]).find((x:any)=>String(x.name)===ifName);
    }
    // address
    const addrs: any[] = await safe('/ip/address/print') as any;
    const addr = (addrs||[]).find((x:any)=>String(x.interface)===ifName);
    if (addr) await api.write('/ip/address/set', [`=.id=${addr['.id']}`, `=address=${address}`, `=interface=${ifName}`, '=comment=IzanDesk-WG']);
    else await api.write('/ip/address/add', [`=address=${address}`, `=interface=${ifName}`, '=comment=IzanDesk-WG']);
    // peer
    const peers: any[] = await safe('/interface/wireguard/peers/print') as any;
    const peer = (peers||[]).find((x:any)=>String(x.interface)===ifName && String(x['public-key'])===String(cfg.hubPublicKey)) || (peers||[]).find((x:any)=>String(x.interface)===ifName);
    const pset = [`=interface=${ifName}`, `=public-key=${cfg.hubPublicKey}`, `=endpoint-address=${cfg.endpointHost}`, `=endpoint-port=${cfg.endpointPort}`, `=allowed-address=${cfg.allowedAddress}`, `=persistent-keepalive=${keepalive}s`, '=comment=IzanDesk-Hub'];
    if (cfg.presharedKey) pset.push(`=preshared-key=${cfg.presharedKey}`);
    if (peer) await api.write('/interface/wireguard/peers/set', [`=.id=${peer['.id']}`, ...pset.slice(1)]);
    else await api.write('/interface/wireguard/peers/add', pset);
    const ifaces3: any[] = await safe('/interface/wireguard/print') as any;
    const iface3 = (ifaces3||[]).find((x:any)=>String(x.name)===ifName);
    return { ok: true, mode: 'API', interface: ifName, router_public_key: iface3 ? (iface3['public-key'] || null) : null };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

function parseUptime(s: string): number {
  let sec = 0;
  const re = /(\d+)(w|d|h|m|s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const v = Number(m[1]);
    if (m[2] === 'w') sec += v * 604800;
    else if (m[2] === 'd') sec += v * 86400;
    else if (m[2] === 'h') sec += v * 3600;
    else if (m[2] === 'm') sec += v * 60;
    else if (m[2] === 's') sec += v;
  }
  return sec || 0;
}



export async function mikrotikEnsureFupProfile(r: RouterRow, opts: { speedMbps: number; profileName?: string }) {
  const speed = Math.max(1, Math.round(Number(opts.speedMbps) || 1));
  const profileName = String(opts.profileName || `izn-fup-${speed}m`).trim() || `izn-fup-${speed}m`;
  return mikrotikEnsureWalledGarden(r, { profileName, rateLimit: `${speed}M/${speed}M` });
}



export async function mikrotikDisconnectPppUser(r: RouterRow, username: string) {
  const mode = String(r.integration_mode || 'API').toUpperCase();
  const uname = String(username || '').trim();
  if (!uname) return { ok: false, skipped: true, reason: 'no username' };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const actives: any[] = await restFetch(o, `/ppp/active?name=${encodeURIComponent(uname)}`).catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, `/ppp/active?name=${encodeURIComponent(uname)}`); throw e; }) as any;
    let removed = 0;
    for (const a of (Array.isArray(actives) ? actives : [])) {
      const id = a?.['.id'] || a?.id;
      if (!id) continue;
      try { await restSend(o, 'DELETE', `/ppp/active/${id}`).catch(async (e)=>{ if (o.scheme==='https') return restSendHttps(o,'DELETE',`/ppp/active/${id}`); throw e; }); removed++; } catch {}
    }
    return { ok: true, mode: 'REST', removed };
  }
  const api = await acquireMikrotikApi(r, 'API');
  let __ok = true;
  try {
    const all: any[] = await rosPrint(api, '/ppp/active/print');
    const matches = (all || []).filter((x:any)=>String(x.name)===uname);
    let removed = 0;
    for (const m of matches) {
      try { await api.write('/ppp/active/remove', [`=.id=${m['.id']}`]); removed++; } catch {}
    }
    return { ok: true, mode: 'API', removed };
  } catch (__e: any) { __ok = false; throw __e; } finally { await releaseMikrotikApi(r, api, __ok, 'API'); }
}

/** Read the effective PPP profile/secret rate-limit for one subscriber.
 *  RouterOS stores it as rx/tx (upload/download) in Mbps. */
export async function mikrotikPppUserState(r: RouterRow, username: string): Promise<any> {
  const mode = String(r?.integration_mode || 'API').toUpperCase();
  const out: any = { ok: true, mode, username, secret: null, active: null, profile: null, queue: null, address_lists: [] };
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const [secrets, active, queues, lists] = await Promise.all([
      restFetch(o, '/ppp/secret').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/secret'); throw e; }),
      restFetch(o, '/ppp/active').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/active'); throw e; }),
      restFetch(o, '/queue/simple').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/queue/simple'); throw e; }).catch(() => []),
      restFetch(o, '/ip/firewall/address-list').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ip/firewall/address-list'); throw e; }).catch(() => []),
    ]);
    out.secret = (Array.isArray(secrets) ? secrets : []).find((x: any) => String(x.name) === username) || null;
    out.active = (Array.isArray(active) ? active : []).find((x: any) => String(x.name) === username) || null;
    out.queue = (Array.isArray(queues) ? queues : []).find((x: any) => String(x.name || '').includes(`<pppoe-${username}>`) || String(x.name || '') === `<pppoe-${username}>`) || null;
    const ip = String(out.active?.address || '');
    out.address_lists = (Array.isArray(lists) ? lists : []).filter((x: any) => ip && String(x.address || '') === ip).map((x: any) => ({ list: x.list, address: x.address, comment: x.comment, dynamic: x.dynamic, disabled: x.disabled }));
    const profName = String(out.secret?.profile || out.active?.profile || '');
    if (profName) {
      const profiles: any = await restFetch(o, '/ppp/profile').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/profile'); throw e; }).catch(() => []);
      out.profile = (Array.isArray(profiles) ? profiles : []).find((x: any) => String(x.name) === profName) || null;
    }
    return out;
  }
  const api = await acquireMikrotikApi(r, 'API');
  let ok = true;
  try {
    const [secrets, active, queues, lists] = await Promise.all([
      rosPrint(api, '/ppp/secret/print'),
      rosPrint(api, '/ppp/active/print'),
      rosPrint(api, '/queue/simple/print').catch(() => []),
      rosPrint(api, '/ip/firewall/address-list/print').catch(() => []),
    ]);
    out.secret = (Array.isArray(secrets) ? secrets : []).find((x: any) => String(x.name) === username) || null;
    out.active = (Array.isArray(active) ? active : []).find((x: any) => String(x.name) === username) || null;
    out.queue = (Array.isArray(queues) ? queues : []).find((x: any) => String(x.name || '').includes(`<pppoe-${username}>`)) || null;
    const ip = String(out.active?.address || '');
    out.address_lists = (Array.isArray(lists) ? lists : []).filter((x: any) => ip && String(x.address || '') === ip).map((x: any) => ({ list: x.list, address: x.address, comment: x.comment, dynamic: x.dynamic, disabled: x.disabled }));
    const profName = String(out.secret?.profile || '');
    if (profName) {
      const profiles = await rosPrint(api, '/ppp/profile/print').catch(() => []);
      out.profile = (Array.isArray(profiles) ? profiles : []).find((x: any) => String(x.name) === profName) || null;
    }
  } catch (e: any) { ok = false; out.ok = false; out.error = String(e?.message || e); }
  finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  return out;
}

export async function mikrotikPppPlan(r: RouterRow, username: string): Promise<{ down: number | null; up: number | null }> {
  const mode = String(r?.integration_mode || 'API').toUpperCase();
  let secret: any = null;
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any[] = await restFetch(o, '/ppp/secret').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/secret'); throw e; }) as any;
    secret = (Array.isArray(arr) ? arr : []).find((x: any) => String(x.name) === username);
  } else {
    const api = await acquireMikrotikApi(r, 'API');
    let ok = true;
    try {
      const arr: any[] = await rosPrint(api, '/ppp/secret/print');
      ok = true;
      secret = (arr || []).find((x: any) => String(x.name) === username);
    } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  }
  const limit = String(secret?.['rate-limit'] || secret?.rate_limit || '').trim();
  if (!limit) return { down: null, up: null };
  const parts = limit.split(/\s+/)[0].split('/');
  const up = parseRateLimitMbps(parts[0] || '');
  const down = parseRateLimitMbps(parts[1] || parts[0] || '');
  return { down: down || null, up: up || null };
}

/** Read PPP profile rate-limits so IzanDesk packages can be synced with the
 *  speeds actually enforced on the NAS. RouterOS format is rx/tx (up/down). */
export async function mikrotikProfileSpeeds(r: RouterRow): Promise<Array<{ name: string; down: number; up: number; rate_limit: string }>> {
  const mode = String(r?.integration_mode || 'API').toUpperCase();
  let rows: any[] = [];
  if (mode === 'REST') {
    const o = rosOpts(r, 'REST') as any;
    const arr: any = await restFetch(o, '/ppp/profile').catch(async (e) => { if (o.scheme === 'https') return restFetchHttps(o, '/ppp/profile'); throw e; });
    rows = Array.isArray(arr) ? arr : [];
  } else {
    const api = await acquireMikrotikApi(r, 'API');
    let ok = true;
    try {
      const arr: any = await rosPrint(api, '/ppp/profile/print');
      ok = true;
      rows = Array.isArray(arr) ? arr : [];
    } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  }
  return rows.map((x: any) => {
    const rate_limit = String(x?.['rate-limit'] || x?.rate_limit || '').trim();
    const parts = rate_limit.split(/\s+/)[0].split('/');
    return {
      name: String(x?.name || ''),
      rate_limit,
      up: parts[0] ? parseRateLimitMbps(parts[0]) : 0,
      down: parts[1] ? parseRateLimitMbps(parts[1]) : (parts[0] ? parseRateLimitMbps(parts[0]) : 0),
    };
  }).filter((x) => x.name && x.down > 0 && x.up > 0);
}

/* ------------------------------------------------------------------ */
/* Active latency / jitter / loss probe (from the NAS toward a target)   */
/* ------------------------------------------------------------------ */

export type PingResult = {
  ok: boolean;
  source: 'mikrotik' | 'icmp';
  target: string;
  packets_sent: number;
  packets_received: number;
  loss_pct: number;
  rtt_min_ms: number | null;
  rtt_avg_ms: number | null;
  rtt_max_ms: number | null;
  jitter_ms: number | null;
  error?: string;
};

function parseRtt(raw: any): number | null {
  const s = String(raw ?? '').trim();
  const m = s.match(/([\d.]+)\s*(ms|s|us|µs)/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2].toLowerCase();
  if (unit === 's') return Math.round(n * 1000 * 100) / 100;
  if (unit === 'us' || unit === 'µs') return Math.round((n / 1000) * 100) / 100;
  return Math.round(n * 100) / 100;
}

function stdDev(values: number[]): number | null {
  if (values.length < 2) return null;
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - avg) ** 2, 0) / values.length;
  return Math.round(Math.sqrt(variance) * 100) / 100;
}

/** Run an on-demand ping from the router (or host fallback) and return loss/RTT. */
export async function mikrotikPing(r: RouterRow, target: string, count = 5): Promise<PingResult> {
  const safeTarget = String(target || '').trim();
  const empty: PingResult = {
    ok: false, source: 'mikrotik', target: safeTarget, packets_sent: count,
    packets_received: 0, loss_pct: 100,
    rtt_min_ms: null, rtt_avg_ms: null, rtt_max_ms: null, jitter_ms: null,
  };
  if (!/^[a-zA-Z0-9.:_-]+$/.test(safeTarget)) return { ...empty, error: 'Invalid target' };

  const mode = String(r?.integration_mode || 'API').toUpperCase();
  try {
    let rows: any[] = [];
    if (mode === 'REST') {
      const o = rosOpts(r, 'REST') as any;
      const res: any = await restSend(o, 'POST', '/tool/ping', { address: safeTarget, count, interval: '100ms' });
      rows = Array.isArray(res) ? res : [res];
    } else {
      const api = await acquireMikrotikApi(r, 'API');
      let ok = true;
      try {
        const res: any = await api.write('/tool/ping', [`=address=${safeTarget}`, `=count=${count}`, '=interval=100ms']);
        ok = true;
        rows = Array.isArray(res) ? res : [];
      } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
    }
    const times = rows.map((x: any) => parseRtt(x?.time ?? x?.rtt ?? x?.['min-rtt'])).filter((v: any): v is number => v != null);
    const summary: any = rows.find((x: any) => x && (x['packet-loss'] !== undefined || x['min-rtt'] !== undefined)) || {};
    const lossRaw = String(summary['packet-loss'] ?? '').replace('%', '');
    const lossPct = lossRaw !== '' && Number.isFinite(Number(lossRaw)) ? Number(lossRaw) : (times.length ? 0 : 100);
    const min = parseRtt(summary['min-rtt']) ?? (times.length ? Math.min(...times) : null);
    const max = parseRtt(summary['max-rtt']) ?? (times.length ? Math.max(...times) : null);
    const avg = parseRtt(summary['avg-rtt']) ?? (times.length ? Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 100) / 100 : null);
    const jitter = parseRtt(summary['std-dev']) ?? stdDev(times);
    const received = times.length || Math.max(0, Math.round(count * (1 - lossPct / 100)));
    return {
      ok: true, source: 'mikrotik', target: safeTarget,
      packets_sent: count, packets_received: received, loss_pct: Math.max(0, Math.min(100, lossPct)),
      rtt_min_ms: min, rtt_avg_ms: avg, rtt_max_ms: max, jitter_ms: jitter,
    };
  } catch (e: any) {
    // RouterOS API not available (e.g. RADIUS-only NAS): fall back to host ICMP.
    return pingFallback(safeTarget, count, e?.message);
  }
}

function pingFallback(target: string, count: number, reason?: string): Promise<PingResult> {
  return new Promise((resolve) => {
    const child = execFile('ping', ['-c', String(Math.min(10, count)), '-W', '1', target], { timeout: Math.max(4000, count * 1200) }, (err, stdout) => {
      const out = String(stdout || '');
      const times = [...out.matchAll(/time[=<]([\d.]+)\s*ms/gi)].map((m) => Number(m[1])).filter(Number.isFinite);
      const lossMatch = out.match(/(\d+(?:\.\d+)?)%\s*packet loss/i);
      const statsMatch = out.match(/=\s*([\d.]+)\/([\d.]+)\/([\d.]+)(?:\/([\d.]+))?\s*ms/);
      const loss = lossMatch ? Number(lossMatch[1]) : (err ? 100 : 0);
      resolve({
        ok: times.length > 0 && !err, source: 'icmp', target,
        packets_sent: count, packets_received: times.length,
        loss_pct: loss,
        rtt_min_ms: statsMatch ? Number(statsMatch[1]) : (times.length ? Math.min(...times) : null),
        rtt_avg_ms: statsMatch ? Number(statsMatch[2]) : (times.length ? Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 100) / 100 : null),
        rtt_max_ms: statsMatch ? Number(statsMatch[3]) : (times.length ? Math.max(...times) : null),
        jitter_ms: statsMatch?.[4] ? Number(statsMatch[4]) : stdDev(times),
        ...(err || !times.length ? { error: reason || String(err?.message || 'ICMP probe unavailable') } : {}),
      });
    });
    child.on('error', () => resolve({
      ok: false, source: 'icmp', target, packets_sent: count, packets_received: 0,
      loss_pct: 100, rtt_min_ms: null, rtt_avg_ms: null, rtt_max_ms: null, jitter_ms: null,
      error: reason || 'ICMP probe unavailable',
    }));
  });
}
