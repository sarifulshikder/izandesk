import jwt = require('jsonwebtoken');
import { pool } from '../db';
import { getSetting } from './settings';
import { nextTicketNo } from '../utils/ticket-no';
import { auditLog } from './audit';
import { createCheckoutForSubscriber, describePortalState, getPaymentStatusForSubscriber, listActivePackages, listEnabledGateways, resolvePortalBrand } from './portal-payments';
import { ValidationError } from '../routes/helpers';
import { getJwtSecret } from '../security/token-secret';
import { isHashed, verifyPassword } from '../utils/password';

/**
 * Captive expiry portal ("your subscription has expired — please recharge").
 *
 * When a subscriber's service period lapses, the ISP router NAT-redirects the
 * subscriber's HTTP traffic to this server. The notice page identifies the
 * subscriber automatically by their session IP (radacct / ppp active /
 * subscriber_sessions), or by letting them type their client code / username /
 * phone. From there they can pay online, contact support, or open a ticket —
 * no portal password required.
 *
 * These helpers are deliberately password-free but tightly scoped:
 *  - resolve-by-identifier issues a short-lived (15 min) CAPTIVE_SUBSCRIBER
 *    token that can ONLY create payments/tickets (never read invoices or
 *    change profile data);
 *  - every public route is rate-limited per caller IP.
 */

const JWT_SECRET = getJwtSecret();
export const CAPTIVE_TOKEN_TTL_SEC = 15 * 60;

/** MikroTik address-lists used by the captive redirect NAT rules. */
export const CAPTIVE_LIST_EXPIRED = 'izn-expired';
export const CAPTIVE_LIST_WALLED = 'izn-walled-garden';

export function issueCaptiveToken(subscriberId: string): string {
  return jwt.sign({ type: 'CAPTIVE_SUBSCRIBER', sub: subscriberId, scope: 'captive' }, JWT_SECRET, { expiresIn: CAPTIVE_TOKEN_TTL_SEC });
}

export function verifyCaptiveToken(token: string): { sub: string } | null {
  try {
    const p: any = jwt.verify(token, JWT_SECRET);
    if (p?.type !== 'CAPTIVE_SUBSCRIBER' || !p?.sub || p?.scope !== 'captive') return null;
    return { sub: String(p.sub) };
  } catch { return null; }
}

/** Best-effort caller IP. The router NAT-redirect keeps the subscriber's
 *  framed IP as the source (masquerade), so the socket address is usually the
 *  subscriber's own IP. X-Forwarded-For is only trusted when the direct peer
 *  is a local proxy (Caddy) — otherwise a direct caller could spoof it. */
export function callerIp(req: any): string {
  const socket = String(req?.ip || '').replace(/^::ffff:/, '');
  // X-Forwarded-For is append-only: proxies add the peer they saw at the END
  // of the list. Taking the FIRST entry trusted whatever a client sent, which
  // let an attacker spoof any subscriber IP and receive their captive token.
  // Only trust the header when the direct peer is a local/private proxy, and
  // use the right-most address (the one our own Caddy appended).
  const chain = String(req?.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((x) => x.trim().replace(/^::ffff:/, ''))
    .filter(Boolean);
  const fwd = chain.length ? chain[chain.length - 1] : '';
  const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|::1|localhost)/.test(ip);
  if (socket && isPrivate(socket) && fwd) return fwd;
  return socket || fwd;
}

const PUBLIC_SUB = `id, client_code, full_name, username, phone, package_name, bandwidth_mbps, monthly_bill, current_due, excess_amount, expiry_date, expiry_at, due_date, grace_until, status, suspension_stage, suspension_reason, walled_garden, address, provisioning_mode, reseller_id`;

/** Find the subscriber whose live session carries this IP (framed IP as seen
 *  by the router after masquerade, or the LAN/session IP we recorded).
 *
 *  Only a unique LIVE session may bind an IP. The old fallback to a static
 *  `subscribers.ip_address` was removed: a reassigned/duplicate static IP
 *  could issue a payment token for the wrong customer. */
export async function findSubscriberByIp(ip: string) {
  if (!ip) return null;
  try {
    const r = await pool.query(
      `WITH live AS (
         SELECT ss.subscriber_id, ss.updated_at AS seen
           FROM subscriber_sessions ss
          WHERE ss.ip_address::text = $1 AND upper(ss.status) = 'ONLINE'
         UNION
         SELECT s2.id, ra.acctstarttime
           FROM radacct ra JOIN subscribers s2 ON s2.username = ra.username
          WHERE ra.framedipaddress::text = $1 AND ra.acctstoptime IS NULL
       )
       SELECT ${PUBLIC_SUB.split(', ').join(', s.')}
         FROM subscribers s JOIN live ON live.subscriber_id = s.id
        ORDER BY live.seen DESC NULLS LAST LIMIT 2`, [ip]);
    // Ambiguous IP ownership (e.g. stale accounting row + a new session):
    // refuse to identify rather than risk issuing a token for the wrong account.
    return r.rows.length === 1 ? r.rows[0] : null;
  } catch { return null; }
}

/**
 * Password check for the captive fallback path. Resolving by an identifier
 * alone used to hand out a payment token and the customer's name/address/
 * dues to anyone who knew a phone number. A portal password (or the PPPoE
 * secret when no portal password is set) is now required.
 */
export async function verifyCaptiveCredentials(identifier: string, password: string): Promise<any | null> {
  const id = String(identifier || '').trim();
  const pass = String(password || '');
  if (!id || !pass) return null;
  const r = await pool.query(
    `SELECT ${PUBLIC_SUB}, s.portal_password, s.password FROM subscribers s
     WHERE lower(s.client_code) = lower($1) OR lower(s.username) = lower($1) OR s.phone = $1
     LIMIT 2`, [id]);
  if (r.rows.length !== 1) return null;
  const row = r.rows[0];
  const hash = String(row.portal_password || '');
  const legacy = String(row.password || '');
  let ok = false;
  if (hash) ok = isHashed(hash) ? await verifyPassword(pass, hash) : hash === pass;
  else if (legacy) ok = isHashed(legacy) ? await verifyPassword(pass, legacy) : legacy === pass;
  if (!ok) return null;
  const { portal_password, password: _legacyPassword, ...safe } = row;
  return safe;
}

/** Public-safe view of the account for the captive notice page.
 *  Deliberately excludes phone/email/address/GPS and credentials — a captive
 *  page needs the account name, package, validity and amount due, nothing
 *  more. */
export async function buildCaptiveView(sub: any) {
  let pkg: any = null;
  if (sub.package_name) {
    pkg = (await pool.query('SELECT id, name, download_mbps, upload_mbps, price, validity_value, validity_unit, data_cap_gb FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sub.package_name])).rows[0] || null;
  }
  const inv = (await pool.query(
    `SELECT id, invoice_number, total_amount, paid_amount, due_amount, status, due_date, issue_date FROM invoices
     WHERE subscriber_id=$1 AND status IN ('UNPAID','PARTIAL','OVERDUE')
     ORDER BY due_date ASC NULLS LAST, issue_date ASC LIMIT 1`, [sub.id])).rows[0] || null;
  const state = await describePortalState(sub);
  const expired = state.normalized_state === 'EXPIRED' || state.normalized_state === 'GRACE' || state.normalized_state === 'SUSPENDED';
  // Strict allowlist: never spread the DB row (it carries phone, address,
  // GPS, email, NID and credentials). The notice page only needs these.
  const publicSubscriber = {
    id: sub.id,
    client_code: sub.client_code,
    full_name: sub.full_name,
    username: sub.username,
    package_name: sub.package_name,
    bandwidth_mbps: sub.bandwidth_mbps,
    monthly_bill: sub.monthly_bill,
    current_due: sub.current_due,
    excess_amount: sub.excess_amount,
    expiry_date: sub.expiry_date,
    expiry_at: sub.expiry_at || null,
    due_date: sub.due_date,
    grace_until: sub.grace_until,
    status: sub.status,
    suspension_stage: sub.suspension_stage,
    suspension_reason: sub.suspension_reason,
    walled_garden: sub.walled_garden,
    provisioning_mode: sub.provisioning_mode,
    connection_type: sub.connection_type || null,
    ...state,
  };
  return {
    subscriber: publicSubscriber,
    package: pkg,
    due_invoice: inv,
    expired: !!expired,
    normalized_state: state.normalized_state,
    days_remaining: state.days_remaining,
    advance_credit: Number(sub.excess_amount || 0),
    restricted: expired || String(sub.suspension_stage || '') === 'WALLED_GARDEN' || Number(sub.current_due || 0) > 0,
  };
}

/** Public branding + support contacts shown on the captive page. */
export async function getPublicBrand(opts: { host?: string | null; resellerId?: string | null } = {}) {
  return resolvePortalBrand(opts);
}

export async function getGateways() {
  return listEnabledGateways();
}

/** Active plans for the expiry notice page (public, no credentials/secrets). */
export async function listPackages() {
  return listActivePackages();
}

/** Status of one payment, scoped to the short-lived captive token holder. */
export async function captivePaymentStatus(subId: string, ref: string) {
  return getPaymentStatusForSubscriber(subId, ref);
}

/** Create a support ticket from the captive page (no portal login needed). */
export async function createCaptiveTicket(input: { subscriberId: string; subject: string; description?: string; priority?: string; category?: string; phone?: string; ip?: string }) {
  const sub = (await pool.query('SELECT id, client_code, full_name, username, phone, address, latitude, longitude, reseller_id FROM subscribers WHERE id=$1', [input.subscriberId])).rows[0];
  if (!sub) throw Object.assign(new Error('Subscriber not found'), { status: 404 });
  const subject = String(input.subject || '').trim();
  if (!subject) throw new ValidationError('subject is required');
  const priority = String(input.priority || 'HIGH').toUpperCase();
  if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) throw new ValidationError('invalid priority');
  const hours = priority === 'CRITICAL' ? 4 : priority === 'HIGH' ? 8 : priority === 'LOW' ? 48 : 24;
  const due = new Date(Date.now() + hours * 3600 * 1000);
  const ticketNo = await nextTicketNo();
  const lat = sub.latitude ?? null; const lng = sub.longitude ?? null;
  const siteAddr = sub.address || null;
  const gpsUrl = (lat != null && lng != null) ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : (siteAddr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(siteAddr)}` : null);
  const r = await pool.query(`INSERT INTO tickets(ticket_no,subscriber_id,reseller_id,subject,description,category,priority,status,sla_policy,sla_due_at,dispatch_status,site_latitude,site_longitude,site_address,gps_nav_url,source,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,'UNASSIGNED',$10,$11,$12,$13,'CAPTIVE_PORTAL',$14) RETURNING *`,
    [ticketNo, sub.id, sub.reseller_id || null, subject, input.description || `Captive portal request from ${input.phone || sub.phone || sub.client_code || sub.username || 'customer'} (IP ${input.ip || 'unknown'})`, input.category || 'BILLING', priority, `${priority} SLA`, due, lat, lng, siteAddr, gpsUrl, sub.client_code || sub.username || sub.id]);
  await auditLog({ actor_id: sub.id, actor_role: 'PORTAL_SUBSCRIBER', action: 'CAPTIVE_TICKET_CREATED', entity_type: 'ticket', entity_id: r.rows[0]?.id, details: { ticket_no: ticketNo, source: 'CAPTIVE_PORTAL' }, ip_address: input.ip || null }).catch(() => {});
  return r.rows[0];
}

/** Checkout from the captive page, authorized by a captive token. */
export async function captiveCheckout(subId: string, b: any) {
  return createCheckoutForSubscriber(subId, b);
}

/** Package purchase from the expiry page. The package id comes from the URL;
 *  amount/validity are resolved server-side from the active package row. */
export async function captivePackageCheckout(subId: string, packageId: string, b: any) {
  return createCheckoutForSubscriber(subId, {
    ...b,
    purpose: 'PACKAGE_PURCHASE',
    package_id: packageId,
    method: b.method || 'captive',
  });
}
