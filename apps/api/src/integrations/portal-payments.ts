import crypto = require('crypto');
import { pool } from '../db';
import { getKernel } from '../kernel/kernel-instance';
import { ValidationError } from '../routes/helpers';
import { decryptCredentialsObject, decryptSecretValue } from '../security/secret-store';
import { isValidityExpired } from './billing';
import { isSandboxCheckoutUrl, sandboxCheckoutUrl } from './sandbox-checkout';
import { getSetting, getBusinessToday, parseCalendarDate } from './settings';

export type PortalBrand = {
  company_name: string;
  company_address: string;
  company_phone: string;
  company_email: string;
  support_whatsapp: string;
  support_hours: string;
  portal_title: string;
  logo_url: string;
  primary_color: string;
  secondary_color: string;
  currency: string;
  currency_symbol: string;
  reseller_id?: string | null;
};

/** Resolve public branding & support details for portal / captive pages.
 *  Combines General & Branding settings with optional white-label reseller
 *  overrides (by subscriber reseller_id or request host). */
export async function resolvePortalBrand(opts: { host?: string | null; resellerId?: string | null } = {}): Promise<PortalBrand> {
  const keys = [
    'general.company_name', 'general.company_address', 'general.company_phone',
    'general.company_email', 'general.support_whatsapp', 'general.support_hours',
    'branding.portal_title', 'branding.logo_url', 'branding.primary_color',
    'branding.secondary_color', 'general.currency', 'general.currency_symbol',
  ];
  const vals = await Promise.all(keys.map((k) => getSetting(k).catch(() => undefined)));
  const g = (i: number, fb: string) => {
    const v = vals[i];
    return v !== undefined && v !== null && String(v).trim() !== '' ? String(v) : fb;
  };
  const brand: PortalBrand = {
    company_name: g(0, 'IzanDesk ISP'),
    company_address: g(1, ''),
    company_phone: g(2, ''),
    company_email: g(3, ''),
    support_whatsapp: g(4, ''),
    support_hours: g(5, ''),
    portal_title: g(6, 'IzanDesk Self-Care'),
    logo_url: g(7, ''),
    primary_color: g(8, '#6366f1'),
    secondary_color: g(9, '#22d3ee'),
    currency: g(10, 'BDT'),
    currency_symbol: g(11, '৳'),
  };

  try {
    let reseller: any = null;
    if (opts.resellerId) {
      reseller = (await pool.query(
        `SELECT id, name, company_name, brand_name, logo_url, primary_color, secondary_color, portal_title, phone, email, address, status
         FROM resellers WHERE id=$1 LIMIT 1`,
        [opts.resellerId],
      )).rows[0] || null;
    } else if (opts.host) {
      const host = String(opts.host).split(',')[0].trim().split(':')[0].toLowerCase();
      if (host && host !== 'localhost' && host !== '127.0.0.1') {
        const sub = host.split('.')[0];
        reseller = (await pool.query(
          `SELECT id, name, company_name, brand_name, logo_url, primary_color, secondary_color, portal_title, phone, email, address, status
           FROM resellers
           WHERE status='ACTIVE' AND (lower(custom_domain)=lower($1) OR lower(subdomain)=lower($2) OR lower(subdomain)=lower($1))
           LIMIT 1`,
          [host, sub],
        )).rows[0] || null;
      }
    }
    if (reseller && String(reseller.status || 'ACTIVE').toUpperCase() === 'ACTIVE') {
      const displayName = reseller.brand_name || reseller.company_name || reseller.name;
      if (displayName) brand.company_name = String(displayName);
      if (reseller.portal_title) brand.portal_title = String(reseller.portal_title);
      if (reseller.logo_url) brand.logo_url = String(reseller.logo_url);
      if (reseller.primary_color) brand.primary_color = String(reseller.primary_color);
      if (reseller.secondary_color) brand.secondary_color = String(reseller.secondary_color);
      if (reseller.phone) brand.company_phone = String(reseller.phone);
      if (reseller.email) brand.company_email = String(reseller.email);
      if (reseller.address) brand.company_address = String(reseller.address);
      brand.reseller_id = reseller.id;
    }
  } catch { /* ignore white-label lookup errors */ }

  return brand;
}

/** Public list of enabled payment gateways (no secrets/credentials). */
export async function listEnabledGateways() {
  const r = await pool.query(`SELECT gateway, enabled, mode, config FROM payment_gateway_configs ORDER BY gateway`).catch(() => ({ rows: [] as any[] }));
  const rows = r.rows || [];
  if (rows.length > 0) {
    return rows
      .filter((g: any) => g && g.enabled === true)
      .map((g: any) => ({ gateway: g.gateway, mode: g.mode, label: g.config?.label || String(g.gateway).toUpperCase() }));
  }
  // Only advertise simulated gateways when no gateway config rows exist at all
  // and simulation is explicitly allowed (unseeded dev DB). When rows exist
  // and all are disabled, return [] so UI never shows broken 403 buttons.
  return sandboxCheckoutAllowed({ mode: 'SANDBOX' })
    ? [{ gateway: 'bkash', mode: 'SANDBOX' }, { gateway: 'nagad', mode: 'SANDBOX' }, { gateway: 'stripe', mode: 'SANDBOX' }]
    : [];
}

/** Customer-facing plans. Validity fields are included so the self-care and
 *  captive pages can show what a purchase actually buys before checkout. */
export async function listActivePackages() {
  const r = await pool.query(`SELECT id, name, profile_name, download_mbps, upload_mbps, price, description, is_active, data_cap_gb, fup_speed_mbps, validity_value, validity_unit
    FROM bandwidth_packages WHERE is_active=true ORDER BY download_mbps ASC NULLS LAST, price ASC, name ASC`).catch(() => ({ rows: [] as any[] }));
  return (r.rows || []).map((row: any) => ({ ...row, profile_name: row.profile_name || null }));
}

export type PortalState = 'ACTIVE' | 'WARNING' | 'GRACE' | 'EXPIRED' | 'SUSPENDED' | 'PENDING';

/** One state vocabulary for the portal, captive page and payment-status polls.
 *  Derived from stored status/expiry/grace/current_due — never from a PPP
 *  credential or a gateway callback query string. */
export async function describePortalState(sub: any) {
  const status = sub?.status ? String(sub.status).toUpperCase() : null;
  const stage = sub?.suspension_stage ? String(sub.suspension_stage).toUpperCase() : null;
  const expiryDate = sub?.expiry_date || null;
  const expiryAtRaw = sub?.expiry_at || null;
  const expiryAtDate = expiryAtRaw ? new Date(expiryAtRaw) : null;
  const hasExactExpiryAt = !!(expiryAtDate && !Number.isNaN(expiryAtDate.getTime()));
  const expiryDay = parseCalendarDate(expiryDate);
  const now = Date.now();
  // Exact timestamp cutoff when expiry_at is set; otherwise fall back to the
  // inclusive business-day rule shared with the due-policy engine.
  const validityExpired = await isValidityExpired(expiryDate, new Date(now), expiryAtRaw);
  const today = await getBusinessToday();
  const secondsRemaining = hasExactExpiryAt
    ? Math.max(0, Math.floor(((expiryAtDate as Date).getTime() - now) / 1000))
    : null;
  const daysRemaining = hasExactExpiryAt
    ? Math.max(0, Math.floor(((expiryAtDate as Date).getTime() - now) / 86400000))
    : (expiryDay ? Math.max(0, Math.round((expiryDay.getTime() - today.getTime()) / 86400000)) : null);
  const hoursRemaining = hasExactExpiryAt && secondsRemaining !== null
    ? Math.floor((secondsRemaining % 86400) / 3600)
    : null;
  const graceMs = sub?.grace_until ? new Date(sub.grace_until).getTime() : NaN;
  const inGrace = Number.isFinite(graceMs) && graceMs >= now;
  const due = Number(sub?.current_due || 0);

  let normalizedState: PortalState;
  if (status === 'PENDING') normalizedState = 'PENDING';
  else if (status === 'SUSPENDED' || status === 'TERMINATED') normalizedState = 'SUSPENDED';
  else if (stage === 'GRACE' || inGrace) normalizedState = 'GRACE';
  else if (status === 'EXPIRED' || validityExpired) normalizedState = 'EXPIRED';
  else if (stage === 'WARNING' || stage === 'WALLED_GARDEN' || stage === 'ISOLATED'
    || (daysRemaining !== null && daysRemaining <= 3) || due > 0) normalizedState = 'WARNING';
  else normalizedState = 'ACTIVE';

  return {
    status,
    normalized_state: normalizedState,
    expiry_date: expiryDate,
    expiry_at: hasExactExpiryAt ? (expiryAtDate as Date).toISOString() : null,
    days_remaining: daysRemaining,
    hours_remaining: hoursRemaining,
    seconds_remaining: secondsRemaining,
    grace_until: sub?.grace_until || null,
  };
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

/** Only same-origin or relative return URLs may be sent to a gateway. A
 *  caller-supplied external URL would be a phishing/redirect surface after a
 *  successful payment. */
function safeReturnUrl(value: any, requestOrigin?: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const raw = String(value);
    // Backslashes are treated as slashes by browsers: "/\evil.com" would
    // otherwise escape to https://evil.com while looking like a local path.
    if (!raw || raw.includes('\\') || /[\r\n]/.test(raw)) return undefined;
    const bases = [process.env.PORTAL_URL, process.env.PUBLIC_BASE_URL, requestOrigin]
      .filter(Boolean)
      .map((base) => { try { return new URL(String(base)).origin; } catch { return null; } })
      .filter((v): v is string => !!v);
    const reference = bases[0] || 'https://izandesk.local';
    const candidate = new URL(raw, reference);
    if (!['http:', 'https:'].includes(candidate.protocol)) return undefined;
    if (!bases.includes(candidate.origin)) return undefined;
    return candidate.toString();
  } catch { return undefined; }
}

/** Explicit allowlist: provider credentials, plugin internals, client secrets
 *  and raw payment rows must never reach the browser. */
function publicCheckoutView(input: {
  checkout: any; gateway: string; paymentRef: string; checkoutUrl: string | null;
  purpose: string; packageId: string | null; package: any; amount: number;
}) {
  return {
    ok: true,
    gateway: input.gateway,
    payment_ref: input.paymentRef,
    paymentUrl: input.checkoutUrl,
    url: input.checkoutUrl,
    simulated: !!input.checkout?.simulated,
    mode: input.checkout?.mode || null,
    message: input.checkout?.message || null,
    purpose: input.purpose,
    package_id: input.packageId,
    package: input.package,
    amount: input.amount,
  };
}

/** A simulated checkout is only a verification convenience, never a payment.
 *  Production must have a real, enabled, configured gateway. The explicit
 *  PORTAL_SANDBOX_CHECKOUT=1 escape hatch is for staging and requires the
 *  gateway config to say mode=SANDBOX; otherwise checkout fails closed. */
function sandboxCheckoutAllowed(cfg: any) {
  const mode = String(cfg?.mode || 'SANDBOX').toUpperCase();
  if (mode !== 'SANDBOX') return false;
  if (process.env.NODE_ENV !== 'production') return true;
  const flag = String(process.env.PORTAL_SANDBOX_CHECKOUT || process.env.ALLOW_SANDBOX_CHECKOUT || '');
  return /^(1|true|yes)$/i.test(flag);
}

/**
 * Create a gateway checkout session + PENDING payment row for a subscriber.
 * Shared by the authenticated customer portal and the public captive
 * (expiry notice) page — both ultimately collect money for the ISP.
 *
 * For invoice payments the amount is fixed by the invoice — never let the
 * caller pick a smaller amount and still have the invoice marked as paid.
 * For PACKAGE_PURCHASE the amount is fixed by the active package row — never
 * trust a caller-supplied amount, package name or package price.
 */
export async function createCheckoutForSubscriber(subId: string, b: any) {
  const gateway = String(b.gateway || '').toLowerCase().trim();
  if (!gateway) throw new ValidationError('gateway is required');

  const purposeRaw = String(b.purpose || (b.invoice_id ? 'INVOICE_PAYMENT' : 'ADVANCE_PAYMENT')).toUpperCase();
  if (!['INVOICE_PAYMENT', 'ADVANCE_PAYMENT', 'PACKAGE_PURCHASE'].includes(purposeRaw)) {
    throw new ValidationError('Invalid payment purpose');
  }
  const isPackagePurchase = purposeRaw === 'PACKAGE_PURCHASE';

  // Public checkout fails closed: a disabled channel must never mint a
  // "successful" simulated checkout, and production has no silent fallback.
  // Credentials/config are decrypted for the plugin: raw DB values are
  // encrypted, and an encrypted base_url would fail the gateway fetch as an
  // unsupported URL scheme.
  const cfgRow = (await pool.query('SELECT * FROM payment_gateway_configs WHERE gateway=$1', [gateway])).rows[0] || null;
  const cfg = cfgRow ? {
    ...cfgRow,
    credentials: decryptCredentialsObject(cfgRow.credentials || {}),
    webhook_secret: decryptSecretValue(cfgRow.webhook_secret),
  } : null;
  if (cfg && cfg.enabled === false) {
    throw httpError(403, `Payment gateway '${gateway}' is disabled. Enable it in Settings > Payment Gateways.`);
  }
  const simulateAllowed = sandboxCheckoutAllowed(cfg);
  if (process.env.NODE_ENV === 'production' && !cfg && !simulateAllowed) {
    throw httpError(503, `Payment gateway '${gateway}' is not configured for online checkout.`);
  }

  const requestOrigin = b.public_origin ? String(b.public_origin) : null;

  let invoice: any = null;
  if (!isPackagePurchase && b.invoice_id) {
    try {
      invoice = (await pool.query('SELECT * FROM invoices WHERE id=$1 AND subscriber_id=$2', [b.invoice_id, subId])).rows[0] || null;
    } catch (e: any) {
      if (e?.code === '22P02') throw Object.assign(new Error('Invoice not found'), { status: 404 });
      throw e;
    }
    if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
    if (String(invoice.status || '').toUpperCase() === 'CANCELLED') {
      throw new ValidationError('Cancelled invoices cannot be paid');
    }
  }
  const subscriber = (await pool.query('SELECT * FROM subscribers WHERE id=$1', [subId])).rows[0];
  if (!subscriber) throw Object.assign(new Error('Subscriber not found'), { status: 404 });
  if (String(subscriber.status || '').toUpperCase() === 'TERMINATED' && (isPackagePurchase || !invoice)) {
    throw httpError(403, 'This account is terminated and cannot purchase online. Please contact support.');
  }

  let pkg: any = null;
  let amount: number;
  if (isPackagePurchase) {
    const packageId = String(b.package_id || '').trim();
    if (!packageId) throw new ValidationError('package_id is required for package purchase');
    try {
      pkg = (await pool.query('SELECT * FROM bandwidth_packages WHERE id=$1', [packageId])).rows[0] || null;
    } catch (e: any) {
      if (e?.code === '22P02') throw Object.assign(new Error('Package not found'), { status: 404 });
      throw e;
    }
    if (!pkg) throw Object.assign(new Error('Package not found'), { status: 404 });
    if (pkg.is_active !== true && String(pkg.is_active).toUpperCase() !== 'TRUE') {
      throw new ValidationError('This package is not available for purchase');
    }
    amount = Number(pkg.price || 0);
    if (!(amount > 0)) throw new ValidationError('This package has no valid price for online purchase');
  } else {
    amount = invoice ? Number(invoice.due_amount || invoice.total_amount || 0) : Number(b.amount || 0);
    if (!(amount > 0)) throw new ValidationError('amount must be > 0');
    if (!invoice) {
      const ceiling = Number(process.env.PORTAL_MAX_ADVANCE_AMOUNT || 100000);
      if (Number.isFinite(ceiling) && ceiling > 0 && amount > ceiling) {
        throw new ValidationError(`Advance payment cannot exceed ${ceiling}`);
      }
    }
  }

  const configuredCurrency = String(b.currency || (await getSetting('general.currency', 'BDT').catch(() => 'BDT')) || 'BDT');
  const kernel = getKernel();
  const pluginMeta = kernel?.listPlugins().find((p: any) => p.type === 'PAYMENT_GATEWAY' && (p.id === gateway || p.id === `payment-${gateway}` || String(p.name || '').toLowerCase().includes(gateway)));
  const plugin = pluginMeta ? kernel?.getPlugin(pluginMeta.id)?.instance : null;
  const payment_ref = `PORTAL-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const cleanReturnUrl = safeReturnUrl(b.return_url, requestOrigin);
  const cleanCancelUrl = safeReturnUrl(b.cancel_url, requestOrigin);
  const packageView = pkg ? { id: pkg.id, name: pkg.name, price: Number(pkg.price || 0), validity_value: pkg.validity_value, validity_unit: pkg.validity_unit } : null;

  // Insert the PENDING payment row BEFORE creating the provider session.
  // Previously the provider session was created first, so a DB failure left a
  // live gateway checkout (the customer could have paid) with no bindable
  // payment row. Now the row exists first; the provider outcome is attached
  // with an UPDATE, and a provider failure marks the row FAILED.
  await pool.query(`INSERT INTO payments(payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, checkout_url, client_secret, gateway_response, purpose, package_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING',NULL,NULL,$8::jsonb,$9,$10::uuid) RETURNING id, payment_ref, status`,
    [payment_ref, invoice?.id || null, subId, gateway, b.method || 'portal', amount, configuredCurrency,
     JSON.stringify({ gateway, mode: cfg?.mode || 'SANDBOX', purpose: purposeRaw, package_id: pkg?.id || null, package: packageView, ...(cleanReturnUrl ? { return_to: cleanReturnUrl } : {}) }),
     purposeRaw, pkg?.id || null]);

  // With no loaded plugin, a sandbox-allowed checkout is a synthetic URL, not
  // a failure. Keep the placeholder ok until a real plugin explicitly fails.
  let checkout: any = { ok: true, simulated: true };
  if (plugin && typeof plugin.createCheckoutSession === 'function') {
    try {
      checkout = await plugin.createCheckoutSession({
        invoiceId: invoice?.id, paymentRef: payment_ref, amount, currency: configuredCurrency, subscriber, invoice,
        returnUrl: cleanReturnUrl, cancelUrl: cleanCancelUrl, webhookUrl: b.webhook_url,
        metadata: { ...(b.metadata || {}), purpose: purposeRaw, package_id: pkg?.id || null, package_name: pkg?.name || null },
        mode: (cfg?.mode || 'SANDBOX'), config: cfg?.config || {}, credentials: cfg?.credentials || {},
        webhookSecret: cfg?.webhook_secret || null,
      });
    } catch (e: any) { checkout = { ok: false, gateway, message: e.message }; }
  }

  const simulated = !!(checkout?.simulated) || !(checkout?.paymentUrl || checkout?.approvalUrl);
  // In explicit sandbox environments a failed provider call may fall back to
  // the same-origin simulated checkout. Production and LIVE mode still fail
  // closed: no synthetic success can be minted there.
  if ((checkout?.ok === false && !simulateAllowed) || (!plugin && !simulateAllowed) || (simulated && !simulateAllowed)) {
    await pool.query(`UPDATE payments SET status='FAILED',
        gateway_response=COALESCE(gateway_response,'{}'::jsonb) || $2::jsonb, updated_at=now()
      WHERE payment_ref=$1`, [payment_ref, JSON.stringify({ gateway, message: checkout?.message || null })]).catch(() => {});
    throw httpError(503, checkout?.message || `Payment gateway '${gateway}' is not configured for online checkout.`);
  }
  if (simulated) {
    // SANDBOX-only: a visibly simulated checkout URL keeps dev/E2E flows
    // testable. It never marks money as received — only a webhook/callback
    // handled by billing does that.
    checkout = {
      ...checkout, ok: true, gateway, simulated: true,
      paymentUrl: checkout.paymentUrl || sandboxCheckoutUrl(payment_ref, amount, gateway, b.return_url, requestOrigin),
      message: checkout.message || 'Sandbox checkout — payment is not confirmed until the gateway reports it.',
    };
  }

  const checkout_url = checkout.paymentUrl || checkout.approvalUrl || null;
  // Persist only the minimum provider metadata needed for later verification.
  // In particular a bKash grant token or a plugin `raw` dump is never stored.
  const gatewayResponse = {
    gateway,
    mode: checkout.mode || cfg?.mode || 'SANDBOX',
    paymentID: checkout.paymentID || checkout.raw?.create?.paymentID || null,
    agreementID: checkout.agreementID || null,
    simulated: !!checkout.simulated,
    message: checkout.message || null,
    purpose: purposeRaw,
    package_id: pkg?.id || null,
    package: packageView,
    ...(cleanReturnUrl ? { return_to: cleanReturnUrl } : {}),
  };
  await pool.query(`UPDATE payments SET checkout_url=$2, client_secret=$3, gateway_response=$4::jsonb, updated_at=now()
    WHERE payment_ref=$1`,
    [payment_ref, checkout_url, checkout.clientSecret || null, JSON.stringify(gatewayResponse)]).catch((e: any) => {
      // The PENDING row already binds this payment_ref to any provider
      // callback; a failed attach must not orphan the live session.
      console.error('[payments] failed to attach checkout session to payment row', payment_ref, e?.message);
    });
  return {
    ok: true,
    payment_ref,
    checkout: publicCheckoutView({ checkout, gateway, paymentRef: payment_ref, checkoutUrl: checkout_url, purpose: purposeRaw, packageId: pkg?.id || null, package: packageView, amount }),
    checkout_url,
    amount,
    simulated: !!checkout.simulated,
    purpose: purposeRaw,
    package_id: pkg?.id || null,
    package: packageView,
  };
}

/**
 * Complete a simulated checkout by emitting the same signed webhook a provider
 * would send. The browser never sees a webhook secret and cannot choose the
 * amount: both come from the stored PENDING payment row, and the webhook route
 * still performs signature verification, payment binding and idempotency.
 */
export async function confirmSandboxCheckout(paymentRef: string, expectedSubscriberId?: string) {
  const ref = String(paymentRef || '').trim();
  if (!ref) throw new ValidationError('payment_ref is required');

  const payment = (await pool.query('SELECT * FROM payments WHERE payment_ref=$1', [ref])).rows[0] || null;
  if (!payment) throw Object.assign(new Error('Payment not found'), { status: 404 });
  // The confirming browser must own this payment. A bare payment_ref is not
  // an authorization token (refs leak via history, referrers and logs).
  if (expectedSubscriberId && String(payment.subscriber_id || '') !== String(expectedSubscriberId)) {
    throw httpError(403, 'This payment does not belong to your account');
  }
  const gateway = String(payment.gateway || 'bkash').toLowerCase();
  const cfg = (await pool.query('SELECT * FROM payment_gateway_configs WHERE gateway=$1', [gateway])).rows[0] || null;
  if (cfg && cfg.enabled === false) {
    throw httpError(403, `Payment gateway '${gateway}' is disabled.`);
  }
  if (!sandboxCheckoutAllowed(cfg)) {
    throw httpError(403, 'Sandbox checkout is not enabled for this gateway');
  }

  const simulated = !!payment.gateway_response?.simulated;
  if (!simulated && !isSandboxCheckoutUrl(payment.checkout_url)) {
    throw httpError(403, 'This checkout was not created by the sandbox flow');
  }
  const status = String(payment.status || '').toUpperCase();
  if (!['PENDING', 'VERIFYING', 'COMPLETED'].includes(status)) {
    throw httpError(409, `Payment is ${status || 'unavailable'}`);
  }

  const amount = Number(payment.amount || 0);
  if (!(amount > 0)) throw httpError(409, 'Payment has no valid amount');
  const rawSecret = String(cfg?.webhook_secret || cfg?.credentials?.webhook_secret || cfg?.config?.webhook_secret || '');
  const secret = decryptSecretValue(rawSecret);
  if (!secret) throw httpError(503, 'Webhook secret is not configured for this gateway');

  const payload = {
    event_id: `SIM-${ref}`,
    status: 'COMPLETED',
    payment_ref: ref,
    trx_id: `SIM-${ref}`,
    amount,
    currency: payment.currency || 'BDT',
    payer: '01700000000',
    method: payment.method || 'sandbox',
  };
  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const apiBase = `http://127.0.0.1:${Number(process.env.API_PORT || 4000)}`;
  const webhook = await fetch(`${apiBase}/api/billing/webhooks/${encodeURIComponent(gateway)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-signature': signature },
    body: raw,
  });
  const result: any = await webhook.json().catch(() => ({}));
  if (!webhook.ok || !result.ok || !result.verified || !(result.processed || result.duplicate)) {
    throw httpError(502, String(result?.message || 'Sandbox payment verification failed'));
  }
  return {
    ok: true,
    processed: !!result.processed,
    duplicate: !!result.duplicate,
    payment_ref: ref,
    amount,
    status: 'COMPLETED',
  };
}

/** Scoped payment-status read for the authenticated subscriber (or captive
 *  token holder). Returns only this subscriber's payment + account summary so
 *  the UI can poll after a gateway redirect without trusting query params. */
export async function getPaymentStatusForSubscriber(subId: string, ref: string) {
  const r = await pool.query(`SELECT id, payment_ref, invoice_id, subscriber_id, gateway, method, amount, currency, status, trx_id, purpose, package_id, checkout_url, created_at, verified_at, gateway_response
    FROM payments WHERE payment_ref=$1 AND subscriber_id=$2`, [ref, subId]);
  const p = r.rows[0];
  if (!p) return null;
  const s = (await pool.query(`SELECT id, status, suspension_stage, walled_garden, grace_until, expiry_date, expiry_at, current_due FROM subscribers WHERE id=$1`, [subId])).rows[0] || {};
  const state = await describePortalState(s);
  return {
    ok: true,
    payment: {
      id: p.id,
      payment_ref: p.payment_ref,
      status: p.status,
      amount: Number(p.amount || 0),
      currency: p.currency || 'BDT',
      purpose: p.purpose || p.gateway_response?.purpose || 'INVOICE_PAYMENT',
      package_id: p.package_id || p.gateway_response?.package_id || null,
      trx_id: p.trx_id || null,
      gateway: p.gateway,
      method: p.method || null,
      created_at: p.created_at,
      verified_at: p.verified_at || null,
    },
    subscriber: {
      id: subId,
      status: state.status,
      normalized_state: state.normalized_state,
      expiry_date: state.expiry_date,
      expiry_at: state.expiry_at,
      days_remaining: state.days_remaining,
      hours_remaining: state.hours_remaining,
      seconds_remaining: state.seconds_remaining,
      grace_until: state.grace_until,
    },
  };
}
