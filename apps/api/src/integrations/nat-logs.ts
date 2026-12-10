/**
 * NAT/CGNAT translation records for BTRC/LEA lookups.
 *
 * A CGNAT record ties (public IP, public port, time) to the subscriber's
 * private IP at that moment — the exact join a lawful request needs.
 * Records are ingested from the CGNAT/BNG (syslog forwarder or API push
 * with the NAT_LOG_INGEST_TOKEN header) and retained per
 * network.nat_log_retention_days (default 180).
 */
import crypto = require('crypto');
import { pool } from '../db';
import { getCached } from './settings';

export type NatRecordInput = {
  recorded_at?: string;
  nas_id?: string | null;
  nas_ip?: string | null;
  protocol?: string;
  private_ip: string;
  private_port?: number | null;
  public_ip: string;
  public_port: number;
  dest_ip?: string | null;
  dest_port?: number | null;
  username?: string | null;
  subscriber_id?: string | null;
  raw?: any;
};

function portOrNull(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
}

/** Validate/normalize one record; returns an error string or the clean record. */
export function normalizeNatRecord(input: any): { record?: NatRecordInput; error?: string } {
  const b = input || {};
  const privateIp = String(b.private_ip || b.privateIp || '').trim();
  const publicIp = String(b.public_ip || b.publicIp || '').trim();
  const publicPort = portOrNull(b.public_port ?? b.publicPort);
  if (!privateIp) return { error: 'private_ip is required' };
  if (!publicIp) return { error: 'public_ip is required' };
  if (publicPort === null) return { error: 'public_port must be an integer 0-65535' };
  const protocol = String(b.protocol || 'TCP').toUpperCase().slice(0, 16) || 'TCP';
  let recordedAt: string | undefined;
  if (b.recorded_at || b.recordedAt) {
    const d = new Date(b.recorded_at || b.recordedAt);
    if (!Number.isFinite(d.getTime())) return { error: 'recorded_at is not a valid timestamp' };
    recordedAt = d.toISOString();
  }
  return {
    record: {
      recorded_at: recordedAt,
      nas_id: b.nas_id || b.nasId || null,
      nas_ip: b.nas_ip || b.nasIp || null,
      protocol,
      private_ip: privateIp,
      private_port: portOrNull(b.private_port ?? b.privatePort),
      public_ip: publicIp,
      public_port: publicPort,
      dest_ip: b.dest_ip || b.destIp || null,
      dest_port: portOrNull(b.dest_port ?? b.destPort),
      username: b.username ? String(b.username) : null,
      subscriber_id: b.subscriber_id || b.subscriberId || null,
      raw: b.raw && typeof b.raw === 'object' ? b.raw : undefined,
    },
  };
}

/** Constant-time ingest-token check. Unset env token => never authorized. */
export function natIngestAuthorized(req: any): boolean {
  const expected = String(process.env.NAT_LOG_INGEST_TOKEN || '');
  if (expected.length < 16) return false;
  const got = String(req.headers?.['x-nat-ingest-token'] || '');
  if (!got || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

async function resolveSubscriberId(rec: NatRecordInput): Promise<string | null> {
  if (rec.subscriber_id) return String(rec.subscriber_id);
  if (rec.username) {
    const r = (await pool.query('SELECT id FROM subscribers WHERE username=$1 LIMIT 1', [rec.username]).catch(() => ({ rows: [] as any[] }))).rows;
    if (r[0]?.id) return String(r[0].id);
  }
  const r = (await pool.query(
    `SELECT id FROM subscribers WHERE ip_address=$1 OR ipv6_address=$1 ORDER BY updated_at DESC LIMIT 1`,
    [rec.private_ip],
  ).catch(() => ({ rows: [] as any[] }))).rows;
  return r[0]?.id ? String(r[0].id) : null;
}

export async function ingestNatRecords(inputs: any[]): Promise<{ inserted: number; rejected: Array<{ index: number; error: string }> }> {
  const rejected: Array<{ index: number; error: string }> = [];
  let inserted = 0;
  const list = Array.isArray(inputs) ? inputs.slice(0, 5000) : [];
  for (let i = 0; i < list.length; i++) {
    const { record, error } = normalizeNatRecord(list[i]);
    if (error || !record) { rejected.push({ index: i, error: error || 'invalid record' }); continue; }
    const subscriberId = await resolveSubscriberId(record).catch(() => null);
    await pool.query(
      `INSERT INTO nat_log_records(recorded_at, nas_id, nas_ip, protocol, private_ip, private_port, public_ip, public_port, dest_ip, dest_port, subscriber_id, username, raw)
       VALUES (COALESCE($1::timestamptz, now()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
      [record.recorded_at || null, record.nas_id || null, record.nas_ip || null, record.protocol, record.private_ip, record.private_port,
       record.public_ip, record.public_port, record.dest_ip || null, record.dest_port, subscriberId, record.username || null,
       JSON.stringify(record.raw || {})],
    );
    inserted++;
  }
  return { inserted, rejected };
}

export async function lookupNatRecords(opts: { publicIp: string; publicPort?: number | null; at?: string; windowMinutes?: number }) {
  const at = opts.at ? new Date(opts.at) : new Date();
  if (!Number.isFinite(at.getTime())) throw new Error('at must be a valid timestamp');
  const win = Math.min(1440, Math.max(1, Math.floor(Number(opts.windowMinutes || 10)) || 10));
  const params: any[] = [opts.publicIp, at.toISOString(), win];
  let portSql = '';
  if (opts.publicPort != null) { params.push(opts.publicPort); portSql = ` AND n.public_port=$${params.length}`; }
  const records = (await pool.query(
    `SELECT n.*, s.client_code, s.full_name, s.username AS subscriber_username, s.phone
     FROM nat_log_records n
     LEFT JOIN subscribers s ON s.id=n.subscriber_id
     WHERE n.public_ip=$1 AND n.recorded_at BETWEEN ($2::timestamptz - ($3::int * interval '1 minute')) AND ($2::timestamptz + ($3::int * interval '1 minute'))${portSql}
     ORDER BY n.recorded_at ASC LIMIT 500`,
    params,
  )).rows;
  // Non-CGNAT fallback: direct RADIUS accounting for the framed address.
  const sessions = (await pool.query(
    `SELECT a.radacctid, a.username, a.acctstarttime, a.acctstoptime, a.acctupdatetime, a.framedipaddress, a.callingstationid, a.nasipaddress, a.acctinputoctets, a.acctoutputoctets
     FROM radacct a
     WHERE (a.framedipaddress::text=$1 OR EXISTS (SELECT 1 FROM nat_log_records n WHERE n.public_ip=$1 AND n.recorded_at BETWEEN ($2::timestamptz - ($3::int * interval '1 minute')) AND ($2::timestamptz + ($3::int * interval '1 minute')) AND n.private_ip=a.framedipaddress::text))
       AND a.acctstarttime <= ($2::timestamptz + ($3::int * interval '1 minute'))
       AND COALESCE(a.acctstoptime, a.acctupdatetime, a.acctstarttime, now()) >= ($2::timestamptz - ($3::int * interval '1 minute'))
     ORDER BY a.acctstarttime ASC LIMIT 500`,
    [opts.publicIp, at.toISOString(), win],
  ).catch(() => ({ rows: [] as any[] }))).rows;
  return { public_ip: opts.publicIp, public_port: opts.publicPort ?? null, at: at.toISOString(), window_minutes: win, records, radacct_sessions: sessions };
}

export async function pruneNatLogs(): Promise<{ deleted: number; days: number }> {
  const days = Math.max(1, Number(await getCached('network.nat_log_retention_days', 180)) || 180);
  const r = await pool.query(`DELETE FROM nat_log_records WHERE recorded_at < now() - ($1::int * interval '1 day')`, [days]).catch(() => ({ rowCount: 0 } as any));
  return { deleted: Number((r as any).rowCount || 0), days };
}
