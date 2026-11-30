/**
 * SNMP-based per-subscriber traffic and quality collection for MikroTik routers.
 *
 * Strategy (no login/logout churn):
 *   1. Walk IF-MIB::ifDescr → ifIndex → interface name (cached briefly).
 *      RouterOS names PPPoE interfaces "<pppoe-USERNAME>" in IF-MIB.
 *   2. For each matched PPP interface read HC octets (64-bit preferred),
 *      oper status, discards and error counters.
 *   3. Diff every counter against the previous poll (memory + Redis so an API
 *      restart does not blank the rates) and derive bps / drops / errors.
 *   4. Write rates + snmp_collected_at to subscriber_sessions and interval
 *      deltas to subscriber_session_quality for troubleshooting and alerts.
 *
 * RouterOS IF-MIB direction: ifInOctets = client→router (upload),
 * ifOutOctets = router→client (download). IzanDesk stores subscriber-centric:
 * rx_bytes = download, tx_bytes = upload.
 */

import snmp = require('net-snmp');
import { pool } from '../db';
import { decryptSecretValue } from '../security/secret-store';
import { redisDel, redisGetJson, redisSetJson } from '../infra/redis';
import { emitSubscriberEvent } from './billing';
import { recordSubscriberQualitySamples } from './telemetry-history';

// net-snmp requires OIDs WITHOUT a leading dot; a leading dot makes
// getBulk/subtree fail immediately with "not a valid OID string".
const OID_IF_DESCR         = '1.3.6.1.2.1.2.2.1.2';    // ifDescr
const OID_IF_OPER_STATUS   = '1.3.6.1.2.1.2.2.1.8';    // 1 = up
const OID_IF_IN_OCTETS     = '1.3.6.1.2.1.2.2.1.10';   // 32-bit
const OID_IF_OUT_OCTETS    = '1.3.6.1.2.1.2.2.1.16';   // 32-bit
const OID_IF_HC_IN_OCTETS  = '1.3.6.1.2.1.31.1.1.1.6'; // 64-bit, preferred
const OID_IF_HC_OUT_OCTETS = '1.3.6.1.2.1.31.1.1.1.10';// 64-bit, preferred
const OID_IF_IN_DISCARDS   = '1.3.6.1.2.1.2.2.1.13';   // congestion / buffer drops
const OID_IF_OUT_DISCARDS  = '1.3.6.1.2.1.2.2.1.19';   // queue drops
const OID_IF_IN_ERRORS     = '1.3.6.1.2.1.2.2.1.14';   // physical / CRC errors
const OID_IF_OUT_ERRORS    = '1.3.6.1.2.1.2.2.1.20';

const WRAP32 = 4294967296n;
const WRAP64 = 1n << 64n;
const BASELINE_TTL_SEC = 15 * 60;
const BASELINE_MAX_AGE_MS = 5 * 60 * 1000;
const IF_MAP_TTL_MS = 15 * 1000;

interface CounterBaseline {
  at: number;
  rxBytes: bigint;
  txBytes: bigint;
  inDiscards: bigint;
  outDiscards: bigint;
  inErrors: bigint;
  outErrors: bigint;
}

export interface SnmpTrafficResult {
  username: string;
  rxBytes: bigint;
  txBytes: bigint;
  rxBps: number;
  txBps: number;
  rxDeltaBytes: bigint;
  txDeltaBytes: bigint;
  inDiscards: bigint;   // per-interval delta
  outDiscards: bigint;  // per-interval delta
  inErrors: bigint;     // per-interval delta
  outErrors: bigint;    // per-interval delta
  online: boolean;
}

type RouterDef = { id: string; host: string; snmp_community: string; snmp_port: number };
type PlanDef = { username: string; subscriber_id: string | null; down: number; up: number };

// routerId → username → baseline (in-process; mirrored to Redis)
const baselines = new Map<string, Map<string, CounterBaseline>>();
// routerId → cached SNMP session (no connect/login churn on every poll)
const snmpSessions = new Map<string, { session: any; signature: string }>();
// routerId → briefly cached ifDescr walk
const interfaceMaps = new Map<string, { at: number; map: Map<number, string> }>();
// Alert streak counter: avoid a single bad sample paging NOC.
const alertStreaks = new Map<string, { slow: number; loss: number }>();

function createSnmpSession(host: string, community: string, port: number): any {
  return snmp.createSession(host, community, {
    port, retries: 1, timeout: 4000, version: snmp.Version2c,
  });
}

function snmpSignature(router: RouterDef, community: string): string {
  return [router.host, Number(router.snmp_port || 161), community].join('|');
}

/** Reuse one SNMP session per router; recreate it if credentials/host changed. */
function getSnmpSession(router: RouterDef, communityOverride?: string): any {
  const community = String(communityOverride || '').trim()
    || decryptSecretValue(router.snmp_community)
    || 'public';
  const signature = snmpSignature(router, community);
  const cached = snmpSessions.get(router.id);
  if (cached && cached.signature === signature) return cached.session;
  if (cached) { try { cached.session.close(); } catch { /* ignore */ } }
  const session = createSnmpSession(router.host, community, Number(router.snmp_port || 161));
  snmpSessions.set(router.id, { session, signature });
  return session;
}

function closeSnmpSession(routerId: string): void {
  const cached = snmpSessions.get(routerId);
  if (cached) { try { cached.session.close(); } catch { /* ignore */ } }
  snmpSessions.delete(routerId);
  interfaceMaps.delete(routerId);
}

function snmpGet(session: any, oids: string[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    session.get(oids, (err: any, varbinds: any[]) => err ? reject(err) : resolve(varbinds || []));
  });
}

function snmpWalk(session: any, oid: string): Promise<any[]> {
  return new Promise((resolve) => {
    const result: any[] = [];
    session.subtree(
      oid, 20,
      (vbs: any[]) => { for (const vb of vbs) if (!snmp.isVarbindError(vb)) result.push(vb); },
      () => resolve(result), // resolve even on error; caller decides what to do with an empty walk
    );
  });
}

function vbToBigInt(vb: any): bigint {
  if (!vb || snmp.isVarbindError(vb)) return 0n;
  const v = vb.value;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.max(0, v));
  if (v && typeof v === 'object' && 'high' in v && 'low' in v) {
    return (BigInt(v.high >>> 0) << 32n) | BigInt(v.low >>> 0);
  }
  if (Buffer.isBuffer(v)) {
    let n = 0n;
    for (const byte of v) n = (n << 8n) | BigInt(byte);
    return n;
  }
  return BigInt(Number(v) || 0);
}

function ifIndexFromOid(oid: string): number {
  return Number(String(oid).split('.').pop()) || 0;
}

/** RouterOS ifDescr → possible bare usernames (exact name first). */
function usernameCandidates(ifDescr: string): string[] {
  const raw = String(ifDescr || '').trim();
  const unwrapped = raw.replace(/^<\s*([^>]+?)\s*>$/, '$1').trim();
  const stripped = unwrapped
    .replace(/^pppoe-out\d+\//i, '')
    .replace(/^pppoe-mv\d+-/i, '')
    .replace(/^pppoe-/i, '')
    .trim();
  const candidates = [raw, unwrapped, stripped];
  if (stripped.includes('@')) candidates.push(stripped.replace(/@[^@\s]+$/, '').trim());
  return [...new Set(candidates.filter(Boolean))];
}

function counterDelta(current: bigint, previous: bigint, wrap: bigint): bigint {
  return current >= previous ? current - previous : wrap - previous + current;
}

async function loadBaselines(routerId: string): Promise<Map<string, CounterBaseline>> {
  const existing = baselines.get(routerId);
  if (existing) return existing;
  let restored = new Map<string, CounterBaseline>();
  try {
    const cached = await redisGetJson<any>(`iz:snmp:baselines:${routerId}`);
    if (cached && typeof cached === 'object') {
      const now = Date.now();
      for (const [username, b] of Object.entries<any>(cached)) {
        if (!b || now - Number(b.at) > BASELINE_MAX_AGE_MS) continue;
        restored.set(username, {
          at: Number(b.at),
          rxBytes: BigInt(b.rxBytes || 0), txBytes: BigInt(b.txBytes || 0),
          inDiscards: BigInt(b.inDiscards || 0), outDiscards: BigInt(b.outDiscards || 0),
          inErrors: BigInt(b.inErrors || 0), outErrors: BigInt(b.outErrors || 0),
        });
      }
    }
  } catch { /* Redis optional */ }
  baselines.set(routerId, restored);
  return restored;
}

async function saveBaselines(routerId: string, map: Map<string, CounterBaseline>): Promise<void> {
  const serialized: Record<string, any> = {};
  for (const [username, b] of map) {
    serialized[username] = {
      at: b.at,
      rxBytes: b.rxBytes.toString(), txBytes: b.txBytes.toString(),
      inDiscards: b.inDiscards.toString(), outDiscards: b.outDiscards.toString(),
      inErrors: b.inErrors.toString(), outErrors: b.outErrors.toString(),
    };
  }
  await redisSetJson(`iz:snmp:baselines:${routerId}`, serialized, BASELINE_TTL_SEC).catch(() => false);
  baselines.set(routerId, map);
}

/** ifDescr walk is cached for a few seconds so a focused poll is cheap. */
async function getInterfaceMap(session: any, routerId: string): Promise<Map<number, string>> {
  const cached = interfaceMaps.get(routerId);
  if (cached && Date.now() - cached.at < IF_MAP_TTL_MS && cached.map.size) return cached.map;
  const vbs = await snmpWalk(session, OID_IF_DESCR);
  const map = new Map<number, string>();
  for (const vb of vbs) {
    const name = typeof vb.value === 'string' ? vb.value
      : Buffer.isBuffer(vb.value) ? vb.value.toString('utf8')
      : String(vb.value || '');
    map.set(ifIndexFromOid(String(vb.oid)), name);
  }
  if (map.size) interfaceMaps.set(routerId, { at: Date.now(), map });
  return map;
}

/**
 * Poll one router via SNMP and return per-subscriber counters + quality deltas.
 */
export async function snmpPollRouter(router: RouterDef, activeUsernames: Set<string>): Promise<SnmpTrafficResult[]> {
  const session = getSnmpSession(router);
  try {
    const now = Date.now();
    const interfaces = await getInterfaceMap(session, router.id);
    if (!interfaces.size) return [];

    const ifIndexToUsername = new Map<number, string>();
    for (const [idx, name] of interfaces) {
      const username = usernameCandidates(name).find((u) => activeUsernames.has(u));
      if (username) ifIndexToUsername.set(idx, username);
    }
    if (!ifIndexToUsername.size) return [];

    const indexes = Array.from(ifIndexToUsername.keys());
    const oids: string[] = [];
    for (const idx of indexes) {
      oids.push(
        `${OID_IF_HC_IN_OCTETS}.${idx}`, `${OID_IF_HC_OUT_OCTETS}.${idx}`,
        `${OID_IF_OPER_STATUS}.${idx}`,
        `${OID_IF_IN_OCTETS}.${idx}`, `${OID_IF_OUT_OCTETS}.${idx}`,
        `${OID_IF_IN_DISCARDS}.${idx}`, `${OID_IF_OUT_DISCARDS}.${idx}`,
        `${OID_IF_IN_ERRORS}.${idx}`, `${OID_IF_OUT_ERRORS}.${idx}`,
      );
    }

    const allVbs: any[] = [];
    for (let i = 0; i < oids.length; i += 20) {
      const vbs = await snmpGet(session, oids.slice(i, i + 20)).catch(() => [] as any[]);
      allVbs.push(...vbs);
    }

    const values = new Map<string, Map<number, bigint>>();
    const oper = new Map<number, number>();
    for (const vb of allVbs) {
      if (!vb || snmp.isVarbindError(vb)) continue;
      const oidStr = String(vb.oid);
      const idx = ifIndexFromOid(oidStr);
      if (!idx) continue;
      const prefix = oidStr.slice(0, oidStr.lastIndexOf('.'));
      if (prefix === OID_IF_OPER_STATUS) { oper.set(idx, Number(vb.value)); continue; }
      let bucket = values.get(prefix);
      if (!bucket) { bucket = new Map<number, bigint>(); values.set(prefix, bucket); }
      bucket.set(idx, vbToBigInt(vb));
    }
    const val = (oid: string, idx: number) => values.get(oid)?.get(idx) ?? 0n;

    const routerBaselines = await loadBaselines(router.id);
    const results: SnmpTrafficResult[] = [];

    for (const [idx, username] of ifIndexToUsername) {
      const online = (oper.get(idx) ?? 2) === 1;
      const hcRx = val(OID_IF_HC_OUT_OCTETS, idx);
      const hcTx = val(OID_IF_HC_IN_OCTETS, idx);
      const rxBytes = hcRx > 0n ? hcRx : val(OID_IF_OUT_OCTETS, idx);
      const txBytes = hcTx > 0n ? hcTx : val(OID_IF_IN_OCTETS, idx);
      const rawInDiscards = val(OID_IF_IN_DISCARDS, idx);
      const rawOutDiscards = val(OID_IF_OUT_DISCARDS, idx);
      const rawInErrors = val(OID_IF_IN_ERRORS, idx);
      const rawOutErrors = val(OID_IF_OUT_ERRORS, idx);

      const prev = routerBaselines.get(username);
      routerBaselines.set(username, {
        at: now, rxBytes, txBytes,
        inDiscards: rawInDiscards, outDiscards: rawOutDiscards,
        inErrors: rawInErrors, outErrors: rawOutErrors,
      });

      let rxDeltaBytes = 0n, txDeltaBytes = 0n, inDiscards = 0n, outDiscards = 0n, inErrors = 0n, outErrors = 0n;
      let rxBps = 0, txBps = 0;
      if (prev && online) {
        const elapsedSec = (now - prev.at) / 1000;
        if (elapsedSec > 0) {
          rxDeltaBytes = counterDelta(rxBytes, prev.rxBytes, hcRx > 0n ? WRAP64 : WRAP32);
          txDeltaBytes = counterDelta(txBytes, prev.txBytes, hcTx > 0n ? WRAP64 : WRAP32);
          inDiscards = counterDelta(rawInDiscards, prev.inDiscards, WRAP32);
          outDiscards = counterDelta(rawOutDiscards, prev.outDiscards, WRAP32);
          inErrors = counterDelta(rawInErrors, prev.inErrors, WRAP32);
          outErrors = counterDelta(rawOutErrors, prev.outErrors, WRAP32);
          rxBps = Math.round((Number(rxDeltaBytes) * 8) / elapsedSec);
          txBps = Math.round((Number(txDeltaBytes) * 8) / elapsedSec);
        }
      }

      results.push({
        username, rxBytes, txBytes, rxBps, txBps, rxDeltaBytes, txDeltaBytes,
        inDiscards, outDiscards, inErrors, outErrors, online,
      });
    }
    await saveBaselines(router.id, routerBaselines);
    return results;
  } catch (e: any) {
    // A dead/cached socket must not keep failing every poll.
    closeSnmpSession(router.id);
    throw e;
  }
}

/** Plan speeds and subscriber ids for the usernames we just measured. */
async function planMap(usernames: string[]): Promise<Map<string, PlanDef>> {
  const map = new Map<string, PlanDef>();
  if (!usernames.length) return map;
  try {
    const r = await pool.query(
      `SELECT s.username, s.id::text AS subscriber_id,
              COALESCE(bp.download_mbps, s.bandwidth_mbps, 0)::numeric AS down,
              COALESCE(bp.upload_mbps, s.bandwidth_mbps, 0)::numeric AS up
       FROM subscribers s LEFT JOIN bandwidth_packages bp ON bp.name = s.package_name
       WHERE s.username = ANY($1::text[])`, [usernames],
    );
    for (const row of r.rows) map.set(String(row.username), {
      username: String(row.username), subscriber_id: row.subscriber_id || null,
      down: Number(row.down || 0), up: Number(row.up || 0),
    });
  } catch { /* plan speed is advisory */ }
  return map;
}

/** Persist rates, quality deltas and (when warranted) NOC alerts. */
async function persistSnmpResults(
  results: SnmpTrafficResult[],
  plans: Map<string, PlanDef>,
  routerId?: string | null,
): Promise<void> {
  const now = new Date();
  const quality: any[] = [];
  for (const r of results) {
    if (!r.online) continue; // session collector owns ONLINE/OFFLINE state
    const plan = plans.get(r.username);
    await pool.query(
      `UPDATE subscriber_sessions
       SET rx_bytes = GREATEST(rx_bytes, $1), tx_bytes = GREATEST(tx_bytes, $2),
           rx_bps = $3, tx_bps = $4, snmp_collected_at = $5, updated_at = now()
       WHERE username = $6`,
      [r.rxBytes, r.txBytes, r.rxBps, r.txBps, now, r.username],
    ).catch(() => {/* row may not exist yet; session poller will create it */});
    quality.push({
      subscriber_id: plan?.subscriber_id || null,
      router_id: routerId || null,
      username: r.username,
      rx_bps: r.rxBps, tx_bps: r.txBps,
      rx_delta_bytes: r.rxDeltaBytes, tx_delta_bytes: r.txDeltaBytes,
      in_discards: r.inDiscards, out_discards: r.outDiscards,
      in_errors: r.inErrors, out_errors: r.outErrors,
      plan_down_mbps: plan?.down || null, plan_up_mbps: plan?.up || null,
      source: 'snmp',
    });
    await evaluateQuality(r, plan);
  }
  await recordSubscriberQualitySamples(quality);
}

/** Two consecutive bad samples are required before an alert is raised. */
async function evaluateQuality(r: SnmpTrafficResult, plan: PlanDef | undefined): Promise<void> {
  if (!plan?.subscriber_id) return;
  const nearLimit = (plan.down > 0 && r.rxBps >= plan.down * 1_000_000 * 0.9)
    || (plan.up > 0 && r.txBps >= plan.up * 1_000_000 * 0.9);
  const drops = Number(r.inDiscards + r.outDiscards);
  const errors = Number(r.inErrors + r.outErrors);
  const streak = alertStreaks.get(r.username) || { slow: 0, loss: 0 };
  streak.slow = nearLimit && drops > 0 ? streak.slow + 1 : 0;
  streak.loss = errors > 0 && !nearLimit ? streak.loss + 1 : 0;
  alertStreaks.set(r.username, streak);
  const details = {
    reason: nearLimit ? 'throughput near plan limit with interface drops' : 'interface errors',
    username: r.username,
    rx_bps: r.rxBps, tx_bps: r.txBps,
    plan_down_mbps: plan.down, plan_up_mbps: plan.up,
    discards: drops, errors,
  };
  if (streak.slow === 2) await emitSubscriberEvent('SUBSCRIBER_SLOW', plan.subscriber_id, details);
  if (streak.loss === 2) await emitSubscriberEvent('SUBSCRIBER_PACKET_LOSS', plan.subscriber_id, details);
}

/**
 * Poll all SNMP-enabled routers. Called from the session collector after the
 * API/RADIUS session writes so measured rates are not overwritten.
 */
export async function runSnmpTrafficCollection(
  routers: Array<RouterDef & { snmp_enabled: boolean }>,
  activeUsernames: Set<string>,
): Promise<Map<string, SnmpTrafficResult>> {
  const collected = new Map<string, SnmpTrafficResult>();
  for (const rt of routers) {
    if (!rt.snmp_enabled) continue;
    try {
      const results = await snmpPollRouter(rt, activeUsernames);
      await persistSnmpResults(results, await planMap(results.map((r) => r.username)), rt.id);
      const routerBaselines = baselines.get(rt.id);
      if (routerBaselines) {
        const stillActive = new Set(results.map((r) => r.username));
        for (const username of routerBaselines.keys()) {
          if (!stillActive.has(username)) routerBaselines.delete(username);
        }
        await saveBaselines(rt.id, routerBaselines);
      }
      for (const r of results) collected.set(r.username, r);
    } catch (e: any) {
      console.warn(`[SNMP] router ${rt.id} (${rt.host}) poll failed: ${e.message}`);
    }
  }
  return collected;
}

/**
 * On-demand focused poll of ONE subscriber (staff diagnostics panel). Uses the
 * same cached session/baselines as the collector, so a 2s refresh computes a
 * real delta instead of stealing the collector's interval.
 */
export async function snmpPollSubscriber(subscriberId: string): Promise<SnmpTrafficResult | null> {
  const sub = (await pool.query('SELECT id, username, router_id FROM subscribers WHERE id=$1', [subscriberId])).rows[0];
  if (!sub?.username) return null;
  const sess = (await pool.query(
    'SELECT router_id FROM subscriber_sessions WHERE subscriber_id=$1 OR username=$2 ORDER BY updated_at DESC LIMIT 1',
    [subscriberId, sub.username],
  )).rows[0];
  const routerId = sess?.router_id || sub.router_id;
  if (!routerId) return null;
  const rt = (await pool.query(
    'SELECT id, host, snmp_enabled, snmp_community, snmp_port FROM network_routers WHERE id=$1', [routerId],
  )).rows[0];
  if (!rt?.snmp_enabled) return null;
  const results = await snmpPollRouter(rt, new Set([String(sub.username)]));
  const result = results.find((x) => x.username === sub.username) || null;
  if (result) await persistSnmpResults([result], await planMap([result.username]), String(rt.id));
  return result;
}

/** SNMP v2c reachability check for the router "Test SNMP" button. */
export async function snmpProbeRouter(
  router: { host: string; snmp_community: string; snmp_port: number },
  activeUsernames: Set<string>,
  communityOverride?: string,
): Promise<{ ok: boolean; interfaces: number; matched: number; sample: string[]; error?: string }> {
  const community = String(communityOverride || '').trim()
    || decryptSecretValue(router.snmp_community) || 'public';
  const session = createSnmpSession(router.host, community, Number(router.snmp_port || 161));
  try {
    const vbs = await snmpWalk(session, OID_IF_DESCR);
    if (!vbs.length) return { ok: false, interfaces: 0, matched: 0, sample: [], error: 'No SNMP response from device (check community, port and firewall)' };
    const names: string[] = [];
    let matched = 0;
    for (const vb of vbs) {
      const name = typeof vb.value === 'string' ? vb.value
        : Buffer.isBuffer(vb.value) ? vb.value.toString('utf8')
        : String(vb.value || '');
      names.push(name);
      if (usernameCandidates(name).some((u) => activeUsernames.has(u))) matched += 1;
    }
    return { ok: true, interfaces: names.length, matched, sample: names.slice(0, 12) };
  } catch (e: any) {
    return { ok: false, interfaces: 0, matched: 0, sample: [], error: String(e?.message || e || 'SNMP probe failed') };
  } finally {
    try { session.close(); } catch { /* ignore */ }
  }
}

/** Clear baselines and close the cached socket when a router is disabled/deleted. */
export function clearSnmpBaselines(routerId: string): void {
  baselines.delete(routerId);
  closeSnmpSession(routerId);
  void redisDel(`iz:snmp:baselines:${routerId}`);
}
