import { pool } from '../db';

type JobStatus = 'OK' | 'ERROR' | 'SKIPPED' | 'RUNNING';

type BackoffRow = { failures: number; nextAt: number };

async function loadBackoff(jobName: string): Promise<BackoffRow | null> {
  try {
    const r = await pool.query('SELECT failures, next_at FROM scheduler_backoff WHERE job_name=$1', [jobName]);
    const row = r.rows?.[0];
    if (!row) return null;
    return { failures: Number(row.failures || 0), nextAt: new Date(row.next_at).getTime() };
  } catch { return null; }
}

export async function shouldSkipForBackoff(jobName: string): Promise<{ skip: boolean; retryInMs?: number }> {
  const s = await loadBackoff(jobName);
  if (!s) return { skip: false };
  if (Date.now() < s.nextAt) return { skip: true, retryInMs: s.nextAt - Date.now() };
  return { skip: false };
}

async function markBackoff(jobName: string, ok: boolean, baseMs = 30_000, maxMs = 15 * 60_000) {
  try {
    if (ok) {
      await pool.query('DELETE FROM scheduler_backoff WHERE job_name=$1', [jobName]);
      return;
    }
    const prev = (await loadBackoff(jobName))?.failures || 0;
    const failures = prev + 1;
    const delay = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, failures - 1)));
    const nextAt = new Date(Date.now() + delay);
    await pool.query(`INSERT INTO scheduler_backoff(job_name, failures, next_at, updated_at) VALUES($1,$2,$3,now())
      ON CONFLICT (job_name) DO UPDATE SET failures=EXCLUDED.failures, next_at=EXCLUDED.next_at, updated_at=now()`,
      [jobName, failures, nextAt.toISOString()]);
  } catch { /* backoff persistence is best-effort; run recording still applies */ }
}

export async function recordSchedulerRun(jobName: string, status: JobStatus, details: any = {}, error?: string | null, startedAt = Date.now()) {
  const durationMs = Math.max(0, Date.now() - startedAt);
  await pool.query(
    `INSERT INTO scheduler_job_runs(job_name,status,started_at,finished_at,duration_ms,details,error)
     VALUES($1,$2,to_timestamp($3/1000.0),now(),$4,$5::jsonb,$6)`,
    [jobName, status, startedAt, durationMs, JSON.stringify(details || {}), error ? String(error).slice(0, 1000) : null]
  ).catch(() => {});
  if (status === 'OK' || status === 'ERROR') await markBackoff(jobName, status === 'OK');
}

export async function withSchedulerRun<T>(jobName: string, fn: () => Promise<T>, opts: { backoffBaseMs?: number; backoffMaxMs?: number } = {}): Promise<T | null> {
  const backoff = await shouldSkipForBackoff(jobName);
  if (backoff.skip) {
    await recordSchedulerRun(jobName, 'SKIPPED', { reason: 'backoff', retryInMs: backoff.retryInMs }, null);
    return null;
  }
  const startedAt = Date.now();
  try {
    const result = await fn();
    const details = result && typeof result === 'object' ? result : { result };
    // False-green guard: a job that returns a failure-shaped result
    // ({ok:false} / non-empty errors[] / error) did not succeed, even though
    // it did not throw. Record ERROR and count backoff so health views and
    // retry pacing reflect reality. The result is still returned to callers.
    const r: any = result as any;
    const failure = !!r && typeof r === 'object' && (r.ok === false || (Array.isArray(r.errors) && r.errors.length > 0) || (typeof r.error === 'string' && r.error.length > 0));
    // recordSchedulerRun is the single place that marks backoff (on OK/ERROR);
    // marking here too double-incremented the failure count per run.
    if (failure) {
      await recordSchedulerRun(jobName, 'ERROR', details, String(r.error || (Array.isArray(r.errors) ? r.errors.slice(0, 3).join('; ') : 'job returned failure result')), startedAt);
      return result;
    }
    await recordSchedulerRun(jobName, 'OK', details, null, startedAt);
    return result;
  } catch (e: any) {
    await recordSchedulerRun(jobName, 'ERROR', {}, e?.message || String(e), startedAt);
    throw e;
  }
}

export async function getSchedulerStatus(limitPerJob = 1) {
  const r = await pool.query(`
    SELECT DISTINCT ON (job_name)
      job_name, status, started_at, finished_at, duration_ms, details, error
    FROM scheduler_job_runs
    ORDER BY job_name, started_at DESC
  `).catch(() => ({ rows: [] as any[] }));
  const backoffRows = (await pool.query('SELECT job_name, failures, next_at FROM scheduler_backoff ORDER BY job_name').catch(() => ({ rows: [] as any[] }))).rows;
  const backoff = backoffRows.map((r: any) => ({ job_name: r.job_name, failures: Number(r.failures || 0), next_retry_at: new Date(r.next_at).toISOString() }));
  return { jobs: r.rows, backoff };
}

/** Retention prune for scheduler_job_runs (was growing unbounded). */
export async function pruneSchedulerJobRuns(retentionDays = 90): Promise<{ deleted: number }> {
  const days = Math.max(7, Math.floor(Number(retentionDays) || 90));
  const r = await pool.query(`DELETE FROM scheduler_job_runs WHERE started_at < now() - ($1::int * interval '1 day')`, [days]).catch(() => ({ rowCount: 0 } as any));
  return { deleted: Number((r as any).rowCount || 0) };
}

export async function getSchedulerMetrics() {
  const r = await pool.query(`
    SELECT job_name,
      COUNT(*) FILTER (WHERE started_at > now() - interval '24 hours')::int AS runs_24h,
      COUNT(*) FILTER (WHERE status='ERROR' AND started_at > now() - interval '24 hours')::int AS errors_24h,
      COUNT(*) FILTER (WHERE status='SKIPPED' AND started_at > now() - interval '24 hours')::int AS skipped_24h,
      AVG(duration_ms) FILTER (WHERE started_at > now() - interval '24 hours')::int AS avg_duration_ms_24h,
      MAX(started_at) AS last_run_at,
      (SELECT status FROM scheduler_job_runs s2 WHERE s2.job_name=s.job_name ORDER BY started_at DESC LIMIT 1) AS last_status
    FROM scheduler_job_runs s
    GROUP BY job_name
    ORDER BY job_name
  `).catch(() => ({ rows: [] as any[] }));
  return r.rows;
}
