/**
 * Online hotspot voucher purchase (bKash tokenized checkout) — the captive-portal
 * "Buy Voucher" flow for walk-in Wi-Fi customers with no subscriber account.
 *
 * Lifecycle:
 *   1. `startHotspotPurchase` — customer picks a hotspot package on the login
 *      page; we insert a PENDING payments row (subscriber_id NULL, purpose
 *      HOTSPOT_VOUCHER) + a hotspot_purchases row, open a bKash tokenized
 *      checkout via the payment-bkash plugin, and make sure the gateway host
 *      is reachable for UNAUTHENTICATED hotspot clients (firewall pass-through
 *      on the router — bKash checkout is HTTPS and the hotspot otherwise
 *      hijacks/resets it).
 *   2. bKash redirects the customer's browser to /api/billing/payments/bkash/callback.
 *      That route verifies the payment with bKash execute (query params are never
 *      trusted), then — for this purpose — calls `completeHotspotPurchase`.
 *   3. `completeHotspotPurchase` — mints the voucher (hotspot_vouchers, validity
 *      from the package), marks the payment COMPLETED, and pre-provisions the
 *      MAC-bound hotspot user + session so the phone auto-connects. The login
 *      page polls `getHotspotPurchaseStatus` and completes the MikroTik HTTP
 *      login with the minted code.
 *
 * This module never fabricates success: gateway failures, missing vouchers and
 * router problems surface as real errors. The only synthetic path is the dev-only
 * test hook in routes/hotspot-portal.ts (sandbox-gated), mirroring
 * confirmSandboxCheckout in portal-payments.
 */
import crypto = require('crypto');
import { pool } from '../db';
import { getKernel } from '../kernel/kernel-instance';
import { resolveHotspotRouter, normalizeMac, provisionHotspotSession, recordHotspotSession, directLoginHotspotClient } from './hotspot-portal';
import { syncVoucherToRadius } from './hotspot-radius';
import { acquireMikrotikApi, releaseMikrotikApi } from './mikrotik-manager';
import { rosPrint } from './mikrotik';
import { addValidity } from './settings';
import { decryptCredentialsObject, decryptSecretValue } from '../security/secret-store';
import { logger } from '../infra/logger';

/** Router hotspot *user* profile that purchased vouchers provision. Packages
 *  are filtered by bandwidth_packages.profile_name = this (so PPPoE packages
 *  never leak into the Wi-Fi Buy tab). */
export const HOTSPOT_PACKAGE_PROFILE = (process.env.HOTSPOT_PACKAGE_PROFILE || 'hs888').trim() || 'hs888';

/** LEGACY address-list + rule tag for the old IP-based gateway pass-through.
 *  Kept only so existing admin UI / cleanup tooling can reference it; the live
 *  flow now uses native MikroTik walled-garden entries (see below). */
export const PAY_LIST = 'izn-pay-allow';
export const PAY_TAG = 'IzanDesk-HotspotPay';

/** Comment prefix for walled-garden entries IzanDesk owns. The manager only
 *  adds/removes entries carrying this prefix, so phpNuxBill (or manual) entries
 *  are never touched. */
export const WG_TAG = 'IzanDesk:walled-garden';
/** Private portal origin served to unauthenticated clients over plain HTTP.
 *  The hub DNATs 10.77.0.1:80 -> izandesk-web:3000 and a single native
 *  /ip/hotspot/walled-garden/ip rule lets unauth clients reach it. */
export const HOTSPOT_PORTAL_IP = (process.env.HOTSPOT_PORTAL_IP || '10.77.0.1').trim() || '10.77.0.1';
export const HOTSPOT_PORTAL_PORT = Number(process.env.HOTSPOT_PORTAL_PORT || 80) || 80;

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

/** Package validity -> voucher duration in hours (voucher expires_at uses the
 *  calendar-accurate addValidity; hours are recorded for reference). */
export function validityToHours(pkg: any): number | null {
  const v = Math.max(1, Math.floor(Number(pkg?.validity_value) || 1));
  const u = String(pkg?.validity_unit || 'DAYS').toUpperCase();
  if (u === 'HOURS') return v;
  if (u === 'MONTHS' || u === 'CALENDAR_MONTH') return v * 720;
  return v * 24; // DAYS and anything unknown fall back to day granularity
}

/** Validity label for the Buy tab UI (e.g. "7 Days"). */
export function validityLabel(pkg: any): string {
  const v = Math.max(1, Math.floor(Number(pkg?.validity_value) || 1));
  const u = String(pkg?.validity_unit || 'DAYS').toUpperCase();
  const unit = u === 'MONTHS' || u === 'CALENDAR_MONTH' ? (v === 1 ? 'Month' : 'Months') : u === 'HOURS' ? (v === 1 ? 'Hour' : 'Hours') : (v === 1 ? 'Day' : 'Days');
  return `${v} ${unit}`;
}

/** Sellable hotspot packages for the captive-portal Buy tab. */
export async function listHotspotPackages() {
  const r = await pool.query(
    `SELECT id, name, price, validity_value, validity_unit, description, download_mbps, upload_mbps
       FROM bandwidth_packages
      WHERE is_active=true AND COALESCE(profile_name,'')=$1
      ORDER BY price ASC, name ASC`,
    [HOTSPOT_PACKAGE_PROFILE],
  );
  return (r.rows || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    price: Number(p.price || 0),
    validity: validityLabel(p),
    validity_value: p.validity_value ?? null,
    validity_unit: p.validity_unit || null,
    duration_hours: validityToHours(p),
    description: p.description || null,
    currency: 'BDT',
  })).filter((p: any) => p.price > 0);
}

/* ------------------------------------------------------------------ */
/* Native hotspot walled-garden: let UNAUTHENTICATED clients reach the */
/* payment gateway + the portal, instead of the hotspot hijack/reset. */
/* RouterOS matches /ip/hotspot/walled-garden by host name for BOTH    */
/* HTTP and HTTPS (HTTPS via TLS SNI), so rotating CDN edge IPs are    */
/* handled natively — no DNS resolution, address lists or firewall     */
/* rule ordering. Managed entirely by izandesk, idempotent.            */
/* ------------------------------------------------------------------ */

/** Hosts that must ALWAYS be reachable for unauthenticated clients. Probed from
 *  the live payment.bkash.com document + its JS bundle: the checkout page loads
 *  Turnstile (challenges.cloudflare.com), the customer-validation API
 *  (tc-customer-validation.pgw-tc.pay.bka.sh), FingerprintJS (m1.openfpcdn.io)
 *  and Google Fonts. Wildcards cover subdomains; the bare domain is added too
 *  because RouterOS `*.x.com` does not match the apex `x.com`. Extend via
 *  HOTSPOT_PAY_HOSTS (comma-separated). */
const DEFAULT_WG_HOSTS = [
  // bKash tokenized checkout (live + sandbox) and its API hosts.
  'bkash.com', '*.bkash.com',
  'sandbox.payment.bkash.com',
  'payment.bkash.com',
  'bka.sh', '*.bka.sh',
  'tokenized.pay.bka.sh',
  'tc-customer-validation.pgw-tc.pay.bka.sh',
  'tc-customer-validation.sbpgw-tc.pay.bka.sh',
  // Cloudflare Turnstile + captcha the checkout page loads.
  'challenges.cloudflare.com', '*.challenges.cloudflare.com',
  'ca.cloudflarecaptcha.com',
  // FingerprintJS device fingerprint the checkout page loads.
  'm1.openfpcdn.io',
  // bKash page assets (nice-to-have; keeps the checkout from stalling).
  'fonts.googleapis.com', 'fonts.gstatic.com',
  // Our own portal + gateway callback/return host (public HTTPS).
  'izandesk.duckdns.org',
  // Hotspot DNS name used by the router login fallback.
  'wifi.izan.zone',
];

/** Hostnames the walled-garden must allow for unauthenticated clients: the fixed
 *  set + anything from HOTSPOT_PAY_HOSTS + the portal/callab origins + the
 *  dynamic checkout host of recent purchases. IP literals are skipped (they
 *  belong in /ip/hotspot/walled-garden/ip, not the host list). */
export function paymentPassthroughHosts(extra: string[] = []): string[] {
  const hosts = new Set<string>(DEFAULT_WG_HOSTS);
  const add = (s: string) => {
    const h = String(s || '').trim().toLowerCase();
    if (!h) return;
    // Skip bare IPs here — the host walled-garden matches names, not addresses.
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return;
    hosts.add(h);
  };
  for (const e of String(process.env.HOTSPOT_PAY_HOSTS || '').split(',')) add(e);
  for (const e of extra) {
    const s = String(e || '').trim();
    if (!s) continue;
    try { const u = new URL(s); if (u.hostname) add(u.hostname); }
    catch { if (/^[a-z0-9.*-]+$/i.test(s)) add(s); } // bare hostname / wildcard
  }
  for (const env of [process.env.PUBLIC_BASE_URL, process.env.PORTAL_URL, process.env.CAPTIVE_PORTAL_BASE_URL]) {
    try { const u = new URL(String(env || '')); if (u.hostname) add(u.hostname); } catch {}
  }
  return [...hosts];
}

/**
 * Ensure unauthenticated hotspot clients can reach the payment gateway and the
 * portal, using NATIVE MikroTik walled-garden entries:
 *   - `/ip/hotspot/walled-garden` host entries (action=allow, dst-host) — matched
 *     by name for HTTP and HTTPS (SNI), so rotating CDN IPs are handled natively.
 *   - one `/ip/hotspot/walled-garden/ip` entry (action=accept, tcp 10.77.0.1:80)
 *     for the private portal origin.
 * Only entries carrying the IzanDesk WG_TAG comment are managed, so phpNuxBill
 * or manual entries are never touched. Safe to call on every purchase and from
 * the refresh job; idempotent.
 */
export async function ensureHotspotWalledGarden(hostnames: string[] = []): Promise<{ ok: boolean; hosts?: string[]; error?: string }> {
  const router = await resolveHotspotRouter();
  if (!router) return { ok: false, error: 'No enabled MikroTik router registered' };
  const hosts = paymentPassthroughHosts(hostnames);
  const api = await acquireMikrotikApi(router, 'API').catch(() => null);
  if (!api) return { ok: false, error: 'Router API unavailable' };
  let ok = false;
  try {
    // 1) Host entries: /ip/hotspot/walled-garden (default action=allow).
    const existing: any[] = await rosPrint(api, '/ip/hotspot/walled-garden/print').catch(() => []);
    const owned = existing.filter((e: any) => String(e.comment || '').startsWith(WG_TAG));
    const have = new Set(owned.map((e: any) => String(e['dst-host'] || '').toLowerCase()));
    for (const h of hosts) {
      const hl = h.toLowerCase();
      if (have.has(hl)) continue;
      await api.write('/ip/hotspot/walled-garden/add', [`=dst-host=${h}`, `=comment=${WG_TAG}:pay`])
        .catch((e: any) => logger.warn({ host: h, err: e?.message }, '[HotspotPurchase] walled-garden host add failed'));
    }
    // 2) Portal IP entry: /ip/hotspot/walled-garden/ip (action=accept, tcp :80).
    const ipEntries: any[] = await rosPrint(api, '/ip/hotspot/walled-garden/ip/print').catch(() => []);
    const ipOwned = ipEntries.filter((e: any) => String(e.comment || '').startsWith(WG_TAG));
    const ipHave = ipOwned.some((e: any) =>
      String(e['dst-address'] || '').split('/')[0] === HOTSPOT_PORTAL_IP && Number(e['dst-port'] || 0) === HOTSPOT_PORTAL_PORT);
    if (!ipHave) {
      await api.write('/ip/hotspot/walled-garden/ip/add', [
        '=action=accept', '=protocol=tcp', `=dst-address=${HOTSPOT_PORTAL_IP}`, `=dst-port=${HOTSPOT_PORTAL_PORT}`,
        `=comment=${WG_TAG}:portal-ip`,
      ]).catch((e: any) => logger.warn({ err: e?.message }, '[HotspotPurchase] walled-garden portal-ip add failed'));
    }
    ok = true;
    return { ok: true, hosts };
  } catch (e: any) {
    logger.error({ err: e?.message || String(e) }, '[HotspotPurchase] walled-garden ensure failed');
    return { ok: false, error: e?.message || String(e) };
  } finally {
    await releaseMikrotikApi(router, api, ok, 'API');
  }
}

/** Periodic self-heal: re-assert the walled-garden for hosts of recent PENDING
 *  purchases (covers a router reset/reboot that wipes walled-garden entries). */
export async function runHotspotPassthroughRefresh(): Promise<void> {
  const r = await pool.query(
    `SELECT DISTINCT checkout_url FROM hotspot_purchases
      WHERE status='PENDING' AND created_at > now() - interval '6 hours' AND checkout_url IS NOT NULL`,
  ).catch(() => ({ rows: [] as any[] }));
  const extra = (r.rows || []).map((x: any) => String(x.checkout_url)).filter(Boolean);
  const res = await ensureHotspotWalledGarden(extra);
  if (!res.ok) logger.warn({ error: res.error }, '[HotspotPurchase] walled-garden refresh skipped');
  // Expire stale PENDING checkouts (gateway sessions are short-lived) so the
  // admin list and reconciliation don't accumulate dead rows forever.
  await pool.query(
    `UPDATE hotspot_purchases SET status='EXPIRED', updated_at=now()
      WHERE status='PENDING' AND created_at < now() - interval '45 minutes'`,
  ).catch(() => {});
  await pool.query(
    `UPDATE payments SET status='EXPIRED', updated_at=now()
      WHERE status='PENDING' AND purpose='HOTSPOT_VOUCHER' AND created_at < now() - interval '45 minutes'`,
  ).catch(() => {});
}

let lastWgEnsureAt = 0;
/** Throttled self-heal for the frequent purchase-status poll. */
function ensureWalledGardenSoon(hosts: string[] = []): void {
  const now = Date.now();
  if (now - lastWgEnsureAt < 60_000) return;
  lastWgEnsureAt = now;
  void ensureHotspotWalledGarden(hosts).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Purchase lifecycle                                                  */
/* ------------------------------------------------------------------ */

/** Public HTTPS origin for the post-payment return URL. The phone may be on
 *  mobile data (bKash app switch) or have roamed off the Wi-Fi during checkout,
 *  so a private portal origin would be unreachable there; the public host is also
 *  in the walled garden, so it still works while unauthenticated on the Wi-Fi.
 *  Only known/public portal hosts are used — never the request's raw Host. */
function publicPortalOrigin(): string {
  for (const env of [process.env.PUBLIC_BASE_URL, process.env.PORTAL_URL, process.env.CAPTIVE_PORTAL_BASE_URL]) {
    try {
      const o = new URL(String(env || '')).origin;
      if (/^https:\/\//i.test(o)) return o;
    } catch {}
  }
  // Fall back to the canonical public host over HTTPS.
  return 'https://izandesk.duckdns.org';
}

function checkoutHostOf(url: string | null | undefined): string | null {
  try { return url ? new URL(String(url)).hostname : null; } catch { return null; }
}

/**
 * The MikroTik HTTP-login target (+ original destination) carried through the
 * purchase so the return page can auto-submit the credentials. These end up as
 * a form action in the customer's browser after payment, so only private-range
 * hosts and the known hotspot DNS names are accepted — never an arbitrary URL.
 */
export function safeLoginTarget(value: any): string {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 200 || /[\r\n]/.test(raw)) return '';
  let u: URL;
  try { u = new URL(raw); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  const h = u.hostname;
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(h)) {
    const p = h.split('.').map(Number);
    const priv = p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || h === '127.0.0.1';
    return priv ? u.toString() : '';
  }
  if (/^(wifi\.izan\.zone|([a-z0-9-]+\.)*izan\.zone)$/i.test(h)) return u.toString();
  return '';
}

/**
 * Open a bKash tokenized checkout for a hotspot package purchase.
 * Returns the checkout URL the login page redirects the browser to.
 */
export async function startHotspotPurchase(input: {
  mac: string; package_id: string; requestOrigin?: string | null;
  login_url?: string | null; dst?: string | null; payer_phone?: string | null;
}): Promise<{
  ok: true; payment_ref: string; amount: number; currency: string; gateway: string; mode: string;
  simulated: boolean; checkout_url: string | null; walled_garden_warning?: string; passthrough_warning?: string;
  package: { id: string; name: string; price: number; validity: string };
}> {
  const mac = normalizeMac(input.mac);
  if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac)) throw httpError(400, 'A valid client MAC address is required');
  const pkgId = String(input.package_id || '').trim();
  if (!pkgId) throw httpError(400, 'package_id is required');

  const pkgR = await pool.query('SELECT * FROM bandwidth_packages WHERE id=$1', [pkgId]).catch((e: any) => {
    if (e?.code === '22P02') throw httpError(404, 'Package not found');
    throw e;
  });
  const pkg = pkgR.rows[0];
  if (!pkg) throw httpError(404, 'Package not found');
  if (!pkg.is_active && String(pkg.is_active).toUpperCase() !== 'TRUE') throw httpError(400, 'This package is not available for purchase');
  if (String(pkg.profile_name || '').trim() !== HOTSPOT_PACKAGE_PROFILE) {
    throw httpError(400, 'This package is not a hotspot package');
  }
  const amount = Number(pkg.price || 0);
  if (!(amount > 0)) throw httpError(400, 'This package has no valid price for online purchase');

  // Idempotent reuse: a fresh PENDING checkout for the same MAC+package is
  // returned as-is (double-taps, page reloads) instead of stacking checkouts.
  // The window is short because gateway sessions expire (~30 min on bKash):
  // an older row must never hand the customer a dead checkout URL.
  const reuse = await pool.query(
    `SELECT hp.payment_ref, hp.checkout_url, p.status AS pay_status, p.gateway_response
       FROM hotspot_purchases hp JOIN payments p ON p.payment_ref=hp.payment_ref
      WHERE hp.mac_address=$1 AND hp.package_id=$2 AND hp.status='PENDING'
        AND hp.created_at > now() - interval '10 minutes'
      ORDER BY hp.created_at DESC LIMIT 1`,
    [mac, pkgId],
  );
  const reuseRow = reuse.rows[0];
  if (reuseRow?.checkout_url && String(reuseRow.pay_status).toUpperCase() === 'PENDING') {
    return {
      ok: true, payment_ref: reuseRow.payment_ref, amount, currency: 'BDT', gateway: 'bkash',
      mode: String(reuseRow.gateway_response?.mode || 'SANDBOX'), simulated: !!reuseRow.gateway_response?.simulated,
      checkout_url: reuseRow.checkout_url,
      package: { id: pkg.id, name: pkg.name, price: amount, validity: validityLabel(pkg) },
    };
  }

  const gateway = 'bkash';
  // Decrypt DB credentials the same way getGatewayConfig does: the plugin
  // receives raw strings, and an encrypted base_url would fail the fetch as an
  // unsupported URL scheme ("fetch failed").
  const cfgRow = (await pool.query('SELECT * FROM payment_gateway_configs WHERE gateway=$1', [gateway])).rows[0] || null;
  const cfg = cfgRow ? {
    ...cfgRow,
    credentials: decryptCredentialsObject(cfgRow.credentials || {}),
    webhook_secret: decryptSecretValue(cfgRow.webhook_secret),
  } : null;
  if (cfg && cfg.enabled === false) throw httpError(403, `Payment gateway '${gateway}' is disabled. Enable it in Settings > Payment Gateways.`);
  const mode = String(cfg?.mode || 'SANDBOX').toUpperCase();
  const simulateAllowed = mode === 'SANDBOX' && (process.env.NODE_ENV !== 'production' || /^(1|true|yes)$/i.test(String(process.env.PORTAL_SANDBOX_CHECKOUT || process.env.ALLOW_SANDBOX_CHECKOUT || '')));

  const payment_ref = `HOTSPOT-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  // Post-payment return goes to the PUBLIC HTTPS portal (see publicPortalOrigin):
  // the phone may be on mobile data after the bKash app switch, where a private
  // 10.77.0.1 origin would be unreachable. The public host is walled-garden
  // allowed, so it also works while the phone is still unauthenticated on Wi-Fi.
  const publicOrigin = publicPortalOrigin();
  const lu = safeLoginTarget(input.login_url);
  const ds = safeLoginTarget(input.dst);
  const returnUrl = `${publicOrigin}/hotspot-login?mac=${encodeURIComponent(mac)}&purchase=${encodeURIComponent(payment_ref)}`
    + (lu ? `&login_url=${encodeURIComponent(lu)}` : '') + (ds ? `&dst=${encodeURIComponent(ds)}` : '');

  // PENDING payment row FIRST (binds the payment_ref to any provider callback
  // even if the gateway call below fails) — same ordering as portal-payments.
  const packageView = { id: pkg.id, name: pkg.name, price: amount, validity: validityLabel(pkg), validity_value: pkg.validity_value, validity_unit: pkg.validity_unit };
  await pool.query(
    `INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, gateway_response, purpose, package_id)
     VALUES($1,NULL,NULL,$2,'hotspot',$3,'BDT','PENDING',$4::jsonb,'HOTSPOT_VOUCHER',$5::uuid)`,
    [payment_ref, gateway, amount,
     JSON.stringify({ gateway, mode, purpose: 'HOTSPOT_VOUCHER', package: packageView, mac, return_to: returnUrl, checkout_host: null }),
     pkg.id]);
  await pool.query(
    `INSERT INTO hotspot_purchases(mac_address, package_id, payment_ref, gateway, amount, status)
     VALUES($1,$2,$3,$4,$5,'PENDING')`,
    [mac, pkg.id, payment_ref, gateway, amount]);

  const fail = async (message: string) => {
    await pool.query(`UPDATE payments SET status='FAILED', gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE payment_ref=$1`,
      [payment_ref, JSON.stringify({ gateway, message })]).catch(() => {});
    await pool.query(`UPDATE hotspot_purchases SET status='FAILED', updated_at=now() WHERE payment_ref=$1`, [payment_ref]).catch(() => {});
    throw httpError(503, message);
  };

  const payerRaw = String(input.payer_phone || '').replace(/[\s-]/g, '');
  const payerPhone = /^01[3-9]\d{8}$/.test(payerRaw) ? payerRaw : '01700000000';
  const kernel = getKernel();
  const pluginMeta = kernel?.listPlugins().find((p: any) => p.type === 'PAYMENT_GATEWAY' && (/bkash/i.test(String(p.id || '')) || /bkash/i.test(String(p.name || ''))));
  const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
  let checkout: any = { ok: false, message: 'bKash plugin not loaded' };
  if (plugin && typeof plugin.createCheckoutSession === 'function') {
    try {
      checkout = await plugin.createCheckoutSession({
        amount, paymentRef: payment_ref, currency: 'BDT',
        // payerReference: bKash expects a MOBILE-NUMBER-shaped reference here.
        // Prefer the customer's own bKash number when supplied; fall back to a
        // syntactically valid placeholder (not used for reconciliation).
        subscriber: { phone: payerPhone },
        returnUrl,
        mode, config: cfg?.config || {}, credentials: cfg?.credentials || {}, webhookSecret: cfg?.webhook_secret || null,
        metadata: { purpose: 'HOTSPOT_VOUCHER', package_id: pkg.id, package_name: pkg.name, mac },
      });
    } catch (e: any) { checkout = { ok: false, message: e.message }; }
  }
  const checkoutUrl: string | null = checkout?.paymentUrl || checkout?.approvalUrl || null;
  const simulated = !!checkout?.simulated || !checkoutUrl;
  if (checkout?.ok === false || simulated) {
    if (!simulateAllowed) {
      await fail(checkout?.message || `Payment gateway '${gateway}' is not configured for online checkout.`);
    }
    // Dev/sandbox simulation: keep the PENDING row, tell the page it is simulated.
    logger.warn({ payment_ref, message: checkout?.message }, '[HotspotPurchase] simulated checkout (sandbox)');
  }

  const checkoutHost = checkoutHostOf(checkoutUrl);
  await pool.query(
    `UPDATE payments SET checkout_url=$2, gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $3::jsonb, updated_at=now() WHERE payment_ref=$1`,
    [payment_ref, checkoutUrl, JSON.stringify({ paymentID: checkout?.paymentID || null, simulated, checkout_host: checkoutHost })]).catch(() => {});
  await pool.query(`UPDATE hotspot_purchases SET checkout_url=$2, updated_at=now() WHERE payment_ref=$1`, [payment_ref, checkoutUrl]).catch(() => {});

  // Make the gateway + portal reachable for this still-unauthenticated client via
  // native walled-garden entries. Best-effort: a failure does not block the
  // checkout (the refresh job and purchase-status polling re-assert), but the
  // page gets a warning hint.
  let walledGardenWarning: string | undefined;
  const wg = await ensureHotspotWalledGarden(checkoutHost ? [checkoutHost] : []);
  if (!wg.ok) {
    walledGardenWarning = `Network access for the payment page is still being prepared (${wg.error || 'router unreachable'}). If bKash does not load, wait a few seconds and try again.`;
    logger.warn({ payment_ref, error: wg.error }, '[HotspotPurchase] walled-garden not ready');
  }

  return {
    ok: true, payment_ref, amount, currency: 'BDT', gateway, mode, simulated,
    checkout_url: checkoutUrl, walled_garden_warning: walledGardenWarning, passthrough_warning: walledGardenWarning,
    package: { id: pkg.id, name: pkg.name, price: amount, validity: validityLabel(pkg) },
  };
}

/**
 * Complete a verified HOTSPOT_VOUCHER payment: mint the voucher, mark the
 * payment COMPLETED, provision the MAC-bound router user + session.
 * Idempotent per payment_ref (a duplicate callback returns the same voucher).
 * Called from the bKash callback route after bKash `execute` verified the money.
 */
export async function completeHotspotPurchase(pr: any, exec: any, payerNumber?: string | null): Promise<{ voucher_code?: string; provisioned?: boolean; error?: string }> {
  const trxId = exec?.trxID || exec?.trxId || exec?.transactionId || null;

  // Critical section in ONE transaction with a row lock on the purchase: two
  // concurrent gateway callbacks (browser retry / provider retry) can never mint
  // two vouchers or mark the purchase PAID twice. Router provisioning stays
  // outside (best-effort) so a slow/unreachable router never holds the lock.
  const client = await pool.connect();
  let voucherId: string;
  let code: string;
  let mac: string;
  let profile: string;
  let expiresIso: string;
  let planName: string | null = null;
  try {
    await client.query('BEGIN');
    const purR = await client.query('SELECT * FROM hotspot_purchases WHERE payment_ref=$1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE', [pr.payment_ref]);
    const purchase = purR.rows[0];
    if (!purchase) { await client.query('ROLLBACK'); return { error: `No hotspot purchase for ${pr.payment_ref}` }; }
    if (String(purchase.status).toUpperCase() === 'PAID') {
      await client.query('COMMIT');
      const v = purchase.voucher_id ? (await pool.query('SELECT code FROM hotspot_vouchers WHERE id=$1', [purchase.voucher_id])).rows[0] : null;
      const sess = purchase.voucher_id
        ? (await pool.query("SELECT 1 FROM hotspot_sessions WHERE voucher_id=$1 AND status IN ('ACTIVE','ASSIGNED') LIMIT 1", [purchase.voucher_id]).catch(() => ({ rows: [] as any[] }))).rows[0]
        : null;
      return { voucher_code: v?.code, provisioned: !!sess, already_completed: true } as any;
    }
    mac = normalizeMac(String(purchase.mac_address || ''));
    if (!mac) { await client.query('ROLLBACK'); return { error: 'Purchase has no client MAC' }; }
    const pkg = purchase.package_id ? (await client.query('SELECT * FROM bandwidth_packages WHERE id=$1', [purchase.package_id])).rows[0] : null;
    profile = String(pkg?.profile_name || HOTSPOT_PACKAGE_PROFILE).trim() || HOTSPOT_PACKAGE_PROFILE;
    planName = pkg?.name || null;

    const hours = validityToHours(pkg);
    const expires = pkg
      ? addValidity(new Date(), Math.max(1, Math.floor(Number(pkg.validity_value) || 1)), String(pkg.validity_unit || 'DAYS'))
      : new Date(Date.now() + (hours || 24) * 3600_000);
    expiresIso = expires.toISOString();
    // Mint the voucher inside the locked transaction. ON CONFLICT + retry
    // replaces the old check-then-insert, which could collide on a concurrent
    // purchase and abort the whole transaction.
    let voucherId: string | null = null;
    code = '';
    for (let attempt = 0; attempt < 8 && !voucherId; attempt++) {
      code = `HZ${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
      const ins = await client.query(
        `INSERT INTO hotspot_vouchers(batch_no, code, plan_name, package_name, price, duration_hours, status, activated_at, expires_at, mac_address, notes)
         VALUES('HOTSPOT-ONLINE',$1,$2,$3,$4,$5,'ACTIVE',now(),$6,$7,$8)
         ON CONFLICT (code) DO NOTHING RETURNING id`,
        [code, planName, profile, Number(purchase.amount || pr.amount || 0), hours, expiresIso, mac,
         `bKash purchase ${pr.payment_ref}${trxId ? ` (trx ${trxId})` : ''}`],
      );
      if (ins.rows[0]) voucherId = ins.rows[0].id;
    }
    if (!voucherId) throw new Error('Could not generate a unique voucher code');

    // Provisioning is recorded AFTER commit below; here we only flip the money +
    // purchase state so the voucher exists exactly once.
    await client.query(
      `UPDATE payments SET status='COMPLETED', trx_id=COALESCE($2,trx_id), payer_number=COALESCE($3,payer_number), verified_at=now(),
         gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $4::jsonb, updated_at=now()
       WHERE payment_ref=$1`,
      [pr.payment_ref, trxId, payerNumber || null,
       JSON.stringify({ paymentID: pr.gateway_response?.paymentID || null, trxID: trxId, hotspot_completed_at: new Date().toISOString() })]);
    await client.query(
      `UPDATE hotspot_purchases SET status='PAID', voucher_id=$2, trx_id=COALESCE($3,trx_id), payer_number=COALESCE($4,payer_number), updated_at=now()
       WHERE id=$1`,
      [purchase.id, voucherId, trxId, payerNumber || null]);
    await client.query('COMMIT');
  } catch (e: any) {
    try { await client.query('ROLLBACK'); } catch { /* already closed */ }
    logger.error({ payment_ref: pr.payment_ref, err: e?.message || String(e) }, '[HotspotPurchase] completion transaction failed');
    return { error: e?.message || String(e) };
  } finally {
    client.release();
  }

  // Pre-provision the MAC-bound router user so the phone auto-connects without
  // typing anything. Best-effort: if the router is briefly unreachable the
  // voucher still works from the sign-in page (/connect re-provisions on demand).
  let provisioned = false;
  try {
    const router = await resolveHotspotRouter();
    const prov = await provisionHotspotSession({ router, mac, profile, label: 'Voucher pass', expiresAt: expiresIso });
    if (prov.ok) {
      provisioned = true;
      // ASSIGNED: voucher minted + router user created, but the login has not
      // happened yet. /connect (or a portal page load) flips it to ACTIVE.
      await recordHotspotSession({
        auth_type: 'VOUCHER', voucher_id: voucherId, router_id: router?.id || null,
        router_username: prov.router_username, mac, label: 'Voucher pass',
        profile: prov.profile, plan_name: planName, expires_at: expiresIso,
        status: 'ASSIGNED',
      });
    } else {
      logger.warn({ payment_ref: pr.payment_ref, error: prov.error }, '[HotspotPurchase] pre-provision failed; voucher usable via sign-in page');
    }
  } catch (e: any) {
    logger.warn({ payment_ref: pr.payment_ref, err: e?.message }, '[HotspotPurchase] pre-provision error; voucher usable via sign-in page');
  }

  // Record whether provisioning succeeded on the payment row (informational).
  await pool.query(
    `UPDATE payments SET gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE payment_ref=$1`,
    [pr.payment_ref, JSON.stringify({ provisioned })]).catch(() => {});
  // Keep FreeRADIUS in step with the newly issued ACTIVE voucher.
  const vRow = (await pool.query('SELECT * FROM hotspot_vouchers WHERE id=$1', [voucherId]).catch(() => ({ rows: [] as any[] }))).rows[0];
  if (vRow) void syncVoucherToRadius(vRow, true).catch(() => {});

  logger.info({ payment_ref: pr.payment_ref, code, mac, provisioned }, '[HotspotPurchase] purchase completed');
  return { voucher_code: code, provisioned };
}

/**
 * Latest purchase for a MAC — used by the login page ON LOAD (no ?purchase=
 * return): if the customer already paid (e.g. the payment finished while the
 * page was closed / the phone locked) but was never logged in, the page calls
 * /connect with the payment_ref to finish hands-free. The voucher code is NEVER
 * returned here (a MAC is not a secret); /connect re-provisions + logs in
 * server-side, so the customer never needs to see or type the code.
 */
export async function getLatestHotspotPurchase(macRaw: string) {
  const mac = normalizeMac(String(macRaw || ''));
  if (!mac) return null;
  const r = await pool.query(
    `SELECT hp.payment_ref, hp.status, hp.amount, hp.voucher_id, hp.created_at,
            v.status AS voucher_status, v.expires_at AS voucher_expires_at, v.package_name,
            (SELECT s.status FROM hotspot_sessions s
              WHERE s.mac_address=hp.mac_address AND s.voucher_id=hp.voucher_id
              ORDER BY s.started_at DESC LIMIT 1) AS session_state
       FROM hotspot_purchases hp
       LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
      WHERE hp.mac_address=$1
      ORDER BY hp.created_at DESC LIMIT 1`,
    [mac],
  );
  const row = r.rows[0];
  if (!row) return null;
  const paid = String(row.status).toUpperCase() === 'PAID';
  const loginDone = String(row.session_state || '').toUpperCase() === 'ACTIVE';
  // Only offer auto-login when the minted voucher is still usable — a
  // cancelled/expired voucher (or a missing one) must never trigger the
  // "payment received, press connect" flow that dead-ends in a 401.
  const vStatus = String(row.voucher_status || '').toUpperCase();
  const notExpired = !row.voucher_expires_at || new Date(row.voucher_expires_at).getTime() > Date.now();
  const voucherUsable = !!row.voucher_id && (vStatus === 'ACTIVE' || vStatus === 'SOLD') && notExpired;
  const offerLogin = paid && !loginDone && voucherUsable;
  if (offerLogin) {
    // Self-heal the walled garden while a completed purchase still awaits login.
    void ensureHotspotWalledGarden([]).catch(() => {});
  }
  return {
    ok: true,
    payment_ref: row.payment_ref,
    status: row.status,
    paid,
    auto_login: offerLogin,
    voucher_status: row.voucher_status || null,
    voucher_expires_at: row.voucher_expires_at || null,
    profile: row.package_name || null,
    amount: Number(row.amount || 0),
    currency: 'BDT',
    created_at: row.created_at,
  };
}

/** Poll for a purchase by (mac, payment_ref). The mac binds the caller to the
 *  purchase. The voucher code is NEVER returned; once PAID the page calls
 *  /connect, which logs the device in server-side. */
export async function getHotspotPurchaseStatus(macRaw: string, ref: string) {
  const mac = normalizeMac(String(macRaw || ''));
  const paymentRef = String(ref || '').trim();
  if (!mac || !paymentRef) return null;
  const r = await pool.query(
    `SELECT hp.status, hp.amount, hp.trx_id, hp.checkout_url, hp.created_at, hp.updated_at, hp.voucher_id,
            v.expires_at AS voucher_expires_at, v.package_name,
            p.status AS payment_status,
            (SELECT s.status FROM hotspot_sessions s
              WHERE s.mac_address=hp.mac_address AND s.voucher_id=hp.voucher_id
              ORDER BY s.started_at DESC LIMIT 1) AS session_state
       FROM hotspot_purchases hp
       LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
       LEFT JOIN payments p ON p.payment_ref=hp.payment_ref
      WHERE hp.payment_ref=$1 AND hp.mac_address=$2`,
    [paymentRef, mac],
  );
  const row = r.rows[0];
  if (!row) return null;
  // Self-heal: while a purchase is still pending, keep the walled garden fresh
  // (cheap + idempotent; covers a router reboot between purchase and payment).
  if (String(row.status).toUpperCase() === 'PENDING') {
    ensureWalledGardenSoon(checkoutHostOf(row.checkout_url) ? [checkoutHostOf(row.checkout_url)!] : []);
  }
  const status = String(row.status || '').toUpperCase();
  return {
    ok: true,
    status: row.status,
    paid: status === 'PAID',
    amount: Number(row.amount || 0),
    currency: 'BDT',
    trx_id: row.trx_id,
    voucher_expires_at: row.voucher_expires_at || null,
    profile: row.package_name || null,
    session_state: row.session_state || null,
    created_at: row.created_at,
  };
}

/**
 * Finish a PAID hotspot purchase: re-provision the MAC-bound router user (which
 * also self-heals a missing user / rotates the password) and log the device in
 * server-side via /ip/hotspot/active/login. Returns:
 *   { ok:true, connected:true }               — device is online.
 *   { ok:true, connected:false, needs_wifi }  — paid, device not on the Wi-Fi.
 *   { ok:false, code, message }               — not paid / expired / error.
 * Never returns the voucher code. Idempotent: an already-connected device is a
 * success (already_connected).
 */
export async function connectHotspotPurchase(macRaw: string, paymentRefRaw: string): Promise<{
  ok: boolean; connected?: boolean; needs_wifi?: boolean; already_connected?: boolean;
  code?: string; message?: string; session_id?: string; profile?: string; plan_name?: string | null; expires_at?: string | null;
}> {
  const mac = normalizeMac(String(macRaw || ''));
  const paymentRef = String(paymentRefRaw || '').trim();
  if (!mac || !/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac)) return { ok: false, code: 'bad_mac', message: 'A valid client MAC address is required' };
  if (!paymentRef) return { ok: false, code: 'bad_ref', message: 'payment_ref is required' };

  const r = await pool.query(
    `SELECT hp.id, hp.mac_address, hp.status, hp.package_id, hp.voucher_id, hp.amount,
            v.code AS voucher_code, v.status AS voucher_status, v.expires_at AS voucher_expires_at,
            v.package_name AS voucher_package, bp.name AS package_name, bp.profile_name AS package_profile,
            (SELECT s.id FROM hotspot_sessions s
              WHERE s.mac_address=hp.mac_address AND s.voucher_id=hp.voucher_id
              ORDER BY s.started_at DESC LIMIT 1) AS session_id
       FROM hotspot_purchases hp
       LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
       LEFT JOIN bandwidth_packages bp ON bp.id=hp.package_id
      WHERE hp.payment_ref=$1 AND hp.mac_address=$2`,
    [paymentRef, mac],
  );
  const row = r.rows[0];
  if (!row) return { ok: false, code: 'not_found', message: 'Purchase not found' };
  if (String(row.status).toUpperCase() !== 'PAID') {
    return { ok: false, code: 'not_paid', message: 'This purchase is not paid yet' };
  }
  if (!row.voucher_id) return { ok: false, code: 'no_voucher', message: 'No voucher was issued for this purchase — contact support' };
  const vStatus = String(row.voucher_status || '').toUpperCase();
  if (vStatus === 'CANCELLED') return { ok: false, code: 'cancelled', message: 'This voucher has been cancelled' };
  if (vStatus === 'EXPIRED' || vStatus === 'USED' || (vStatus !== 'ACTIVE' && vStatus !== 'SOLD')) {
    return { ok: false, code: 'expired', message: 'This voucher is no longer valid — contact support' };
  }
  if (row.voucher_expires_at && new Date(row.voucher_expires_at).getTime() <= Date.now()) {
    return { ok: false, code: 'expired', message: 'This voucher has expired — contact support' };
  }

  const router = await resolveHotspotRouter();
  if (!router) return { ok: false, code: 'no_router', message: 'No router is registered to provision hotspot access' };
  const profile = String(row.package_profile || HOTSPOT_PACKAGE_PROFILE).trim() || HOTSPOT_PACKAGE_PROFILE;
  const expiresAt = row.voucher_expires_at ? new Date(row.voucher_expires_at).toISOString() : null;

  // Re-provision: rotates the password we need for active/login and self-heals a
  // router user that went missing (reboot / manual removal).
  const prov = await provisionHotspotSession({ router, mac, profile, label: 'Voucher pass', expiresAt });
  if (!prov.ok) return { ok: false, code: 'provision_failed', message: prov.error || 'Could not provision the router user' };

  const direct = await directLoginHotspotClient({
    router, mac, username: prov.router_username, password: prov.password,
    preferredServer: process.env.HOTSPOT_TEMPLATE_SERVER || 'hs888',
  });

  const sessionId = await recordHotspotSession({
    auth_type: 'VOUCHER', voucher_id: row.voucher_id, router_id: router.id || null,
    router_username: prov.router_username, mac, ip: direct.ip || null,
    label: 'Voucher pass', profile: prov.profile,
    plan_name: row.package_name || row.voucher_package || null, expires_at: expiresAt,
    status: direct.connected ? 'ACTIVE' : 'ASSIGNED',
  });

  if (direct.connected) {
    return { ok: true, connected: true, already_connected: !!direct.already_connected, session_id: sessionId, profile: prov.profile, plan_name: row.package_name || row.voucher_package || null, expires_at: expiresAt };
  }
  if (direct.needs_wifi) {
    // Paid, but the phone is not on the Wi-Fi (mobile data / app switch). Keep the
    // session ASSIGNED; the page retries /connect once the device rejoins.
    return { ok: true, connected: false, needs_wifi: true, session_id: sessionId, profile: prov.profile, expires_at: expiresAt };
  }
  return { ok: false, code: 'login_failed', message: direct.error || 'Could not log the device in — please retry' };
}
