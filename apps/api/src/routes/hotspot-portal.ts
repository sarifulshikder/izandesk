import { Router } from 'express';
import { asyncHandler } from './helpers';
import { createRateLimiter } from '../security/rate-limit';
import { callerIp, getPublicBrand } from '../integrations/captive';
import { pool } from '../db';
import {
  PortalAuthResult, normalizeMac, validateVoucherForLogin, validateMobilePinForLogin,
  resolveHotspotRouter, provisionHotspotSession, disconnectHotspotMac, removeHotspotUser,
  recordHotspotSession, directLoginHotspotClient,
} from '../integrations/hotspot-portal';
import { acquireMikrotikApi, releaseMikrotikApi } from '../integrations/mikrotik-manager';
import { rosPrint } from '../integrations/mikrotik';
import {
  listHotspotPackages, startHotspotPurchase, getHotspotPurchaseStatus, completeHotspotPurchase,
  getLatestHotspotPurchase, connectHotspotPurchase,
} from '../integrations/hotspot-purchase';

/**
 * Public hotspot captive-portal API — the IzanDesk Wi-Fi sign-in page backend.
 * No staff auth: every route is rate-limited per caller IP and only ever acts on
 * the caller's own MAC/session. Mounted at /api/hotspot/portal BEFORE the staff
 * /api/hotspot router (a catch-all 404 keeps requests from falling through).
 *
 * Flow: client joins hotspot -> captive redirect loads the IzanDesk page with its
 * MAC -> page posts {voucher | phone+pin, mac} here -> we validate, provision a
 * session-scoped router hotspot user, record the session, and return the ephemeral
 * router login credentials for the page to complete the MikroTik HTTP login.
 */
const router: Router = Router();

const loginLimiter = createRateLimiter('hotspot-portal-login', 12, 60_000);
const readLimiter = createRateLimiter('hotspot-portal-read', 90, 60_000);
const purchaseLimiter = createRateLimiter('hotspot-portal-purchase', 8, 60_000);
const connectLimiter = createRateLimiter('hotspot-portal-connect', 40, 60_000);

function reqHost(req: any): string {
  return String(req?.headers?.['x-forwarded-host'] || req?.get?.('host') || '').split(',')[0].trim();
}

async function throttle(req: any, res: any, limiter: ReturnType<typeof createRateLimiter>, max?: number): Promise<boolean> {
  const r = await limiter.checkDistributed(callerIp(req) || 'unknown', max);
  if (!r.allowed) {
    res.setHeader('Retry-After', String(r.retryAfterSec));
    res.status(429).json({ message: `Too many attempts. Try again in ${r.retryAfterSec}s.` });
    return false;
  }
  return true;
}

/** Branding for the sign-in page (public). */
router.get('/brand', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, readLimiter))) return;
  res.json({ ok: true, brand: await getPublicBrand({ host: reqHost(req) }) });
}));

/**
 * Validate a voucher or mobile+PIN and provision router access.
 * Body: { mode?: 'voucher'|'mobile', code?, phone?, pin?, mac } — `mac` is the
 * client's Wi-Fi MAC (from the captive redirect) and is required to bind the session.
 */
router.post('/login', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, loginLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body || {};
  const mac = normalizeMac(String(b.mac || ''));
  const ip = callerIp(req);
  if (!mac || mac === 'unknown') return res.status(400).json({ message: 'Client MAC address is required' });

  let auth: PortalAuthResult;
  const mode = String(b.mode || '').toLowerCase();
  const code = String(b.code ?? b.voucher ?? '').trim();
  if (mode === 'voucher' || (!mode && code)) {
    auth = await validateVoucherForLogin(code);
  } else {
    auth = await validateMobilePinForLogin(String(b.phone || ''), String(b.pin ?? b.password ?? ''), { mac, ip });
  }
  if (!auth.ok) return res.status(401).json({ message: auth.error, code: auth.code });

  const rt = await resolveHotspotRouter();
  const prov = await provisionHotspotSession({ router: rt, mac, profile: auth.profile, label: auth.label, expiresAt: auth.expires_at });
  if (!prov.ok) return res.status(502).json({ message: prov.error });

  // Preferred path: log the device in server-side via /ip/hotspot/active/login
  // (phpNuxBill method). No browser form POST, so no captive-portal CSP /
  // mixed-content issues and it works across the 10.77.0.1 portal origin.
  const direct = await directLoginHotspotClient({
    router: rt, mac, username: prov.router_username, password: prov.password,
    preferredServer: process.env.HOTSPOT_TEMPLATE_SERVER || 'hs888',
  });

  const sessionId = await recordHotspotSession({
    auth_type: auth.auth_type,
    voucher_id: auth.auth_type === 'VOUCHER' ? auth.voucher_id : null,
    portal_user_id: auth.auth_type === 'MOBILE' ? auth.portal_user_id : null,
    router_id: rt?.id || null, router_username: prov.router_username, mac, ip: direct.ip || ip,
    phone: auth.auth_type === 'MOBILE' ? auth.phone : null,
    label: auth.label, profile: prov.profile, plan_name: auth.plan_name, expires_at: auth.expires_at,
    status: direct.connected ? 'ACTIVE' : 'ASSIGNED',
  });
  if (auth.auth_type === 'VOUCHER') {
    await pool.query('UPDATE hotspot_vouchers SET mac_address=$2 WHERE id=$1', [auth.voucher_id, mac]).catch(() => {});
  }

  if (direct.connected) {
    return res.json({
      ok: true, connected: true, session_id: sessionId, auth_type: auth.auth_type,
      plan_name: auth.plan_name, profile: prov.profile, expires_at: auth.expires_at, ip: direct.ip || null,
    });
  }
  // Direct login could not complete (device not on the Wi-Fi yet, or the router
  // refused). Hand back the ephemeral, MAC-bound credentials so the page can fall
  // back to the MikroTik HTTP login form; the captive page only uses this on the
  // plain-HTTP portal where a form POST is allowed.
  res.json({
    ok: true, connected: false, needs_wifi: !!direct.needs_wifi, session_id: sessionId, auth_type: auth.auth_type,
    plan_name: auth.plan_name, profile: prov.profile, expires_at: auth.expires_at,
    message: direct.error || undefined,
    login: { username: prov.router_username, password: prov.password, mac, profile: prov.profile },
  });
}));

/** Session status for a MAC (public; only the caller's own session). Enriched
 *  best-effort with LIVE router counters (uptime, bytes, time-left) for the
 *  premium status page; falls back to the DB row alone when the router read fails. */
router.get('/session', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, readLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const mac = normalizeMac(String(req.query.mac || ''));
  const ip = callerIp(req);
  if (!mac) return res.json({ ok: true, authenticated: false });
  const r = await pool.query(
    `SELECT auth_type,label,plan_name,profile,started_at,expires_at,bytes_in,bytes_out,router_username
       FROM hotspot_sessions WHERE status='ACTIVE' AND mac_address=$1 AND (expires_at IS NULL OR expires_at > now())
      ORDER BY started_at DESC LIMIT 1`, [mac]);
  const s = r.rows[0];
  if (!s) return res.json({ ok: true, authenticated: false, ip });

  let live: any = null;
  try {
    const rt = await resolveHotspotRouter();
    if (rt) {
      const api = await acquireMikrotikApi(rt, 'API');
      let ok = false;
      try {
        const rows: any[] = await rosPrint(api, '/ip/hotspot/active/print', [`?mac-address=${mac.toUpperCase()}`]).catch(() => []);
        // Match strictly by normalized MAC — never fall back to another user's row.
        const row = rows.find((a: any) => normalizeMac(String(a['mac-address'] || '')) === mac);
        if (row) {
          ok = true;
          // RouterOS: bytes-in = received FROM client (upload), bytes-out = sent TO client (download).
          live = {
            uptime: String(row.uptime || ''),
            idle_time: String(row['idle-time'] || ''),
            session_time_left: String(row['session-time-left'] || ''),
            bytes_up: Number(row['bytes-in'] || 0),
            bytes_down: Number(row['bytes-out'] || 0),
            address: String(row.address || ''),
            login_by: String(row['login-by'] || ''),
          };
        }
      } finally { await releaseMikrotikApi(rt, api, ok, 'API'); }
    }
  } catch { /* live enrichment is best-effort */ }

  const { router_username, ...session } = s as any;
  res.json({
    ok: true, authenticated: true, ip, session,
    user_label: s.label || null,
    live,
  });
}));

/** Log the caller's own session out (disconnect + remove the router user). */
router.post('/logout', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, loginLimiter))) return;
  const mac = normalizeMac(String((req.body || {}).mac || ''));
  if (!mac) return res.status(400).json({ message: 'mac is required' });
  const rt = await resolveHotspotRouter();
  const s = (await pool.query(
    `SELECT id, router_username FROM hotspot_sessions WHERE status='ACTIVE' AND mac_address=$1 ORDER BY started_at DESC LIMIT 1`, [mac])).rows[0];
  if (rt) {
    await disconnectHotspotMac(rt, mac).catch(() => {});
    if (s?.router_username) await removeHotspotUser(rt, s.router_username).catch(() => {});
  }
  if (s) await pool.query("UPDATE hotspot_sessions SET status='DISCONNECTED', updated_at=now() WHERE id=$1", [s.id]);
  res.json({ ok: true });
}));

/* ---------------- Online voucher purchase (bKash) ---------------- */

/** Sellable hotspot packages for the Buy tab (public, rate-limited). */
router.get('/packages', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, readLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const packages = await listHotspotPackages();
  res.json({ ok: true, packages, currency: 'BDT' });
}));

/**
 * Open a bKash tokenized checkout for a hotspot package purchase.
 * Body: { mac, package_id }. Returns { checkout_url } which the page redirects
 * the browser to; payment completion happens on the gateway callback and the
 * page picks the result up from /purchase-status.
 */
router.post('/purchase', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, purchaseLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body || {};
  try {
    const out = await startHotspotPurchase({
      mac: String(b.mac || ''),
      package_id: String(b.package_id || ''),
      requestOrigin: reqHost(req),
      login_url: b.login_url ? String(b.login_url) : null,
      dst: b.dst ? String(b.dst) : null,
    });
    res.json(out);
  } catch (e: any) {
    const status = Number(e?.status) || 502;
    res.status(status).json({ message: e?.message || 'Could not start the purchase' });
  }
}));

/**
 * Latest purchase for the caller's MAC (public). When the login page loads
 * WITHOUT a ?purchase= return param, it calls this: a PAID purchase whose HTTP
 * login never happened (session still ASSIGNED) returns the voucher code so the
 * page can auto-connect the phone hands-free. Once logged in (session ACTIVE)
 * the code is no longer returned.
 */
router.get('/purchase-latest', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, readLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const out = await getLatestHotspotPurchase(String(req.query.mac || ''));
  if (!out) return res.json({ ok: true, purchase: null });
  res.json({ ok: true, purchase: out });
}));

/** Purchase status for the owning MAC (public; polled by the login page after
 *  the gateway redirect). The voucher code is NEVER returned here — once PAID the
 *  page calls /connect, which logs the device in server-side. */
router.get('/purchase-status', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, readLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const out = await getHotspotPurchaseStatus(String(req.query.mac || ''), String(req.query.ref || req.query.purchase || ''));
  if (!out) return res.status(404).json({ message: 'Purchase not found' });
  res.json(out);
}));

/**
 * Complete a PAID hotspot purchase by logging the device in server-side.
 * Body: { mac, payment_ref }. This is the hands-free finish of the Buy flow: the
 * bKash callback minted the voucher + pre-provisioned the router user; here we
 * re-provision (to obtain a fresh password) and call /ip/hotspot/active/login.
 *
 * Returns:
 *   { ok:true, connected:true }               — device is online.
 *   { ok:true, connected:false, needs_wifi }  — paid, but the phone is not on the
 *     Wi-Fi (mobile data / app switch). The page waits for the reconnect.
 *   { ok:false, message }                     — not paid / expired / router error.
 */
router.post('/connect', asyncHandler(async (req, res) => {
  if (!(await throttle(req, res, connectLimiter))) return;
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body || {};
  const mac = normalizeMac(String(b.mac || ''));
  const paymentRef = String(b.payment_ref || b.paymentRef || b.purchase || '').trim();
  if (!mac || mac === 'unknown') return res.status(400).json({ ok: false, message: 'Client MAC address is required' });
  if (!paymentRef) return res.status(400).json({ ok: false, message: 'payment_ref is required' });
  try {
    const out = await connectHotspotPurchase(mac, paymentRef);
    if (!out.ok) {
      const status = out.code === 'not_paid' ? 409 : out.code === 'expired' ? 410 : 502;
      return res.status(status).json(out);
    }
    res.json(out);
  } catch (e: any) {
    res.status(502).json({ ok: false, message: e?.message || 'Could not complete the purchase' });
  }
}));

/**
 * DEV/SANDBOX-ONLY test hook: complete a pending hotspot purchase without a
 * real gateway payment, exercising the exact same completion path the bKash
 * callback uses (voucher mint + provisioning). Fails closed in production and
 * whenever the gateway is not in SANDBOX mode — mirroring the sandbox-checkout
 * escape hatch in portal-payments.
 */
router.post('/test-complete', asyncHandler(async (req, res) => {
  if (process.env.NODE_ENV === 'production') return res.status(403).json({ message: 'Disabled in production' });
  if (!(await throttle(req, res, loginLimiter))) return;
  const ref = String((req.body || {}).payment_ref || '').trim();
  if (!ref) return res.status(400).json({ message: 'payment_ref is required' });
  const prR = await pool.query(`SELECT * FROM payments WHERE payment_ref=$1 AND purpose='HOTSPOT_VOUCHER'`, [ref]);
  const pr = prR.rows[0];
  if (!pr) return res.status(404).json({ message: 'Pending hotspot payment not found' });
  const mode = String(pr.gateway_response?.mode || 'SANDBOX').toUpperCase();
  if (mode !== 'SANDBOX') return res.status(403).json({ message: 'Test completion is only allowed for SANDBOX payments' });
  const done = await completeHotspotPurchase(pr, { transactionStatus: 'COMPLETED', trxID: `SANDBOX-E2E-${Date.now()}` }, '01700000000');
  res.json(done);
}));

// Never fall through to the staff-authed /api/hotspot router.
router.use((req, res) => res.status(404).json({ message: 'Not found' }));

export default router;
