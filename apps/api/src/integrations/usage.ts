/**
 * Shared monthly usage accounting. Storage stays UTC; the billing month is
 * defined in Asia/Dhaka so caps and FUP match what the customer sees locally.
 *
 * RADIUS radacct rows hold cumulative octets for a whole PPP session, so a
 * session that started before the 1st must be time-allocated into the month
 * instead of being counted in full (or dropped entirely).
 */
import { pool } from '../db';

export type UsageSource = 'radacct' | 'session_history' | 'none';

export type MonthlyUsage = {
  used_bytes: number;
  download_bytes: number;
  upload_bytes: number;
  source: UsageSource;
  period_start: string | null;
  period_end: string | null;
  error?: string;
};

/** timestamptz for the first instant of the current Dhaka month. */
export function dhakaMonthStartSql(): string {
  return `(date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka')`;
}

/**
 * Last instant represented by a radacct row. Cumulative octets are current as
 * of the last interim update, so an open row must NOT be extended to now() when
 * allocating bytes into a later month/day.
 */
export function radiusSessionEndSql(alias = 'a'): string {
  return `LEAST(COALESCE(${alias}.acctstoptime, ${alias}.acctupdatetime, ${alias}.acctstarttime, now()), now())`;
}

/** Timestamp proving a RADIUS session is still being refreshed. */
export function radiusSessionSeenAtSql(alias = 'a'): string {
  return `COALESCE(${alias}.acctupdatetime, ${alias}.acctstarttime)`;
}

/** Open rows without a recent interim/start update are not evidence of a live session. */
export function freshRadiusSessionSql(alias = 'a', minutes = 10): string {
  return `${radiusSessionSeenAtSql(alias)} >= now() - interval '${minutes} minutes'`;
}

/** Data caps are decimal GB (1 GB = 1e9 bytes), not GiB. */
export function monthlyCapBytes(capGb: any): number {
  const n = Number(capGb);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1e9);
}

/** Pure JS counterpart of the SQL time-overlap allocation, exported for tests. */
export function allocateOverlapFraction(start: any, stop: any, sessionSeconds: any, monthStart: any, nowMs: number = Date.now()): number {
  const s = new Date(start as any).getTime();
  const m = new Date(monthStart as any).getTime();
  const rawEnd = stop ? new Date(stop as any).getTime() : nowMs;
  const e = Math.min(Number.isFinite(rawEnd) ? rawEnd : nowMs, nowMs);
  if (!Number.isFinite(s) || !Number.isFinite(m) || !Number.isFinite(e)) return 0;
  const overlapMs = Math.max(0, e - Math.max(s, m));
  const sessionMs = Number(sessionSeconds) > 0
    ? Number(sessionSeconds) * 1000
    : Math.max(0, e - s);
  if (sessionMs <= 0) return 1; // no duration recorded: keep the whole cumulative counter
  return Math.min(1, Math.max(0, overlapMs / sessionMs));
}

function zeroUsage(error?: string): MonthlyUsage {
  const out: MonthlyUsage = {
    used_bytes: 0,
    download_bytes: 0,
    upload_bytes: 0,
    source: 'none',
    period_start: null,
    period_end: null,
  };
  if (error) out.error = error;
  return out;
}

/**
 * Usage for the current Dhaka month. Prefers radacct when it has any row that
 * overlaps the month window; otherwise falls back to recorded history deltas.
 * Never throws — an accounting failure must not break a portal page or FUP run.
 */
export async function getSubscriberMonthlyUsage(subscriberId: string, username: string): Promise<MonthlyUsage> {
  const uname = String(username || '');
  const sid = subscriberId || null;
  const monthStart = dhakaMonthStartSql();
  let radError: string | null = null;
  try {
    const rad = await pool.query(
      `WITH month_bounds AS (
         SELECT ${monthStart} AS month_start, now() AS period_end
       ), rad_sessions AS (
         SELECT a.*, ${radiusSessionEndSql('a')} AS session_end
         FROM radacct a CROSS JOIN month_bounds b
         WHERE (a.username=$1 OR a.username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL))
           AND a.acctstarttime < now()
           AND ${radiusSessionEndSql('a')} >= b.month_start
       ), rad_alloc AS (
         SELECT
           COALESCE(acctoutputoctets,0)::double precision AS download_bytes,
           COALESCE(acctinputoctets,0)::double precision AS upload_bytes,
           LEAST(1::double precision, GREATEST(0::double precision, COALESCE(
             EXTRACT(EPOCH FROM (
               session_end - GREATEST(acctstarttime, b.month_start)
             )) / NULLIF(
               COALESCE(NULLIF(acctsessiontime,0)::double precision, EXTRACT(EPOCH FROM (session_end - acctstarttime))),
               0
             ),
             1
           ))) AS overlap_fraction
         FROM rad_sessions CROSS JOIN month_bounds b
         WHERE session_end > GREATEST(acctstarttime, b.month_start)
       )
       SELECT COUNT(*)::int AS rows,
              COALESCE(SUM(download_bytes * overlap_fraction),0)::bigint AS download_bytes,
              COALESCE(SUM(upload_bytes * overlap_fraction),0)::bigint AS upload_bytes,
              (SELECT month_start FROM month_bounds) AS period_start,
              (SELECT period_end FROM month_bounds) AS period_end
       FROM rad_alloc`,
      [uname, sid],
    );
    const radRow = rad.rows[0] || {};
    if (Number(radRow.rows || 0) > 0) {
      const download = Math.max(0, Number(radRow.download_bytes || 0));
      const upload = Math.max(0, Number(radRow.upload_bytes || 0));
      return {
        used_bytes: download + upload,
        download_bytes: download,
        upload_bytes: upload,
        source: 'radacct',
        period_start: radRow.period_start || null,
        period_end: radRow.period_end || null,
      };
    }
  } catch (e: any) {
    // RADIUS may be unavailable; still try recorded session deltas below.
    radError = String(e?.message || e || 'radacct unavailable');
  }

  try {
    const hist = await pool.query(
      `WITH month_bounds AS (
         SELECT ${monthStart} AS month_start, now() AS period_end
       )
       SELECT COALESCE(SUM(COALESCE(s.rx_bytes,0)),0)::bigint AS download_bytes,
              COALESCE(SUM(COALESCE(s.tx_bytes,0)),0)::bigint AS upload_bytes,
              (SELECT month_start FROM month_bounds) AS period_start,
              (SELECT period_end FROM month_bounds) AS period_end
       FROM subscriber_session_history s CROSS JOIN month_bounds b
       WHERE s.recorded_at >= b.month_start
         AND (s.username=$1 OR s.subscriber_id=$2)`,
      [uname, sid],
    );
    const h = hist.rows[0] || {};
    const download = Math.max(0, Number(h.download_bytes || 0));
    const upload = Math.max(0, Number(h.upload_bytes || 0));
    return {
      used_bytes: download + upload,
      download_bytes: download,
      upload_bytes: upload,
      source: 'session_history',
      period_start: h.period_start || null,
      period_end: h.period_end || null,
      // A successful history fallback is authoritative; a failed RADIUS read
      // must not hide a perfectly usable quota — but it IS surfaced for the UI.
      ...(radError ? { error: radError } : {}),
    };
  } catch (e: any) {
    const histError = String(e?.message || e || 'usage unavailable');
    return zeroUsage(radError ? `${radError}; ${histError}` : histError);
  }
}

/** Uniform quota payload for the customer portal and staff subscriber detail. */
export function buildMonthlyQuota(pkg: any, usage: MonthlyUsage, opts: { exempt?: boolean; throttled?: boolean } = {}) {
  if (!pkg || pkg.data_cap_gb == null) return null;
  const capGb = Number(pkg.data_cap_gb);
  const capBytes = monthlyCapBytes(capGb);
  const used = Math.max(0, Number(usage?.used_bytes || 0));
  const source: UsageSource = usage?.source === 'session_history'
    ? 'session_history'
    : (usage?.source === 'none' ? 'none' : 'radacct');
  const quota: any = {
    period: 'current_month',
    cap_gb: capGb,
    fup_speed_mbps: pkg.fup_speed_mbps ?? null,
    used_bytes: used,
    remaining_bytes: Math.max(0, capBytes - used),
    over_cap: capBytes > 0 && used > capBytes,
    percent: capBytes > 0 ? Math.min(999, (used / capBytes) * 100) : 0,
    exempt: !!opts.exempt,
    throttled: !!opts.throttled,
    source,
  };
  if (usage?.error) quota.error = usage.error;
  return quota;
}

/* ------------------------------------------------------------------ */
/* Arbitrary-window usage (FUP daily/weekly caps, monthly rollover)    */
/* ------------------------------------------------------------------ */

export const DHAKA_DAY_START_SQL = `(date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka')`;
export const DHAKA_WEEK_START_SQL = `(date_trunc('week', now() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka')`;
export const DHAKA_PREV_MONTH_START_SQL = `((date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') - interval '1 month') AT TIME ZONE 'Asia/Dhaka')`;
export const DHAKA_MONTH_START_SQL = dhakaMonthStartSql();

export type WindowUsage = { used_bytes: number; download_bytes: number; upload_bytes: number; source: UsageSource; error?: string };

/**
 * Radacct usage overlapping [startExpr, endExpr), time-allocated like the
 * monthly query. Radacct-only by design: FUP windows are enforcement inputs,
 * and a query failure surfaces as `error` so callers keep the prior state.
 */
export async function getSubscriberWindowUsage(subscriberId: string, username: string, startExpr: string, endExpr: string = 'now()'): Promise<WindowUsage> {
  const uname = String(username || '');
  const sid = subscriberId || null;
  try {
    const r = await pool.query(
      `WITH bounds AS (SELECT (${startExpr}) AS w_start, (${endExpr}) AS w_end),
       sess AS (
         SELECT a.*, ${radiusSessionEndSql('a')} AS session_end
         FROM radacct a CROSS JOIN bounds b
         WHERE (a.username=$1 OR a.username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL))
           AND a.acctstarttime < b.w_end
           AND ${radiusSessionEndSql('a')} > b.w_start
       ), alloc AS (
         SELECT COALESCE(acctoutputoctets,0)::double precision AS download_bytes,
                COALESCE(acctinputoctets,0)::double precision AS upload_bytes,
                LEAST(1::double precision, GREATEST(0::double precision, COALESCE(
                  EXTRACT(EPOCH FROM (LEAST(session_end, b.w_end) - GREATEST(acctstarttime, b.w_start)))
                  / NULLIF(COALESCE(NULLIF(acctsessiontime,0)::double precision,
                        EXTRACT(EPOCH FROM (session_end - acctstarttime))), 0), 1))) AS overlap_fraction
         FROM sess CROSS JOIN bounds b
         WHERE session_end > GREATEST(acctstarttime, b.w_start) AND LEAST(session_end, b.w_end) > GREATEST(acctstarttime, b.w_start)
       )
       SELECT COALESCE(SUM(download_bytes * overlap_fraction),0)::bigint AS download_bytes,
              COALESCE(SUM(upload_bytes * overlap_fraction),0)::bigint AS upload_bytes
       FROM alloc`,
      [uname, sid],
    );
    const row = r.rows[0] || {};
    const download = Math.max(0, Number(row.download_bytes || 0));
    const upload = Math.max(0, Number(row.upload_bytes || 0));
    return { used_bytes: download + upload, download_bytes: download, upload_bytes: upload, source: 'radacct' };
  } catch (e: any) {
    return { used_bytes: 0, download_bytes: 0, upload_bytes: 0, source: 'none', error: String(e?.message || e || 'window usage unavailable') };
  }
}

export const getSubscriberDailyUsage = (sid: string, u: string) => getSubscriberWindowUsage(sid, u, DHAKA_DAY_START_SQL);
export const getSubscriberWeeklyUsage = (sid: string, u: string) => getSubscriberWindowUsage(sid, u, DHAKA_WEEK_START_SQL);

/**
 * Bulk monthly usage for many subscribers in two grouped queries (radacct,
 * then session-history fallback) instead of one query per subscriber.
 * The per-subscriber fallback used to seq-scan subscriber_session_history
 * (~4s per subscriber on a 1.4M-row table) because a `::text` cast on
 * subscriber_id defeated both history indexes; the sweep path must never
 * pay that per row. Returns a map keyed by subscriber id; subscribers with
 * no accounting rows map to zero usage (source 'radacct').
 */
export async function getBulkMonthlyUsage(subs: Array<{ id: string; username: string }>): Promise<Map<string, MonthlyUsage>> {
  const out = new Map<string, MonthlyUsage>();
  const list = (subs || []).filter((s) => s && s.id);
  if (!list.length) return out;
  const usernames = list.map((s) => String(s.username || '')).filter(Boolean);
  const ids = list.map((s) => String(s.id));
  const zero = (): MonthlyUsage => ({ used_bytes: 0, download_bytes: 0, upload_bytes: 0, source: 'radacct', period_start: null, period_end: null });
  for (const s of list) out.set(String(s.id), zero());
  if (!usernames.length) return out;

  const monthStart = dhakaMonthStartSql();
  // 1) Radacct, grouped by username, same overlap allocation as monthly.
  try {
    const r = await pool.query(
      `WITH month_bounds AS (SELECT ${monthStart} AS month_start, now() AS period_end),
       rad_sessions AS (
         SELECT a.*, ${radiusSessionEndSql('a')} AS session_end
         FROM radacct a CROSS JOIN month_bounds b
         WHERE a.username = ANY($1::text[])
           AND a.acctstarttime < now()
           AND ${radiusSessionEndSql('a')} >= b.month_start
       ), rad_alloc AS (
         SELECT username,
                COALESCE(acctoutputoctets,0)::double precision AS download_bytes,
                COALESCE(acctinputoctets,0)::double precision AS upload_bytes,
                LEAST(1::double precision, GREATEST(0::double precision, COALESCE(
                  EXTRACT(EPOCH FROM (session_end - GREATEST(acctstarttime, b.month_start)))
                  / NULLIF(COALESCE(NULLIF(acctsessiontime,0)::double precision, EXTRACT(EPOCH FROM (session_end - acctstarttime))), 0), 1))) AS overlap_fraction
         FROM rad_sessions CROSS JOIN month_bounds b
         WHERE session_end > GREATEST(acctstarttime, b.month_start)
       )
       SELECT username, COUNT(*)::int AS rows,
              COALESCE(SUM(download_bytes * overlap_fraction),0)::bigint AS download_bytes,
              COALESCE(SUM(upload_bytes * overlap_fraction),0)::bigint AS upload_bytes
       FROM rad_alloc GROUP BY username`,
      [usernames],
    );
    const byUsername = new Map<string, { rows: number; download: number; upload: number }>();
    for (const row of r.rows) {
      byUsername.set(String(row.username), { rows: Number(row.rows || 0), download: Math.max(0, Number(row.download_bytes || 0)), upload: Math.max(0, Number(row.upload_bytes || 0)) });
    }
    for (const s of list) {
      const hit = byUsername.get(String(s.username || ''));
      if (hit && hit.rows > 0) {
        out.set(String(s.id), { used_bytes: hit.download + hit.upload, download_bytes: hit.download, upload_bytes: hit.upload, source: 'radacct', period_start: null, period_end: null });
      }
    }
  } catch (e: any) {
    throw e;
  }

  // 2) Session-history fallback for subscribers with no radacct rows,
  //    one grouped scan of the month slice instead of a scan per subscriber.
  const missing = list.filter((s) => out.get(String(s.id))?.source !== 'radacct' || (out.get(String(s.id))?.used_bytes || 0) === 0);
  // NOTE: radacct users at exactly 0 bytes are indistinguishable from absent
  // here; including them in the fallback is harmless (history rows for a
  // radacct-covered user would only exist if radacct had no rows, which is
  // the branch above) — but to avoid double-source surprises we only fall
  // back when the radacct entry is absent/zero AND history has rows.
  if (missing.length) {
    try {
      const h = await pool.query(
        `SELECT s.subscriber_id::text AS subscriber_id, s.username,
                COALESCE(SUM(COALESCE(s.rx_bytes,0)),0)::bigint AS download_bytes,
                COALESCE(SUM(COALESCE(s.tx_bytes,0)),0)::bigint AS upload_bytes
         FROM subscriber_session_history s
         WHERE s.recorded_at >= ${monthStart}
           AND (s.username = ANY($1::text[]) OR s.subscriber_id = ANY($2::uuid[]))
         GROUP BY s.subscriber_id, s.username`,
        [usernames, ids],
      );
      const bySubId = new Map<string, { download: number; upload: number }>();
      const byUsername = new Map<string, { download: number; upload: number }>();
      for (const row of h.rows) {
        const entry = { download: Math.max(0, Number(row.download_bytes || 0)), upload: Math.max(0, Number(row.upload_bytes || 0)) };
        if (row.subscriber_id) bySubId.set(String(row.subscriber_id), entry);
        if (row.username) byUsername.set(String(row.username), entry);
      }
      for (const s of list) {
        const cur = out.get(String(s.id));
        if (cur && cur.used_bytes > 0 && cur.source === 'radacct') continue;
        const hit = bySubId.get(String(s.id)) || byUsername.get(String(s.username || ''));
        if (hit) {
          out.set(String(s.id), { used_bytes: hit.download + hit.upload, download_bytes: hit.download, upload_bytes: hit.upload, source: 'session_history', period_start: null, period_end: null });
        }
      }
    } catch {
      // History is a fallback source; radacct results already in the map stand.
    }
  }
  return out;
}

/** Bulk radacct window usage grouped by username (daily/weekly FUP caps). */
export async function getBulkWindowUsage(usernamesIn: string[], startExpr: string, endExpr: string = 'now()'): Promise<Map<string, WindowUsage>> {
  const out = new Map<string, WindowUsage>();
  const usernames = [...new Set((usernamesIn || []).map((u) => String(u || '')).filter(Boolean))];
  if (!usernames.length) return out;
  try {
    const r = await pool.query(
      `WITH bounds AS (SELECT (${startExpr}) AS w_start, (${endExpr}) AS w_end),
       sess AS (
         SELECT a.*, ${radiusSessionEndSql('a')} AS session_end
         FROM radacct a CROSS JOIN bounds b
         WHERE a.username = ANY($1::text[])
           AND a.acctstarttime < b.w_end
           AND ${radiusSessionEndSql('a')} > b.w_start
       ), alloc AS (
         SELECT username,
                COALESCE(acctoutputoctets,0)::double precision AS download_bytes,
                COALESCE(acctinputoctets,0)::double precision AS upload_bytes,
                LEAST(1::double precision, GREATEST(0::double precision, COALESCE(
                  EXTRACT(EPOCH FROM (LEAST(session_end, b.w_end) - GREATEST(acctstarttime, b.w_start)))
                  / NULLIF(COALESCE(NULLIF(acctsessiontime,0)::double precision,
                        EXTRACT(EPOCH FROM (session_end - acctstarttime))), 0), 1))) AS overlap_fraction
         FROM sess CROSS JOIN bounds b
         WHERE session_end > GREATEST(acctstarttime, b.w_start) AND LEAST(session_end, b.w_end) > GREATEST(acctstarttime, b.w_start)
       )
       SELECT username,
              COALESCE(SUM(download_bytes * overlap_fraction),0)::bigint AS download_bytes,
              COALESCE(SUM(upload_bytes * overlap_fraction),0)::bigint AS upload_bytes
       FROM alloc GROUP BY username`,
      [usernames],
    );
    for (const row of r.rows) {
      const download = Math.max(0, Number(row.download_bytes || 0));
      const upload = Math.max(0, Number(row.upload_bytes || 0));
      out.set(String(row.username), { used_bytes: download + upload, download_bytes: download, upload_bytes: upload, source: 'radacct' });
    }
  } catch (e: any) {
    for (const u of usernames) out.set(u, { used_bytes: 0, download_bytes: 0, upload_bytes: 0, source: 'none', error: String(e?.message || e || 'bulk window usage unavailable') });
  }
  return out;
}

/** Pure rollover computation: unused allowance carried forward, capped at one month. */
export function computeRolloverBytes(capGb: any, lastMonthUsedBytes: number): number {
  const cap = monthlyCapBytes(capGb);
  if (cap <= 0) return 0;
  const used = Math.max(0, Number(lastMonthUsedBytes || 0));
  return Math.min(cap, Math.max(0, cap - used));
}

/** Current Dhaka month key (YYYY-MM) — the rollover idempotency marker. */
export async function dhakaMonthKey(): Promise<string> {
  try {
    const r = await pool.query(`SELECT to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka'), 'YYYY-MM') AS ym`);
    return String(r.rows[0]?.ym || '');
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}
