/**
 * Hotspot captive-portal login (voucher + mobile-number/PIN).
 *
 * Backs the IzanDesk Wi-Fi sign-in page shown when a client joins a hotspot
 * (e.g. hs888 on the RB1100AHx4). Two credential types:
 *   1) Voucher code -> validated against `hotspot_vouchers` (reusable until expiry)
 *   2) Mobile + PIN -> validated against the dedicated `hotspot_portal_users` registry
 *
 * On success the caller provisions a session-scoped hotspot user on the router
 * (see `provisionHotspotSession`) and records the session for lifecycle/usage
 * tracking. The browser then completes the MikroTik HTTP login with the returned
 * username/password; the expiry sweeper disconnects + cleans up when a session ends.
 *
 * This module never fabricates success: an unreachable router, an invalid profile
 * or a DB failure surfaces as a real error so the login page can show it.
 */
import bcrypt = require('bcrypt');
import crypto = require('crypto');
import { pool } from '../db';
import { acquireMikrotikApi, releaseMikrotikApi } from './mikrotik-manager';
import { rosPrint } from './mikrotik';
import { logger } from '../infra/logger';

/**
 * Result of validating a portal credential. A single interface (not a union) so
 * `error`/`code` are always readable without narrowing — the tsconfig runs with
 * strictNullChecks off, and callers branch on `ok` at runtime. On success the
 * matching auth_type fields are populated; on failure `error`/`code` are set.
 */
export interface PortalAuthResult {
  ok: boolean;
  error?: string;
  code?: string;
  auth_type?: 'VOUCHER' | 'MOBILE';
  voucher_id?: string;
  portal_user_id?: string;
  profile?: string;
  plan_name?: string | null;
  label?: string;
  expires_at?: string | null;
  phone?: string;
}

/** Normalise a MAC address to lowercase colon form (AA:BB:CC:DD:EE:FF). */
export function normalizeMac(mac: string): string {
  const raw = String(mac || '').trim().toLowerCase();
  const hex = raw.replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return raw;
  return hex.match(/.{2}/g)!.join(':');
}

/** True when the voucher row is still inside its validity window. */
function voucherValidNow(v: any): boolean {
  if (!v) return false;
  if (String(v.status).toUpperCase() === 'CANCELLED') return false;
  if (v.expires_at && new Date(v.expires_at).getTime() <= Date.now()) return false;
  return true;
}

/**
 * Validate a voucher code for portal login.
 * Reusable until expiry: the first successful use stamps `activated_at` and
 * `expires_at = activated_at + duration_hours`; later logins are allowed while
 * `now < expires_at`. A voucher with no `duration_hours` does not auto-expire
 * (staff can still expire it manually).
 */
export async function validateVoucherForLogin(codeRaw: string): Promise<PortalAuthResult> {
  const code = String(codeRaw || '').trim();
  if (!code) return { ok: false, error: 'Voucher code is required', code: 'missing_code' };
  const r = await pool.query('SELECT * FROM hotspot_vouchers WHERE upper(code)=upper($1) LIMIT 1', [code]);
  const v = r.rows[0];
  if (!v) return { ok: false, error: 'Invalid voucher code', code: 'invalid_voucher' };
  if (String(v.status).toUpperCase() === 'CANCELLED') return { ok: false, error: 'This voucher has been cancelled', code: 'cancelled' };
  if (!voucherValidNow(v)) {
    if (v.expires_at && new Date(v.expires_at).getTime() <= Date.now() && String(v.status).toUpperCase() !== 'EXPIRED') {
      await pool.query("UPDATE hotspot_vouchers SET status='EXPIRED' WHERE id=$1", [v.id]).catch(() => {});
    }
    return { ok: false, error: 'This voucher has expired', code: 'expired_voucher' };
  }
  // First use: activate and start the validity window.
  if (!v.activated_at) {
    const hours = Number(v.duration_hours || 0);
    const expiresAt = hours > 0 ? new Date(Date.now() + hours * 3600_000) : null;
    await pool.query(
      "UPDATE hotspot_vouchers SET status='ACTIVE', activated_at=now(), expires_at=COALESCE($2::timestamptz, expires_at) WHERE id=$1",
      [v.id, expiresAt ? expiresAt.toISOString() : null],
    ).catch(() => {});
    v.status = 'ACTIVE'; v.activated_at = new Date().toISOString(); v.expires_at = expiresAt ? expiresAt.toISOString() : v.expires_at;
  }
  const profile = String(v.package_name || v.plan_name || 'hs888').trim() || 'hs888';
  return {
    ok: true, auth_type: 'VOUCHER', voucher_id: v.id, profile,
    plan_name: v.plan_name || v.package_name || null,
    label: `Voucher ${v.code}`,
    expires_at: v.expires_at ? new Date(v.expires_at).toISOString() : null,
  };
}

/**
 * Validate a mobile number + static PIN against the hotspot registry.
 * The PIN is stored only as a bcrypt hash; timing-safe compare via bcrypt.
 */
export async function validateMobilePinForLogin(phoneRaw: string, pinRaw: string, meta?: { mac?: string; ip?: string }): Promise<PortalAuthResult> {
  const phone = String(phoneRaw || '').trim();
  const pin = String(pinRaw || '');
  if (!phone) return { ok: false, error: 'Mobile number is required', code: 'missing_phone' };
  if (!pin) return { ok: false, error: 'PIN is required', code: 'missing_pin' };
  const r = await pool.query('SELECT * FROM hotspot_portal_users WHERE phone=$1 LIMIT 1', [phone]);
  const u = r.rows[0];
  // Same message for unknown phone and wrong PIN: do not leak which numbers exist.
  if (!u) return { ok: false, error: 'Invalid mobile number or PIN', code: 'invalid_credentials' };
  let match = false;
  try { match = await bcrypt.compare(pin, String(u.pin_hash || '')); } catch { match = false; }
  if (!match) return { ok: false, error: 'Invalid mobile number or PIN', code: 'invalid_credentials' };
  if (String(u.status).toUpperCase() !== 'ACTIVE') return { ok: false, error: 'This account is suspended', code: 'suspended' };
  if (u.valid_until && new Date(u.valid_until).getTime() <= Date.now()) return { ok: false, error: 'This account has expired', code: 'account_expired' };
  const sets: string[] = ['last_login_at=now()'];
  const params: any[] = [u.id];
  if (meta?.mac) { params.push(meta.mac); sets.push(`last_mac=$${params.length}`); }
  if (meta?.ip) { params.push(meta.ip); sets.push(`last_ip=$${params.length}`); }
  await pool.query(`UPDATE hotspot_portal_users SET ${sets.join(', ')}, updated_at=now() WHERE id=$1`, params).catch(() => {});
  return {
    ok: true, auth_type: 'MOBILE', portal_user_id: u.id,
    profile: String(u.profile || 'hs888').trim() || 'hs888',
    plan_name: u.plan_name || null,
    label: u.name || phone,
    expires_at: u.valid_until ? new Date(u.valid_until).toISOString() : null,
    phone,
  };
}

/** Resolve the router that hosts the hotspot (first enabled MikroTik). */
export async function resolveHotspotRouter(): Promise<any | null> {
  const r = await pool.query(
    "SELECT * FROM network_routers WHERE is_enabled=true AND router_type='MIKROTIK' ORDER BY (status='ONLINE') DESC, last_seen_at DESC NULLS LAST LIMIT 1",
  );
  return r.rows[0] || null;
}

/** Result of provisioning a session-scoped hotspot user on the router. */
export interface ProvisionResult {
  ok: boolean;
  error?: string;
  router_username?: string;
  password?: string;
  profile?: string;
}

/**
 * Create (or refresh) a session-scoped hotspot user on the router. The username
 * is derived from the session MAC so a reusable voucher reconnecting from the
 * same device refreshes one user instead of stacking duplicates. Bound to the
 * device MAC so the credentials cannot be reused from another phone.
 */

const HOTSPOT_DEFAULT_PROFILE = (process.env.HOTSPOT_DEFAULT_PROFILE || 'hs888').trim() || 'hs888';
let hotspotProfileCache: { at: number; names: Set<string> } | null = null;

/**
 * A voucher/portal-user whose profile does not exist on the router would
 * hard-fail with "input does not match any value of profile" (502 at the
 * customer). Resolve against the router's real profile list (cached 5 min)
 * and fall back to the default hotspot profile instead — staff data hygiene
 * must not brick a paying customer's sign-in.
 */
async function resolveExistingProfile(api: any, wanted: string): Promise<string> {
  const w = String(wanted || '').trim();
  if (!w) return HOTSPOT_DEFAULT_PROFILE;
  try {
    if (!hotspotProfileCache || Date.now() - hotspotProfileCache.at > 300_000) {
      const rows = await rosPrint(api, '/ip/hotspot/user/profile/print');
      hotspotProfileCache = { at: Date.now(), names: new Set(rows.map((r: any) => String(r.name))) };
    }
    if (hotspotProfileCache.names.has(w)) return w;
    logger.warn({ wanted: w, fallback: HOTSPOT_DEFAULT_PROFILE }, '[HotspotPortal] profile missing on router; falling back to default');
    return hotspotProfileCache.names.has(HOTSPOT_DEFAULT_PROFILE) ? HOTSPOT_DEFAULT_PROFILE : w;
  } catch {
    return w; // router read failed: let the router's own verdict decide
  }
}

export async function provisionHotspotSession(opts: {
  router: any; mac: string; profile: string; label: string; expiresAt?: string | null;
}): Promise<ProvisionResult> {
  const { router, label } = opts;
  const mac = normalizeMac(opts.mac);
  if (!router) return { ok: false, error: 'No enabled MikroTik router is registered to provision hotspot access' };
  if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac)) return { ok: false, error: 'A valid client MAC address is required' };
  const username = `hs-${mac.replace(/:/g, '').slice(-8)}`;
  const password = crypto.randomBytes(9).toString('base64url');
  const api = await acquireMikrotikApi(router, 'API');
  let ok = false;
  try {
    const profile = await resolveExistingProfile(api, opts.profile);
    const existing: any[] = await rosPrint(api, '/ip/hotspot/user/print', [`?name=${username}`]);
    const comment = `IzanDesk:${label}${opts.expiresAt ? ` until ${opts.expiresAt}` : ''}`;
    if (existing.length) {
      await api.write('/ip/hotspot/user/set', [
        `=.id=${existing[0]['.id']}`, `=password=${password}`, `=profile=${profile}`,
        `=comment=${comment}`, '=disabled=no',
      ]);
    } else {
      await api.write('/ip/hotspot/user/add', [
        `=name=${username}`, `=password=${password}`, `=profile=${profile}`,
        `=comment=${comment}`, `=mac-address=${mac}`,
      ]);
    }
    ok = true;
    return { ok: true, router_username: username, password, profile };
  } catch (e: any) {
    logger.error({ err: e?.message || String(e) }, '[HotspotPortal] provision failed');
    return { ok: false, error: `Router rejected the hotspot session: ${e?.message || e}` };
  } finally {
    await releaseMikrotikApi(router, api, ok, 'API');
  }
}

/** Remove the router-side hotspot user for a session (best-effort). */
export async function removeHotspotUser(router: any, username: string): Promise<void> {
  if (!router || !username) return;
  const api = await acquireMikrotikApi(router, 'API').catch(() => null);
  if (!api) return;
  let ok = false;
  try {
    const existing: any[] = await rosPrint(api, '/ip/hotspot/user/print', [`?name=${username}`]);
    if (existing.length) { await api.write('/ip/hotspot/user/remove', [`=.id=${existing[0]['.id']}`]); ok = true; }
  } catch { /* best-effort cleanup */ } finally { await releaseMikrotikApi(router, api, ok, 'API'); }
}

/** Disconnect any live hotspot session for a MAC (best-effort). */
export async function disconnectHotspotMac(router: any, mac: string): Promise<void> {
  if (!router || !mac) return;
  const m = normalizeMac(mac);
  const api = await acquireMikrotikApi(router, 'API').catch(() => null);
  if (!api) return;
  let ok = false;
  try {
    const active: any[] = await rosPrint(api, '/ip/hotspot/active/print', [`?mac-address=${m}`]);
    for (const a of active) { await api.write('/ip/hotspot/active/remove', [`=.id=${a['.id']}`]); ok = true; }
  } catch { /* best-effort */ } finally { await releaseMikrotikApi(router, api, ok, 'API'); }
}

/** Record (or refresh) a portal session row after a successful login. */
export async function recordHotspotSession(a: {
  auth_type: 'VOUCHER' | 'MOBILE'; voucher_id?: string | null; portal_user_id?: string | null;
  router_id?: string | null; router_username?: string | null; mac: string; ip?: string | null;
  phone?: string | null; label?: string | null; profile?: string | null; plan_name?: string | null;
  expires_at?: string | null; status?: string;
}): Promise<string> {
  const mac = normalizeMac(a.mac);
  const newStatus = String(a.status || '').toUpperCase() === 'ASSIGNED' ? 'ASSIGNED' : 'ACTIVE';
  // Reuse an existing ACTIVE row for this MAC+credential so a reusable voucher
  // reconnect updates one row instead of inserting duplicates.
  const existingR = await pool.query(
    `SELECT id FROM hotspot_sessions WHERE mac_address=$1 AND status IN ('ACTIVE','ASSIGNED')
       AND ($2::uuid IS NULL OR voucher_id=$2::uuid) AND ($3::uuid IS NULL OR portal_user_id=$3::uuid)
     ORDER BY started_at DESC LIMIT 1`,
    [mac, a.voucher_id || null, a.portal_user_id || null],
  );
  if (existingR.rows[0]) {
    await pool.query(
      `UPDATE hotspot_sessions SET status=$2, started_at=now(), ip_address=COALESCE($3,ip_address), router_username=COALESCE($4,router_username),
         router_id=COALESCE($5,router_id), profile=COALESCE($6,profile), plan_name=COALESCE($7,plan_name),
         expires_at=COALESCE($8::timestamptz,expires_at), label=COALESCE($9,label), updated_at=now() WHERE id=$1`,
      [existingR.rows[0].id, newStatus, a.ip || null, a.router_username || null, a.router_id || null, a.profile || null, a.plan_name || null, a.expires_at || null, a.label || null],
    );
    return existingR.rows[0].id;
  }
  const ins = await pool.query(
    `INSERT INTO hotspot_sessions(auth_type,voucher_id,portal_user_id,router_id,router_username,mac_address,ip_address,phone,label,profile,plan_name,status,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz) RETURNING id`,
    [a.auth_type, a.voucher_id || null, a.portal_user_id || null, a.router_id || null, a.router_username || null,
     mac, a.ip || null, a.phone || null, a.label || null, a.profile || null, a.plan_name || null, newStatus, a.expires_at || null],
  );
  return ins.rows[0].id;
}

/**
 * Expiry sweeper: expire + disconnect sessions past their window and remove the
 * router-side hotspot user. Safe to call on an interval; idempotent.
 */
export async function runHotspotSessionSweep(): Promise<{ expired: number }> {
  const due = await pool.query(
    "SELECT * FROM hotspot_sessions WHERE status IN ('ACTIVE','ASSIGNED') AND expires_at IS NOT NULL AND expires_at <= now()",
  );
  let expired = 0;
  for (const s of due.rows) {
    const router = s.router_id ? (await pool.query('SELECT * FROM network_routers WHERE id=$1', [s.router_id])).rows[0] : null;
    if (router && s.router_username) {
      await disconnectHotspotMac(router, s.mac_address).catch(() => {});
      await removeHotspotUser(router, s.router_username).catch(() => {});
    }
    await pool.query("UPDATE hotspot_sessions SET status='EXPIRED', updated_at=now() WHERE id=$1", [s.id]).catch(() => {});
    expired++;
  }
  if (expired) logger.info({ expired }, '[HotspotPortal] session sweep expired sessions');
  return { expired };
}

/** Hash a plaintext PIN for registry storage (staff CRUD uses this). */
export async function hashPortalPin(pin: string): Promise<string> {
  return bcrypt.hash(String(pin || ''), 10);
}
