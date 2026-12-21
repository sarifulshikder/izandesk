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
 * Staff-authed (mounted under /api/hotspot behind authMiddleware). Router reads
 * go through the pooled mikrotik-manager; the legacy template fetch uses a
 * dedicated connection because a blocked /tool/fetch stalls its API session.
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
import { rosPrint, mikrotikListHotspotUsers, mikrotikListHotspotProfiles } from '../integrations/mikrotik';
import { resolveHotspotRouter, normalizeMac, disconnectHotspotMac } from '../integrations/hotspot-portal';
import { runLegacyNuxSync } from '../integrations/legacy-nux-sync';
import { HOTSPOT_PACKAGE_PROFILE, listHotspotPackages, PAY_LIST, PAY_TAG } from '../integrations/hotspot-purchase';

const router: Router = Router();

const ADMIN_ROLES = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'];
function guard(req: any, res: any, roles: string[] = ADMIN_ROLES) {
  if (!roles.includes(String((req as any).user?.role || ''))) { res.status(403).json({ message: 'Forbidden' }); return false; }
  return true;
}

const TEMPLATE_LOCAL_DIR = process.env.HOTSPOT_TEMPLATE_LOCAL_DIR || '/app/apps/web/public/hotspot-template';
const TEMPLATE_ROUTER_DIR = process.env.HOTSPOT_TEMPLATE_ROUTER_DIR || 'disk1/hspot-izan';
const TEMPLATE_SERVER = process.env.HOTSPOT_TEMPLATE_SERVER || 'hs888';
const TEMPLATE_BASE_URL = (process.env.HOTSPOT_TEMPLATE_URL || 'http://10.77.0.1').replace(/\/$/, '');

/**
 * rosPrint with a hard timeout. node-routeros can leave a filtered print
 * promise pending forever when the router answers `!empty` (no match) — the
 * exact case these lookups hit whenever a user/file does not exist yet. A
 * timeout resolves to [] so callers take the create/fetch path instead of
 * stalling the request.
 */
async function rosPrintT(api: any, pth: string, params: any[] = [], ms = 6000): Promise<any[]> {
  try {
    const out = await Promise.race([
      api.write(pth, params.length ? params : undefined),
      new Promise((_, rej) => setTimeout(() => rej(new Error('ros timeout')), ms)),
    ]);
    return Array.isArray(out) ? out : [out];
  } catch {
    return [];
  }
}

/* ------------------------------- dashboard ------------------------------- */

router.get('/stats', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const db = await Promise.all([
    pool.query(`SELECT
        count(*) FILTER (WHERE status='AVAILABLE')::int AS vouchers_available,
        count(*) FILTER (WHERE status IN ('SOLD','ACTIVE'))::int AS vouchers_active,
        count(*) FILTER (WHERE status IN ('SOLD','ACTIVE','USED'))::int AS vouchers_sold,
        COALESCE(SUM(price) FILTER (WHERE status IN ('SOLD','ACTIVE','USED')),0)::numeric(14,2) AS voucher_revenue
      FROM hotspot_vouchers`),
    pool.query(`SELECT
        count(*)::int AS purchases_total,
        count(*) FILTER (WHERE status='PAID')::int AS purchases_paid,
        COALESCE(SUM(amount) FILTER (WHERE status='PAID'),0)::numeric(14,2) AS purchases_revenue,
        COALESCE(SUM(amount) FILTER (WHERE status='PAID' AND created_at::date = current_date),0)::numeric(14,2) AS purchases_revenue_today,
        count(*) FILTER (WHERE status='PAID' AND created_at::date = current_date)::int AS purchases_today
      FROM hotspot_purchases`),
    pool.query(`SELECT
        count(*)::int AS subs_total,
        count(*) FILTER (WHERE expires_at > now())::int AS subs_active,
        count(*) FILTER (WHERE expires_at <= now())::int AS subs_expired
      FROM hotspot_subscriptions`),
    pool.query(`SELECT count(*)::int AS portal_users FROM hotspot_portal_users WHERE status='ACTIVE'`),
    pool.query(`SELECT count(*)::int AS live_sessions FROM hotspot_sessions WHERE status='ACTIVE' AND (expires_at IS NULL OR expires_at > now())`),
    pool.query(`SELECT COALESCE(SUM(amount),0)::numeric(14,2) AS revenue_today FROM payments WHERE status='COMPLETED' AND purpose='HOTSPOT_VOUCHER' AND verified_at::date = current_date`),
  ]).catch(() => null);
  let net: any = { ok: false };
  try {
    const r = await resolveHotspotRouter();
    if (r) {
      const api = await acquireMikrotikApi(r, 'API');
      let ok = false;
      try {
        const [act, usr] = await Promise.all([
          rosPrint(api, '/ip/hotspot/active/print'),
          rosPrint(api, '/ip/hotspot/user/print'),
        ]);
        net = { ok: true, online: act.length, users_total: usr.length };
        ok = true;
      } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
    } else {
      net = { ok: false, error: 'No enabled MikroTik router registered' };
    }
  } catch (e: any) { net = { ok: false, error: e?.message || String(e) }; }
  res.json({
    ok: true,
    vouchers: db ? db[0].rows[0] : null,
    purchases: db ? db[1].rows[0] : null,
    subscriptions: db ? db[2].rows[0] : null,
    portal_users: db ? db[3].rows[0] : null,
    izandesk_sessions: db ? db[4].rows[0] : null,
    revenue_today: db ? db[5].rows[0] : null,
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
    const [active, hosts, users] = await Promise.all([
      rosPrint(api, '/ip/hotspot/active/print'),
      rosPrint(api, '/ip/hotspot/host/print'),
      rosPrint(api, '/ip/hotspot/user/print'),
    ]);
    ok = true;
    const userByMac = new Map(users.filter((u: any) => u['mac-address']).map((u: any) => [String(u['mac-address']).toUpperCase(), u]));
    const hostByMac = new Map(hosts.filter((h: any) => h['mac-address']).map((h: any) => [String(h['mac-address']).toUpperCase(), h]));
    const sessions = active.filter((a: any) => a['user'] || a['mac-address']).map((a: any) => {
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
    const unauthHosts = hosts.filter((h: any) => String(h.authorized) !== 'true').length;
    res.json({ ok: true, router: { id: r.id, name: r.name || r.host }, sessions, hosts_total: hosts.length, unauth_hosts: unauthHosts });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.post('/live/disconnect', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const mac = normalizeMac(String(b.mac || ''));
  const username = String(b.username || '').trim();
  if (!mac && !username) return res.status(400).json({ message: 'mac or username is required' });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    let removed = 0;
    if (mac) {
      const act: any[] = await rosPrintT(api, '/ip/hotspot/active/print', [`?mac-address=${mac}`]);
      for (const a of act) { await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]); removed++; }
    }
    if (!removed && username) {
      const act: any[] = await rosPrintT(api, '/ip/hotspot/active/print', [`?user=${username}`]);
      for (const a of act) { await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]); removed++; }
    }
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_DISCONNECT', entity_type: 'hotspot', entity_id: mac || username, details: { removed } });
    res.json({ ok: true, removed });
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
    try { live = await rosPrint(api, '/ip/hotspot/active/print'); ok = true; }
    finally { await releaseMikrotikApi(r, api, ok, 'API'); }
  } catch { /* offline router: still list users */ }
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
  res.json({ ok: true, data: out, total: out.length });
}));

router.post('/router-users', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ message: 'name is required' });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const params = [`=name=${name}`, `=password=${String(b.password || crypto.randomBytes(6).toString('base64url'))}`, `=profile=${String(b.profile || HOTSPOT_PACKAGE_PROFILE)}`];
    if (b.comment) params.push(`=comment=${String(b.comment)}`);
    if (b.mac_address) params.push(`=mac-address=${normalizeMac(String(b.mac_address))}`);
    if (b.disabled) params.push('=disabled=yes');
    if (b.limit_uptime) params.push(`=limit-uptime=${String(b.limit_uptime)}`);
    const created = await api.write('/ip/hotspot/user/add', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_CREATE', entity_type: 'hotspot_user', entity_id: name, details: { profile: b.profile } });
    res.status(201).json({ ok: true, created });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.put('/router-users/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const name = String(req.params.name || '');
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found: any[] = await rosPrintT(api, '/ip/hotspot/user/print', [`?name=${name}`]);
    if (!found.length) return res.status(404).json({ message: 'Router user not found' });
    const params = [`=.id=${found[0]['.id']}`];
    if (b.password !== undefined && b.password !== '') params.push(`=password=${String(b.password)}`);
    if (b.profile !== undefined) params.push(`=profile=${String(b.profile)}`);
    if (b.comment !== undefined) params.push(`=comment=${String(b.comment)}`);
    if (b.mac_address !== undefined) params.push(`=mac-address=${normalizeMac(String(b.mac_address))}`);
    if (b.disabled !== undefined) params.push(b.disabled ? '=disabled=yes' : '=disabled=no');
    if (b.limit_uptime !== undefined) params.push(`=limit-uptime=${String(b.limit_uptime)}`);
    if (params.length > 1) await api.write('/ip/hotspot/user/set', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_UPDATE', entity_type: 'hotspot_user', entity_id: name, details: { fields: Object.keys(b) } });
    res.json({ ok: true });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.delete('/router-users/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const name = String(req.params.name || '');
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found: any[] = await rosPrintT(api, '/ip/hotspot/user/print', [`?name=${name}`]);
    if (found.length) {
      await api.write('/ip/hotspot/user/remove', [`=.id=${found[0]['.id']}`]);
      ok = true;
    }
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_DELETE', entity_type: 'hotspot_user', entity_id: name, details: {} });
    res.json({ ok: true });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.post('/router-users/bulk', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const names: string[] = Array.isArray(b.names) ? b.names.map((x: any) => String(x)).filter(Boolean) : [];
  const action = String(b.action || '').toLowerCase();
  if (!names.length || !['disable', 'enable', 'remove', 'disconnect'].includes(action)) {
    return res.status(400).json({ message: 'names[] and action (disable|enable|remove|disconnect) are required' });
  }
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  const results: any[] = [];
  try {
    for (const name of names.slice(0, 500)) {
      try {
        const found: any[] = await rosPrintT(api, '/ip/hotspot/user/print', [`?name=${name}`]);
        if (!found.length) { results.push({ name, ok: false, error: 'not found' }); continue; }
        if (action === 'remove') {
          await api.write('/ip/hotspot/user/remove', [`=.id=${found[0]['.id']}`]);
        } else if (action === 'disconnect') {
          const act: any[] = await rosPrintT(api, '/ip/hotspot/active/print', [`?user=${name}`]);
          for (const a of act) await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]);
        } else {
          await api.write('/ip/hotspot/user/set', [`=.id=${found[0]['.id']}`, action === 'disable' ? '=disabled=yes' : '=disabled=no']);
        }
        results.push({ name, ok: true });
      } catch (e: any) { results.push({ name, ok: false, error: e?.message || String(e) }); }
    }
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_USER_BULK', entity_type: 'hotspot_user', entity_id: String(names.length), details: { action, names: names.slice(0, 50) } });
    res.json({ ok: true, results });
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
  res.json({ ok: true, data, stat: stat.rows[0] });
}));

router.post('/subscriptions/sync', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  res.json(await runLegacyNuxSync());
}));

router.put('/subscriptions/:id', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const sets: string[] = [];
  const params: any[] = [req.params.id];
  const push = (col: string, val: any) => { params.push(val); sets.push(`${col}=$${params.length}`); };
  if (b.expires_at !== undefined) push('expires_at', b.expires_at || null);
  if (b.full_name !== undefined) push('full_name', b.full_name || null);
  if (b.plan_name !== undefined) push('plan_name', b.plan_name || null);
  if (b.account_status !== undefined) push('account_status', b.account_status || null);
  if (b.notes !== undefined) push('notes', b.notes || null);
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
  const r = await pool.query(`SELECT hp.*, v.code AS voucher_code, v.status AS voucher_status, v.expires_at AS voucher_expires_at,
      p.status AS payment_status, p.trx_id AS payment_trx, p.verified_at, p.gateway_response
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
  const profiles = await mikrotikListHotspotProfiles(r).catch(() => []);
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    // Some API users are policy-restricted from /ip/hotspot/server (the RB1100
    // answers "no such command prefix"); degrade to profiles-only instead of 500.
    const servers: any[] = await rosPrint(api, '/ip/hotspot/server/print').catch(() => []);
    ok = true;
    const clean = servers.map((s: any) => ({
      name: s.name, dns_name: s['dns-name'] || '', html_directory: s['html-directory'] || '',
      profile: s.profile || '', login_by: s['login-by'] || '', address_pool: s['address-pool'] || '',
      session_timeout: s['session-timeout'] || '', cookie_lifetime: s['cookie-lifetime'] || '',
    }));
    // Walled garden + payment pass-through state for the portal page.
    const wg: any[] = await rosPrint(api, '/ip/hotspot/walled-garden/print').catch(() => []);
    const pay: any[] = await rosPrint(api, '/ip/firewall/address-list/print', [`?list=${PAY_LIST}`]).catch(() => []);
    res.json({ ok: true, servers: clean, profiles, walled_garden: wg.map((w: any) => ({ id: w['.id'], dst: w['dst-address'] || w['dst-host'] || '', comment: w.comment || '' })), payment_passthrough: { list: PAY_LIST, tag: PAY_TAG, ips: pay.map((x: any) => x.address) } });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

router.put('/servers/profiles/:name', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const b = req.body || {};
  const name = String(req.params.name || '');
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });
  const api = await acquireMikrotikApi(r, 'API');
  let ok = false;
  try {
    const found: any[] = await rosPrintT(api, '/ip/hotspot/user/profile/print', [`?name=${name}`]);
    if (!found.length) return res.status(404).json({ message: 'Profile not found' });
    const params = [`=.id=${found[0]['.id']}`];
    if (b.rate_limit !== undefined) params.push(`=rate-limit=${String(b.rate_limit)}`);
    if (b.session_timeout !== undefined) params.push(`=session-timeout=${String(b.session_timeout)}`);
    if (b.idle_timeout !== undefined) params.push(`=idle-timeout=${String(b.idle_timeout)}`);
    if (b.shared_users !== undefined) params.push(`=shared-users=${String(b.shared_users)}`);
    if (b.address_pool !== undefined) params.push(`=address-pool=${String(b.address_pool)}`);
    if (b.comment !== undefined) params.push(`=comment=${String(b.comment)}`);
    if (params.length > 1) await api.write('/ip/hotspot/user/profile/set', params);
    ok = true;
    await auditLog({ ...reqActor(req), action: 'HOTSPOT_PROFILE_UPDATE', entity_type: 'hotspot_profile', entity_id: name, details: { fields: Object.keys(b) } });
    res.json({ ok: true });
  } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
}));

/* --------------------------- portal template sync ------------------------- */

function localTemplateFiles(): string[] {
  try { return fs.readdirSync(TEMPLATE_LOCAL_DIR).filter((f) => { try { return fs.statSync(path.join(TEMPLATE_LOCAL_DIR, f)).isFile(); } catch { return false; } }); }
  catch { return []; }
}

router.get('/template-status', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const files = localTemplateFiles();
  const r = await resolveHotspotRouter();
  let onRouter: any[] = [];
  let routerErr: string | null = null;
  if (r) {
    try {
      const api = await acquireMikrotikApi(r, 'API');
      let ok = false;
      try {
        const all: any[] = await rosPrint(api, '/file/print');
        ok = true;
        const prefix = TEMPLATE_ROUTER_DIR + '/';
        onRouter = all.filter((f: any) => String(f.name || '').startsWith(prefix)).map((f: any) => ({ name: String(f.name).slice(prefix.length), size: Number(f.size || 0) }));
      } finally { await releaseMikrotikApi(r, api, ok, 'API'); }
    } catch (e: any) { routerErr = e?.message || String(e); }
  }
  const routerMap = new Map(onRouter.map((f: any) => [f.name, f.size]));
  res.json({
    ok: true,
    local_dir: TEMPLATE_LOCAL_DIR, router_dir: TEMPLATE_ROUTER_DIR, server: TEMPLATE_SERVER, fetch_base: TEMPLATE_BASE_URL,
    files: files.map((f) => {
      // RouterOS reports text-file sizes in CHARACTERS, so compare against the
      // local content length (not byte size) or UTF-8 files would look stale forever.
      const localSize = (() => {
        try { return fs.readFileSync(path.join(TEMPLATE_LOCAL_DIR, f), 'utf8').length; }
        catch { try { return fs.statSync(path.join(TEMPLATE_LOCAL_DIR, f)).size; } catch { return 0; } }
      })();
      const remote = routerMap.get(f);
      return { name: f, local_size: localSize, router_size: remote === undefined ? null : remote, in_sync: remote !== undefined && remote >= localSize };
    }),
    router_error: routerErr,
  });
}));

router.post('/template-sync', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const force = !!((req.body || {}).force);
  const files = localTemplateFiles();
  if (!files.length) return res.status(400).json({ message: `No template files found in ${TEMPLATE_LOCAL_DIR}` });
  const r = await resolveHotspotRouter();
  if (!r) return res.status(404).json({ message: 'No router' });

  // Dedicated connection (mirrors mikrotik-manager's makeApi): a /tool/fetch
  // to an unreachable URL stalls its API session, so a hung fetch abandons the
  // connection and the next file gets a fresh one (pooled connections must
  // never be poisoned by a fetch). Files are written primarily with
  // /file/add + /file/set(contents=...), which works for least-privilege
  // "write"-group API users where /tool/fetch file-open is denied; /tool/fetch
  // remains as a fallback for exotic setups.
  const { RouterOSAPI } = require('node-routeros');
  const { decryptSecretValue } = require('../security/secret-store');
  const connect = async () => {
    const tls = !!r.use_ssl;
    const a = new RouterOSAPI({
      host: String(r.host || '').trim(),
      user: String(r.username || 'admin'),
      password: decryptSecretValue(r.password),
      port: Number(r.api_port || (tls ? 8729 : 8728)),
      tls: tls ? { rejectUnauthorized: false } : false,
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
  try {
    api = await connect();
    for (const f of files) {
      const dst = `${TEMPLATE_ROUTER_DIR}/${f}`;
      // Content + character length (RouterOS text sizes are in characters).
      let content = '';
      try { content = fs.readFileSync(path.join(TEMPLATE_LOCAL_DIR, f), 'utf8'); } catch { content = ''; }
      const localSize = content.length;
      try {
        const existing = await filePrint(dst);
        const remSize = existing.length ? Number(existing[0].size || 0) : -1;
        if (!force && remSize >= localSize && remSize > 0) { results.push({ name: f, status: 'skipped', size: remSize }); continue; }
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
          await Promise.race([
            api.write('/tool/fetch', [`=url=${TEMPLATE_BASE_URL}/hotspot-template/${encodeURIComponent(f)}`, `=dst-path=${dst}`]),
            new Promise((_, rej) => setTimeout(() => rej(new Error('fetch timeout (gateway unreachable?)')), 12000)),
          ]);
        }
        await new Promise((rr) => setTimeout(rr, 400));
        const after = await filePrint(dst);
        const newSize = after.length ? Number(after[0].size || 0) : 0;
        results.push({ name: f, status: newSize > 0 ? 'fetched' : 'failed', size: newSize, via });
        if (newSize <= 0) throw new Error('file missing after write');
      } catch (e: any) {
        const msg = String(e?.message || e);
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
    res.status(502).json({ ok: false, message: e?.message || String(e), results });
  } finally {
    try { await api?.close(); } catch { }
  }
}));

/* -------------------------------- portal info ----------------------------- */

router.get('/portal-info', asyncHandler(async (req, res) => {
  if (!guard(req, res)) return;
  const pkgs = await listHotspotPackages().catch(() => []);
  res.json({
    ok: true,
    portal: {
      login_url: process.env.WALLED_GARDEN_PORTAL_URL || 'https://izandesk.duckdns.org/walled-garden',
      captive_login: process.env.HOTSPOT_PORTAL_URL || 'http://izandesk.duckdns.org/hotspot-login',
      callback: process.env.BKASH_CALLBACK_URL || '',
      package_profile: HOTSPOT_PACKAGE_PROFILE,
      packages: pkgs,
    },
    gateway: { passthrough_list: PAY_LIST, passthrough_tag: PAY_TAG, fetch_base: TEMPLATE_BASE_URL, router_template_dir: TEMPLATE_ROUTER_DIR },
  });
}));

export default router;
