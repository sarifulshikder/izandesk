/**
 * Hotspot admin suite — the backend for the IzanDesk "Hotspot" navbar group.
 *
 * Full-power Wi-Fi hotspot management for MikroTik routers:
 *   /stats            dashboard aggregates (online, revenue, expiries)
 *   /live             live sessions + associated hosts (with disconnect)
 *   /router-users     router hotspot users + izandesk expiry overlay + CRUD/bulk
 *   /subscriptions    legacy phpNuxBill subscription import (list/edit/sync)
 *   /purchases        online bKash voucher purchases (list/detail/stats)
 *   /servers          hotspot servers + user profiles (list/profile edit)
 *   /template-status  captive-portal template files vs router html-directory
 *   /template-sync    push the template set to the router over WireGuard
 *   /portal-info      portal URLs, walled garden + payment pass-through state
 *
 * Staff-authed (mounted under /api/hotspot behind authMiddleware). Read access
 * follows ADMIN_ROLES; destructive router/template mutations are restricted to
 * ROUTER_WRITE_ROLES (matching networkGuard). Router reads go through the
 * pooled mikrotik-manager; the legacy template fetch uses a dedicated
 * connection because a blocked /tool/fetch stalls its API session.
 */
import { Router } from 'express';
import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import { pool } from '../db';
import { asyncHandler } from './helpers';
import { auditLog, reqActor } from '../integrations/audit';
import { logger } from '../infra/logger';
import { acquireMikrotikApi, releaseMikrotikApi } from '../integrations/mikrotik-manager';
import { rosPrint, mikrotikListHotspotUsers } from '../integrations/mikrotik';
import { resolveHotspotRouter, normalizeMac, disconnectHotspotMac } from '../integrations/hotspot-portal';
import { startLegacyNuxSync, getLegacyNuxSyncState } from '../integrations/legacy-nux-sync';
import { HOTSPOT_PACKAGE_PROFILE, listHotspotPackages, PAY_LIST, PAY_TAG, WG_TAG } from '../integrations/hotspot-purchase';

const router: Router = Router();

const ADMIN_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'];
/** Router/file mutations match /api/network's NETWORK_WRITE_ROLES. */
const ROUTER_WRITE_ROLES = ['SUPER_ADMIN', 'NOC_ENGINEER'];
function guard(req: any, res: any, roles: string[] = ADMIN_ROLES) {
  if (!roles.includes(String((req as any).user?.role || ''))) { res.status(403).json({ message: 'Forbidden' }); return false; }
  return true;
}

router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

function findTemplateDir(): string {
  const envDir = String(process.env.HOTSPOT_TEMPLATE_LOCAL_DIR || '').trim();
  if (envDir) return envDir;
  const candidates = [
    '/app/apps/web/public/hotspot-template',
    path.resolve(__dirname, '../../../web/public/hotspot-template'),
  ];
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch { /* try next */ } }
  return candidates[0];
}

let TEMPLATE_LOCAL_DIR = findTemplateDir();
const TEMPLATE_ROUTER_DIR = process.env.HOTSPOT_TEMPLATE_ROUTER_DIR || 'disk1/hspot-izan';
const TEMPLATE_SERVER = process.env.HOTSPOT_TEMPLATE_SERVER || 'hs888';
const TEMPLATE_BASE_URL = (process.env.HOTSPOT_TEMPLATE_URL || 'http://10.77.0.1').replace(/\/$/, '');

/** Remove control characters/limit length for any RouterOS API parameter value. */
function cleanValue(v: any, max = 128): string {
  return String(v ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, max);
}
function validMacOrThrow(raw: any, required = false): string | null {
  const s = String(raw ?? '').trim();
  if (!s) { if (required) throw Object.assign(new Error('A valid MAC address is required'), { status: 400 }); return null; }
  const m = normalizeMac(s);
  if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(m)) throw Object.assign(new Error('A valid MAC address is required'), { status: 400 });
  return m;
}
function validRateLimit(v: any): string {
  const s = cleanValue(v, 128);
  if (s && !/^[0-9A-Za-z.,/: -]+$/.test(s)) throw Object.assign(new Error('Invalid rate-limit value'), { status: 400 });
  return s;
}
function validRouterTime(v: any): string {
  const s = cleanValue(v, 32);
  if (s && !/^[0-9A-Za-z: ]+$/.test(s)) throw Object.assign(new Error('Invalid time value'), { status: 400 });
  return s;
}
function sanitizeRouterError(e: any, action: string): string {
  logger.warn({ err: e?.message || String(e), action }, '[HotspotAdmin] router request failed');
  return `Router could not complete: ${action}`;
}

/**
 * rosPrint with a hard timeout. node-routeros can leave a filtered print
 * promise pending forever when the router answers `!empty` (no match) — the
 * exact case these lookups hit whenever a user/file does not exist yet. A
 * timeout is treated as "no match"; any other router error is reported so
 * callers don't mistake an unreachable router for an empty result.
 */
async function rosPrintChecked(api: any, pth: string, params: any[] = [], ms = 6000): Promise<{ ok: boolean; rows: any[]; error?: string }> {
  try {
    const out = await Promise.race([
      api.write(pth, params.length ? params : undefined),
      new Promise((_, rej) => setTimeout(() => rej(new Error('ros timeout')), ms)),
    ]);
    return { ok: true, rows: Array.isArray(out) ? out : (out ? [out] : []) };
  } catch (e: any) {
    const msg = String(e?.message || e || '');
    if (msg === 'ros timeout') return { ok: true, rows: [] };
    return { ok: false, rows: [], error: msg };
  }
}
async function rosPrintT(api: any, pth: string, params: any[] = [], ms = 6000): Promise<any[]> {
  // Timeouts still count as "no match" (see rosPrintChecked), but real router
  // errors must propagate so callers never mistake an unreachable router for
  // an empty file list.
  const res = await rosPrintChecked(api, pth, params, ms);
  if (!res.ok) throw new Error(res.error || 'router read failed');
  return res.rows;
}

/* ------------------------------- dashboard ------------------------------- */

let netStatsCache: { at: number; net: any } | null = null;
async function readRouterStats(): Promise<any> {
  if (netStatsCache && Date.now() - netStatsCache.at < 8000) return netStatsCache.net;
  let net: any = { ok: false };
  try {
    const r = await resolveHotspotRouter();
    if (!r) {
      net = { ok: false, error: 'No enabled MikroTik router registered' };
    } else {
      const api = await acquireMikrotikApi(r, 'API');
      let ok = false;
      try {
        const [act, usr] = await Promise.all([
          rosPrintChecked(api, '/ip/hotspot/active/print', [], 6000),
          rosPrintChecked(api, '/ip/hotspot/user/print', [], 6000),
        ]);
        if (!act.ok || !usr.ok) throw new Error(act.error || usr.error || 'router read failed');
        net = { ok: true, online: act.rows.length, users_total: usr.rows.length };
        ok = true;
      } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
    }
  } catch (e: any) { net = { ok: false, error: sanitizeRouterError(e, 'stats') }; }
  netStatsCache = { at: Date.now(), net };
  return net;
}

router.get('/stats', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const q0 = pool.query(`SELECT
      count(*) FILTER (WHERE status='AVAILABLE')::int AS vouchers_available,
      count(*) FILTER (WHERE status IN ('SOLD','ACTIVE'))::int AS vouchers_active,
      count(*) FILTER (WHERE status IN ('SOLD','ACTIVE','USED'))::int AS vouchers_sold,
      COALESCE(SUM(price) FILTER (WHERE status IN ('SOLD','ACTIVE','USED')),0)::numeric(14,2) AS voucher_revenue
    FROM hotspot_vouchers`);
  const q1 = pool.query(`SELECT
      count(*)::int AS purchases_total,
      count(*) FILTER (WHERE status='PAID')::int AS purchases_paid,
      COALESCE(SUM(amount) FILTER (WHERE status='PAID'),0)::numeric(14,2) AS purchases_revenue,
      COALESCE(SUM(amount) FILTER (WHERE status='PAID' AND created_at::date = current_date),0)::numeric(14,2) AS purchases_revenue_today,
      count(*) FILTER (WHERE status='PAID' AND created_at::date = current_date)::int AS purchases_today
    FROM hotspot_purchases`);
  const q2 = pool.query(`SELECT
      count(*)::int AS subs_total,
      count(*) FILTER (WHERE expires_at > now())::int AS subs_active,
      count(*) FILTER (WHERE expires_at <= now())::int AS subs_expired
    FROM hotspot_subscriptions`);
  const q3 = pool.query(`SELECT count(*)::int AS portal_users FROM hotspot_portal_users WHERE status='ACTIVE'`);
  const q4 = pool.query(`SELECT count(*)::int AS live_sessions FROM hotspot_sessions WHERE status='ACTIVE' AND (expires_at IS NULL OR expires_at > now())`);
  const settled = await Promise.allSettled([q0, q1, q2, q3, q4]);
  const val = (i: number) => settled[i].status === 'fulfilled' ? (settled[i] as any).value.rows[0] : null;
  const errors: string[] = [];
  const names = ['vouchers', 'purchases', 'subscriptions', 'portal_users', 'izandesk_sessions'];
  settled.forEach((s, i) => { if (s.status === 'rejected') { errors.push(names[i]); logger.warn({ err: s.reason?.message || String(s.reason), section: names[i] }, '[HotspotAdmin] stats query failed'); } });
  const purchases = val(1);
  const net = await readRouterStats();
  res.json({
    ok: true,
    vouchers: val(0),
    purchases,
    subscriptions: val(2),
    portal_users: val(3),
    izandesk_sessions: val(4),
    // Single revenue source for "today": paid online hotspot purchases.
    revenue_today: purchases ? { revenue_today: purchases.purchases_revenue_today } : null,
    stats_errors: errors,
    network: net,
    package_profile: HOTSPOT_PACKAGE_PROFILE,
  });
}));

/* ------------------------------ live sessions ----------------------------- */

router.get('/live', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No enabled MikroTik router registered' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const [activeR, hostsR, usersR] = await Promise.all([
      rosPrintChecked(api, '/ip/hotspot/active/print', [], 6000),
      rosPrintChecked(api, '/ip/hotspot/host/print', [], 6000),
      rosPrintChecked(api, '/ip/hotspot/user/print', [], 6000),
    ]);
    if (!activeR.ok || !hostsR.ok || !usersR.ok) {
      return res.status(502).json({ message: sanitizeRouterError(new Error(activeR.error || hostsR.error || usersR.error), 'load live sessions') });
    }
    const active = activeR.rows, hosts = hostsR.rows, users = usersR.rows;
    ok = true;
    const userByMac = new Map(users.filter((u: any) => u['mac-address']).map((u: any) => [String(u['mac-address']).toUpperCase(), u]));
    const hostByMac = new Map(hosts.filter((h: any) => h['mac-address']).map((h: any) => [String(h['mac-address']).toUpperCase(), h]));
    const rawSessions = active.filter((a: any) => a['user'] || a['mac-address']).map((a: any) => {
      const mac = String(a['mac-address'] || '').toUpperCase();
      const u = userByMac.get(mac);
      const h = hostByMac.get(mac);
      return {
        id: a['.id'], user: a['user'] || '', mac: mac, ip: a['address'] || '',
        login_by: a['login-by'] || '', uptime: a['uptime'] || '',
        bytes_in: Number(a['bytes-in'] || 0), bytes_out: Number(a['bytes-out'] || 0),
        session_time_left: a['session-time-left'] || a['remaining-time'] || '',
        profile: u?.profile || '', comment: u?.comment || '',
        host_ip: h?.address || '', hostname: h?.['hostname'] || '',
      };
    });

    // Enrich with IzanDesk portal/session identity (phone/name) when available.
    const macs = rawSessions.map((s: any) => s.mac).filter(Boolean);
    const usernames = rawSessions.map((s: any) => s.user).filter(Boolean);
    let identityByMac = new Map<string, any>();
    let identityByUser = new Map<string, any>();
    if (macs.length || usernames.length) {
      const rows = (await pool.query(
        `SELECT DISTINCT ON (key)
            key, phone, portal_name, plan_name, router_username, mac_address
         FROM (
           SELECT lower(s.mac_address) AS key, s.phone, pu.name AS portal_name, pu.plan_name, s.router_username, s.mac_address, s.updated_at
           FROM hotspot_sessions s
           LEFT JOIN hotspot_portal_users pu ON pu.id = s.portal_user_id
           WHERE s.status IN ('ACTIVE','ASSIGNED')
             AND (lower(s.mac_address) = ANY($1::text[]) OR lower(COALESCE(s.router_username,'')) = ANY($2::text[]))
           UNION ALL
           SELECT lower(COALESCE(s.router_username,'')) AS key, s.phone, pu.name AS portal_name, pu.plan_name, s.router_username, s.mac_address, s.updated_at
           FROM hotspot_sessions s
           LEFT JOIN hotspot_portal_users pu ON pu.id = s.portal_user_id
           WHERE s.status IN ('ACTIVE','ASSIGNED')
             AND COALESCE(s.router_username,'') <> ''
             AND (lower(s.mac_address) = ANY($1::text[]) OR lower(COALESCE(s.router_username,'')) = ANY($2::text[]))
         ) t
         WHERE key <> ''
         ORDER BY key, updated_at DESC`,
        [macs.map((m) => m.toLowerCase()), usernames.map((u) => String(u).toLowerCase())]
      ).catch(() => ({ rows: [] as any[] }))).rows as any[];
      for (const r0 of rows) {
        const key = String(r0.key || '').toLowerCase();
        const val = {
          phone: r0.phone || '',
          portal_name: r0.portal_name || '',
          plan_name: r0.plan_name || '',
        };
        if (key) {
          if (key.includes(':')) identityByMac.set(key.toUpperCase(), val);
          identityByUser.set(key, val);
        }
      }

      // Fallback for sessions missing DB row: match by portal user's last MAC.
      const missingMacs = macs.filter((m) => !identityByMac.has(String(m).toUpperCase()));
      if (missingMacs.length) {
        const puRows = (await pool.query(
          `SELECT DISTINCT ON (lower(last_mac)) lower(last_mac) AS key, phone, name AS portal_name, plan_name
           FROM hotspot_portal_users
           WHERE lower(last_mac) = ANY($1::text[])
           ORDER BY lower(last_mac), updated_at DESC`,
          [missingMacs.map((m) => String(m).toLowerCase())]
        ).catch(() => ({ rows: [] as any[] }))).rows as any[];
        for (const r0 of puRows) {
          const key = String(r0.key || '').toUpperCase();
          if (key && !identityByMac.has(key)) {
            identityByMac.set(key, { phone: r0.phone || '', portal_name: r0.portal_name || '', plan_name: r0.plan_name || '' });
          }
        }
      }

      // Fallback: router username is the portal phone number.
      const missingUsers = usernames.filter((u) => !identityByUser.has(String(u).toLowerCase()));
      if (missingUsers.length) {
        const puRows = (await pool.query(
          `SELECT lower(phone) AS key, phone, name AS portal_name, plan_name
           FROM hotspot_portal_users WHERE lower(phone) = ANY($1::text[])`,
          [missingUsers.map((u) => String(u).toLowerCase())]
        ).catch(() => ({ rows: [] as any[] }))).rows as any[];
        for (const r0 of puRows) {
          const key = String(r0.key || '').toLowerCase();
          if (key && !identityByUser.has(key)) {
            identityByUser.set(key, { phone: r0.phone || '', portal_name: r0.portal_name || '', plan_name: r0.plan_name || '' });
          }
        }
      }
    }

    const sessions = rawSessions.map((s: any) => {
      const ident = identityByMac.get(String(s.mac || '').toUpperCase()) || identityByUser.get(String(s.user || '').toLowerCase()) || null;
      const displayName = ident?.portal_name || ident?.phone || s.user || '';
      return {
        ...s,
        portal_name: ident?.portal_name || '',
        phone: ident?.phone || '',
        plan_name: ident?.plan_name || '',
        display_user: displayName,
      };
    });
    const unauthHosts = hosts.filter((h: any) => String(h.authorized) !== 'true').length;
    res.json({ ok: true, router: { id: r.id, name: r.name || r.host }, sessions, hosts_total: hosts.length, unauth_hosts: unauthHosts });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.post('/live/disconnect', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const mac = normalizeMac(String(b.mac || ''));
  const username = cleanValue(b.username, 64);
  if (!mac && !username) return res.status(400).json({ message: 'mac or username is required' });
  if (mac && !/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac)) return res.status(400).json({ message: 'Invalid MAC address' });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    let removed = 0;
    if (mac) {
      const act = await rosPrintChecked(api, '/ip/hotspot/active/print', [`?mac-address=${mac}`]);
      if (!act.ok) return res.status(502).json({ message: sanitizeRouterError(new Error(act.error), 'disconnect session') });
      for (const a of act.rows) { await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]); removed++; }
    }
    if (!removed && username) {
      const act = await rosPrintChecked(api, '/ip/hotspot/active/print', [`?user=${username}`]);
      if (!act.ok) return res.status(502).json({ message: sanitizeRouterError(new Error(act.error), 'disconnect session') });
      for (const a of act.rows) { await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]); removed++; }
    }
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_DISCONNECT', entity_type: 'hotspot', entity_id: mac || username, details: { removed } });
    res.json({ ok: true, removed });
  } catch (e: any) {
    res.status(502).json({ message: sanitizeRouterError(e, 'disconnect session') });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

/* ------------------------------ router users ------------------------------ */

router.get('/router-users', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No enabled MikroTik router registered' });
  const [users, subs, sessions] = await Promise.all([
    mikrotikListHotspotUsers(r),
    pool.query('SELECT username, full_name, plan_name, expires_at, account_status FROM hotspot_subscriptions'),
    pool.query(`SELECT DISTINCT ON (mac_address) mac_address, router_username, status, expires_at FROM hotspot_sessions
                 WHERE status IN ('ACTIVE','ASSIGNED') ORDER BY mac_address, started_at DESC`),
  ]);
  let live: any[] = [];
  try {
    const api = await acquireMikrotikApi(r, 'API');
    let ok = false;
    try {
      const lr = await rosPrintChecked(api, '/ip/hotspot/active/print', [], 6000);
      if (!lr.ok) throw new Error(lr.error);
      live = lr.rows;
      ok = true;
    } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  } catch (e: any) { logger.warn({ err: e?.message }, '[HotspotAdmin] live users unavailable'); /* offline router: still list users */ }
  const subByUser = new Map(subs.rows.map((s: any) => [String(s.username).toLowerCase(), s]));
  const liveByUser = new Map(live.filter((a: any) => a.user).map((a: any) => [String(a.user).toLowerCase(), a]));
  const sessByUser = new Map(sessions.rows.filter((s: any) => s.router_username).map((s: any) => [String(s.router_username).toLowerCase(), s]));
  const now = Date.now();
  const q = String(req.query.q || '').trim().toLowerCase();
  const out = users
    .map((u: any) => {
      const key = String(u.name).toLowerCase();
      const sub = subByUser.get(key);
      const liveS = liveByUser.get(key);
      const sess = sessByUser.get(key);
      const exp = sub?.expires_at ? new Date(sub.expires_at).getTime() : null;
      return {
        ...u,
        legacy_name: sub?.full_name || null,
        legacy_plan: sub?.plan_name || null,
        legacy_status: sub?.account_status || null,
        expires_at: sub?.expires_at || null,
        days_left: exp ? Math.ceil((exp - now) / 86400000) : null,
        expired: exp ? exp <= now : null,
        online: !!liveS,
        live: liveS ? { ip: liveS.address, uptime: liveS.uptime, login_by: liveS['login-by'], bytes_in: Number(liveS['bytes-in'] || 0), bytes_out: Number(liveS['bytes-out'] || 0) } : null,
        izan_session: sess ? { status: sess.status, expires_at: sess.expires_at } : null,
      };
    })
    .filter((u: any) => !q || String(u.name).toLowerCase().includes(q) || String(u.legacy_name || '').toLowerCase().includes(q) || String(u.mac_address || '').toLowerCase().includes(q));
  res.json({ ok: true, data: out, total: out.length, package_profile: HOTSPOT_PACKAGE_PROFILE });
}));

function badRequest(message: string) { return Object.assign(new Error(message), { status: 400 }); }
function cleanBytesLimit(v: any): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) throw badRequest('Byte limit must be a whole number (bytes)');
  if (s.length > 18) throw badRequest('Byte limit is too large');
  return s;
}
function cleanServer(v: any): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  if (!/^[A-Za-z0-9_.\- ]{1,64}$/.test(s)) throw badRequest('Invalid server name');
  return s;
}
function cleanEmail(v: any): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  if (s.length > 128 || /[\r\n\0]/.test(s)) throw badRequest('Invalid email');
  if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw badRequest('Invalid email');
  return s || undefined;
}
function cleanIp(v: any): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) throw badRequest('Invalid IP address');
  return s;
}

router.post('/router-users', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const name = cleanValue(b.name, 64);
  if (!name) return res.status(400).json({ message: 'name is required' });
  const profile = cleanValue(b.profile || HOTSPOT_PACKAGE_PROFILE, 64);
  if (!profile) return res.status(400).json({ message: 'profile is required' });
  const mac = validMacOrThrow(b.mac_address);
  const comment = cleanValue(b.comment, 200);
  const limitUptime = validRouterTime(b.limit_uptime);
  const limitBytesTotal = cleanBytesLimit(b.limit_bytes_total);
  const limitBytesIn = cleanBytesLimit(b.limit_bytes_in);
  const limitBytesOut = cleanBytesLimit(b.limit_bytes_out);
  const server = cleanServer(b.server);
  const email = cleanEmail(b.email);
  const address = cleanIp(b.address);
  const rawPassword = b.password === undefined || b.password === null ? '' : String(b.password);
  if (rawPassword.length > 128 || /[\r\n\0]/.test(rawPassword)) return res.status(400).json({ message: 'Invalid password' });
  const generated = !rawPassword;
  const password = rawPassword || crypto.randomBytes(9).toString('base64url');
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const params = [`=name=${name}`, `=password=${password}`, `=profile=${profile}`];
    if (comment) params.push(`=comment=${comment}`);
    if (mac) params.push(`=mac-address=${mac}`);
    if (b.disabled) params.push('=disabled=yes');
    if (limitUptime) params.push(`=limit-uptime=${limitUptime}`);
    if (limitBytesTotal) params.push(`=limit-bytes-total=${limitBytesTotal}`);
    if (limitBytesIn) params.push(`=limit-bytes-in=${limitBytesIn}`);
    if (limitBytesOut) params.push(`=limit-bytes-out=${limitBytesOut}`);
    if (server) params.push(`=server=${server}`);
    if (email) params.push(`=email=${email}`);
    if (address) params.push(`=address=${address}`);
    const created = await api.write('/ip/hotspot/user/add', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_CREATE', entity_type: 'hotspot_user', entity_id: name, details: { profile } });
    res.status(201).json({ ok: true, created, ...(generated ? { generated_password: password } : {}) });
  } catch (e: any) {
    res.status(502).json({ message: sanitizeRouterError(e, 'create router user') });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.put('/router-users/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const name = cleanValue(req.params.name, 64);
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found = await rosPrintChecked(api, '/ip/hotspot/user/print', [`?name=${name}`]);
    if (!found.ok) return res.status(502).json({ message: sanitizeRouterError(new Error(found.error), 'look up router user') });
    if (!found.rows.length) return res.status(404).json({ message: 'Router user not found' });
    const params = [`=.id=${found.rows[0]['.id']}`];
    if (b.password !== undefined && b.password !== '') {
      const pw = String(b.password);
      if (pw.length > 128 || /[\r\n\0]/.test(pw)) return res.status(400).json({ message: 'Invalid password' });
      params.push(`=password=${pw}`);
    }
    if (b.profile !== undefined) { const p = cleanValue(b.profile, 64); if (!p) return res.status(400).json({ message: 'profile cannot be empty' }); params.push(`=profile=${p}`); }
    if (b.comment !== undefined) params.push(`=comment=${cleanValue(b.comment, 200)}`);
    if (b.mac_address !== undefined && b.mac_address !== null && String(b.mac_address).trim() !== '') {
      const m = validMacOrThrow(b.mac_address);
      if (m) params.push(`=mac-address=${m}`);
    }
    if (b.disabled !== undefined) params.push(b.disabled ? '=disabled=yes' : '=disabled=no');
    if (b.limit_uptime !== undefined) { const t = validRouterTime(b.limit_uptime); if (t) params.push(`=limit-uptime=${t}`); else if (String(b.limit_uptime).trim() === '' || String(b.limit_uptime) === '0') params.push('=limit-uptime=0s'); }
    if (b.limit_bytes_total !== undefined) { const v = cleanBytesLimit(b.limit_bytes_total); params.push(`=limit-bytes-total=${v || '0'}`); }
    if (b.limit_bytes_in !== undefined) { const v = cleanBytesLimit(b.limit_bytes_in); params.push(`=limit-bytes-in=${v || '0'}`); }
    if (b.limit_bytes_out !== undefined) { const v = cleanBytesLimit(b.limit_bytes_out); params.push(`=limit-bytes-out=${v || '0'}`); }
    if (b.server !== undefined) { const v = cleanServer(b.server); params.push(`=server=${v || 'all'}`); }
    if (b.email !== undefined) { const v = cleanEmail(b.email); params.push(`=email=${v || ''}`); }
    if (b.address !== undefined) { const v = cleanIp(b.address); params.push(`=address=${v || '0.0.0.0'}`); }
    if (params.length > 1) await api.write('/ip/hotspot/user/set', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_UPDATE', entity_type: 'hotspot_user', entity_id: name, details: { fields: Object.keys(b) } });
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.status === 400) return res.status(400).json({ message: e.message });
    res.status(502).json({ message: sanitizeRouterError(e, 'update router user') });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.delete('/router-users/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const name = cleanValue(req.params.name, 64);
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found = await rosPrintChecked(api, '/ip/hotspot/user/print', [`?name=${name}`]);
    if (!found.ok) return res.status(502).json({ message: sanitizeRouterError(new Error(found.error), 'look up router user') });
    if (!found.rows.length) return res.status(404).json({ message: 'Router user not found' });
    await api.write('/ip/hotspot/user/remove', [`=.id=${found.rows[0]['.id']}`]);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_DELETE', entity_type: 'hotspot_user', entity_id: name, details: {} });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(502).json({ message: sanitizeRouterError(e, 'delete router user') });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.post('/router-users/bulk', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const names: string[] = Array.isArray(b.names) ? b.names.map((x: any) => cleanValue(x, 64)).filter(Boolean) : [];
  const action = String(b.action || '').toLowerCase();
  if (!names.length || !['disable', 'enable', 'remove', 'disconnect'].includes(action)) {
    return res.status(400).json({ message: 'names[] and action (disable|enable|remove|disconnect) are required' });
  }
  if (names.length > 500) return res.status(400).json({ message: 'A maximum of 500 router users can be changed per request' });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  const results: any[] = new Array(names.length);
  const runOne = async (name: string): Promise<any> => {
    try {
      const found = await rosPrintChecked(api, '/ip/hotspot/user/print', [`?name=${name}`]);
      if (!found.ok) return { name, ok: false, error: 'router query failed' };
      if (!found.rows.length) return { name, ok: false, error: 'not found' };
      if (action === 'remove') {
        await api.write('/ip/hotspot/user/remove', [`=.id=${found.rows[0]['.id']}`]);
      } else if (action === 'disconnect') {
        const act = await rosPrintChecked(api, '/ip/hotspot/active/print', [`?user=${name}`]);
        if (!act.ok) return { name, ok: false, error: 'router query failed' };
        for (const a of act.rows) await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]);
      } else {
        await api.write('/ip/hotspot/user/set', [`=.id=${found.rows[0]['.id']}`, action === 'disable' ? '=disabled=yes' : '=disabled=no']);
      }
      return { name, ok: true };
    } catch (e: any) {
      logger.warn({ err: e?.message || String(e), action }, '[HotspotAdmin] bulk action item failed');
      return { name, ok: false, error: 'router request failed' };
    }
  };
  try {
    // Bounded concurrency keeps large bulk actions responsive without flooding the API.
    for (let i = 0; i < names.length; i += 8) {
      const batch = names.slice(i, i + 8);
      const out = await Promise.all(batch.map(runOne));
      out.forEach((x, j) => { results[i + j] = x; });
    }
    ok = true;
    const failed = results.filter((x) => x && !x.ok).length;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_BULK', entity_type: 'hotspot_user', entity_id: String(names.length), details: { action, count: names.length, failed } });
    if (failed === names.length) return res.status(502).json({ ok: false, message: `All ${failed} router user action(s) failed`, results });
    res.json({ ok: true, results, failed, partial: failed > 0 });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

/* ------------------------------ subscriptions ----------------------------- */

router.get('/subscriptions', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const { q, expiry } = req.query as any;
  const where: string[] = [];
  const params: any[] = [];
  if (q) { params.push(`%${String(q).toLowerCase()}%`); where.push(`(lower(username) LIKE $${params.length} OR lower(COALESCE(full_name,'')) LIKE $${params.length})`); }
  if (expiry === 'active') where.push('expires_at > now()');
  if (expiry === 'expired') where.push('expires_at <= now()');
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [rows, stat, routerNames] = await Promise.all([
    pool.query(`SELECT * FROM hotspot_subscriptions ${w} ORDER BY (expires_at > now()) DESC, expires_at DESC LIMIT 2000`, params),
    pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE expires_at > now())::int AS active, count(*) FILTER (WHERE expires_at <= now())::int AS expired,
       max(synced_at) AS last_sync FROM hotspot_subscriptions`),
    resolveHotspotRouter()
      .then((r) => (r ? mikrotikListHotspotUsers(r).then((u) => new Set(u.map((x) => String(x.name).toLowerCase()))).catch(() => new Set<string>()) : Promise.resolve(new Set<string>()))),
  ]);
  const data = rows.rows.map((x: any) => ({ ...x, on_router: routerNames.has(String(x.username).toLowerCase()) }));
  res.json({ ok: true, data, stat: stat.rows[0], sync: getLegacyNuxSyncState() });
}));

router.get('/subscriptions/sync/status', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  res.json({ ok: true, ...getLegacyNuxSyncState() });
}));

router.post('/subscriptions/sync', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const state = startLegacyNuxSync();
  if (state.started === false && state.running) {
    return res.status(202).json({ ok: true, started: false, running: true, message: 'A legacy sync is already running', state });
  }
  res.status(202).json({ ok: true, started: true, running: true, state });
}));

router.put('/subscriptions/:id', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const sets: string[] = [];
  const params: any[] = [req.params.id];
  const push = (col: string, val: any) => { params.push(val); sets.push(`${col}=$${params.length}`); };
  if (b.expires_at !== undefined) {
    if (b.expires_at && Number.isNaN(new Date(b.expires_at).getTime())) return res.status(400).json({ message: 'Invalid expires_at' });
    push('expires_at', b.expires_at || null);
  }
  if (b.full_name !== undefined) push('full_name', cleanValue(b.full_name, 200) || null);
  if (b.plan_name !== undefined) push('plan_name', cleanValue(b.plan_name, 100) || null);
  if (b.account_status !== undefined) push('account_status', cleanValue(b.account_status, 40) || null);
  if (b.notes !== undefined) push('notes', String(b.notes || '').slice(0, 2000) || null);
  if (!sets.length) return res.status(400).json({ message: 'No fields to update' });
  sets.push('updated_at=now()');
  const r = await pool.query(`UPDATE hotspot_subscriptions SET ${sets.join(',')} WHERE id=$1 RETURNING *`, params);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  await auditLog({ ...reqActor(req), action: 'HOTSPOT_SUBSCRIPTION_UPDATE', entity_type: 'hotspot_subscription', entity_id: req.params.id, details: { fields: Object.keys(b) } });
  res.json({ ok: true, data: r.rows[0] });
}));

/* -------------------------------- purchases ------------------------------- */

router.get('/purchases', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const { status, q } = req.query as any;
  const where: string[] = [];
  const params: any[] = [];
  if (status) { params.push(String(status).toUpperCase()); where.push(`hp.status=$${params.length}`); }
  if (q) { params.push(`%${String(q).toLowerCase()}%`); where.push(`(lower(hp.mac_address) LIKE $${params.length} OR lower(hp.payment_ref) LIKE $${params.length})`); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [rows, stat] = await Promise.all([
    pool.query(`SELECT hp.id, hp.payment_ref, hp.mac_address, hp.status, hp.amount, hp.trx_id, hp.payer_number, hp.created_at, hp.updated_at,
        v.code AS voucher_code, v.expires_at AS voucher_expires_at, v.status AS voucher_status,
        p.status AS payment_status, bp.name AS package_name, bp.profile_name AS package_profile
      FROM hotspot_purchases hp
      LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
      LEFT JOIN payments p ON p.payment_ref=hp.payment_ref
      LEFT JOIN bandwidth_packages bp ON bp.id=hp.package_id
      ${w} ORDER BY hp.created_at DESC LIMIT 500`, params),
    pool.query(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='PAID')::int AS paid,
        count(*) FILTER (WHERE status='PENDING')::int AS pending,
        COALESCE(SUM(amount) FILTER (WHERE status='PAID'),0)::numeric(14,2) AS revenue,
        COALESCE(SUM(amount) FILTER (WHERE status='PAID' AND created_at::date=current_date),0)::numeric(14,2) AS revenue_today
      FROM hotspot_purchases`),
  ]);
  res.json({ ok: true, data: rows.rows, stat: stat.rows[0] });
}));

router.get('/purchases/:id', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const r = await pool.query(`SELECT hp.id, hp.mac_address, hp.package_id, hp.payment_ref, hp.voucher_id, hp.gateway, hp.amount, hp.status,
      hp.trx_id, hp.payer_number, hp.checkout_url, hp.created_at, hp.updated_at,
      v.code AS voucher_code, v.status AS voucher_status, v.expires_at AS voucher_expires_at, v.plan_name AS voucher_plan, v.package_name AS voucher_package,
      p.status AS payment_status, p.trx_id AS payment_trx, p.verified_at,
      p.gateway_response->>'mode' AS gateway_mode,
      p.gateway_response->>'paymentID' AS gateway_payment_id,
      (p.gateway_response->>'provisioned')::boolean AS provisioned
    FROM hotspot_purchases hp
    LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
    LEFT JOIN payments p ON p.payment_ref=hp.payment_ref
    WHERE hp.id=$1`, [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ message: 'Not found' });
  res.json({ ok: true, data: r.rows[0] });
}));

/* ---------------------------- servers & profiles -------------------------- */

router.get('/servers', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No enabled MikroTik router registered' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    // Some API users are policy-restricted from /ip/hotspot/server (the RB1100
    // answers "no such command prefix"); degrade to profiles-only instead of 500,
    // but surface that this is a policy limitation rather than an empty list.
    const srvR = await rosPrintChecked(api, '/ip/hotspot/server/print', [], 6000);
    ok = srvR.ok;
    const profR = await rosPrintChecked(api, '/ip/hotspot/user/profile/print', [], 6000);
    const mbpsFrom = (rate: any) => {
      const first = String(rate || '').trim().split(/\s+/)[0] || '';
      const part = first.includes('/') ? first.split('/')[1] || first.split('/')[0] : first;
      const m = /^([0-9.]+)\s*([kKmMgG])?/.exec(part);
      if (!m) return 0;
      const n = Number(m[1]);
      const u = (m[2] || '').toLowerCase();
      if (u === 'g') return Math.round(n * 1000);
      if (u === 'k') return Math.max(1, Math.round(n / 1000));
      return Math.round(n);
    };
    const profiles = profR.rows.map((x: any) => {
      const rate = String(x['rate-limit'] || x.rate_limit || '');
      return {
        name: String(x.name || ''), rate_limit: rate,
        shared_users: String(x['shared-users'] || x.shared_users || ''),
        session_timeout: String(x['session-timeout'] || x.session_timeout || ''),
        idle_timeout: String(x['idle-timeout'] || x.idle_timeout || ''),
        address_pool: String(x['address-pool'] || x.address_pool || ''),
        comment: String(x.comment || ''),
        download_mbps: mbpsFrom(rate), upload_mbps: mbpsFrom(rate),
      };
    }).filter((x: any) => x.name);
    const servers = srvR.rows;
    const clean = servers.map((s: any) => ({
      name: s.name, dns_name: s['dns-name'] || '', html_directory: s['html-directory'] || '',
      profile: s.profile || '', login_by: s['login-by'] || '', address_pool: s['address-pool'] || '',
      session_timeout: s['session-timeout'] || '', cookie_lifetime: s['cookie-lifetime'] || '',
    }));
    // Walled-garden state: native host + IP entries (the live payment
    // pass-through), plus the legacy address-list for cleanup visibility only.
    const wgR = await rosPrintChecked(api, '/ip/hotspot/walled-garden/print', [], 6000);
    const wgIpR = await rosPrintChecked(api, '/ip/hotspot/walled-garden/ip/print', [], 6000);
    const payR = await rosPrintChecked(api, '/ip/firewall/address-list/print', [`?list=${PAY_LIST}`], 6000);
    const wg = wgR.ok ? wgR.rows : [];
    const wgIp = wgIpR.ok ? wgIpR.rows : [];
    const pay = payR.ok ? payR.rows : [];
    const ownedHosts = wg.filter((w: any) => String(w.comment || '').startsWith(WG_TAG)).map((w: any) => String(w['dst-host'] || w['dst-address'] || ''));
    const ownedIps = wgIp.filter((w: any) => String(w.comment || '').startsWith(WG_TAG)).map((w: any) => ({
      dst_address: w['dst-address'] || '', dst_port: w['dst-port'] || '', protocol: w.protocol || 'tcp', action: w.action || 'accept',
    }));
    res.json({
      ok: true,
      servers: clean,
      profiles,
      servers_error: srvR.ok ? null : (srvR.error || 'router read failed'),
      profiles_error: profR.ok ? null : (profR.error || 'router read failed'),
      walled_garden: wg.map((w: any) => ({ id: w['.id'], dst: w['dst-address'] || w['dst-host'] || '', comment: w.comment || '' })),
      payment_passthrough: {
        mode: 'walled-garden',
        tag: WG_TAG,
        hosts: [...new Set(ownedHosts)],
        ip_entries: ownedIps,
        // Legacy IP address-list: kept only for cleanup/backward compatibility.
        list: PAY_LIST,
        legacy_tag: PAY_TAG,
        deprecated: true,
        ips: pay.map((x: any) => x.address),
      },
    });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.put('/servers/profiles/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  const b = req.body || {};
  const name = cleanValue(req.params.name, 64);
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found = await rosPrintChecked(api, '/ip/hotspot/user/profile/print', [`?name=${name}`]);
    if (!found.ok) return res.status(502).json({ message: sanitizeRouterError(new Error(found.error), 'look up hotspot profile') });
    if (!found.rows.length) return res.status(404).json({ message: 'Profile not found' });
    const params = [`=.id=${found.rows[0]['.id']}`];
    if (b.rate_limit !== undefined) params.push(`=rate-limit=${validRateLimit(b.rate_limit)}`);
    if (b.session_timeout !== undefined) params.push(`=session-timeout=${validRouterTime(b.session_timeout)}`);
    if (b.idle_timeout !== undefined) params.push(`=idle-timeout=${validRouterTime(b.idle_timeout)}`);
    if (b.shared_users !== undefined) {
      const n = Number(b.shared_users);
      if (!Number.isInteger(n) || n < 1 || n > 1000) return res.status(400).json({ message: 'shared_users must be an integer between 1 and 1000' });
      params.push(`=shared-users=${n}`);
    }
    if (b.address_pool !== undefined) {
      const p = cleanValue(b.address_pool, 64);
      if (p && !/^[A-Za-z0-9_. -]+$/.test(p)) return res.status(400).json({ message: 'Invalid address_pool' });
      params.push(`=address-pool=${p}`);
    }
    if (b.comment !== undefined) params.push(`=comment=${cleanValue(b.comment, 200)}`);
    if (params.length > 1) await api.write('/ip/hotspot/user/profile/set', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_PROFILE_UPDATE', entity_type: 'hotspot_profile', entity_id: name, details: { fields: Object.keys(b) } });
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.status === 400) return res.status(400).json({ message: e.message });
    res.status(502).json({ message: sanitizeRouterError(e, 'update hotspot profile') });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

/* --------------------------- portal template sync ------------------------- */

/** Recursively collect template files as router-relative paths (forward slashes). */
function localTemplateFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(childAbs, childRel);
      else if (ent.isFile()) out.push(childRel);
    }
  };
  walk(TEMPLATE_LOCAL_DIR, '');
  return out.sort();
}
function templateContentLen(rel: string): number {
  try { return fs.readFileSync(path.join(TEMPLATE_LOCAL_DIR, rel), 'utf8').length; }
  catch { try { return fs.statSync(path.join(TEMPLATE_LOCAL_DIR, rel)).size; } catch { return 0; } }
}
let templateSyncRunning = false;

router.get('/template-status', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  TEMPLATE_LOCAL_DIR = findTemplateDir();
  const files = localTemplateFiles();
  const r = await resolveHotspotRouter();
  let onRouter: any[] = [];
  let routerErr: string | null = null;
  if (r) {
    try {
      const api = await acquireMikrotikApi(r, 'API');
      let ok = false;
      try {
        const allR = await rosPrintChecked(api, '/file/print', [], 8000);
        if (!allR.ok) throw new Error(allR.error);
        const all = allR.rows;
        ok = true;
        const prefix = TEMPLATE_ROUTER_DIR + '/';
        onRouter = all.filter((f: any) => String(f.name || '').startsWith(prefix)).map((f: any) => ({ name: String(f.name).slice(prefix.length), size: Number(f.size || 0) }));
      } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
    } catch (e: any) { routerErr = sanitizeRouterError(e, 'read router files'); }
  }
  const routerMap = new Map(onRouter.map((f: any) => [f.name, f.size]));
  res.json({
    ok: true,
    local_dir: TEMPLATE_LOCAL_DIR, router_dir: TEMPLATE_ROUTER_DIR, server: TEMPLATE_SERVER, fetch_base: TEMPLATE_BASE_URL,
    syncing: templateSyncRunning,
    files: files.map((f) => {
      // RouterOS reports text-file sizes in CHARACTERS, so compare against the
      // local content length (not byte size) or UTF-8 files would look stale forever.
      const localSize = templateContentLen(f);
      const remote = routerMap.get(f);
      return { name: f, local_size: localSize, router_size: remote === undefined ? null : remote, in_sync: remote !== undefined && remote === localSize };
    }),
    router_error: routerErr,
  });
}));

router.post('/template-sync', asyncHandler(async (req, res) => {
  if (!guard(req, res, ROUTER_WRITE_ROLES)) return;
  if (templateSyncRunning) return res.status(409).json({ message: 'A template sync is already in progress' });
  TEMPLATE_LOCAL_DIR = findTemplateDir();
  const force = !!((req.body || {}).force);
  const files = localTemplateFiles();
  if (!files.length) return res.status(400).json({ message: `No template files found in ${TEMPLATE_LOCAL_DIR}` });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });

  templateSyncRunning = true;
  // Dedicated connection (mirrors mikrotik-manager's makeApi): a /tool/fetch
  // to an unreachable URL stalls its API session, so a hung fetch abandons the
  // connection and the next file gets a fresh one (pooled connections must
  // never be poisoned by a fetch). Files are written primarily with
  // /file/add + /file/set(contents=...), which works for least-privilege
  // "write"-group API users where /tool/fetch file-open is denied; /tool/fetch
  // remains as a fallback for exotic setups.
  const { RouterOSAPI } = require('node-routeros');
  const { decryptSecretValue } = require('../security/secret-store');
  const tlsInsecure = /^(1|true|yes)$/i.test(String(process.env.HOTSPOT_TEMPLATE_TLS_INSECURE || ''));
  const connect = async () => {
    const tls = !!r.use_ssl;
    const a = new RouterOSAPI({
      host: String(r.host || '').trim(),
      user: String(r.username || 'admin'),
      password: decryptSecretValue(r.password),
      port: Number(r.api_port || (tls ? 8729 : 8728)),
      tls: tls ? { rejectUnauthorized: !tlsInsecure } : false,
      timeout: 15,
    });
    a.on('error', () => { });
    await a.connect();
    return a;
  };
  const results: any[] = [];
  let api: any = null;
  // Timeout-guarded: `!empty` (file not present yet — the main fetch case)
  // can leave a node-routeros print promise pending forever.
  const filePrint = (name: string) => rosPrintT(api, '/file/print', [`?name=${name}`], 5000);
  const ensureRouterDir = async (relDir: string) => {
    if (!relDir) return;
    const parts = relDir.split('/');
    let cur = TEMPLATE_ROUTER_DIR;
    for (const part of parts) {
      cur = `${cur}/${part}`;
      const found = await filePrint(cur);
      if (!found.length) {
        try { await api.write('/file/add', [`=name=${cur}`, '=type=directory']); } catch { /* directory may already exist or be implicit */ }
      }
    }
  };
  try {
    api = await connect();
    for (const f of files) {
      const dst = `${TEMPLATE_ROUTER_DIR}/${f}`;
      let content = '';
      try { content = fs.readFileSync(path.join(TEMPLATE_LOCAL_DIR, f), 'utf8'); } catch { content = ''; }
      const localSize = content.length;
      try {
        const existing = await filePrint(dst);
        const remSize = existing.length ? Number(existing[0].size || 0) : -1;
        if (!force && remSize === localSize) { results.push({ name: f, status: 'skipped', size: remSize }); continue; }
        const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
        if (dir) await ensureRouterDir(dir);
        for (const e2 of existing) { try { await api.write('/file/remove', [`=.id=${e2['.id']}`]); } catch { } }
        let via = 'api';
        try {
          // Primary: create + set contents (works for write-group API users).
          const addRes: any = await api.write('/file/add', [`=name=${dst}`]);
          const newId = Array.isArray(addRes) ? addRes[0]?.ret : addRes?.ret;
          if (!newId) throw new Error('file/add returned no id');
          await api.write('/file/set', [`=.id=${newId}`, `=contents=${content}`]);
        } catch (apiErr) {
          // Fallback: /tool/fetch download (needs a user allowed to open files).
          via = 'fetch';
          const encPath = f.split('/').map(encodeURIComponent).join('/');
          await Promise.race([
            api.write('/tool/fetch', [`=url=${TEMPLATE_BASE_URL}/hotspot-template/${encPath}`, `=dst-path=${dst}`]),
            new Promise((_, rej) => setTimeout(() => rej(new Error('fetch timeout')), 12000)),
          ]);
        }
        await new Promise((rr) => setTimeout(rr, 400));
        const after = await filePrint(dst);
        const newSize = after.length ? Number(after[0].size || 0) : 0;
        results.push({ name: f, status: newSize === localSize ? 'fetched' : 'failed', size: newSize, via, ...(newSize === localSize ? {} : { error: 'file size mismatch after write' }) });
      } catch (e: any) {
        logger.warn({ file: f, err: e?.message || String(e) }, '[HotspotAdmin] template sync file failed');
        const msg = e?.message === 'fetch timeout' ? 'fetch timeout' : (e?.message === 'file mismatch' ? e.message : 'router write failed');
        results.push({ name: f, status: 'failed', error: msg });
        // A blocked fetch stalls this session: drop it and start fresh for the next file.
        try { await api.close(); } catch { }
        try { api = await connect(); } catch { results.push({ name: '(remaining files)', status: 'aborted', error: 'router unreachable' }); break; }
      }
    }
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_TEMPLATE_SYNC', entity_type: 'hotspot', entity_id: TEMPLATE_ROUTER_DIR, details: { results: results.slice(0, 30) } });
    const failed = results.filter((x) => x.status === 'failed' || x.status === 'aborted').length;
    res.json({ ok: failed === 0, results, failed });
  } catch (e: any) {
    res.status(502).json({ ok: false, message: sanitizeRouterError(e, 'sync portal templates'), results });
  } finally {
    templateSyncRunning = false;
    try { await api?.close(); } catch { }
  }
}));

/* -------------------------------- portal info ----------------------------- */

router.get('/portal-info', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  let pkgs: any[] = [];
  let packagesError: string | null = null;
  try { pkgs = await listHotspotPackages(); } catch (e: any) { logger.warn({ err: e?.message }, '[HotspotAdmin] package list failed'); packagesError = 'Could not load hotspot packages'; }
  res.json({
    ok: true,
    portal: {
      login_url: process.env.WALLED_GARDEN_PORTAL_URL || 'https://izandesk.duckdns.org/walled-garden',
      captive_login: process.env.HOTSPOT_PORTAL_URL || 'http://izandesk.duckdns.org/hotspot-login',
      callback: process.env.BKASH_CALLBACK_URL || '',
      package_profile: HOTSPOT_PACKAGE_PROFILE,
      packages: pkgs,
      packages_error: packagesError,
    },
    gateway: { passthrough_list: PAY_LIST, passthrough_tag: PAY_TAG, fetch_base: TEMPLATE_BASE_URL, router_template_dir: TEMPLATE_ROUTER_DIR },
  });
}));

export default router;
