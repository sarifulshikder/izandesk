import { pool } from '../db';
import { freshRadiusSessionSql, radiusSessionSeenAtSql } from './usage';
import { mikrotikActiveSessions, mikrotikPing, mikrotikTelemetry } from './mikrotik';
import { mikrotikErrorMessage } from './mikrotik-errors';
import { emitConnectivityTransition, resolveEventAlert } from './event-alerts';
import { emitSubscriberEvent, tryAcquireSchedulerLock } from './billing';
import { probeRadiusNas } from './radius';
import { LITE_MODE, SESSIONS_COLLECTOR_MS, TELEMETRY_COLLECTOR_MS } from '../config/runtime';
import { withSchedulerRun } from './scheduler-observability';
import { recordOnuOpticalSamples, recordRouterTelemetrySample, recordSubscriberSessionSamples } from './telemetry-history';
import { publishLiveSessionsSnapshot } from './live-sessions';
import { oltRefreshTelemetry, oltTest } from './olt';
import { isQueuesActive, registerQueueHandler, scheduleRecurringJob } from '../infra/queues';
import { runSnmpTrafficCollection } from './snmp-traffic';

function parseUptimeSimple(s: string): number {
  let sec = 0; const re = /(\d+)(w|d|h|m|s)/g; let m: RegExpExecArray | null;
  while ((m = re.exec(String(s || '')))) { const v = Number(m[1]); sec += m[2]==='w'?v*604800:m[2]==='d'?v*86400:m[2]==='h'?v*3600:m[2]==='m'?v*60:v; }
  return sec || 0;
}

let sessionsRunning = false;
let telemetryRunning = false;

// A subscriber dropping PPPoE for a few seconds is normal churn. Only report an
// outage after the session has stayed down for a grace period, and report the
// recovery only if we actually sent the outage.
const OFFLINE_GRACE_MS = 5 * 60 * 1000;
const offlineFirstSeen = new Map<string, number>();
const offlineAlerted = new Set<string>();

async function evaluateSessionTransitions(
  previous: Map<string, string>,
  current: Array<{ username: string; router_id: string; status: string }>,
  subsByUsername: Map<string, any>,
): Promise<void> {
  for (const row of current) {
    const username = String(row.username || '');
    const sub = subsByUsername.get(username);
    if (!sub?.id || !username) continue;
    const key = `${username}|${row.router_id}`;
    const before = String(previous.get(key) || 'UNKNOWN').toUpperCase();
    const after = String(row.status || '').toUpperCase();
    const label = `${sub.client_code || username} (${sub.full_name || sub.username || username})`;
    const context = { username, router_id: row.router_id };
    if (after === 'OFFLINE') {
      // Start the timer on the first down poll, then re-check it on every
      // subsequent down poll. A brief reconnect must not page anyone.
      if (before === 'ONLINE' && !offlineFirstSeen.has(key)) offlineFirstSeen.set(key, Date.now());
      const downSince = offlineFirstSeen.get(key);
      if (downSince && Date.now() - downSince >= OFFLINE_GRACE_MS && !offlineAlerted.has(key)) {
        offlineAlerted.add(key);
        await emitSubscriberEvent('SUBSCRIBER_OFFLINE', sub.id, { ...context, reason: 'PPP session ended' });
      }
    } else if (after === 'ONLINE') {
      offlineFirstSeen.delete(key);
      if (offlineAlerted.delete(key)) {
        await resolveEventAlert('SUBSCRIBER_OFFLINE', label, { subscriber_id: sub.id });
        await emitSubscriberEvent('SUBSCRIBER_ONLINE', sub.id, { ...context, reason: 'PPP session restored' });
      }
    }
  }
}

export async function collectSessionsOnce(): Promise<{ ok: boolean; routers: number; active: number; failed?: number; error?: string }> {
  if (sessionsRunning) return { ok: true, routers: 0, active: 0 };
  sessionsRunning = true;
  try {
    const subs = await pool.query(`SELECT s.id, s.username, s.full_name, s.client_code, s.status, s.connection_type, s.ip_address, s.mac_address, s.provisioning_mode, s.router_id
      FROM subscribers s WHERE s.username IS NOT NULL AND s.username <> ''`);
    const prevRows = (await pool.query('SELECT username, router_id, status, rx_bytes, tx_bytes FROM subscriber_sessions').catch(() => ({ rows: [] as any[] }))).rows;
    const prevSessions = new Map(prevRows.map((r: any) => [`${r.username}|${r.router_id}`, String(r.status || '').toUpperCase()]));
    const prevBytes = new Map(prevRows.map((r: any) => [`${r.username}|${r.router_id}`, { rx: Number(r.rx_bytes || 0), tx: Number(r.tx_bytes || 0) }]));
    const subsByUsername = new Map(subs.rows.filter((s: any) => s.username).map((s: any) => [String(s.username), s]));
    const allRouters = (await pool.query('SELECT * FROM network_routers ORDER BY created_at')).rows;
    const radiusRouters = allRouters.filter((r: any) => String(r.integration_mode).toUpperCase() === 'RADIUS' && r.is_enabled);
    const directRouters = allRouters.filter((r: any) => ['API', 'REST'].includes(String(r.integration_mode).toUpperCase()) && r.is_enabled);

    const realMap = new Map<string, { router_id: string; address?: string; caller_id?: string; uptime?: string; rx_bps?: number; tx_bps?: number; rx_bytes?: number; tx_bytes?: number; rx_delta_bytes?: number; tx_delta_bytes?: number; rate_available?: boolean }>();
    // SNMP only walks interfaces for subscribers we already know are online,
    // keeping the walk fast even on routers with hundreds of PPPoE interfaces.
    const activeUsernames = new Set<string>();
    const failedRouters = new Set<string>();
    for (const rt of directRouters) {
      try {
        const actives = await mikrotikActiveSessions(rt);
        for (const a of (actives || [])) {
          if (a && a.name) {
            activeUsernames.add(String(a.name));
            realMap.set(String(a.name), {
              router_id: rt.id, address: a.address, caller_id: a.caller_id, uptime: a.uptime,
              rx_bps: Number(a.rx_bps || 0), tx_bps: Number(a.tx_bps || 0),
              rx_bytes: Number(a.rx_bytes || 0), tx_bytes: Number(a.tx_bytes || 0),
              rx_delta_bytes: Number(a.rx_delta_bytes || 0), tx_delta_bytes: Number(a.tx_delta_bytes || 0),
              rate_available: !!a.rate_available,
            });
          }
        }
      } catch (e: any) {
        failedRouters.add(String(rt.id));
        await pool.query('UPDATE network_routers SET last_error=$1, updated_at=now() WHERE id=$2', [mikrotikErrorMessage(e, rt).slice(0, 500), rt.id]).catch(() => {});
      }
    }

    const sessionSamples: any[] = [];
    for (let i = 0; i < subs.rows.length; i++) {
      const s = subs.rows[i];
      const uname = String(s.username);
      let rt: any = null;
      const real = realMap.get(uname);
      if (String(s.provisioning_mode || '').toUpperCase() === 'ROUTER' && s.router_id) {
        rt = directRouters.find((r: any) => r.id === s.router_id) || allRouters.find((r: any) => r.id === s.router_id) || null;
      } else if (real) {
        rt = allRouters.find((r: any) => r.id === real.router_id) || null;
      } else if (String(s.provisioning_mode || '').toUpperCase() === 'RADIUS') {
        if (radiusRouters.length) rt = radiusRouters[i % radiusRouters.length];
        else rt = directRouters[i % Math.max(1, directRouters.length)] || allRouters[0] || null;
      } else {
        rt = directRouters[i % Math.max(1, directRouters.length)] || allRouters[0] || null;
      }
      if (!rt) continue;
      // A failed poll is not evidence that everyone went offline. Preserve the
      // last known session state until the next successful collection.
      if (failedRouters.has(String(rt.id))) continue;

      const isDirect = ['API', 'REST'].includes(String(rt.integration_mode || '').toUpperCase());
      let online = false; let ip = s.ip_address; let mac = s.mac_address; let uptimeSec = 0;
      let rx = 0; let tx = 0; let rxBytes = 0; let txBytes = 0; let rxDelta = 0; let txDelta = 0;
      if (isDirect && real && real.router_id === rt.id) {
        online = true; ip = real.address || ip; mac = real.caller_id || mac;
        uptimeSec = parseUptimeSimple(real.uptime || '0s');
        rx = Number(real.rx_bps || 0); tx = Number(real.tx_bps || 0);
        rxBytes = Number(real.rx_bytes || 0); txBytes = Number(real.tx_bytes || 0);
        const before = prevBytes.get(`${uname}|${rt.id}`);
        rxDelta = real.rate_available
          ? Math.max(0, Number(real.rx_delta_bytes || 0))
          : (before ? Math.max(0, rxBytes - before.rx) : 0);
        txDelta = real.rate_available
          ? Math.max(0, Number(real.tx_delta_bytes || 0))
          : (before ? Math.max(0, txBytes - before.tx) : 0);
      } else if (isDirect && String(s.provisioning_mode || '').toUpperCase() === 'ROUTER') {
        online = false;
      } else {
        online = false; rx = 0; tx = 0; uptimeSec = 0;
      }
      // rx_bytes/tx_bytes are cumulative counters. Never add bps to byte columns.
      await pool.query(`INSERT INTO subscriber_sessions(subscriber_id,router_id,username,ip_address,mac_address,rx_bps,tx_bps,rx_bytes,tx_bytes,status,uptime_sec,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
        ON CONFLICT (username, router_id) DO UPDATE SET subscriber_id=$1,ip_address=COALESCE($4,subscriber_sessions.ip_address),mac_address=COALESCE($5,subscriber_sessions.mac_address),rx_bps=$6,tx_bps=$7,rx_bytes=GREATEST(subscriber_sessions.rx_bytes,$8),tx_bytes=GREATEST(subscriber_sessions.tx_bytes,$9),status=$10,uptime_sec=$11,updated_at=now()`,
        [s.id, rt.id, uname, ip || null, mac || null, rx, tx, rxBytes, txBytes, online ? 'ONLINE' : 'OFFLINE', uptimeSec]);
      if (online) {
        // History buckets hold INTERVAL DELTAS (bytes since the previous poll).
        sessionSamples.push({ subscriber_id: s.id, router_id: rt.id, username: uname, status: 'ONLINE', rx_bps: rx, tx_bps: tx, rx_bytes: rxDelta, tx_bytes: txDelta });
      }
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
        activeUsernames.add(uname);
        const sub = subs.rows.find((s: any) => String(s.username) === uname);
        let rt = radiusRouters[0] || directRouters[0] || allRouters[0];
        if (sub && String(sub.provisioning_mode || '').toUpperCase() === 'ROUTER' && sub.router_id) rt = allRouters.find((r: any) => r.id === sub.router_id) || rt;
        if (!rt) continue;
        const uptimeSec = Number(a.acctsessiontime || 0);
        // Preserve the NAS's last accounting time instead of stamping stale RADIUS with now().
        const acctSeenAt = a.acct_seen_at || null;
        // radacct octets are cumulative: output = download (rx), input = upload (tx).
        const acctRx = Number(a.acctoutputoctets || 0);
        const acctTx = Number(a.acctinputoctets || 0);
        const before = prevBytes.get(`${uname}|${rt.id}`);
        const rxDelta = before ? Math.max(0, acctRx - before.rx) : 0;
        const txDelta = before ? Math.max(0, acctTx - before.tx) : 0;
        await pool.query(`INSERT INTO subscriber_sessions(subscriber_id,router_id,username,ip_address,mac_address,rx_bps,tx_bps,rx_bytes,tx_bytes,status,uptime_sec,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'ONLINE',$10,COALESCE($11, now()))
          ON CONFLICT (username, router_id) DO UPDATE SET subscriber_id=COALESCE($1,subscriber_sessions.subscriber_id),ip_address=COALESCE($4,subscriber_sessions.ip_address),status='ONLINE',
          rx_bps=CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.rx_bps ELSE 0 END,
          tx_bps=CASE WHEN subscriber_sessions.snmp_collected_at > now() - interval '3 minutes' THEN subscriber_sessions.tx_bps ELSE 0 END,
          rx_bytes=GREATEST(subscriber_sessions.rx_bytes,$8),tx_bytes=GREATEST(subscriber_sessions.tx_bytes,$9),uptime_sec=$10,updated_at=COALESCE($11, now())`,
          [sub?.id || null, rt.id, uname, a.ip_address || sub?.ip_address || null, sub?.mac_address || null, 0, 0, acctRx, acctTx, uptimeSec, acctSeenAt]);
        sessionSamples.push({ subscriber_id: sub?.id || null, router_id: rt.id, username: uname, status: 'ONLINE', rx_bps: 0, tx_bps: 0, rx_bytes: rxDelta, tx_bytes: txDelta });
      }
    } catch (_e) { /* radacct not available */ }

    // SNMP overlay: runs last so measured per-subscriber rates survive the
    // RADIUS accounting writes above (which have no rate data of their own).
    try {
      const snmpRouters = (await pool.query(
        'SELECT id, host, snmp_enabled, snmp_community, snmp_port FROM network_routers WHERE is_enabled=true AND snmp_enabled=true',
      ).catch(() => ({ rows: [] as any[] }))).rows;
      if (snmpRouters.length && activeUsernames.size) {
        const collected = await runSnmpTrafficCollection(snmpRouters, activeUsernames);
        // History buckets store INTERVAL DELTAS. SNMP counters are authoritative
        // here: the API-derived delta can be 0 once cumulative SNMP byte values
        // have been written to subscriber_sessions, so replace (not add) the
        // samples already queued for these subscribers.
        const seen = new Set<string>();
        for (let i = sessionSamples.length - 1; i >= 0; i--) {
          const sample = sessionSamples[i];
          const username = String(sample.username || '');
          const snmp = collected.get(username);
          if (!snmp) continue;
          if (seen.has(username)) { sessionSamples.splice(i, 1); continue; }
          seen.add(username);
          sample.rx_bytes = Number(snmp.rxDeltaBytes);
          sample.tx_bytes = Number(snmp.txDeltaBytes);
          sample.rx_bps = snmp.rxBps;
          sample.tx_bps = snmp.txBps;
        }
        if (process.env.SNMP_DEBUG === '1' || process.env.SNMP_DEBUG === 'true') {
          console.log(`[SNMP] collected ${collected.size} subscriber(s) from ${snmpRouters.length} router(s)`);
        }
      }
    } catch (e: any) {
      console.warn('[SNMP] traffic collection error:', e?.message || e);
    }

    await recordSubscriberSessionSamples(sessionSamples);
    await publishLiveSessionsSnapshot().catch(() => {});

    // Compare last-known and current session state only after both collectors
    // have written, so a failed router poll cannot fabricate mass outages.
    const currentRows = (await pool.query('SELECT username, router_id, status FROM subscriber_sessions').catch(() => ({ rows: [] as any[] }))).rows;
    await evaluateSessionTransitions(prevSessions, currentRows, subsByUsername).catch(() => {});

    return { ok: true, routers: directRouters.length, active: realMap.size, failed: failedRouters.size };
  } catch (e: any) {
    return { ok: false, routers: 0, active: 0, error: e?.message || String(e) };
  } finally {
    sessionsRunning = false;
  }
}

export async function collectTelemetryOnce(): Promise<{ ok: boolean; routers: number; error?: string }> {
  if (telemetryRunning) return { ok: true, routers: 0 };
  telemetryRunning = true;
  try {
    const rows = (await pool.query(`SELECT * FROM network_routers WHERE is_enabled = true AND upper(integration_mode) IN ('API','REST') ORDER BY created_at ASC`)).rows;
    for (const row of rows) {
      try {
        const live = await mikrotikTelemetry(row);
        const merged = { ...row, ...live, last_seen_at: new Date().toISOString() };
        // A first/unavailable rate poll is not a measured zero. Store NULL so
        // charts and health checks can distinguish it from a real idle router.
        const rateAvailable = merged.rate_available !== false;
        const rxBps = rateAvailable ? (merged.rx_bps ?? null) : null;
        const txBps = rateAvailable ? (merged.tx_bps ?? null) : null;
        await pool.query('UPDATE network_routers SET cpu_load=$1,memory_used_mb=$2,memory_total_mb=$3,rx_bps=$4,tx_bps=$5,uptime_seconds=$6,status=$7,last_seen_at=COALESCE($8,last_seen_at),identity=COALESCE($9,identity),board_name=COALESCE($10,board_name),last_error=NULL,updated_at=now() WHERE id=$11',
          [merged.cpu_load ?? row.cpu_load ?? null, merged.memory_used_mb ?? row.memory_used_mb ?? null, merged.memory_total_mb ?? row.memory_total_mb ?? null, rxBps, txBps, merged.uptime_seconds ?? row.uptime_seconds ?? null, merged.status || row.status, merged.last_seen_at || null, merged.identity || null, merged.board_name || null, row.id]);
        await emitConnectivityTransition(
          'ROUTER_OFFLINE', 'ROUTER_ONLINE', row.status, merged.status || 'ONLINE',
          row.name || row.id, { router_id: row.id, host: row.host, mode: row.integration_mode },
        ).catch(() => null);
        const sessCnt = await pool.query(`SELECT COUNT(*)::int AS c FROM subscriber_sessions WHERE router_id=$1 AND status='ONLINE'`, [row.id]).catch(() => ({ rows: [{ c: 0 }] }));
        await recordRouterTelemetrySample({
          router_id: row.id,
          status: merged.status || 'ONLINE',
          cpu_load: merged.cpu_load ?? null,
          memory_used_mb: merged.memory_used_mb ?? null,
          memory_total_mb: merged.memory_total_mb ?? null,
          rx_bps: rxBps,
          tx_bps: txBps,
          rate_available: rateAvailable,
          active_sessions: sessCnt.rows[0]?.c || 0,
        });
      } catch (e: any) {
        const errMsg = mikrotikErrorMessage(e, row).slice(0, 500);
        await pool.query('UPDATE network_routers SET status=$1,last_error=$2,updated_at=now() WHERE id=$3', ['OFFLINE', errMsg, row.id]).catch(() => {});
        await emitConnectivityTransition(
          'ROUTER_OFFLINE', 'ROUTER_ONLINE', row.status, 'OFFLINE',
          row.name || row.id, { router_id: row.id, host: row.host, mode: row.integration_mode, error: errMsg },
        ).catch(() => null);
      }
    }
    const radiusRows = (await pool.query(`SELECT * FROM network_routers WHERE is_enabled = true AND upper(integration_mode) = 'RADIUS' ORDER BY created_at ASC`)).rows;
    for (const row of radiusRows) {
      try {
        const probe = await probeRadiusNas(row);
        if (probe.reachable) {
          await pool.query('UPDATE network_routers SET status=$1,last_seen_at=now(),last_error=NULL,updated_at=now() WHERE id=$2', ['ONLINE', row.id]).catch(() => {});
          await emitConnectivityTransition(
            'ROUTER_OFFLINE', 'ROUTER_ONLINE', row.status, 'ONLINE',
            row.name || row.id, { router_id: row.id, host: row.host, mode: 'RADIUS' },
          ).catch(() => null);
        } else {
          const errMsg = String(probe.error || 'RADIUS NAS unreachable').slice(0, 500);
          await pool.query('UPDATE network_routers SET status=$1,last_error=$2,updated_at=now() WHERE id=$3', ['OFFLINE', errMsg, row.id]).catch(() => {});
          await emitConnectivityTransition(
            'ROUTER_OFFLINE', 'ROUTER_ONLINE', row.status, 'OFFLINE',
            row.name || row.id, { router_id: row.id, host: row.host, mode: 'RADIUS', error: errMsg },
          ).catch(() => null);
        }
      } catch (e: any) {
        const errMsg = String(e?.message || 'RADIUS probe failed').slice(0, 500);
        await pool.query('UPDATE network_routers SET status=$1,last_error=$2,updated_at=now() WHERE id=$3', ['OFFLINE', errMsg, row.id]).catch(() => {});
        await emitConnectivityTransition(
          'ROUTER_OFFLINE', 'ROUTER_ONLINE', row.status, 'OFFLINE',
          row.name || row.id, { router_id: row.id, host: row.host, mode: 'RADIUS', error: errMsg },
        ).catch(() => null);
      }
    }
    return { ok: true, routers: rows.length + radiusRows.length };
  } catch (e: any) {
    return { ok: false, routers: 0, error: e?.message || String(e) };
  } finally {
    telemetryRunning = false;
  }
}

export async function collectOltOpticalOnce(): Promise<{ ok: boolean; olts: number; samples: number }> {
  try {
    const olts = (await pool.query('SELECT * FROM olts WHERE is_enabled=true ORDER BY created_at ASC')).rows;
    if (!olts.length) return { ok: true, olts: 0, samples: 0 };
    let totalSamples = 0;
    for (const olt of olts) {
      // Only SNMP-managed OLTs have a meaningful reachability signal. Simulated
      // telemetry must never be treated as proof that hardware went down.
      if (olt.snmp_community) {
        const probe = await oltTest(olt).catch(() => ({ ok: false, mode: 'unreachable', error: 'OLT probe failed' }));
        const nextStatus = probe.ok && probe.mode === 'snmp' ? 'ONLINE' : 'OFFLINE';
        await pool.query(
          `UPDATE olts SET status=$1, last_seen_at=CASE WHEN $1='ONLINE' THEN now() ELSE last_seen_at END, updated_at=now() WHERE id=$2`,
          [nextStatus, olt.id],
        ).catch(() => {});
        await emitConnectivityTransition(
          'OLT_OFFLINE', 'OLT_ONLINE', olt.status, nextStatus,
          olt.name || olt.id, { olt_id: olt.id, host: olt.host, error: probe.error || null },
        ).catch(() => null);
      }
      const onus = (await pool.query('SELECT * FROM onus WHERE olt_id=$1', [olt.id])).rows;
      if (!onus.length) continue;
      const resTel = await oltRefreshTelemetry(olt, onus).catch(() => null);
      if (!resTel || resTel.mode !== 'snmp') continue;
      const byId = new Map((resTel.onus || []).map((t: any) => [String(t.id), t]));
      const samples: any[] = [];
      for (const o of onus) {
        const t: any = byId.get(String(o.id)) || o;
        const rx = t.rx_power_dbm == null ? null : +Number(t.rx_power_dbm).toFixed(2);
        const tx = t.tx_power_dbm == null ? null : +Number(t.tx_power_dbm).toFixed(2);
        const temp = t.temperature_c == null ? null : +Number(t.temperature_c).toFixed(2);
        const dist = t.distance_m == null ? null : Math.round(Number(t.distance_m));
        const st = o.status === 'AUTHORIZED' ? 'AUTHORIZED' : (t.status || o.status || 'DISCOVERED');
        await pool.query(
          'UPDATE onus SET rx_power_dbm=COALESCE($1,rx_power_dbm), tx_power_dbm=COALESCE($2,tx_power_dbm), temperature_c=COALESCE($4,temperature_c), distance_m=COALESCE($5,distance_m), status=$6, last_seen_at=now(), updated_at=now() WHERE id=$3',
          [rx, tx, o.id, temp, dist, st],
        ).catch(() => {});
        samples.push({
          onu_id: o.id,
          olt_id: olt.id,
          subscriber_id: o.subscriber_id,
          status: st,
          rx_power_dbm: rx ?? o.rx_power_dbm,
          tx_power_dbm: tx ?? o.tx_power_dbm,
          temperature_c: temp ?? o.temperature_c,
          distance_m: dist ?? o.distance_m,
        });
      }
      if (samples.length) {
        await recordOnuOpticalSamples(samples);
        totalSamples += samples.length;
      }
    }
    return { ok: true, olts: olts.length, samples: totalSamples };
  } catch {
    return { ok: false, olts: 0, samples: 0 };
  }
}

/** Synthetic RTT/jitter/loss from each NAS toward upstream targets. Shows
 *  whether a customer complaint is line-specific or router/area-wide. */
export async function collectRouterQualityOnce(): Promise<{ ok: boolean; routers: number; samples: number }> {
  try {
    const routers = (await pool.query(
      `SELECT * FROM network_routers WHERE is_enabled=true AND upper(integration_mode) IN ('API','REST') ORDER BY created_at ASC`,
    )).rows;
    const targets = String(process.env.DIAG_UPSTREAM_TARGETS || '1.1.1.1,8.8.8.8')
      .split(',').map((s) => s.trim()).filter((s) => /^[a-zA-Z0-9.:_-]+$/.test(s)).slice(0, 3);
    let samples = 0;
    for (const router of routers) {
      for (const target of targets) {
        const p = await mikrotikPing(router, target, 3).catch(() => null);
        if (!p) continue;
        await pool.query(
          `INSERT INTO router_probe_results(router_id, target, source, packets_sent, packets_received, loss_pct, rtt_min_ms, rtt_avg_ms, rtt_max_ms, jitter_ms)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [router.id, p.target, p.source, p.packets_sent, p.packets_received, p.loss_pct, p.rtt_min_ms, p.rtt_avg_ms, p.rtt_max_ms, p.jitter_ms],
        ).catch(() => {});
        samples += 1;
      }
    }
    return { ok: true, routers: routers.length, samples };
  } catch (e: any) {
    return { ok: false, routers: 0, samples: 0, error: e?.message || String(e) } as any;
  }
}

export function startNetworkCollector() {
  if (LITE_MODE) {
    console.log('[NetworkCollector] lite mode: collectors disabled (set IZAN_LITE=false to enable)');
    return;
  }
  const runSessions = async () => {
    try {
      await withSchedulerRun('collector:sessions', async () => {
        const locked = await tryAcquireSchedulerLock('collector:sessions', Math.max(15_000, SESSIONS_COLLECTOR_MS - 5_000)).catch(() => false);
        if (!locked) return { skipped: 'lock' };
        const r = await collectSessionsOnce();
        if (!r.ok) throw new Error(r.error || 'sessions collection failed');
        return r;
      });
    } catch (e: any) { console.warn('[NetworkCollector] sessions error:', e.message); }
  };
  const runTelemetry = async () => {
    try {
      await withSchedulerRun('collector:telemetry', async () => {
        const locked = await tryAcquireSchedulerLock('collector:telemetry', Math.max(15_000, TELEMETRY_COLLECTOR_MS - 5_000)).catch(() => false);
        if (!locked) return { skipped: 'lock' };
        const r = await collectTelemetryOnce();
        if (!r.ok) throw new Error(r.error || 'telemetry collection failed');
        return r;
      });
    } catch (e: any) { console.warn('[NetworkCollector] telemetry error:', e.message); }
  };
  const runOltOptical = async () => {
    try {
      await withSchedulerRun('collector:olt-optical', async () => {
        const locked = await tryAcquireSchedulerLock('collector:olt-optical', 4 * 60 * 1000).catch(() => false);
        if (!locked) return { skipped: 'lock' };
        return await collectOltOpticalOnce();
      });
    } catch (e: any) { console.warn('[NetworkCollector] olt-optical error:', e.message); }
  };

  const runRouterQuality = async () => {
    try {
      await withSchedulerRun('collector:router-quality', async () => {
        const locked = await tryAcquireSchedulerLock('collector:router-quality', 4 * 60 * 1000).catch(() => false);
        if (!locked) return { skipped: 'lock' };
        return await collectRouterQualityOnce();
      });
    } catch (e: any) { console.warn('[NetworkCollector] router-quality error:', e.message); }
  };

  registerQueueHandler('network', 'sessions-collect', runSessions);
  registerQueueHandler('network', 'telemetry-collect', runTelemetry);
  registerQueueHandler('network', 'olt-telemetry-sweep', runOltOptical);
  registerQueueHandler('network', 'router-quality-sweep', runRouterQuality);

  if (isQueuesActive()) {
    if (SESSIONS_COLLECTOR_MS > 0) void scheduleRecurringJob('network', 'sched:sessions-collect', 'sessions-collect', SESSIONS_COLLECTOR_MS);
    if (TELEMETRY_COLLECTOR_MS > 0) void scheduleRecurringJob('network', 'sched:telemetry-collect', 'telemetry-collect', TELEMETRY_COLLECTOR_MS);
    void scheduleRecurringJob('network', 'sched:olt-optical', 'olt-telemetry-sweep', 5 * 60 * 1000);
    void scheduleRecurringJob('network', 'sched:router-quality', 'router-quality-sweep', 5 * 60 * 1000);
    console.log('[NetworkCollector] scheduled via BullMQ workers');
    return;
  }

  if (SESSIONS_COLLECTOR_MS > 0) {
    runSessions().catch(() => {});
    setInterval(runSessions, SESSIONS_COLLECTOR_MS).unref?.();
    console.log(`[NetworkCollector] sessions every ${Math.round(SESSIONS_COLLECTOR_MS / 1000)}s`);
  }
  if (TELEMETRY_COLLECTOR_MS > 0) {
    runTelemetry().catch(() => {});
    setInterval(runTelemetry, TELEMETRY_COLLECTOR_MS).unref?.();
    console.log(`[NetworkCollector] telemetry every ${Math.round(TELEMETRY_COLLECTOR_MS / 1000)}s`);
  }
  setInterval(runOltOptical, 5 * 60 * 1000).unref?.();
  setInterval(runRouterQuality, 5 * 60 * 1000).unref?.();
}
