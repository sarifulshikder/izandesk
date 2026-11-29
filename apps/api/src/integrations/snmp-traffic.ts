/**
 * SNMP-based per-subscriber traffic collection for MikroTik routers.
 *
 * Strategy (no login/logout churn):
 *   1. Walk IF-MIB::ifDescr  (.1.3.6.1.2.1.2.2.1.2) → map ifIndex → interface name.
 *      PPPoE interfaces on RouterOS are named "<ppp-username>" or "pppoe-out<n>/<username>".
 *   2. For each matched PPP interface: read ifInOctets / ifOutOctets / ifHCInOctets /
 *      ifHCOutOctets (64-bit counters preferred) and ifOperStatus.
 *   3. Diff counters against the previous poll (stored in-process) and divide by elapsed
 *      seconds to compute bps.  Counter wraps are handled by assuming a wrap at 2^32 (32-bit)
 *      or 2^64 (HC counters).
 *   4. Write rx_bytes, tx_bytes, rx_bps, tx_bps back to subscriber_sessions.
 *
 * RouterOS PPPoE interface naming conventions supported:
 *   • "<username>"                 (direct, most common)
 *   • "pppoe-out<n>/<username>"    (some profiles)
 *   • "<username>@domain"          (with realm suffix)
 */

import snmp = require('net-snmp');
import { pool } from '../db';
import { decryptSecretValue } from '../security/secret-store';

// IF-MIB OIDs
// net-snmp requires OIDs WITHOUT a leading dot; a leading dot makes
// getBulk/subtree fail immediately with "not a valid OID string".
const OID_IF_DESCR            = '1.3.6.1.2.1.2.2.1.2';    // ifDescr (string)
const OID_IF_OPER_STATUS       = '1.3.6.1.2.1.2.2.1.8';    // ifOperStatus (1=up, 2=down)
const OID_IF_IN_OCTETS         = '1.3.6.1.2.1.2.2.1.10';   // ifInOctets  (32-bit)
const OID_IF_OUT_OCTETS        = '1.3.6.1.2.1.2.2.1.16';   // ifOutOctets (32-bit)
const OID_IF_HC_IN_OCTETS      = '1.3.6.1.2.1.31.1.1.1.6'; // ifHCInOctets  (64-bit, prefer)
const OID_IF_HC_OUT_OCTETS     = '1.3.6.1.2.1.31.1.1.1.10';// ifHCOutOctets (64-bit, prefer)

/** Per-username baseline for counter-diff bps calculation. */
interface CounterBaseline {
  at: number;        // Date.now() ms
  rxBytes: bigint;   // cumulative in-octets (download on RouterOS: ifIn = from client = upload; see note)
  txBytes: bigint;   // cumulative out-octets
}

/**
 * NOTE on RouterOS PPPoE direction convention:
 *   RouterOS names bytes FROM the client as "rx" and TO the client as "tx".
 *   SNMP IF-MIB uses the NAS interface perspective:
 *     ifInOctets  = bytes received BY the router interface = bytes sent BY the client = upload
 *     ifOutOctets = bytes sent BY the router interface = bytes received BY the client = download
 *
 *   IzanDesk uses ISP/subscriber-centric naming:
 *     rx_bytes = download (bytes from internet TO subscriber)
 *     tx_bytes = upload   (bytes from subscriber TO internet)
 *
 *   Therefore:
 *     rx_bytes (download) ← ifOutOctets (HC preferred)
 *     tx_bytes (upload)   ← ifInOctets  (HC preferred)
 */

// In-process counter baselines: routerId → username → baseline
const baselines = new Map<string, Map<string, CounterBaseline>>();

/** SNMP session factory (SNMPv2c). */
function createSnmpSession(host: string, community: string, port: number): any {
  return snmp.createSession(host, community, {
    port,
    retries: 1,
    timeout: 4000,
    version: snmp.Version2c,
  });
}

/** Promise-wrapper for session.get(oids). */
function snmpGet(session: any, oids: string[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    session.get(oids, (err: any, varbinds: any[]) => {
      if (err) return reject(err);
      resolve(varbinds || []);
    });
  });
}

/** Promise-wrapper for session.subtree(oid). Returns array of varbinds. */
function snmpWalk(session: any, oid: string): Promise<any[]> {
  return new Promise((resolve) => {
    const result: any[] = [];
    session.subtree(
      oid,
      20, // maxRepetitions
      (vbs: any[]) => { for (const vb of vbs) if (!snmp.isVarbindError(vb)) result.push(vb); },
      (err: any) => resolve(result), // always resolve; caller decides what to do with empty
    );
  });
}

/** Convert a varbind value to BigInt safely (handles Counter32, Counter64, Integer, Gauge32). */
function vbToBigInt(vb: any): bigint {
  if (!vb || snmp.isVarbindError(vb)) return 0n;
  const v = vb.value;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.max(0, v));
  if (v && typeof v === 'object' && 'high' in v && 'low' in v) {
    // Counter64 as {high, low} from net-snmp
    return (BigInt(v.high >>> 0) << 32n) | BigInt(v.low >>> 0);
  }
  if (Buffer.isBuffer(v)) {
    let n = 0n;
    for (const byte of v) n = (n << 8n) | BigInt(byte);
    return n;
  }
  return BigInt(Number(v) || 0);
}

/** Extract ifIndex from a full OID string (last segment). */
function ifIndexFromOid(oid: string): number {
  const parts = oid.split('.');
  return Number(parts[parts.length - 1]) || 0;
}

/** Normalise PPPoE interface name → possible bare usernames.
 *  RouterOS shows the subscriber username directly as the ifDescr for PPPoE interfaces.
 *  We keep the original name as first candidate so usernames containing '@' or '/'
 *  are never mangled when the exact name is already active. */
function usernameCandidates(ifDescr: string): string[] {
  const raw = String(ifDescr || '').trim();
  // RouterOS dynamic PPPoE interfaces are named "<pppoe-USERNAME>" in IF-MIB
  // (angle brackets included), or "pppoe-out<n>/<username>" on some profiles.
  const unwrapped = raw.replace(/^<\s*([^>]+?)\s*>$/, '$1').trim();
  const stripped = unwrapped
    .replace(/^pppoe-out\d+\//i, '')
    .replace(/^pppoe-mv\d+-/i, '')
    .replace(/^pppoe-/i, '')
    .trim();
  const candidates = [raw, unwrapped, stripped];
  // Some usernames carry a realm suffix; keep the full name as a candidate too
  // because IzanDesk itself stores usernames like "Ac010@Alomgir".
  if (stripped.includes('@')) candidates.push(stripped.replace(/@[^@\s]+$/, '').trim());
  return [...new Set(candidates.filter(Boolean))];
}

export interface SnmpTrafficResult {
  username: string;
  rxBytes: bigint;   // cumulative download (ifOutOctets)
  txBytes: bigint;   // cumulative upload   (ifInOctets)
  rxBps: number;     // bits/sec download
  txBps: number;     // bits/sec upload
  rxDeltaBytes: bigint; // bytes since previous poll (history buckets)
  txDeltaBytes: bigint; // bytes since previous poll (history buckets)
  online: boolean;   // ifOperStatus == 1 (up)
}

/**
 * Poll one router via SNMP and return per-subscriber traffic counters.
 * Returns empty array if SNMP is unreachable or disabled.
 */
export async function snmpPollRouter(router: {
  id: string;
  host: string;
  snmp_community: string;
  snmp_port: number;
}, activeUsernames: Set<string>): Promise<SnmpTrafficResult[]> {
  const community = decryptSecretValue(router.snmp_community) || 'public';
  const port = Number(router.snmp_port || 161);
  const session = createSnmpSession(router.host, community, port);

  try {
    const now = Date.now();

    // 1. Walk ifDescr to find PPPoE interfaces for our active subscribers
    const descrVbs = await snmpWalk(session, OID_IF_DESCR);
    if (!descrVbs.length) return [];

    // Build ifIndex → username for only the subscribers we care about
    const ifIndexToUsername = new Map<number, string>();
    for (const vb of descrVbs) {
      const name = typeof vb.value === 'string' ? vb.value
        : Buffer.isBuffer(vb.value) ? vb.value.toString('utf8')
        : String(vb.value || '');
      const username = usernameCandidates(name).find((u) => activeUsernames.has(u));
      if (username) {
        ifIndexToUsername.set(ifIndexFromOid(String(vb.oid)), username);
      }
    }

    if (!ifIndexToUsername.size) return [];

    const indexes = Array.from(ifIndexToUsername.keys());

    // 2. Batch-get HC counters + oper-status for matched interfaces
    const oids: string[] = [];
    for (const idx of indexes) {
      oids.push(
        `${OID_IF_HC_IN_OCTETS}.${idx}`,
        `${OID_IF_HC_OUT_OCTETS}.${idx}`,
        `${OID_IF_OPER_STATUS}.${idx}`,
        // Fallback 32-bit counters (also fetched; used only if HC returns 0)
        `${OID_IF_IN_OCTETS}.${idx}`,
        `${OID_IF_OUT_OCTETS}.${idx}`,
      );
    }

    // net-snmp get() has a practical limit of ~20-25 OIDs. Batch in chunks.
    const CHUNK = 20;
    const allVbs: any[] = [];
    for (let i = 0; i < oids.length; i += CHUNK) {
      const chunk = oids.slice(i, i + CHUNK);
      const vbs = await snmpGet(session, chunk).catch(() => [] as any[]);
      allVbs.push(...vbs);
    }

    // Index results by OID suffix (ifIndex)
    const hcIn  = new Map<number, bigint>();
    const hcOut = new Map<number, bigint>();
    const in32  = new Map<number, bigint>();
    const out32 = new Map<number, bigint>();
    const oper  = new Map<number, number>();

    for (const vb of allVbs) {
      if (!vb || snmp.isVarbindError(vb)) continue;
      const oidStr = String(vb.oid);
      const idx = ifIndexFromOid(oidStr);
      if (!idx) continue;
      if (oidStr.startsWith(OID_IF_HC_IN_OCTETS + '.'))  hcIn.set(idx, vbToBigInt(vb));
      else if (oidStr.startsWith(OID_IF_HC_OUT_OCTETS + '.')) hcOut.set(idx, vbToBigInt(vb));
      else if (oidStr.startsWith(OID_IF_OPER_STATUS + '.'))   oper.set(idx, Number(vb.value));
      else if (oidStr.startsWith(OID_IF_IN_OCTETS + '.'))     in32.set(idx, vbToBigInt(vb));
      else if (oidStr.startsWith(OID_IF_OUT_OCTETS + '.'))    out32.set(idx, vbToBigInt(vb));
    }

    // 3. Compute per-subscriber results
    const routerBaselines = baselines.get(router.id) ?? new Map<string, CounterBaseline>();
    baselines.set(router.id, routerBaselines);

    const results: SnmpTrafficResult[] = [];

    for (const [idx, username] of ifIndexToUsername) {
      const online = (oper.get(idx) ?? 2) === 1;

      // Prefer HC (64-bit) counters; fall back to 32-bit
      const rawRxBytes = (hcOut.get(idx) ?? 0n) > 0n ? (hcOut.get(idx)!) : (out32.get(idx) ?? 0n);
      const rawTxBytes = (hcIn.get(idx)  ?? 0n) > 0n ? (hcIn.get(idx)!)  : (in32.get(idx)  ?? 0n);

      const prev = routerBaselines.get(username);
      routerBaselines.set(username, { at: now, rxBytes: rawRxBytes, txBytes: rawTxBytes });

      let rxBps = 0;
      let txBps = 0;
      let rxDeltaBytes = 0n;
      let txDeltaBytes = 0n;

      if (prev && online) {
        const elapsedSec = (now - prev.at) / 1000;
        if (elapsedSec > 0) {
          const WRAP32 = 4294967296n;
          const WRAP64 = 1n << 64n;
          const wrapRx = (hcOut.get(idx) ?? 0n) > 0n ? WRAP64 : WRAP32;
          const wrapTx = (hcIn.get(idx) ?? 0n) > 0n ? WRAP64 : WRAP32;
          rxDeltaBytes = rawRxBytes >= prev.rxBytes
            ? rawRxBytes - prev.rxBytes
            : wrapRx - prev.rxBytes + rawRxBytes;
          txDeltaBytes = rawTxBytes >= prev.txBytes
            ? rawTxBytes - prev.txBytes
            : wrapTx - prev.txBytes + rawTxBytes;

          rxBps = Math.round((Number(rxDeltaBytes) * 8) / elapsedSec);
          txBps = Math.round((Number(txDeltaBytes) * 8) / elapsedSec);
        }
      }

      results.push({ username, rxBytes: rawRxBytes, txBytes: rawTxBytes, rxBps, txBps, rxDeltaBytes, txDeltaBytes, online });
    }

    return results;
  } finally {
    try { session.close(); } catch { /* ignore */ }
  }
}

/**
 * Run SNMP traffic poll for all SNMP-enabled routers and write results into
 * subscriber_sessions.  Called from the network-collector session loop.
 *
 * @param activeUsernames  Set of usernames that the RouterOS API already found ONLINE
 *                         (we only poll SNMP for currently-active PPP sessions to keep
 *                         the ifDescr walk fast on large routers).
 */
export async function runSnmpTrafficCollection(
  routers: Array<{ id: string; host: string; snmp_enabled: boolean; snmp_community: string; snmp_port: number }>,
  activeUsernames: Set<string>,
): Promise<Map<string, SnmpTrafficResult>> {
  /** username → result (last-write-wins across routers) */
  const collected = new Map<string, SnmpTrafficResult>();

  for (const rt of routers) {
    if (!rt.snmp_enabled) continue;
    try {
      const results = await snmpPollRouter(rt, activeUsernames);
      // Drop baselines for sessions that went away, otherwise a subscriber
      // reconnecting minutes later would be charged the whole idle gap as rate.
      const routerBaselines = baselines.get(rt.id);
      if (routerBaselines) {
        const stillActive = new Set(results.map((r) => r.username));
        for (const username of routerBaselines.keys()) {
          if (!stillActive.has(username)) routerBaselines.delete(username);
        }
      }
      for (const r of results) collected.set(r.username, r);
    } catch (e: any) {
      console.warn(`[SNMP] router ${rt.id} (${rt.host}) poll failed: ${e.message}`);
    }
  }

  // Write results into subscriber_sessions
  if (collected.size) {
    const now = new Date();
    for (const [username, r] of collected) {
      // A down PPP interface is not a usable live rate. The session collector
      // remains authoritative for ONLINE/OFFLINE state.
      if (!r.online) continue;
      await pool.query(
        `UPDATE subscriber_sessions
         SET rx_bytes = GREATEST(rx_bytes, $1),
             tx_bytes = GREATEST(tx_bytes, $2),
             rx_bps   = $3,
             tx_bps   = $4,
             snmp_collected_at = $5,
             updated_at = now()
         WHERE username = $6`,
        [r.rxBytes, r.txBytes, r.rxBps, r.txBps, now, username],
      ).catch(() => {/* row may not exist yet; session poller will create it next tick */});
    }
  }

  return collected;
}

/**
 * Lightweight connectivity/config check used by the "Test SNMP" button.
 * It walks ifDescr once and reports how many subscriber PPPoE interfaces were
 * recognised, without changing any counters or session rows.
 */
export async function snmpProbeRouter(
  router: { host: string; snmp_community: string; snmp_port: number },
  activeUsernames: Set<string>,
  communityOverride?: string,
): Promise<{ ok: boolean; interfaces: number; matched: number; sample: string[]; error?: string }> {
  const community = String(communityOverride || '').trim()
    || decryptSecretValue(router.snmp_community)
    || 'public';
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

/** Clear baselines for a router (call when router is disabled/deleted). */
export function clearSnmpBaselines(routerId: string): void {
  baselines.delete(routerId);
}
