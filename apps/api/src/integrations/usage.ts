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
         AND (s.username=$1 OR ($2::text IS NOT NULL AND s.subscriber_id::text=$2::text))`,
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
