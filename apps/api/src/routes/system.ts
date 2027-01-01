import { Router } from 'express';
import { execFile, spawn } from 'child_process';
import { createClient } from 'redis';
import fs = require('fs');
import path = require('path');
import os = require('os');
import crypto = require('crypto');
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { LITE_MODE } from '../config/runtime';
import { emitNocAlert } from '../integrations/noc-alerts';
import { getBillingHealth } from '../integrations/billing-health';
import { withSchedulerRun, getSchedulerStatus, getSchedulerMetrics } from '../integrations/scheduler-observability';
import { getMigrationStatus } from '../db/migrator';
import { getQueuesOverview, isQueuesActive, registerQueueHandler, retryFailedJobs, scheduleRecurringJob, type QueueName } from '../infra/queues';
import { getSecurityStatus } from '../security/guards';
import { listAutomationRules, listAutomationRuns, updateAutomationRule } from '../integrations/automation-rules';
import { isRedisReady } from '../infra/redis';
import { getActiveSecretKeyId, isActiveSecretKeyAvailable, isSecretsEncryptionConfigured } from '../security/secret-store';
import { stepUpSatisfied } from '../security/step-up';
import { rotateStoredSecrets } from '../integrations/secret-migration';
import { migrateKycFileEncryption } from '../integrations/kyc';
import { auditLog, reqActor } from '../integrations/audit';
import { encryptBuffer, decryptBuffer, isEncryptedBackup, sanitizePgDump, isSanitizedDumpLine } from '../integrations/backup-crypto';
import { appendMongoSection, extractMongoSection, dumpGenieacsMongo, restoreGenieacsMongo, MONGO_SECTION_MARKER } from '../integrations/mongo-backup';
import { getCached, invalidateCache } from '../integrations/settings';

const router: Router = Router();
function requireAdmin(req:any,res:any){ if (!['SUPER_ADMIN','NOC_ENGINEER'].includes(String((req as any).user?.role))) { res.status(403).json({ message: 'Forbidden' }); return false; } return true; }
function requireStaff(req:any,res:any){ if (!(req as any).user?.id && !(req as any).user?.email) { res.status(401).json({ message: 'Unauthorized' }); return false; } return true; }

function run(cmd: string, args: string[], timeout = 15000, env?: Record<string, string>): Promise<{ ok:boolean; stdout:string; stderr:string; code:number|null }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout||''), stderr: String(stderr||err?.message||''), code: (err as any)?.code ?? 0 });
    });
  });
}

/** PostgreSQL connection for pg_dump/psql WITHOUT the password in argv
 *  (process listings are visible to every local user). The password travels
 *  in PGPASSWORD env only; host/port/user/db are plain flags. DATABASE_URL
 *  (when set) is parsed into the same parts. */
export function pgConnectionParts(overrideDb?: string): { host: string; port: string; user: string; password: string; database: string; args: string[]; env: Record<string, string> } {
  let host = process.env.PGHOST || process.env.DB_HOST || 'localhost';
  let port = process.env.PGPORT || process.env.DB_PORT || '5432';
  let user = process.env.PGUSER || process.env.DB_USER || 'izandesk_user';
  let password = process.env.PGPASSWORD || process.env.DB_PASSWORD || '';
  let database = overrideDb || process.env.PGDATABASE || process.env.DB_NAME || 'izandesk';
  const url = String(process.env.DATABASE_URL || '').trim();
  if (url && !overrideDb) {
    try {
      const u = new URL(url);
      host = u.hostname || host;
      port = u.port || port;
      user = decodeURIComponent(u.username || user);
      if (u.password) password = decodeURIComponent(u.password);
      database = (u.pathname || '').replace(/^\//, '') || database;
    } catch { /* fall back to discrete env vars */ }
  } else if (url && overrideDb) {
    try {
      const u = new URL(url);
      host = u.hostname || host; port = u.port || port;
      user = decodeURIComponent(u.username || user);
      if (u.password) password = decodeURIComponent(u.password);
    } catch {}
  }
  return {
    host, port, user, password, database,
    args: ['-h', host, '-p', port, '-U', user, '-d', database],
    env: password ? { PGPASSWORD: password } : {},
  };
}

function backupsDir() {
  const dir = path.resolve(process.env.BACKUP_DIR || path.join(process.cwd(), 'backups'));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function listBackupFiles(dir = backupsDir()) {
  if (!fs.existsSync(dir)) return [] as any[];
  return fs.readdirSync(dir).filter(f=>/\.sql(\.gz|\.enc)?$/.test(f)).map(f=>{ const st=fs.statSync(path.join(dir,f)); return { name:f, size: st.size, created_at: st.mtime, path: path.join(dir,f), encrypted: f.endsWith('.enc') }; }).sort((a:any,b:any)=>+new Date(b.created_at)-+new Date(a.created_at));
}

export function getBackupConfig() {
  const enabled = String(process.env.BACKUP_SCHEDULE_ENABLED || 'false').toLowerCase() === 'true';
  const hours = Math.max(1, Number(process.env.BACKUP_SCHEDULE_HOURS || 24) || 24);
  const retentionCount = Math.max(0, Number(process.env.BACKUP_RETENTION_COUNT || 14) || 14);
  const retentionDays = Math.max(0, Number(process.env.BACKUP_RETENTION_DAYS || 30) || 30);
  const passphrase = String(process.env.BACKUP_ENCRYPTION_PASSPHRASE || '');
  const offsiteDir = String(process.env.BACKUP_OFFSITE_DIR || '').trim() || null;
  return { enabled, hours, retentionCount, retentionDays, dir: backupsDir(), encryptionConfigured: passphrase.length >= 12, passphrase: passphrase || null, offsiteDir };
}

export function applyBackupRetention(cfg = getBackupConfig()) {
  const files = listBackupFiles(cfg.dir);
  const now = Date.now();
  const toDelete = new Set<string>();
  if (cfg.retentionDays > 0) {
    const cutoff = now - cfg.retentionDays * 24*3600*1000;
    for (const f of files) if (+new Date(f.created_at) < cutoff) toDelete.add(f.path);
  }
  if (cfg.retentionCount > 0) {
    files.slice(cfg.retentionCount).forEach((f:any)=>toDelete.add(f.path));
  }
  let deleted = 0;
  for (const p of Array.from(toDelete)) {
    try { fs.unlinkSync(p); deleted++; } catch {}
  }
  return { deleted, kept: Math.max(0, files.length - deleted) };
}

async function recordBackupRun(row: { trigger: string; ok: boolean; file_name?: string|null; file_size_bytes?: number|null; message?: string|null; detail?: string|null }) {
  await pool.query(
    `INSERT INTO backup_runs(trigger, ok, file_name, file_size_bytes, message, detail) VALUES($1,$2,$3,$4,$5,$6)`,
    [row.trigger, row.ok, row.file_name || null, row.file_size_bytes ?? null, row.message || null, row.detail || null]
  ).catch(() => {});
}

export async function runDbBackup(trigger: 'manual'|'scheduled'|'pre-restore' = 'manual', opts: { skipRetention?: boolean } = {}) {
  const cfg = getBackupConfig();
  const dir = backupsDir();
  const ts = new Date().toISOString().replace(/[:.]/g,'-');
  const plainFile = path.join(dir, `izandesk-${ts}.sql`);
  const pg = pgConnectionParts();
  // --clean --if-exists makes the dump restorable into a live database
  // (objects are dropped first) — restore itself stays a gated, confirmed op.
  // Password goes via PGPASSWORD env, never argv (visible in process lists).
  const r = await run('pg_dump', ['--clean', '--if-exists', ...pg.args, '-f', plainFile], 120000, pg.env);
  // The plaintext dump contains every secret in the database; lock it down
  // immediately (it may sit unencrypted while the Mongo section appends).
  if (r.ok) { try { fs.chmodSync(plainFile, 0o600); } catch {} }
  if (!r.ok) {
    try { if (fs.existsSync(plainFile) && fs.statSync(plainFile).size === 0) fs.unlinkSync(plainFile); } catch {}
    const result = { ok: false as const, trigger, message: 'Backup failed (pg_dump unavailable or DB unreachable)', detail: String(r.stderr||'').slice(0,500) };
    await recordBackupRun({ trigger, ok: false, message: result.message, detail: result.detail });
    return result;
  }
  // Best-effort GenieACS MongoDB section (devices/tasks/presets/...).
  // Never fail the PostgreSQL backup because MongoDB is down or ACS unused.
  let mongoInfo: any = null;
  try {
    const dump = await dumpGenieacsMongo();
    if (dump) {
      // Append without loading the whole dump into a JS string: production
      // dumps now exceed V8's max string length (~512M chars).
      fs.appendFileSync(plainFile, `${MONGO_SECTION_MARKER}${dump.sectionJson}\n`);
      mongoInfo = { collections: dump.collections, total_docs: Object.values(dump.collections).reduce((a: number, b: number) => a + b, 0) };
    } else {
      mongoInfo = { skipped: 'empty or oversized MongoDB dump' };
    }
  } catch (e: any) {
    mongoInfo = { skipped: String(e?.message || e).slice(0, 200) };
  }
  let file = plainFile;
  let encrypted = false;
  if (cfg.passphrase) {
    const encFile = `${plainFile}.enc`;
    const plain = fs.readFileSync(plainFile);
    fs.writeFileSync(encFile, encryptBuffer(plain, cfg.passphrase), { mode: 0o600 });
    try { fs.unlinkSync(plainFile); } catch {}
    file = encFile;
    encrypted = true;
  }
  // Optional second location (mounted volume / synced folder). The local
  // copy alone does not survive loss of the host.
  let offsiteCopied = false;
  if (cfg.offsiteDir) {
    try {
      fs.mkdirSync(cfg.offsiteDir, { recursive: true });
      fs.copyFileSync(file, path.join(cfg.offsiteDir, path.basename(file)));
      offsiteCopied = true;
      applyBackupRetention({ ...cfg, dir: cfg.offsiteDir });
    } catch {}
  }
  const st = fs.statSync(file);
  // Pre-restore safety dumps must never trigger retention pruning that could
  // delete the very backup the operator is about to restore.
  const retention: any = opts.skipRetention ? { skipped: true } : applyBackupRetention();
  const result = { ok: true as const, trigger, backup: { name: path.basename(file), size: st.size, path: file, created_at: st.mtime, encrypted, offsite_copied: offsiteCopied, mongo: mongoInfo }, retention };
  await recordBackupRun({ trigger, ok: true, file_name: result.backup.name, file_size_bytes: result.backup.size, detail: mongoInfo ? JSON.stringify({ mongo: mongoInfo }) : null });
  return result;
}

/** Shared lock for backup/restore operations (holder-checked, TTL). */
async function acquireOpsLock(name: string, minutes = 20): Promise<string | null> {
  const holder = `api-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const r = await pool.query(`INSERT INTO billing_scheduler_locks(name, locked_until, holder, updated_at)
    VALUES($1, now() + ($2 || ' minutes')::interval, $3, now())
    ON CONFLICT (name) DO UPDATE SET locked_until = EXCLUDED.locked_until, holder = EXCLUDED.holder, updated_at = now()
      WHERE billing_scheduler_locks.locked_until <= now()
    RETURNING name`, [name, String(minutes), holder]);
  return r.rowCount === 1 ? holder : null;
}

async function releaseOpsLock(name: string, holder: string): Promise<void> {
  await pool.query('DELETE FROM billing_scheduler_locks WHERE name=$1 AND holder=$2', [name, holder]).catch(() => {});
}

async function opsLockHeld(): Promise<boolean> {
  try {
    const r = await pool.query(`SELECT 1 FROM billing_scheduler_locks WHERE name='backup_restore_ops' AND locked_until > now()`);
    return !!r.rows?.[0];
  } catch { return false; }
}

async function setMaintenanceMode(on: boolean): Promise<void> {
  await pool.query(`INSERT INTO settings(key, category, value, updated_by) VALUES('security.maintenance_mode','security',$1::jsonb,'restore')
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [JSON.stringify(on)]);
  invalidateCache();
}

/**
 * Restore a backup file produced by runDbBackup. DESTRUCTIVE: the dump is
 * created with --clean/--if-exists, so psql drops existing objects first.
 * SUPER_ADMIN + fresh MFA step-up + explicit confirm_file match required
 * (enforced by the route). Safety properties added here:
 *  - a pre-restore safety dump of the CURRENT database is taken first
 *    (restore aborts if it fails; retention pruning is skipped for it);
 *  - an exclusive ops lock prevents concurrent backup/restore;
 *  - maintenance mode is enabled for the duration (non-admin API -> 503)
 *    and the prior setting restored afterwards;
 *  - the password travels via PGPASSWORD env, never argv.
 * `targetDb` exists for scratch-database verification drills.
 */
export async function runDbRestore(fileName: string, opts: { targetDb?: string; skipSafetyDump?: boolean } = {}) {
  const cfg = getBackupConfig();
  const safe = path.basename(String(fileName || ''));
  const known = listBackupFiles().find((f: any) => f.name === safe);
  if (!known) throw Object.assign(new Error('Backup file not found in the backup directory'), { status: 404 });
  const lockHolder = await acquireOpsLock('backup_restore_ops', 30);
  if (!lockHolder) throw Object.assign(new Error('Another backup or restore operation is in progress'), { status: 409 });
  let tmpFile: string | null = null;
  let priorMaintenance: any = null;
  let safetyBackup: string | null = null;
  try {
    if (!opts.skipSafetyDump) {
      const safety = await runDbBackup('pre-restore', { skipRetention: true });
      if (!safety.ok) {
        throw Object.assign(new Error(`Pre-restore safety backup failed (${(safety as any).message || 'unknown'}); restore aborted`), { status: 503 });
      }
      safetyBackup = (safety as any).backup?.name || null;
    }
    // Maintenance mode during the destructive window (restored in finally).
    priorMaintenance = await getCached('security.maintenance_mode', false).catch(() => false);
    if (!priorMaintenance) await setMaintenanceMode(true);

    let src = known.path as string;
    let sqlBuf: Buffer;
    if (safe.endsWith('.enc')) {
      if (!cfg.passphrase) throw Object.assign(new Error('BACKUP_ENCRYPTION_PASSPHRASE is not configured; cannot decrypt'), { status: 503 });
      const enc = fs.readFileSync(src);
      if (!isEncryptedBackup(enc)) throw new Error('Backup header is invalid');
      sqlBuf = decryptBuffer(enc, cfg.passphrase);
    } else {
      sqlBuf = fs.readFileSync(src);
    }
    // Split the Mongo section at Buffer level and stream-sanitize line by
    // line: converting a >512MB dump to a JS string throws
    // "Cannot create a string longer than 0x1fffffe8 characters".
    const markerBuf = Buffer.from(MONGO_SECTION_MARKER, 'utf8');
    const markerIdx = sqlBuf.indexOf(markerBuf);
    const sqlEnd = markerIdx >= 0 ? markerIdx : sqlBuf.length;
    const mongoJson = markerIdx >= 0 ? (sqlBuf.subarray(markerIdx + markerBuf.length).toString('utf8').trim() || null) : null;
    tmpFile = path.join(backupsDir(), `.restore-${Date.now()}.sql`);
    await new Promise<void>((resolve, reject) => {
      const ws = fs.createWriteStream(tmpFile!, { mode: 0o600 });
      ws.on('error', reject);
      ws.on('finish', resolve);
      let start = 0;
      const pump = () => {
        while (start < sqlEnd) {
          let nl = sqlBuf.indexOf(0x0a, start);
          if (nl < 0 || nl > sqlEnd) nl = sqlEnd;
          const line = sqlBuf.subarray(start, nl).toString('utf8');
          const hadNewline = nl < sqlEnd;
          // Advance BEFORE any drain-wait: returning without advancing here
          // re-wrote the same line after 'drain', duplicating dump lines
          // (caught live: "column paid_amount specified more than once").
          start = nl + 1;
          if (isSanitizedDumpLine(line)) {
            // Single write including the separator: splitting line/newline
            // across a drain wait lost the newline and joined COPY rows.
            if (!ws.write(hadNewline ? `${line}\n` : line)) { ws.once('drain', pump); return; }
          }
        }
        ws.end();
      };
      pump();
    });
    src = tmpFile;
    const pg = pgConnectionParts(opts.targetDb);
    const r = await run('psql', [...pg.args, '-v', 'ON_ERROR_STOP=1', '-f', src], 600000, pg.env);
    if (!r.ok) {
      await recordBackupRun({ trigger: 'restore', ok: false, file_name: safe, message: 'restore failed', detail: String(r.stderr || '').slice(0, 500) });
      return { ok: false as const, message: 'Restore failed (psql unavailable or dump incompatible)', detail: String(r.stderr || '').slice(0, 500), safety_backup: safetyBackup };
    }
    // Replay the GenieACS MongoDB section (if present) after PostgreSQL.
    // Skipped for scratch-target drills (opts.targetDb) to avoid touching the
    // live GenieACS database while verifying the SQL path.
    const mongo: any = { present: !!mongoJson, skipped_scratch_target: !!opts.targetDb };
    if (mongoJson && !opts.targetDb) {
      try {
        const mr = await restoreGenieacsMongo(mongoJson);
        mongo.restored = true;
        mongo.collections = mr.collections;
        mongo.note = 'Restart the GenieACS container (docker compose --profile acs restart genieacs) so it resyncs from MongoDB.';
      } catch (e: any) {
        mongo.restored = false;
        mongo.error = String(e?.message || e).slice(0, 300);
      }
    }
    await recordBackupRun({ trigger: 'restore', ok: true, file_name: safe, message: 'restore completed', detail: JSON.stringify({ mongo, safety_backup: safetyBackup }) });
    return { ok: true as const, restored: safe, safety_backup: safetyBackup, mongo };
  } finally {
    if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
    if (priorMaintenance === false) await setMaintenanceMode(false).catch(() => {});
    await releaseOpsLock('backup_restore_ops', lockHolder).catch(() => {});
  }
}

async function tryAcquireBackupLock(minutes = 30) {
  const name = 'backup_scheduler';
  const holder = `api-${process.pid}-${Date.now()}`;
  const r = await pool.query(`INSERT INTO billing_scheduler_locks(name, locked_until, holder, updated_at)
    VALUES($1, now() + ($2 || ' minutes')::interval, $3, now())
    ON CONFLICT (name) DO UPDATE SET locked_until = EXCLUDED.locked_until, holder = EXCLUDED.holder, updated_at = now()
      WHERE billing_scheduler_locks.locked_until <= now()
    RETURNING name`, [name, String(minutes), holder]);
  return r.rowCount === 1;
}

export function startBackupScheduler() {
  if (LITE_MODE) { console.log('[BackupScheduler] disabled in lite mode (manual backups still available)'); return; }
  const cfg = getBackupConfig();
  if (!cfg.enabled) { console.log('[BackupScheduler] disabled (set BACKUP_SCHEDULE_ENABLED=true to enable)'); return; }
  const intervalMs = cfg.hours * 3600 * 1000;
  console.log(`[BackupScheduler] enabled every ${cfg.hours}h, retention ${cfg.retentionCount} files / ${cfg.retentionDays} days`);
  const runOnce = async () => {
    try {
      await withSchedulerRun('backup-scheduler', async () => {
        if (!(await tryAcquireBackupLock(Math.max(10, Math.min(55, cfg.hours*60 - 5))))) return { skipped: 'lock' };
        if (await opsLockHeld()) return { skipped: 'restore-in-progress' };
        const res = await runDbBackup('scheduled');
        if (res.ok) {
          console.log(`[BackupScheduler] backup ok: ${res.backup?.name} (${res.backup?.size} bytes), pruned=${res.retention?.deleted}`);
          return { ok: true, file: res.backup?.name, pruned: res.retention?.deleted };
        }
        const fail: any = res;
        console.error('[BackupScheduler] backup failed:', fail.message, fail.detail || '');
        await emitNocAlert({ severity: 'CRITICAL', source: 'BACKUP', title: 'Scheduled backup failed', message: String(fail.message || 'Backup failed'), details: { detail: fail.detail || null } }).catch(() => {});
        throw new Error(String(fail.message || 'Backup failed'));
      });
    } catch (e:any) { console.error('[BackupScheduler] error', e.message); }
  };
  registerQueueHandler('ops', 'db-backup', runOnce);
  if (isQueuesActive()) {
    void scheduleRecurringJob('ops', 'sched:db-backup', 'db-backup', intervalMs);
    return;
  }
  setTimeout(runOnce, 60 * 1000);
  setInterval(runOnce, intervalMs);
}

// Redis health via the official client (no redis-cli binary needed in the container)
async function redisPing(): Promise<{ ok: boolean | null; detail?: string; version?: string }> {
  if (LITE_MODE) return { ok: null, detail: 'disabled in lite mode' };
  const client = createClient({
    socket: {
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6379),
      connectTimeout: 2000,
      reconnectStrategy: () => false,
    },
    ...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
  });
  client.on('error', () => {});
  try {
    await client.connect();
    const pong = await Promise.race([
      client.ping(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('redis ping timeout')), 3000)),
    ]);
    let version: string | undefined;
    try {
      const info = await client.info('server');
      const m = info.match(/redis_version:([^\r\n]+)/);
      if (m) version = m[1];
    } catch {}
    return pong === 'PONG' ? { ok: true, ...(version ? { version } : {}) } : { ok: false, detail: String(pong) };
  } finally {
    try { await client.quit(); } catch { try { client.disconnect(); } catch {} }
  }
}

router.get('/health', asyncHandler(async (_req, res) => {
  // Public probe payload: booleans only. Sizing/version detail lives behind
  // /diagnostics (admin), so an unauthenticated caller learns nothing useful.
  const checks: any = { api: { ok: true }, db: { ok: false }, redis: { ok: null }, disk: { ok: null }, memory: { ok: true }, time: new Date().toISOString() };
  try { await pool.query('SELECT 1'); checks.db = { ok: true }; } catch { checks.db = { ok: false }; }
  try {
    const redis = await redisPing();
    // Existing health UI treats null as "N/A" rather than a failed service.
    checks.redis = redis.ok === null ? null : { ok: !!redis.ok };
  } catch { checks.redis = { ok: false }; }
  try {
    if (typeof (fs as any).statfsSync === 'function') {
      const stat = (fs as any).statfsSync('/');
      const total = stat.bsize * stat.blocks; const free = stat.bsize * stat.bfree;
      checks.disk = { ok: free/total > 0.05 };
    } else {
      checks.disk = { ok: null, note: 'statfs not available in this runtime' };
    }
  } catch { checks.disk = { ok: null, note: 'disk check unavailable' }; }
  const ok = checks.api.ok && checks.db.ok;
  // Keep the payload for the UI, but fail the HTTP status too so probes and
  // load balancers do not treat an unhealthy service as healthy.
  res.status(ok ? 200 : 503).json({ ok, checks });
}));

router.get('/diagnostics', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  const [tables, subs, invoices, schedStatus, schedMetrics] = await Promise.all([
    pool.query(`SELECT relname as table, n_live_tup::bigint as rows FROM pg_stat_user_tables ORDER BY n_live_tup DESC NULLS LAST LIMIT 50`).catch(()=>({ rows: [] as any[] })),
    pool.query(`SELECT status, COUNT(*)::int as count FROM subscribers GROUP BY status`).catch(()=>({ rows: [] as any[] })),
    pool.query(`SELECT status, COUNT(*)::int as count, COALESCE(SUM(due_amount),0)::numeric(12,2) as due FROM invoices GROUP BY status`).catch(()=>({ rows: [] as any[] })),
    getSchedulerStatus().catch(()=>({ jobs: [], backoff: [] })),
    getSchedulerMetrics().catch(()=>[]),
  ]);
  res.json({ ok: true, version: 'phase-6', uptime_sec: Math.floor(process.uptime()), tables: tables.rows, subscribers: subs.rows, invoices: invoices.rows, schedulers: { ...schedStatus, metrics: schedMetrics }, env: { node: process.version, platform: process.platform } });
}));

router.get('/backups', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  const dir = backupsDir();
  const files = listBackupFiles(dir).map((f:any)=>({ name:f.name, size:f.size, created_at:f.created_at, encrypted: !!f.encrypted }));
  const cfg = getBackupConfig();
  const runs = await pool.query('SELECT * FROM backup_runs ORDER BY created_at DESC LIMIT 20').catch(()=>({rows:[]}));
  const last = runs.rows[0] || null;
  res.json({ ok: true, dir, files, runs: runs.rows, last_run: last, config: { enabled: cfg.enabled, schedule_hours: cfg.hours, retention_count: cfg.retentionCount, retention_days: cfg.retentionDays, encryption_configured: cfg.encryptionConfigured, offsite_configured: !!cfg.offsiteDir } });
}));

router.post('/backups/run', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  if (await opsLockHeld()) return res.status(409).json({ ok: false, message: 'A restore is in progress; backup paused until it finishes' });
  const result = await runDbBackup('manual');
  if (!result.ok) { const fail: any = result; return res.status(500).json({ ok: false, message: fail.message, detail: fail.detail }); }
  res.json({ ok: true, backup: result.backup, retention: result.retention });
}));

/**
 * Destructive restore. SUPER_ADMIN + MFA step-up + confirm:true +
 * confirm_file must equal the exact backup filename. There is deliberately
 * no bulk/auto restore path.
 */
router.post('/backups/restore', asyncHandler(async (req, res) => {
  const user = (req as any).user;
  if (!user || String(user.role) !== 'SUPER_ADMIN') return res.status(403).json({ ok: false, message: 'Restore requires SUPER_ADMIN' });
  if (!await stepUpSatisfied(req, user)) return res.status(403).json({ ok: false, message: 'MFA step-up required to restore a backup', step_up_required: true });
  const b = req.body || {};
  const file = String(b.file || '').trim();
  if (!file || b.confirm !== true || String(b.confirm_file || '') !== file) {
    return res.status(400).json({ ok: false, message: 'Restore requires { file, confirm: true, confirm_file: <same filename> }' });
  }
  try {
    const result = await runDbRestore(file);
    await auditLog({ ...reqActor(req), action: 'BACKUP_RESTORE', entity_type: 'backup', entity_id: file, details: { ok: result.ok } });
    if (!result.ok) return res.status(500).json(result);
    res.json({ ok: true, restored: (result as any).restored });
  } catch (e: any) {
    const status = Number(e?.status || 500);
    res.status(status).json({ ok: false, message: String(e?.message || 'restore failed') });
  }
}));

router.get('/alerts', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
  const r = await pool.query('SELECT * FROM noc_alerts ORDER BY created_at DESC LIMIT $1', [limit]).catch(()=>({rows:[]}));
  const unread = await pool.query('SELECT COUNT(*)::int AS c FROM noc_alerts WHERE acknowledged=false').catch(()=>({rows:[{c:0}]}));
  res.json({ ok: true, data: r.rows, unread: unread.rows[0]?.c || 0 });
}));

router.post('/alerts/ack-all', asyncHandler(async (req: any, res) => {
  if (!requireAdmin(req, res)) return;
  const who = String(req.user?.email || req.user?.id || 'admin');
  const r = await pool.query(
    `UPDATE noc_alerts SET acknowledged=true, acknowledged_at=now(), acknowledged_by=$1 WHERE acknowledged=false`,
    [who]
  ).catch(() => ({ rowCount: 0 }));
  res.json({ ok: true, updated: r.rowCount || 0 });
}));

router.post('/alerts/:id/ack', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  const who = String((req as any).user?.email || (req as any).user?.id || 'admin');
  const r = await pool.query(
    `UPDATE noc_alerts SET acknowledged=true, acknowledged_at=now(), acknowledged_by=$2 WHERE id=$1 RETURNING *`,
    [req.params.id, who]
  ).catch(()=>({rows:[]}));
  if (!r.rows[0]) return res.status(404).json({ ok: false, message: 'Alert not found' });
  res.json({ ok: true, data: r.rows[0] });
}));

router.get('/notifications', asyncHandler(async (req: any, res) => {
  if (!requireStaff(req, res)) return;
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
  const r = await pool.query('SELECT * FROM system_notifications ORDER BY created_at DESC LIMIT $1', [limit]).catch(() => ({ rows: [] }));
  const unread = await pool.query("SELECT COUNT(*)::int AS c FROM system_notifications WHERE read_at IS NULL").catch(() => ({ rows: [{ c: 0 }] }));
  res.json({ ok: true, data: r.rows, unread: unread.rows[0]?.c || 0 });
}));

router.post('/notifications/read-all', asyncHandler(async (req: any, res) => {
  if (!requireStaff(req, res)) return;
  const r = await pool.query(`UPDATE system_notifications SET read_at = now() WHERE read_at IS NULL`);
  res.json({ ok: true, updated: r.rowCount || 0 });
}));

router.post('/notifications/:id/read', asyncHandler(async (req: any, res) => {
  if (!requireStaff(req, res)) return;
  const r = await pool.query(`UPDATE system_notifications SET read_at=COALESCE(read_at, now()) WHERE id=$1 RETURNING *`, [req.params.id]).catch(() => ({ rows: [] }));
  if (!r.rows[0]) return res.status(404).json({ ok: false, message: 'Notification not found' });
  res.json({ ok: true, data: r.rows[0] });
}));

router.get('/billing-health', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.json(await getBillingHealth());
}));

router.get('/schedulers', asyncHandler(async (req, res) => {
  if (!requireAdmin(req,res)) return;
  const [status, metrics, queues] = await Promise.all([
    getSchedulerStatus(),
    getSchedulerMetrics(),
    getQueuesOverview().catch(() => ({ active: false, queues: [] })),
  ]);
  res.json({ ok: true, ...status, metrics, queues });
}));

router.get('/queues', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const overview = await getQueuesOverview();
  res.json({ ok: true, redis_ready: isRedisReady(), ...overview });
}));

router.post('/queues/:name/retry', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.params.name || '').toLowerCase() as QueueName;
  if (!['billing', 'network', 'messaging', 'ops'].includes(name)) {
    return res.status(400).json({ ok: false, message: 'Unknown queue name' });
  }
  const out = await retryFailedJobs(name);
  res.json(out);
}));

router.get('/migrations', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const rows = await getMigrationStatus();
  res.json({ ok: true, data: rows });
}));

router.get('/security-status', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const s = getSecurityStatus();
  res.json({ ok: true, status: s });
}));

/**
 * Re-encrypt stored secrets under the active SECRETS_ENCRYPTION key.
 *
 * Rotation procedure: add the new key to SECRETS_ENCRYPTION_KEYS, set
 * SECRETS_ENCRYPTION_ACTIVE_KEY_ID to the new id, restart the API, then call
 * this endpoint (optionally with `{ "dry_run": true }` first). Keep the old
 * key in the ring until the response reports no errors.
 */
router.post('/rotate-secrets', asyncHandler(async (req, res) => {
  const user = (req as any).user;
  if (!user || String(user.role) !== 'SUPER_ADMIN') {
    return res.status(403).json({ ok: false, message: 'Secret rotation requires SUPER_ADMIN' });
  }
  if (!await stepUpSatisfied(req, user)) {
    return res.status(403).json({ ok: false, message: 'MFA step-up required to rotate secrets', step_up_required: true });
  }
  if (!isSecretsEncryptionConfigured()) {
    return res.status(400).json({ ok: false, message: 'SECRETS_ENCRYPTION_KEYS is not configured; refusing to rotate with the demo key' });
  }
  if (!isActiveSecretKeyAvailable()) {
    return res.status(400).json({ ok: false, message: 'SECRETS_ENCRYPTION_ACTIVE_KEY_ID is not present in SECRETS_ENCRYPTION_KEYS' });
  }

  const dryRun = req.body?.dry_run === true || String(req.body?.dry_run) === 'true';
  const includeKyc = req.body?.include_kyc !== false && String(req.body?.include_kyc) !== 'false';

  const report = await rotateStoredSecrets({ dryRun });
  let kyc: { encrypted: number; reencrypted: number } | null = null;

  if (includeKyc && !dryRun) {
    try {
      kyc = await migrateKycFileEncryption();
    } catch (e: any) {
      report.errors.push({ table: 'kyc_documents', message: String(e?.message || e).slice(0, 300) });
    }
  }

  await auditLog({
    ...reqActor(req),
    action: dryRun ? 'SECRETS_ROTATE_DRY_RUN' : 'SECRETS_ROTATE',
    entity_type: 'security',
    details: {
      active_key_id: getActiveSecretKeyId(),
      dry_run: dryRun,
      include_kyc: includeKyc,
      rotated: report.rotated,
      errors: report.errors,
      kyc,
    },
  });

  res.json({
    ok: report.errors.length === 0,
    active_key_id: report.active_key_id,
    dry_run: dryRun,
    rotated: report.rotated,
    errors: report.errors,
    kyc,
  });
}));

const APP_ROOT = process.env.APP_ROOT || '/app';
const UPDATE_REPO = process.env.UPDATE_GITHUB_REPO || 'sarifulshikder/izandesk';
const UPDATE_LOG_PATH = '/tmp/izandesk-self-update.log';
const UPDATE_BACKUP_PATH = process.env.UPDATE_BACKUP_PATH || path.join(APP_ROOT, '.update-rollback.tar.gz');
const UPDATE_MAX_BUNDLE_BYTES = Math.max(10 * 1024 * 1024, Number(process.env.UPDATE_MAX_BUNDLE_BYTES || 400 * 1024 * 1024));
const UPDATE_ALLOW_HTTP = /^(1|true|yes)$/i.test(String(process.env.UPDATE_ALLOW_HTTP || ''));
const GITHUB_CACHE_TTL_MS = 60_000;

let updateApplying = false;
const ghCommitCache = new Map<string, { at: number; data: any }>();
let ghReleaseCache: { at: number; data: any } | null = null;

function canSelfUpdate() {
  // Only meaningful inside the router appliance (supervisord + /app mount).
  return fs.existsSync('/etc/supervisor/supervisord.conf') && fs.existsSync(APP_ROOT);
}

function githubHeaders() {
  const h: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'izandesk-updater',
  };
  const token = String(process.env.UPDATE_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

function allowedUpdateHosts(): string[] {
  const out = new Set<string>(['github.com', 'api.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
  const extra = String(process.env.UPDATE_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const h of extra) out.add(h);
  const envDefault = String(process.env.UPDATE_BUNDLE_URL || '').trim();
  if (envDefault) {
    try { out.add(new URL(envDefault).hostname.toLowerCase()); } catch {}
  }
  return [...out];
}

function isPrivateHost(hostname: string) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1') return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateUpdateBundleUrl(raw: string): { ok: boolean; url?: URL; error?: string } {
  let u: URL;
  try { u = new URL(String(raw || '').trim()); } catch { return { ok: false, error: 'Invalid bundle URL' }; }
  if (u.protocol !== 'https:' && !(UPDATE_ALLOW_HTTP && u.protocol === 'http:')) {
    return { ok: false, error: 'Only https:// bundle URLs are allowed' };
  }
  const host = u.hostname.toLowerCase();
  const explicit = String(process.env.UPDATE_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (isPrivateHost(host) && !explicit.includes(host)) {
    return { ok: false, error: `Refusing private/loopback bundle host "${host}"` };
  }
  const allow = allowedUpdateHosts();
  const okHost = allow.includes(host) || host.endsWith('.githubusercontent.com') || host.endsWith('.github.com');
  if (!okHost) {
    return { ok: false, error: `Bundle host "${host}" is not in the allowed list (${allow.join(', ')})` };
  }
  return { ok: true, url: u };
}

async function fetchWithValidatedRedirects(initialUrl: string, timeoutMs: number, headers: Record<string, string> = {}) {
  let cur = initialUrl;
  for (let hop = 0; hop < 6; hop++) {
    const v = validateUpdateBundleUrl(cur);
    if (!v.ok || !v.url) throw new Error(v.error || 'Invalid bundle URL');
    const r = await fetch(v.url.toString(), {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    } as any);
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get('location');
      if (!loc) throw new Error(`Redirect (${r.status}) missing Location header`);
      cur = new URL(loc, v.url).toString();
      continue;
    }
    return { res: r, finalUrl: v.url.toString() };
  }
  throw new Error('Too many redirects while downloading update bundle');
}

async function downloadBundleToFile(url: string, destPath: string, maxBytes: number, timeoutMs: number) {
  const { res, finalUrl } = await fetchWithValidatedRedirects(url, timeoutMs, { 'user-agent': 'izandesk-updater' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const cl = Number(res.headers.get('content-length') || 0);
  if (cl > maxBytes) throw new Error(`Bundle exceeds maximum allowed size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
  if (!res.body) throw new Error('Download response had no body');
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(destPath);
  const reader = (res.body as any).getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) throw new Error(`Bundle exceeds maximum allowed size (${Math.round(maxBytes / 1024 / 1024)} MB)`);
      hash.update(chunk);
      if (!out.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          out.once('drain', resolve);
          out.once('error', reject);
        });
      }
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => err ? reject(err) : resolve()));
  } catch (e) {
    out.destroy();
    throw e;
  }
  if (total < 100) throw new Error('Downloaded file too small');
  return { bytes: total, sha256: hash.digest('hex'), finalUrl };
}

function parseSha256Text(text: string): string | null {
  const m = String(text || '').trim().match(/^([0-9a-f]{64})(?:\s|$)/i);
  return m ? m[1].toLowerCase() : null;
}

function readBuildInfo(appRoot: string): { version: string | null; base_version: string | null; commit: string | null; built_at: string | null; run_url: string | null; tag: string | null } {
  let pkgVersion: string | null = null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    pkgVersion = pkg?.version || null;
  } catch {}
  let info: any = null;
  try {
    const p = path.join(appRoot, '.build-info.json');
    if (fs.existsSync(p)) info = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  let commit: string | null = info?.commit ? String(info.commit).trim() : null;
  for (const p of [path.join(appRoot, '.git-commit'), path.join(appRoot, 'VERSION')]) {
    try {
      if (!commit && fs.existsSync(p)) { commit = fs.readFileSync(p, 'utf8').trim() || null; }
    } catch {}
  }
  const baseVersion = info?.base_version || pkgVersion || null;
  const displayVersion = info?.version || (baseVersion && commit ? `${baseVersion}+${commit.slice(0, 7)}` : baseVersion);
  return {
    version: displayVersion,
    base_version: baseVersion,
    commit,
    built_at: info?.built_at || null,
    run_url: info?.run_url || null,
    tag: info?.tag || null,
  };
}

function readLastUpdateLog(): string | null {
  try {
    if (!fs.existsSync(UPDATE_LOG_PATH)) return null;
    const raw = fs.readFileSync(UPDATE_LOG_PATH, 'utf8');
    return raw.length > 2048 ? raw.slice(-2048) : raw;
  } catch { return null; }
}

function spawnServiceRestart() {
  setTimeout(() => {
    try {
      const helper = spawn(
        '/bin/sh',
        ['-c', `sleep 1; supervisorctl restart web caddy api >${UPDATE_LOG_PATH} 2>&1`],
        { detached: true, stdio: 'ignore' },
      );
      helper.unref();
    } catch {}
  }, 300);
}

async function latestGithubCommit(ref = 'master', force = false) {
  const cached = ghCommitCache.get(ref);
  if (!force && cached && Date.now() - cached.at < GITHUB_CACHE_TTL_MS) return cached.data;
  const url = `https://api.github.com/repos/${UPDATE_REPO}/commits/${encodeURIComponent(ref)}`;
  const r = await fetch(url, { headers: githubHeaders(), signal: AbortSignal.timeout(10_000) } as any);
  if (!r.ok) throw new Error(`GitHub API ${r.status}`);
  const j: any = await r.json();
  const data = { sha: String(j.sha || ''), message: String(j.commit?.message || '').split('\n')[0], date: j.commit?.committer?.date || null, url: j.html_url || null };
  ghCommitCache.set(ref, { at: Date.now(), data });
  return data;
}

async function latestBundleRelease(force = false) {
  if (!force && ghReleaseCache && Date.now() - ghReleaseCache.at < GITHUB_CACHE_TTL_MS) return ghReleaseCache.data;
  const url = `https://api.github.com/repos/${UPDATE_REPO}/releases/tags/app-latest`;
  const r = await fetch(url, { headers: githubHeaders(), signal: AbortSignal.timeout(10_000) } as any);
  if (!r.ok) throw new Error(`GitHub release API ${r.status}`);
  const j: any = await r.json();
  const body = String(j.body || '');
  const m = body.match(/Built from master commit\s+([0-9a-f]{7,40})/i);
  const sha = m?.[1] || null;
  const assets = Array.isArray(j.assets) ? j.assets : [];
  const asset = assets.find((a: any) => String(a?.name || '') === 'izandesk-app-bundle.tar.gz') || null;
  const shaAsset = assets.find((a: any) => String(a?.name || '') === 'izandesk-app-bundle.sha256') || null;
  const data = {
    tag: String(j.tag_name || 'app-latest'),
    published_at: j.published_at || null,
    release_url: j.html_url || null,
    bundle_commit: sha,
    bundle_url: asset?.browser_download_url || null,
    sha256_url: shaAsset?.browser_download_url || null,
    size_bytes: asset?.size ?? null,
    asset_updated_at: asset?.updated_at || null,
  };
  ghReleaseCache = { at: Date.now(), data };
  return data;
}

router.get('/update', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const force = ['1', 'true', 'yes'].includes(String(req.query.force || '').toLowerCase());
  const info = readBuildInfo(APP_ROOT);
  const currentCommit = info.commit;
  let latest: any = null;
  let latestError: string | null = null;
  try { latest = await latestGithubCommit(String(req.query.ref || 'master'), force); } catch (e: any) { latestError = String(e?.message || e); }
  let bundleRelease: any = null;
  let bundleReleaseError: string | null = null;
  try { bundleRelease = await latestBundleRelease(force); } catch (e: any) { bundleReleaseError = String(e?.message || e); }
  const bundleUrlDefault = process.env.UPDATE_BUNDLE_URL || bundleRelease?.bundle_url || `https://github.com/${UPDATE_REPO}/releases/download/app-latest/izandesk-app-bundle.tar.gz`;
  const latestSha = String(latest?.sha || '').trim();
  const current = String(currentCommit || '').trim();
  const bundleSha = String(bundleRelease?.bundle_commit || '').trim();
  const bundleMatchesLatest = !!(latestSha && bundleSha && (latestSha === bundleSha || latestSha.startsWith(bundleSha) || bundleSha.startsWith(latestSha)));
  const bundleMatchesCurrent = !!(current && bundleSha && (current === bundleSha || current.startsWith(bundleSha) || bundleSha.startsWith(current)));
  const isLatest = !!(latestSha && current && (latestSha === current || latestSha.startsWith(current) || current.startsWith(latestSha)));
  const updateState = !latestSha ? 'unknown' : (!current ? 'unknown' : (isLatest ? 'latest' : (bundleSha && !bundleMatchesLatest ? 'bundle_building' : 'update_available')));
  res.json({
    ok: true,
    can_self_update: canSelfUpdate(),
    update_in_progress: updateApplying,
    rollback_available: fs.existsSync(UPDATE_BACKUP_PATH),
    app_root: APP_ROOT,
    repo: UPDATE_REPO,
    version: info.version,
    base_version: info.base_version,
    built_at: info.built_at,
    build_run_url: info.run_url,
    current_commit: currentCommit,
    latest,
    latest_error: latestError,
    bundle_release: bundleRelease,
    bundle_release_error: bundleReleaseError,
    bundle_matches_latest: bundleMatchesLatest,
    bundle_matches_current: bundleMatchesCurrent,
    is_latest: isLatest,
    update_state: updateState,
    bundle_url_default: bundleUrlDefault,
    last_update_log: readLastUpdateLog(),
    note: 'Push to master auto-builds the update bundle (GitHub Actions, ~1-3 min). Then press Apply Update here. Image/base updates remain a manual tar import.',
  });
}));

router.post('/update/apply', asyncHandler(async (req, res) => {
  const user = (req as any).user;
  if (!user || String(user.role) !== 'SUPER_ADMIN') return res.status(403).json({ ok: false, message: 'Self-update requires SUPER_ADMIN' });
  if (!await stepUpSatisfied(req, user)) return res.status(403).json({ ok: false, message: 'MFA step-up required', step_up_required: true });
  if (!canSelfUpdate()) return res.status(400).json({ ok: false, message: 'Self-update is only available on the router appliance (supervisord + /app mount).' });
  if (updateApplying) return res.status(409).json({ ok: false, message: 'Another update is already in progress. Please wait for it to finish.' });

  const bundleUrl = String(req.body?.url || '').trim();
  if (!bundleUrl) return res.status(400).json({ ok: false, message: 'url is required (https URL to a prebuilt app bundle .tar.gz)' });
  const checked = validateUpdateBundleUrl(bundleUrl);
  if (!checked.ok || !checked.url) return res.status(400).json({ ok: false, message: checked.error || 'Invalid bundle URL' });

  const explicitSha = String(req.body?.sha256 || '').trim().toLowerCase();
  if (explicitSha && !/^[0-9a-f]{64}$/.test(explicitSha)) {
    return res.status(400).json({ ok: false, message: 'sha256 must be a 64-character hex string' });
  }
  const skipChecksum = req.body?.skip_checksum === true;

  updateApplying = true;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'iz-update-'));
  const tarPath = path.join(work, 'bundle.tar.gz');
  const extractDir = path.join(work, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });
  try {
    const dl = await downloadBundleToFile(checked.url.toString(), tarPath, UPDATE_MAX_BUNDLE_BYTES, 120_000);

    // SHA-256 verification: explicit sha256, explicit sha256_url, or release asset checksum.
    let expectedSha: string | null = explicitSha || null;
    let checksumSource: string | null = explicitSha ? 'request' : null;
    if (!expectedSha && !skipChecksum) {
      let shaUrl = String(req.body?.sha256_url || '').trim();
      if (!shaUrl) {
        const rel = await latestBundleRelease(true).catch(() => null);
        if (rel?.sha256_url && (rel.bundle_url === bundleUrl || /\/releases\/download\/app-latest\/izandesk-app-bundle\.tar\.gz$/i.test(bundleUrl))) {
          shaUrl = rel.sha256_url;
        }
      }
      if (shaUrl) {
        const { res: sr } = await fetchWithValidatedRedirects(shaUrl, 15_000, { 'user-agent': 'izandesk-updater' });
        if (!sr.ok) throw new Error(`Checksum download failed: HTTP ${sr.status}`);
        expectedSha = parseSha256Text(await sr.text());
        if (!expectedSha) throw new Error('Checksum file did not contain a valid SHA-256 digest');
        checksumSource = shaUrl;
      }
    }
    if (expectedSha && dl.sha256 !== expectedSha) {
      throw new Error(`SHA-256 checksum mismatch (expected ${expectedSha.slice(0, 12)}…, got ${dl.sha256.slice(0, 12)}…)`);
    }

    // Validate tar entries before extraction to reject path traversal / absolute paths.
    const list = await run('tar', ['-tzf', tarPath], 60_000);
    if (!list.ok) throw new Error(`Invalid archive: ${list.stderr || list.stdout}`);
    for (const line of list.stdout.split('\n')) {
      const entry = line.trim();
      if (!entry) continue;
      if (entry.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(entry)) {
        throw new Error(`Unsafe archive path rejected: ${entry}`);
      }
    }

    // extract
    const ex = await run('tar', ['-xzf', tarPath, '-C', extractDir], 120_000);
    if (!ex.ok) throw new Error(`Extract failed: ${ex.stderr || ex.stdout}`);

    // determine source root (allow bundle to contain a single top-level dir)
    let src = extractDir;
    const entries = fs.readdirSync(extractDir).filter(n => n !== '.' && n !== '..');
    if (entries.length === 1) {
      const maybe = path.join(extractDir, entries[0]);
      try { if (fs.statSync(maybe).isDirectory()) src = maybe; } catch {}
    }
    if (!fs.existsSync(path.join(src, 'apps')) && !fs.existsSync(path.join(src, 'package.json'))) {
      throw new Error('Bundle does not look like an IzanDesk app root (missing apps/ or package.json)');
    }

    // Save a lightweight rollback snapshot before overwriting /app.
    let rollbackBackupCreated = false;
    try {
      const bk = await run('sh', ['-lc', `
set -e
DST="$1"; OUT="$2"; ITEMS=""
for p in .git-commit .build-info.json package.json apps/api/dist apps/web/.next/standalone/apps/web/.next apps/web/.next/static; do
  if [ -e "$DST/$p" ]; then ITEMS="$ITEMS $p"; fi
done
if [ -n "$ITEMS" ]; then tar -C "$DST" -czf "$OUT" $ITEMS; fi
`, '--', APP_ROOT, UPDATE_BACKUP_PATH], 90_000);
      rollbackBackupCreated = bk.ok && fs.existsSync(UPDATE_BACKUP_PATH);
    } catch {}

    // copy over /app preserving node_modules, runtime data, and env/secret files
    const copy = await run('sh', ['-lc', `
set -e
SRC="$1"; DST="$2"
mkdir -p "$DST"
tar -C "$SRC" \
  --exclude='./node_modules' \
  --exclude='./apps/api/node_modules' \
  --exclude='./apps/web/node_modules' \
  --exclude='./apps/api/uploads' \
  --exclude='./data' \
  --exclude='./backups' \
  --exclude='./.env' \
  --exclude='./.env.*' \
  --exclude='./apps/*/.env' \
  --exclude='./apps/*/.env.*' \
  --exclude='./.update-rollback.tar.gz' \
  -cf - . | tar -C "$DST" -xf -
# commit and build metadata markers: prefer the ones shipped inside the bundle
if [ -f "$SRC/.git-commit" ]; then
  cat "$SRC/.git-commit" > "$DST/.git-commit" 2>/dev/null || true
elif [ -n "$3" ]; then
  echo "$3" > "$DST/.git-commit" || true
fi
if [ -f "$SRC/.build-info.json" ]; then
  cp -f "$SRC/.build-info.json" "$DST/.build-info.json" 2>/dev/null || true
fi
# Refresh Next.js standalone build outputs so served HTML/RSC and chunks stay in sync.
WEB="$DST/apps/web"
ST="$WEB/.next/standalone/apps/web/.next"
if [ -d "$WEB/.next" ]; then
  mkdir -p "$ST"
  if [ -d "$WEB/.next/static" ]; then
    rm -rf "$ST/static"
    cp -R "$WEB/.next/static" "$ST/static"
  fi
  if [ -d "$WEB/.next/server" ]; then
    rm -rf "$ST/server"
    cp -R "$WEB/.next/server" "$ST/server"
  fi
  for f in BUILD_ID app-path-routes-manifest.json build-manifest.json app-build-manifest.json fallback-build-manifest.json images-manifest.json next-minimal-server.js.nft.json next-server.js.nft.json package.json prerender-manifest.json react-loadable-manifest.json required-server-files.json routes-manifest.json; do
    if [ -f "$WEB/.next/$f" ]; then cp -f "$WEB/.next/$f" "$ST/$f"; fi
  done
  rm -rf "$ST/cache" "$WEB/.next/cache" 2>/dev/null || true
fi
if [ -d "$WEB/public" ]; then
  rm -rf "$WEB/.next/standalone/apps/web/public"
  cp -R "$WEB/public" "$WEB/.next/standalone/apps/web/public"
fi
`, '--', src, APP_ROOT, String(req.body?.ref || req.body?.commit || '').slice(0, 120)], 180_000);
    if (!copy.ok) throw new Error(`Copy failed: ${copy.stderr || copy.stdout}`);

    let targetCommit: string | null = null;
    try { targetCommit = fs.readFileSync(path.join(APP_ROOT, '.git-commit'), 'utf8').trim() || null; } catch {}

    await auditLog({
      ...reqActor(req),
      action: 'SYSTEM_SELF_UPDATE_APPLY',
      entity_type: 'system',
      details: { url: bundleUrl, ref: req.body?.ref || null, target_commit: targetCommit, sha256: dl.sha256, checksum_verified: !!expectedSha, rollback_backup_created: rollbackBackupCreated },
    }).catch(() => {});

    const webIndex = path.join(APP_ROOT, 'apps/web/.next/standalone/apps/web/.next/server/app/index.html');
    let webIndexSample: string | null = null;
    let webIndexMtime: string | null = null;
    try {
      const html = fs.readFileSync(webIndex, 'utf8');
      webIndexSample = (html.match(/\/_next\/static\/chunks\/[^"\\]+/) || [null])[0];
      webIndexMtime = fs.statSync(webIndex).mtime.toISOString();
    } catch {}

    spawnServiceRestart();

    res.json({
      ok: true,
      message: 'Update applied. Services are restarting.',
      app_root: APP_ROOT,
      url: bundleUrl,
      target_commit: targetCommit,
      sha256: dl.sha256,
      bytes: dl.bytes,
      checksum_verified: !!expectedSha,
      checksum_source: checksumSource,
      rollback_backup_created: rollbackBackupCreated,
      web_index_sample: webIndexSample,
      web_index_mtime: webIndexMtime,
    });
  } finally {
    updateApplying = false;
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }
}));

router.post('/update/rollback', asyncHandler(async (req, res) => {
  const user = (req as any).user;
  if (!user || String(user.role) !== 'SUPER_ADMIN') return res.status(403).json({ ok: false, message: 'Rollback requires SUPER_ADMIN' });
  if (!await stepUpSatisfied(req, user)) return res.status(403).json({ ok: false, message: 'MFA step-up required', step_up_required: true });
  if (!canSelfUpdate()) return res.status(400).json({ ok: false, message: 'Rollback is only available on the router appliance (supervisord + /app mount).' });
  if (updateApplying) return res.status(409).json({ ok: false, message: 'Another update operation is already in progress.' });
  if (!fs.existsSync(UPDATE_BACKUP_PATH)) return res.status(404).json({ ok: false, message: 'No rollback snapshot is available.' });

  updateApplying = true;
  try {
    const restore = await run('tar', ['-xzf', UPDATE_BACKUP_PATH, '-C', APP_ROOT], 120_000);
    if (!restore.ok) throw new Error(`Rollback restore failed: ${restore.stderr || restore.stdout}`);
    await auditLog({ ...reqActor(req), action: 'SYSTEM_SELF_UPDATE_ROLLBACK', entity_type: 'system', details: { backup: UPDATE_BACKUP_PATH } }).catch(() => {});
    spawnServiceRestart();
    res.json({ ok: true, message: 'Rollback restored. Services are restarting.' });
  } finally {
    updateApplying = false;
  }
}));

function severityForLevel(level: any): 'info' | 'warning' | 'danger' | 'success' {
  const v = String(level || '').toUpperCase();
  if (['CRITICAL', 'DANGER', 'ERROR', 'DOWN', 'FAILED'].includes(v)) return 'danger';
  if (['WARNING', 'WARN', 'DEGRADED', 'PENDING'].includes(v)) return 'warning';
  if (['SUCCESS', 'OK', 'RESOLVED', 'UP'].includes(v)) return 'success';
  return 'info';
}

router.get('/activity-feed', asyncHandler(async (req: any, res) => {
  if (!requireStaff(req, res)) return;
  const role = String(req.user?.role || '');
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 30)));
  const isReseller = role === 'RESELLER';
  const [notifications, alerts, pendingKyc, pendingResellerTopups] = await Promise.all([
    pool.query(`SELECT id, level, title, message, source, metadata, created_at, read_at
                FROM system_notifications
                ORDER BY created_at DESC LIMIT $1`, [limit]).catch(() => ({ rows: [] as any[] })),
    isReseller ? Promise.resolve({ rows: [] as any[] }) : pool.query(`SELECT id, severity, source, title, message, details, created_at, acknowledged
                FROM noc_alerts WHERE acknowledged = false
                ORDER BY created_at DESC LIMIT $1`, [limit]).catch(() => ({ rows: [] as any[] })),
    isReseller ? Promise.resolve({ rows: [{ c: 0 }] as any[] }) : pool.query(`SELECT COUNT(*)::int AS c FROM kyc_documents WHERE status IN ('PENDING','UNDER_REVIEW','RESUBMISSION_REQUIRED')`).catch(() => ({ rows: [{ c: 0 }] })),
    isReseller ? Promise.resolve({ rows: [{ c: 0 }] as any[] }) : pool.query(`SELECT COUNT(*)::int AS c FROM reseller_wallet_topups WHERE status = 'PENDING'`).catch(() => ({ rows: [{ c: 0 }] })),
  ]);

  const feed: any[] = [];
  for (const n of notifications.rows) {
    feed.push({
      id: `notification:${n.id}`,
      kind: 'notification',
      severity: severityForLevel(n.level),
      title: n.title,
      message: n.message,
      href: n?.metadata?.href || '/system/health',
      timestamp: n.created_at,
      unread: !n.read_at,
      source: n.source || 'system',
    });
  }
  for (const a of alerts.rows) {
    feed.push({
      id: `noc:${a.id}`,
      kind: 'noc_alert',
      severity: severityForLevel(a.severity),
      title: a.title || 'NOC alert',
      message: a.message || a.source || '',
      href: a?.details?.href || '/system/health',
      timestamp: a.created_at,
      unread: !a.acknowledged,
      source: a.source || 'noc',
    });
  }
  const kycCount = Number(pendingKyc.rows[0]?.c || 0);
  if (kycCount > 0) {
    feed.push({
      id: 'summary:kyc',
      kind: 'summary',
      severity: 'warning',
      title: 'KYC review pending',
      message: `${kycCount} document(s) need review or resubmission.`,
      href: '/kyc-review',
      timestamp: new Date().toISOString(),
      unread: true,
      source: 'kyc',
    });
  }
  const topupCount = Number(pendingResellerTopups.rows[0]?.c || 0);
  if (topupCount > 0) {
    feed.push({
      id: 'summary:reseller-topups',
      kind: 'summary',
      severity: 'warning',
      title: 'Reseller wallet top-ups pending',
      message: `${topupCount} reseller top-up request(s) awaiting action.`,
      href: '/resellers',
      timestamp: new Date().toISOString(),
      unread: true,
      source: 'resellers',
    });
  }

  feed.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  const unread = feed.filter((f) => f.unread).length;
  res.json({ ok: true, data: feed.slice(0, limit), unread });
}));

router.get('/global-search', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ ok: true, q, groups: [] });
  const like = `%${q}%`;
  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await fn(); } catch { return fallback; }
  };
  const timeout = <T>(p: Promise<T>, ms: number, fallback: T) => Promise.race([
    p,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);

  const [subscribers, routers, olts, invoices, tickets] = await timeout(Promise.all([
    safe(async () => (await pool.query(
      `SELECT id, client_code, full_name, username, phone, ip_address, status
       FROM subscribers
       WHERE full_name ILIKE $1 OR client_code ILIKE $1 OR COALESCE(username,'') ILIKE $1 OR COALESCE(phone,'') ILIKE $1 OR COALESCE(ip_address,'') ILIKE $1
       ORDER BY updated_at DESC NULLS LAST LIMIT 5`, [like])).rows, []),
    safe(async () => (await pool.query(
      `SELECT id, name, host, status, router_type
       FROM routers
       WHERE name ILIKE $1 OR COALESCE(host,'') ILIKE $1
       ORDER BY updated_at DESC NULLS LAST LIMIT 5`, [like])).rows, []),
    safe(async () => (await pool.query(
      `SELECT id, name, host, status, vendor
       FROM olts
       WHERE name ILIKE $1 OR COALESCE(host,'') ILIKE $1
       ORDER BY updated_at DESC NULLS LAST LIMIT 5`, [like])).rows, []),
    safe(async () => (await pool.query(
      `SELECT i.id, i.invoice_number, i.status, i.amount_due, i.due_date, s.full_name AS subscriber_name, s.client_code
       FROM invoices i LEFT JOIN subscribers s ON s.id = i.subscriber_id
       WHERE i.invoice_number ILIKE $1 OR COALESCE(s.full_name,'') ILIKE $1 OR COALESCE(s.client_code,'') ILIKE $1
       ORDER BY i.created_at DESC NULLS LAST LIMIT 5`, [like])).rows, []),
    safe(async () => (await pool.query(
      `SELECT id, ticket_no, subject, status, priority
       FROM tickets
       WHERE COALESCE(ticket_no,'') ILIKE $1 OR subject ILIKE $1
       ORDER BY created_at DESC NULLS LAST LIMIT 5`, [like])).rows, []),
  ]), 300, [[], [], [], [], []] as any[]);

  const groups = [
    {
      type: 'subscribers',
      label: 'Subscribers',
      items: subscribers.map((s: any) => ({
        id: s.id,
        title: s.full_name || s.client_code,
        subtitle: [s.client_code, s.username, s.phone, s.ip_address].filter(Boolean).join(' · '),
        href: `/subscribers/${s.id}`,
        status: s.status,
      })),
    },
    {
      type: 'routers',
      label: 'Routers & OLTs',
      items: [
        ...routers.map((r: any) => ({ id: r.id, title: r.name, subtitle: [r.host, r.router_type].filter(Boolean).join(' · '), href: `/routers/${r.id}`, status: r.status })),
        ...olts.map((o: any) => ({ id: o.id, title: o.name, subtitle: [o.host, o.vendor, 'OLT'].filter(Boolean).join(' · '), href: `/olts/${o.id}`, status: o.status })),
      ].slice(0, 5),
    },
    {
      type: 'invoices',
      label: 'Invoices',
      items: invoices.map((inv: any) => ({
        id: inv.id,
        title: inv.invoice_number || 'Invoice',
        subtitle: [inv.subscriber_name, inv.client_code, inv.status].filter(Boolean).join(' · '),
        href: `/billing?invoice=${inv.id}`,
        status: inv.status,
      })),
    },
    {
      type: 'tickets',
      label: 'Tickets',
      items: tickets.map((t: any) => ({
        id: t.id,
        title: t.ticket_no || t.subject,
        subtitle: [t.subject, t.priority].filter(Boolean).join(' · '),
        href: `/tickets?ticket=${t.id}`,
        status: t.status,
      })),
    },
  ].filter((g) => g.items.length > 0);

  res.json({ ok: true, q, groups });
}));

router.get('/automation-rules', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const data = await listAutomationRules();
  res.json({ ok: true, data });
}));

router.put('/automation-rules/:ruleKey', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const ruleKey = String(req.params.ruleKey || '').trim();
  const body = req.body || {};
  const patch: any = {};
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (typeof body.dry_run === 'boolean') patch.dry_run = body.dry_run;
  if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) patch.config = body.config;
  if (typeof body.name === 'string') patch.name = body.name;
  if (typeof body.description === 'string' || body.description === null) patch.description = body.description;
  const data = await updateAutomationRule(ruleKey, patch);
  if (!data) return res.status(404).json({ ok: false, message: 'Automation rule not found' });
  res.json({ ok: true, data });
}));

router.get('/automation-runs', asyncHandler(async (req, res) => {
  if (!requireAdmin(req, res)) return;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
  const ruleKey = String(req.query.rule_key || '').trim() || undefined;
  const data = await listAutomationRuns(limit, ruleKey);
  res.json({ ok: true, data });
}));

router.post('/automation-rules/:ruleKey/run', asyncHandler(async (req: any, res) => {
  if (!requireAdmin(req, res)) return;
  const ruleKey = String(req.params.ruleKey || '').trim();
  const { getAutomationRule, recordAutomationRunStart, completeAutomationRun } = await import('../integrations/automation-rules');
  const rule = await getAutomationRule(ruleKey);
  if (!rule) return res.status(404).json({ ok: false, message: 'Automation rule not found' });
  const started = Date.now();
  const run = await recordAutomationRunStart(ruleKey, 'manual', { actor: req.user?.email || req.user?.id || null });
  try {
    let affected = 0;
    let details: any = { dry_run: rule.dry_run, enabled: rule.enabled };
    if (ruleKey === 'kyc_expiry_reminders') {
      const days = Math.max(1, Number(rule.config?.days_before || 30));
      const q = await pool.query(`
        SELECT k.id, k.subscriber_id, k.doc_type, k.expiry_date, s.full_name, s.phone
        FROM kyc_documents k JOIN subscribers s ON s.id = k.subscriber_id
        WHERE k.expiry_date IS NOT NULL
          AND k.expiry_date::date <= (CURRENT_DATE + ($1::int * INTERVAL '1 day'))
          AND k.expiry_date::date >= CURRENT_DATE
          AND COALESCE(k.status,'') NOT IN ('REJECTED','EXPIRED')`, [days]);
      for (const row of q.rows) {
        await pool.query(`INSERT INTO system_notifications(type, message, target_role, related_entity_type, related_entity_id) VALUES('KYC_EXPIRY', $1, 'SUPER_ADMIN', 'kyc_document', $2)`,
          [`KYC ${row.doc_type} for ${row.full_name || row.subscriber_id} expires on ${String(row.expiry_date).slice(0,10)}`, row.id]).catch(() => null);
        if (rule.enabled && !rule.dry_run && row.phone) {
          const { dispatchMessage } = await import('../integrations/messaging.js');
          await dispatchMessage({ channel_type: 'SMS', to: row.phone, body: `Dear ${row.full_name || 'Customer'}, your KYC document (${row.doc_type}) is expiring soon. Please update it.`, related_type: 'subscriber', related_id: row.subscriber_id, requireEnabled: false }).catch(() => null);
        }
        affected++;
      }
      details = { ...details, days_before: days, matched: q.rows.length };
    } else if (ruleKey === 'stale_lead_followup') {
      const staleDays = Math.max(1, Number(rule?.config?.stale_days || 3));
      const q = await pool.query(`
        SELECT l.id, l.full_name, l.phone, l.status, l.updated_at
        FROM leads l
        WHERE COALESCE(l.status,'NEW') NOT IN ('WON','LOST','CONVERTED')
          AND l.updated_at < (now() - ($1::int * INTERVAL '1 day'))`, [staleDays]);
      for (const row of q.rows) {
        await pool.query(`INSERT INTO system_notifications(type, message, target_role, related_entity_type, related_entity_id) VALUES('LEAD_FOLLOWUP', $1, 'SUPER_ADMIN', 'lead', $2)`,
          [`Stale lead follow-up: ${row.full_name || row.id} (${row.status}) has no activity for ${staleDays}+ days`, row.id]).catch(() => null);
        affected++;
      }
      details = { ...details, stale_days: staleDays, matched: q.rows.length };
    } else if (ruleKey === 'monthly_auto_invoicing') {
      const { runMonthlyAutoInvoicing } = await import('../integrations/billing');
      const out = await runMonthlyAutoInvoicing({ dryRun: rule.dry_run, actor: req.user?.email || 'manual' });
      await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: Number((out as any)?.created || 0), details: { delegated: true, ...(out || {}) }, duration_ms: Date.now() - started });
      return res.json({ ok: true, run: { ...run, status: 'SUCCESS' }, result: out });
    } else if (ruleKey === 'subscriber_auto_renew_credit') {
      const { runSubscriberAutoRenewCredit } = await import('../integrations/billing');
      const out = await runSubscriberAutoRenewCredit({ dryRun: rule.dry_run, actor: req.user?.email || 'manual' });
      await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: Number((out as any)?.renewed || 0), details: { delegated: true, ...(out || {}) }, duration_ms: Date.now() - started });
      return res.json({ ok: true, run: { ...run, status: 'SUCCESS' }, result: out });
    } else if (ruleKey === 'scheduled_onu_inventory_sync') {
      const { autoLinkOnusBulk } = await import('../integrations/onu-autolink');
      const { syncAllLinkedOnusToInventory } = await import('../integrations/onu-inventory-sync');
      const linkRes = rule.enabled && !rule.dry_run ? await autoLinkOnusBulk({ allowFdb: true, limit: 500 }) : { linked: [], checked: 0 };
      const syncRes = rule.enabled && !rule.dry_run ? await syncAllLinkedOnusToInventory({ limit: 500 }) : { synced: [], checked: 0, skipped: 0 };
      const unlinked = (await pool.query(`SELECT COUNT(*)::int AS c FROM onus WHERE subscriber_id IS NULL`)).rows[0]?.c || 0;
      if (unlinked > 0) {
        await pool.query(`INSERT INTO system_notifications(type, message, target_role, related_entity_type, related_entity_id) VALUES('ONU_UNLINKED', $1, 'SUPER_ADMIN', 'onu', NULL)`,
          [`${unlinked} ONU(s) are currently unlinked to subscribers. Run auto-link/review in OLT module.`]).catch(() => null);
      }
      affected = Number((linkRes as any)?.linked?.length || 0) + Number((syncRes as any)?.synced?.length || 0);
      details = { ...details, linked: (linkRes as any)?.linked?.length || 0, checked_link: (linkRes as any)?.checked || 0, synced: (syncRes as any)?.synced?.length || 0, checked_sync: (syncRes as any)?.checked || 0, unlinked };
    } else if (ruleKey === 'scheduled_ipam_conflict_sweep') {
      const conflicts = await pool.query(`
        SELECT ip_address::text AS ip, COUNT(*)::int AS cnt
        FROM ipam_addresses
        WHERE status IN ('USED','STATIC','RESERVED')
        GROUP BY ip_address
        HAVING COUNT(*) > 1
        ORDER BY cnt DESC LIMIT 100`).catch(() => ({ rows: [] as any[] }));
      const highUtil = await pool.query(`
        SELECT p.id, p.name, p.cidr,
               COUNT(a.id)::int AS total,
               COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::int AS used,
               CASE WHEN COUNT(a.id)=0 THEN 0 ELSE ROUND((COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::numeric / COUNT(a.id)::numeric) * 100, 2) END AS util_pct
        FROM ipam_pools p LEFT JOIN ipam_addresses a ON a.pool_id=p.id
        GROUP BY p.id, p.name, p.cidr
        HAVING COUNT(a.id) > 0 AND ((COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::numeric / COUNT(a.id)::numeric) * 100) >= $1
        ORDER BY util_pct DESC LIMIT 100`, [Number(rule?.config?.utilization_threshold || 85)]).catch(() => ({ rows: [] as any[] }));
      for (const c of conflicts.rows) {
        await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('IP_CONFLICT','CRITICAL',$1,'ipam',NULL)`, [`IP conflict detected: ${c.ip} assigned ${c.cnt} times`]).catch(() => null);
      }
      for (const p of highUtil.rows) {
        await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('IPAM_HIGH_UTILIZATION','WARNING',$1,'ipam_pool',$2)`, [`IP pool ${p.name} (${p.cidr}) utilization ${p.util_pct}% (${p.used}/${p.total})`, p.id]).catch(() => null);
      }
      affected = conflicts.rows.length + highUtil.rows.length;
      details = { ...details, conflicts: conflicts.rows.length, high_utilization: highUtil.rows.length, threshold: Number(rule?.config?.utilization_threshold || 85) };
    } else if (ruleKey === 'scheduled_pppoe_drift_audit') {
      // DB-level drift audit: active PPPoE subscribers missing router binding/username and duplicates.
      const missing = await pool.query(`
        SELECT id, full_name, username, pppoe_username, router_id, status
        FROM subscribers
        WHERE status IN ('ACTIVE','PENDING','EXPIRED')
          AND (router_id IS NULL OR COALESCE(pppoe_username, username, '') = '')
        ORDER BY updated_at DESC LIMIT 200`).catch(() => ({ rows: [] as any[] }));
      const dupes = await pool.query(`
        SELECT LOWER(COALESCE(pppoe_username, username)) AS uname, COUNT(*)::int AS cnt
        FROM subscribers
        WHERE COALESCE(pppoe_username, username, '') <> ''
        GROUP BY LOWER(COALESCE(pppoe_username, username))
        HAVING COUNT(*) > 1
        ORDER BY cnt DESC LIMIT 100`).catch(() => ({ rows: [] as any[] }));
      if ((missing.rows.length || dupes.rows.length) && rule.enabled && !rule.dry_run) {
        await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('PPPOE_DRIFT_AUDIT','WARNING',$1,'network',NULL)`,
          [`PPPoE drift audit: ${missing.rows.length} subscriber(s) missing router/PPPoE binding, ${dupes.rows.length} duplicate username group(s).`]).catch(() => null);
      }
      affected = missing.rows.length + dupes.rows.length;
      details = { ...details, missing_binding: missing.rows.length, duplicate_usernames: dupes.rows.length, dry_run: rule.dry_run, note: 'DB-level drift audit; router-side secret diff requires live router poll.' };
    } else if (ruleKey === 'auto_ticket_on_outage') {
      details = { ...details, message: 'Event-driven rule. Tickets are auto-created on router/OLT offline transitions and auto-resolved on recovery.' };
    } else {
      details = { ...details, message: 'Rule registered; execution handled by dedicated scheduler/integration when enabled.' };
    }
    const done = await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: affected, details, duration_ms: Date.now() - started });
    res.json({ ok: true, run: done });
  } catch (e: any) {
    const done = await completeAutomationRun(run.id, { status: 'FAILED', affected_count: 0, error: e?.message || String(e), duration_ms: Date.now() - started });
    res.status(500).json({ ok: false, message: e?.message || 'Run failed', run: done });
  }
}));

export default router;
