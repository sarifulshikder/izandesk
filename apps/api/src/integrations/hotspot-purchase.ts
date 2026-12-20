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
import { resolveHotspotRouter, normalizeMac, provisionHotspotSession, recordHotspotSession } from './hotspot-portal';
import { acquireMikrotikApi, releaseMikrotikApi } from './mikrotik-manager';
import { rosPrint } from './mikrotik';
import { addValidity } from './settings';
import { decryptCredentialsObject, decryptSecretValue } from '../security/secret-store';
import { logger } from '../infra/logger';

/** Router hotspot *user* profile that purchased vouchers provision. Packages
 *  are filtered by bandwidth_packages.profile_name = this (so PPPoE packages
 *  never leak into the Wi-Fi Buy tab). */
export const HOTSPOT_PACKAGE_PROFILE = (process.env.HOTSPOT_PACKAGE_PROFILE || 'hs888').trim() || 'hs888';

/** Address list + rule tag for the gateway pass-through (bKash checkout +
 *  portal callback must be reachable while the client is still unauthenticated). */
export const PAY_LIST = 'izn-pay-allow';
export const PAY_TAG = 'IzanDesk-HotspotPay';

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
  ).catch(() => ({ rows: [] as any[] }));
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
/* Router pass-through: let UNAUTHENTICATED hotspot clients reach the  */
/* payment gateway (HTTPS) and the portal callback, instead of the    */
/* hotspot hijack/reset. Managed entirely by izandesk, idempotent.    */
/* ------------------------------------------------------------------ */

async function resolveIpv4(hosts: string[]): Promise<string[]> {
  const dns = await import('node:dns');
  const out: string[] = [];
  for (const h of hosts) {
    const host = String(h || '').trim().toLowerCase();
    if (!host) continue;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) { if (!out.includes(host)) out.push(host); continue; }
    // Gateways sit behind CDNs with multiple rotating A records: resolve ALL
    // of them (one retry on a transient resolver failure) so the pass-through
    // covers every edge the customer's browser may land on.
    let addrs: string[] = [];
    for (let attempt = 0; attempt < 2 && !addrs.length; attempt++) {
      try {
        const all = await dns.promises.lookup(host, { family: 4, all: true });
        addrs = all.map((a) => a.address);
      } catch {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 750));
      }
    }
    if (!addrs.length) logger.warn({ host }, '[HotspotPurchase] hostname did not resolve; pass-through may be incomplete');
    for (const a of addrs) if (!out.includes(a)) out.push(a);
  }
  return out;
}

/** Gateway hosts that are ALWAYS pushed (besides the dynamic checkout host):
 *  the tokenized-checkout document hosts (sandbox + live) and the customer
 *  validation API the checkout page's JS calls after load — discovered by
 *  probing the sandbox checkout bundles. Override/extend via HOTSPOT_PAY_HOSTS
 *  (comma-separated). When switching to LIVE, re-verify the validation host
 *  (it may differ from the sandbox one) with the same probe. */
const DEFAULT_PAY_HOSTS = [
  'sandbox.payment.bkash.com',
  'payment.bkash.com',
  // Customer-validation APIs the checkout page's JS calls (probed from the
  // page bundles): sandbox uses sbpgw-tc, LIVE uses pgw-tc — keep both so a
  // mode switch never breaks the pass-through.
  'tc-customer-validation.sbpgw-tc.pay.bka.sh',
  'tc-customer-validation.pgw-tc.pay.bka.sh',
  'tokenized.pay.bka.sh',
];

/** Hostnames that must stay reachable for unauthenticated hotspot clients:
 *  the gateway checkout host of recent purchases + the portal callback host. */
export function paymentPassthroughHosts(extra: string[] = []): string[] {
  const hosts = new Set<string>(DEFAULT_PAY_HOSTS);
  for (const e of String(process.env.HOTSPOT_PAY_HOSTS || '').split(',')) {
    const s = e.trim();
    if (s) hosts.add(s.toLowerCase());
  }
  for (const e of extra) {
    const s = String(e || '').trim();
    if (!s) continue;
    try { const u = new URL(s); if (u.hostname) hosts.add(u.hostname.toLowerCase()); }
    catch { if (/^[a-z0-9.-]+$/i.test(s)) hosts.add(s.toLowerCase()); } // bare hostname
  }
  for (const env of [process.env.PUBLIC_BASE_URL, process.env.PORTAL_URL]) {
    try { const u = new URL(String(env || '')); if (u.hostname) hosts.add(u.hostname); } catch {}
  }
  hosts.add('izandesk.duckdns.org');
  return [...hosts];
}

interface PassthroughRuleSpec {
  chain: string;
  comment: string;
  params: string[];
  /** Marks a rule that must sit ABOVE the dynamic hotspot jump for its chain. */
  anchor: (r: any) => boolean;
}

const PASSTHROUGH_RULES: PassthroughRuleSpec[] = [
  {
    // dstnat: stop the hotspot redirect for gateway traffic (before the dynamic
    // `jump-target=hotspot` rule, otherwise the redirect wins).
    chain: 'dstnat', comment: `${PAY_TAG}:allow-443`,
    params: ['=chain=dstnat', '=action=accept', '=protocol=tcp', '=dst-port=443', `=dst-address-list=${PAY_LIST}`],
    anchor: (r) => String(r.chain || '') === 'dstnat' && String(r['jump-target'] || '') === 'hotspot',
  },
  {
    // forward out: client -> gateway (before the dynamic hs-unauth jump that rejects).
    chain: 'forward', comment: `${PAY_TAG}:forward-out`,
    params: ['=chain=forward', '=action=accept', '=protocol=tcp', '=dst-port=443', `=dst-address-list=${PAY_LIST}`],
    anchor: (r) => String(r.chain || '') === 'forward' && String(r['jump-target'] || '') === 'hs-unauth' && /from-client/.test(String(r.hotspot || '')),
  },
  {
    // forward return: gateway -> client responses (established) for the same jump.
    chain: 'forward', comment: `${PAY_TAG}:forward-ret`,
    params: ['=chain=forward', '=action=accept', '=protocol=tcp', `=src-address-list=${PAY_LIST}`, '=connection-state=established,related'],
    anchor: (r) => String(r.chain || '') === 'forward' && String(r['jump-target'] || '') === 'hs-unauth' && /from-client/.test(String(r.hotspot || '')),
  },
];

/**
 * Ensure unauthenticated hotspot clients can reach `hostnames` (resolved to
 * IPv4) on tcp/443: address-list entries + ordered accept rules. Safe to call
 * on every purchase and from the refresh job; self-heals rule order after a
 * router reboot recreates the dynamic hotspot rules.
 */
export async function ensurePaymentPassthrough(hostnames: string[]): Promise<{ ok: boolean; ips?: string[]; error?: string }> {
  const router = await resolveHotspotRouter();
  if (!router) return { ok: false, error: 'No enabled MikroTik router registered' };
  const hosts = paymentPassthroughHosts(hostnames);
  const ips = await resolveIpv4(hosts);
  const api = await acquireMikrotikApi(router, 'API').catch(() => null);
  if (!api) return { ok: false, error: 'Router API unavailable' };
  let ok = false;
  try {
    // 1) Address list: diff managed entries against the desired IP set.
    const entries: any[] = await rosPrint(api, '/ip/firewall/address-list/print', [`?list=${PAY_LIST}`]);
    const managed = entries.filter((e: any) => String(e.comment || '').startsWith(PAY_TAG));
    const desired = new Set(ips);
    for (const e of managed) {
      if (!desired.has(String(e.address))) await api.write('/ip/firewall/address-list/remove', [`=.id=${e['.id']}`]).catch(() => {});
    }
    for (const ip of ips) {
      if (!managed.some((e: any) => String(e.address) === ip)) {
        await api.write('/ip/firewall/address-list/add', [`=list=${PAY_LIST}`, `=address=${ip}`, `=comment=${PAY_TAG}:auto`, `=timeout=1d`])
          .catch((e: any) => logger.warn({ ip, err: e?.message }, '[HotspotPurchase] address-list add failed'));
      }
    }

    // 2) Rules: create if missing (placed ABOVE the dynamic hotspot anchor from
    //    the start); re-place them if a router reboot recreated the dynamic
    //    hotspot rules below the static ones.
    for (const spec of PASSTHROUGH_RULES) {
      const all: any[] = spec.chain === 'dstnat'
        ? await rosPrint(api, '/ip/firewall/nat/print')
        : await rosPrint(api, '/ip/firewall/filter/print');
      const table = spec.chain === 'dstnat' ? '/ip/firewall/nat' : '/ip/firewall/filter';
      const anchorIdx = all.findIndex((r: any) => spec.anchor(r));
      const anchor = anchorIdx >= 0 ? all[anchorIdx] : null;
      const placeParams = anchor && anchor['.id'] ? [`=place-before=${anchor['.id']}`] : [];
      const rule = all.find((r: any) => String(r.comment || '') === spec.comment && String(r.chain || '') === spec.chain);
      const ruleIdx = rule ? all.findIndex((r: any) => r['.id'] === rule['.id']) : -1;
      if (!rule) {
        await api.write(`${table}/add`, [...spec.params, `=comment=${spec.comment}`, ...placeParams])
          .catch((e: any) => logger.warn({ comment: spec.comment, err: e?.message }, '[HotspotPurchase] rule add failed'));
      } else if (anchor && ruleIdx >= 0 && ruleIdx > anchorIdx) {
        // Order broke (dynamic rules were recreated below the static rule):
        // remove + re-add placed before the anchor.
        await api.write(`${table}/remove`, [`=.id=${rule['.id']}`]).catch(() => {});
        await api.write(`${table}/add`, [...spec.params, `=comment=${spec.comment}`, ...placeParams])
          .catch((e: any) => logger.warn({ comment: spec.comment, err: e?.message }, '[HotspotPurchase] rule re-place failed'));
      }
    }
    ok = true;
    return { ok: true, ips };
  } catch (e: any) {
    logger.error({ err: e?.message || String(e) }, '[HotspotPurchase] passthrough ensure failed');
    return { ok: false, error: e?.message || String(e) };
  } finally {
    await releaseMikrotikApi(router, api, ok, 'API');
  }
}

/** Periodic self-heal: re-push pass-through for hosts of recent PENDING
 *  purchases (covers router reboots recreating dynamic hotspot rules). */
export async function runHotspotPassthroughRefresh(): Promise<void> {
  const r = await pool.query(
    `SELECT DISTINCT checkout_url FROM hotspot_purchases
      WHERE status='PENDING' AND created_at > now() - interval '6 hours' AND checkout_url IS NOT NULL`,
  ).catch(() => ({ rows: [] as any[] }));
  const extra = (r.rows || []).map((x: any) => String(x.checkout_url)).filter(Boolean);
  const res = await ensurePaymentPassthrough(extra);
  if (!res.ok) logger.warn({ error: res.error }, '[HotspotPurchase] passthrough refresh skipped');
}

/* ------------------------------------------------------------------ */
/* Purchase lifecycle                                                  */
/* ------------------------------------------------------------------ */

/** Origin allowlist for the post-payment return URL. The voucher code is never
 *  placed in the URL, but a poisoned redirect could still leak the payment ref,
 *  so only known portal hosts are accepted. */
function safePortalOrigin(requestOrigin?: string | null): string {
  const allowed = new Set<string>();
  for (const env of [process.env.PUBLIC_BASE_URL, process.env.PORTAL_URL]) {
    try { allowed.add(new URL(String(env || '')).origin); } catch {}
  }
  allowed.add('https://izandesk.duckdns.org');
  allowed.add('http://izandesk.duckdns.org');
  try {
    if (requestOrigin) {
      const o = new URL(String(requestOrigin)).origin;
      // The captive page is served over plain HTTP through the hotspot proxy;
      // accept the request's own origin when it is a portal-ish host.
      if (/^https?:\/\/(izandesk\.duckdns\.org|wifi\.izan\.zone)(:\d+)?$/i.test(String(requestOrigin))) return o;
    }
  } catch {}
  return [...allowed][0] || 'https://izandesk.duckdns.org';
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
  login_url?: string | null; dst?: string | null;
}): Promise<{
  ok: true; payment_ref: string; amount: number; currency: string; gateway: string; mode: string;
  simulated: boolean; checkout_url: string | null; passthrough_warning?: string;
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
  const origin = safePortalOrigin(input.requestOrigin);
  // Plain-HTTP portal return: the phone is unauthenticated and the walled
  // garden serves izandesk over HTTP; https would need the pass-through up first.
  const httpOrigin = origin.startsWith('https://') ? origin.replace(/^https:/, 'http:') : origin;
  const lu = safeLoginTarget(input.login_url);
  const ds = safeLoginTarget(input.dst);
  const returnUrl = `${httpOrigin}/hotspot-login?mac=${encodeURIComponent(mac)}&purchase=${encodeURIComponent(payment_ref)}`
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

  const kernel = getKernel();
  const pluginMeta = kernel?.listPlugins().find((p: any) => p.type === 'PAYMENT_GATEWAY' && (/bkash/i.test(String(p.id || '')) || /bkash/i.test(String(p.name || ''))));
  const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
  let checkout: any = { ok: false, message: 'bKash plugin not loaded' };
  if (plugin && typeof plugin.createCheckoutSession === 'function') {
    try {
      checkout = await plugin.createCheckoutSession({
        amount, paymentRef: payment_ref, currency: 'BDT',
        // payerReference: the device MAC doubles as the walk-in reference;
        // bKash only requires a <=20 char string.
        subscriber: { phone: mac.replace(/:/g, ''), client_code: mac, username: mac },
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

  // Make the gateway + portal callback reachable for this still-unauthenticated
  // client. Best-effort: a failure does not block the checkout (the refresh job
  // and purchase-status polling re-push), but the page gets a warning hint.
  let passthroughWarning: string | undefined;
  const pt = await ensurePaymentPassthrough(checkoutHost ? [checkoutHost] : []);
  if (!pt.ok) {
    passthroughWarning = `Network access for the payment page is still being prepared (${pt.error || 'router unreachable'}). If bKash does not load, wait a few seconds and try again.`;
    logger.warn({ payment_ref, error: pt.error }, '[HotspotPurchase] passthrough not ready');
  }

  return {
    ok: true, payment_ref, amount, currency: 'BDT', gateway, mode, simulated,
    checkout_url: checkoutUrl, passthrough_warning: passthroughWarning,
    package: { id: pkg.id, name: pkg.name, price: amount, validity: validityLabel(pkg) },
  };
}

async function nextVoucherCode(): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = `HZ${crypto.randomBytes(5).toString('hex').toUpperCase()}`; // HZ = hotspot online purchase
    const exists = await pool.query('SELECT 1 FROM hotspot_vouchers WHERE code=$1', [code]);
    if (!exists.rows.length) return code;
  }
  throw httpError(500, 'Could not generate a unique voucher code');
}

/**
 * Complete a verified HOTSPOT_VOUCHER payment: mint the voucher, mark the
 * payment COMPLETED, provision the MAC-bound router user + session.
 * Idempotent per payment_ref (a duplicate callback returns the same voucher).
 * Called from the bKash callback route after bKash `execute` verified the money.
 */
export async function completeHotspotPurchase(pr: any, exec: any, payerNumber?: string | null): Promise<{ voucher_code?: string; provisioned?: boolean; error?: string }> {
  const purR = await pool.query('SELECT * FROM hotspot_purchases WHERE payment_ref=$1 ORDER BY created_at DESC LIMIT 1', [pr.payment_ref]);
  const purchase = purR.rows[0];
  if (!purchase) return { error: `No hotspot purchase for ${pr.payment_ref}` };
  if (String(purchase.status).toUpperCase() === 'PAID') {
    const v = purchase.voucher_id ? (await pool.query('SELECT code FROM hotspot_vouchers WHERE id=$1', [purchase.voucher_id])).rows[0] : null;
    return { voucher_code: v?.code, provisioned: true };
  }
  const mac = normalizeMac(String(pr.gateway_response?.mac || purchase.mac_address || ''));
  if (!mac) return { error: 'Purchase has no client MAC' };
  const pkg = purchase.package_id ? (await pool.query('SELECT * FROM bandwidth_packages WHERE id=$1', [purchase.package_id])).rows[0] : null;
  const profile = String(pkg?.profile_name || HOTSPOT_PACKAGE_PROFILE).trim() || HOTSPOT_PACKAGE_PROFILE;

  const trxId = exec?.trxID || exec?.trxId || exec?.transactionId || null;
  const code = await nextVoucherCode();
  const hours = validityToHours(pkg);
  const expires = pkg
    ? addValidity(new Date(), Math.max(1, Math.floor(Number(pkg.validity_value) || 1)), String(pkg.validity_unit || 'DAYS'))
    : new Date(Date.now() + (hours || 24) * 3600_000);
  const voucher = (await pool.query(
    `INSERT INTO hotspot_vouchers(batch_no, code, plan_name, package_name, price, duration_hours, status, activated_at, expires_at, mac_address, notes)
     VALUES('HOTSPOT-ONLINE',$1,$2,$3,$4,$5,'ACTIVE',now(),$6,$7,$8) RETURNING id`,
    [code, pkg?.name || null, profile, Number(purchase.amount || pr.amount || 0), hours, expires.toISOString(), mac,
     `bKash purchase ${pr.payment_ref}${trxId ? ` (trx ${trxId})` : ''}`],
  )).rows[0];

  // Pre-provision the MAC-bound router user so the phone auto-connects without
  // typing anything. Best-effort: if the router is briefly unreachable the
  // voucher still works from the sign-in page (login provisions on demand).
  let provisioned = false;
  try {
    const router = await resolveHotspotRouter();
    const prov = await provisionHotspotSession({ router, mac, profile, label: `Voucher ${code}`, expiresAt: expires.toISOString() });
    if (prov.ok) {
      provisioned = true;
      // ASSIGNED: voucher minted + router user created, but the HTTP login has
      // not happened yet. The login page flips it to ACTIVE on first login —
      // and a page load with this state auto-connects the phone hands-free.
      await recordHotspotSession({
        auth_type: 'VOUCHER', voucher_id: voucher.id, router_id: router?.id || null,
        router_username: prov.router_username, mac, label: `Voucher ${code}`,
        profile: prov.profile, plan_name: pkg?.name || null, expires_at: expires.toISOString(),
        status: 'ASSIGNED',
      });
    } else {
      logger.warn({ payment_ref: pr.payment_ref, error: prov.error }, '[HotspotPurchase] pre-provision failed; voucher usable via sign-in page');
    }
  } catch (e: any) {
    logger.warn({ payment_ref: pr.payment_ref, err: e?.message }, '[HotspotPurchase] pre-provision error; voucher usable via sign-in page');
  }

  await pool.query(
    `UPDATE payments SET status='COMPLETED', trx_id=COALESCE($2,trx_id), payer_number=COALESCE($3,payer_number), verified_at=now(),
       gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $4::jsonb, updated_at=now()
     WHERE payment_ref=$1`,
    [pr.payment_ref, trxId, payerNumber || null,
     JSON.stringify({ paymentID: pr.gateway_response?.paymentID || null, trxID: trxId, hotspot_completed_at: new Date().toISOString(), provisioned })]);
  await pool.query(
    `UPDATE hotspot_purchases SET status='PAID', voucher_id=$2, trx_id=COALESCE($3,trx_id), payer_number=COALESCE($4,payer_number), updated_at=now()
     WHERE id=$1`,
    [purchase.id, voucher.id, trxId, payerNumber || null]);

  logger.info({ payment_ref: pr.payment_ref, code, mac, provisioned }, '[HotspotPurchase] purchase completed');
  return { voucher_code: code, provisioned };
}

/**
 * Latest purchase for a MAC — used by the login page ON LOAD (no ?purchase=
 * return): if the customer already paid (e.g. the payment finished while the
 * page was closed / the phone locked) but never completed the HTTP login, the
 * page auto-connects with the minted voucher code. The code is only handed out
 * while the session is still ASSIGNED (login not done yet), so a logged-in
 * customer never re-exposes it on later page loads.
 */
export async function getLatestHotspotPurchase(macRaw: string) {
  const mac = normalizeMac(String(macRaw || ''));
  if (!mac) return null;
  const r = await pool.query(
    `SELECT hp.payment_ref, hp.status, hp.amount, hp.voucher_id, hp.created_at,
            v.code AS voucher_code, v.status AS voucher_status, v.expires_at AS voucher_expires_at, v.package_name,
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
  const voucherUsable = !!row.voucher_code && (vStatus === 'ACTIVE' || vStatus === 'AVAILABLE' || vStatus === 'SOLD');
  const offerLogin = paid && !loginDone && voucherUsable;
  if (offerLogin) {
    // Self-heal the pass-through while a completed purchase still awaits login.
    void ensurePaymentPassthrough([]).catch(() => {});
  }
  return {
    ok: true,
    status: row.status,
    paid,
    auto_login: offerLogin,
    voucher_code: offerLogin ? row.voucher_code : null,
    voucher_status: row.voucher_status || null,
    voucher_expires_at: row.voucher_expires_at || null,
    profile: row.package_name || null,
    amount: Number(row.amount || 0),
    currency: 'BDT',
    created_at: row.created_at,
  };
}

/** Poll for a purchase by (mac, payment_ref). The mac binds the caller to the
 *  purchase; the voucher code is only ever returned to the owning MAC. */
export async function getHotspotPurchaseStatus(macRaw: string, ref: string) {
  const mac = normalizeMac(String(macRaw || ''));
  const paymentRef = String(ref || '').trim();
  if (!mac || !paymentRef) return null;
  const r = await pool.query(
    `SELECT hp.status, hp.amount, hp.trx_id, hp.checkout_url, hp.created_at, hp.updated_at,
            v.code AS voucher_code, v.expires_at AS voucher_expires_at, v.package_name,
            p.status AS payment_status
       FROM hotspot_purchases hp
       LEFT JOIN hotspot_vouchers v ON v.id=hp.voucher_id
       LEFT JOIN payments p ON p.payment_ref=hp.payment_ref
      WHERE hp.payment_ref=$1 AND hp.mac_address=$2`,
    [paymentRef, mac],
  );
  const row = r.rows[0];
  if (!row) return null;
  // Self-heal: while a purchase is still pending, keep the pass-through fresh
  // (cheap + idempotent; covers a router reboot between purchase and payment).
  if (String(row.status).toUpperCase() === 'PENDING') {
    void ensurePaymentPassthrough(checkoutHostOf(row.checkout_url) ? [checkoutHostOf(row.checkout_url)!] : []).catch(() => {});
  }
  return {
    ok: true,
    status: row.status,
    amount: Number(row.amount || 0),
    currency: 'BDT',
    trx_id: row.trx_id,
    voucher_code: row.voucher_code || null,
    voucher_expires_at: row.voucher_expires_at || null,
    profile: row.package_name || null,
    created_at: row.created_at,
  };
}
