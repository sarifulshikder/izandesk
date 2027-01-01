import { Router } from 'express';
import express = require('express');
import crypto = require('crypto');
import jwt = require('jsonwebtoken');
import multer = require('multer');
import path = require('path');
import fs = require('fs');
import { pool } from '../db';
import { auditLog } from '../integrations/audit';
import { asyncHandler } from './helpers';
import { getInvoiceWithItems, getSubscriberLedger } from '../integrations/billing';
import { buildMonthlyQuota, getSubscriberMonthlyUsage, radiusSessionEndSql } from '../integrations/usage';
import { renderSimpleInvoicePdf } from '../integrations/pdf';
import { nextTicketNo } from '../utils/ticket-no';
import { hashPassword, verifyPassword, isHashed } from '../utils/password';
import { getCached, validatePasswordPolicy } from '../integrations/settings';
import { createKycDocument, normalizeDocType, readKycDocument } from '../integrations/kyc';
import { assertAllowedKycFileBuffer, sha256Buffer } from '../security/file-validation';
import { encryptKycBuffer, secureUnlinkKycFile } from '../security/file-encryption';
import { getPortalAcsStatus, updatePortalSubscriberWifi } from './acs';
import { confirmSandboxCheckout, createCheckoutForSubscriber, describePortalState, getPaymentStatusForSubscriber, listActivePackages, listEnabledGateways, resolvePortalBrand } from '../integrations/portal-payments';
import { getJwtSecret } from '../security/token-secret';
import { createRateLimiter } from '../security/rate-limit';
import { snmpPollSubscriber } from '../integrations/snmp-traffic';
import { createPasswordResetOtp, dispatchPortalResetOtp, verifyPasswordResetOtp } from '../integrations/password-reset';

const router: Router = Router();
// Subscription state, payments and measured rates must never be replayed by
// a browser/proxy cache. Express ETags alone are not enough here.
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
const JWT_SECRET = getJwtSecret();
const uploadDir = path.resolve(__dirname, '../../../uploads/kyc');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const MAX_KYC_BYTES = 5 * 1024 * 1024;
const KYC_MIME_RE = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/i;
// KYC uploads stay in memory until encrypted; plaintext never lands in the document store.
const kycStorage = multer.memoryStorage();
const upload = multer({
  storage: kycStorage,
  limits: { fileSize: MAX_KYC_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!KYC_MIME_RE.test(file.mimetype)) {
      const err: any = new Error('Only PNG, JPEG, WebP, GIF or PDF files are allowed');
      err.status = 400;
      return cb(err);
    }
    cb(null, true);
  },
});

// Tokens are bound to the subscriber's current password hash, so changing the
// password invalidates every portal session issued before the change.
function tokenVersion(password: any) {
  return crypto.createHash('sha256').update(String(password || '')).digest('hex').slice(0, 16);
}
/** Check a portal password against the dedicated portal credential only.
 *  Client codes, usernames and phone numbers are identifiers, never passwords. */
async function verifyPortalPassword(pass: string, row: any): Promise<boolean> {
  const portalHash = row.portal_password ? String(row.portal_password) : '';
  if (portalHash) return isHashed(portalHash) ? verifyPassword(pass, portalHash) : portalHash === pass;
  const legacy = row.password ? String(row.password) : '';
  if (legacy) return isHashed(legacy) ? verifyPassword(pass, legacy) : legacy === pass;
  return false;
}
const PORTAL_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
// A portal JWT is now backed by a row in portal_sessions, so logout and
// password changes revoke it immediately instead of waiting for expiry.
async function issuePortalToken(sub: any, req: any) {
  const jti = crypto.randomUUID();
  await pool.query(
    `INSERT INTO portal_sessions(id, subscriber_id, ip_address, user_agent, expires_at)
     VALUES($1,$2,$3,$4,now() + ($5::int * interval '1 millisecond'))`,
    [jti, sub.id, req.ip || null, String(req.headers?.['user-agent'] || '').slice(0, 300) || null, PORTAL_TOKEN_TTL_MS],
  );
  return jwt.sign({
    type: 'PORTAL_SUBSCRIBER', sub: sub.id, client_code: sub.client_code,
    ver: tokenVersion(sub.portal_password || sub.password), jti,
  }, JWT_SECRET, { expiresIn: Math.floor(PORTAL_TOKEN_TTL_MS / 1000) });
}
async function portalAuth(req: any, res: any, next: any) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return res.status(401).json({ message: 'Missing portal token' });
  try {
    const p: any = jwt.verify(h.slice(7), JWT_SECRET);
    if (p?.type !== 'PORTAL_SUBSCRIBER' || !p?.sub || !p?.ver || !p?.jti) throw new Error('bad');
    const row = (await pool.query('SELECT password, portal_password FROM subscribers WHERE id=$1', [p.sub])).rows[0];
    if (!row || tokenVersion(row.portal_password || row.password) !== p.ver) throw new Error('stale');
    const session = (await pool.query('SELECT revoked_at, expires_at FROM portal_sessions WHERE id=$1 AND subscriber_id=$2', [p.jti, p.sub])).rows[0];
    if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) throw new Error('revoked');
    void pool.query('UPDATE portal_sessions SET last_seen_at=now() WHERE id=$1 AND subscriber_id=$2', [p.jti, p.sub]).catch(() => {});
    req.portal = p; next();
  } catch { return res.status(401).json({ message: 'Invalid or expired portal session' }); }
}

function reqOrigin(req: any): string | null {
  const configured = String(process.env.PUBLIC_BASE_URL || process.env.PORTAL_URL || '').trim();
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
    } catch {}
  }
  // Never derive a trusted origin from client-supplied Origin/X-Forwarded-Host.
  // Prefer an operator-configured public origin; Host is the fallback.
  const host = String(req?.get?.('host') || '').split(',')[0].trim();
  if (host) return `${req.protocol || 'http'}://${host}`;
  return null;
}

function reqHost(req: any): string {
  return String(req?.headers?.['x-forwarded-host'] || req?.get?.('host') || '').split(',')[0].trim();
}

function isInvalidUuidErr(e: any): boolean {
  return e?.code === '22P02';
}

// Login failures are counted in Redis (with an in-memory fallback), so a
// locked account stays locked across API instances. Successful logins clear
// their identifier counter; the IP bucket also stops identifier spraying.
const portalLoginLimiter = createRateLimiter('portal-login', 4, 15 * 60 * 1000);
const portalLoginIpLimiter = createRateLimiter('portal-login-ip', 40, 15 * 60 * 1000);
const portalCheckoutLimiter = createRateLimiter('portal-checkout', 12, 60 * 1000);
const portalSpeedtestLimiter = createRateLimiter('portal-speedtest', 20, 60 * 1000);
const portalFocusLimiter = createRateLimiter('portal-live-focus', 240, 60 * 1000);
const portalReadLimiter = createRateLimiter('portal-read', 180, 60 * 1000);
const portalWriteLimiter = createRateLimiter('portal-write', 30, 60 * 1000);
const portalUploadLimiter = createRateLimiter('portal-upload', 10, 60 * 1000);

async function writeAllowed(req: any, res: any, subId: string, upload = false): Promise<boolean> {
  const limiter = upload ? portalUploadLimiter : portalWriteLimiter;
  const limit = await limiter.checkDistributed(identifierKey(subId, String(req.ip || 'unknown')));
  if (limit.allowed) return true;
  res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
  res.status(429).json({ message: 'Too many requests. Please wait before trying again.' });
  return false;
}

async function readAllowed(req: any, res: any, subId: string): Promise<boolean> {
  const limit = await portalReadLimiter.checkDistributed(identifierKey(subId, String(req.ip || 'unknown')));
  if (limit.allowed) return true;
  res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
  res.status(429).json({ message: 'Too many requests. Please wait a moment.' });
  return false;
}
function identifierKey(id: string, ip: string) {
  return crypto.createHash('sha256').update(`${id.toLowerCase()}|${ip}`).digest('hex').slice(0, 32);
}

async function getSubscriber(id: string) {
  const r = await pool.query(`SELECT id, client_code, full_name, username, phone, email, status, package_name, bandwidth_mbps, monthly_bill, current_due, excess_amount, expiry_date, expiry_at, due_date, grace_until, address, connection_type, provisioning_mode, suspension_stage, suspension_reason, walled_garden, created_at, nid_number, auto_pay_enabled, preferred_gateway, fup_exceeded, fup_applied_at, fup_exempt, reseller_id
    FROM subscribers WHERE id=$1`, [id]);
  return r.rows[0] || null;
}

async function loadPortalAnnouncements(resellerId?: string | null) {
  const items: any[] = [];
  try {
    const maint = await getCached('security.maintenance_mode', false);
    if (maint) {
      const msg = String(await getCached('security.maintenance_message', 'IzanDesk is under maintenance. Please try again later.') || 'Scheduled maintenance in progress.');
      items.push({ id: 'maintenance', type: 'ANNOUNCEMENT', severity: 'WARNING', title: 'Maintenance notice', body: msg, created_at: null });
    }
  } catch {}
  try {
    const r = await pool.query(
      `SELECT id, title, body, severity, is_marquee, created_at
       FROM portal_announcements
       WHERE is_active=true
         AND (starts_at IS NULL OR starts_at <= now())
         AND (ends_at IS NULL OR ends_at >= now())
         AND ($1::uuid IS NULL AND reseller_id IS NULL OR $1::uuid IS NOT NULL AND (reseller_id IS NULL OR reseller_id=$1::uuid))
       ORDER BY created_at DESC LIMIT 20`,
      [resellerId || null],
    );
    for (const row of r.rows) {
      items.push({ ...row, type: 'ANNOUNCEMENT' });
    }
  } catch {}
  return items;
}

const RADIUS_FRESH_MS = 30 * 60 * 1000;
const SESSION_FRESH_MS = 10 * 60 * 1000;
// Collector runs every 30s by default; 3 minutes tolerates two missed ticks
// without ever presenting stale rates as "live".
const SNMP_RATE_FRESH_MS = 3 * 60 * 1000;

function freshEnough(ts: any, maxAgeMs: number): boolean {
  if (!ts) return false;
  const t = new Date(ts).getTime();
  return Number.isFinite(t) && (Date.now() - t) >= 0 && (Date.now() - t) < maxAgeMs;
}

/** The portal never manufactures ONLINE from stale accounting data. DB session
 *  state is authoritative; an OPEN radacct row may only overlay it when fresh. */
function usableSession(row: any, sub: any) {
  if (!row) return { status: 'UNKNOWN', ip_address: null, rx_bps: 0, tx_bps: 0, uptime_seconds: 0, updated_at: null, snmp_collected_at: null, username: sub?.username || null };
  const status = String(row.status || '').toUpperCase();
  if (status === 'ONLINE' && !freshEnough(row.updated_at, SESSION_FRESH_MS)) return { ...row, status: 'UNKNOWN' };
  return row;
}

/** Only SNMP-measured rates may be advertised as live to self-care clients. */
function snmpRateFresh(session: any): boolean {
  return String(session?.status || '').toUpperCase() === 'ONLINE'
    && freshEnough(session?.snmp_collected_at, SNMP_RATE_FRESH_MS);
}

router.post('/login', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const id = String(b.client_code || b.username || b.phone || '').trim();
  const pass = String(b.password || '');
  if (!id || !pass) return res.status(400).json({ message: 'client_code/username/phone and password are required' });
  const ip = String(req.ip || 'unknown');
  const key = identifierKey(id, ip);
  const [accountLimit, ipLimit] = await Promise.all([
    portalLoginLimiter.checkDistributed(key),
    portalLoginIpLimiter.checkDistributed(crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32)),
  ]);
  if (!accountLimit.allowed || !ipLimit.allowed) {
    const retry = Math.max(accountLimit.retryAfterSec, ipLimit.retryAfterSec);
    res.setHeader('Retry-After', String(Math.max(1, retry)));
    return res.status(429).json({ message: `Too many failed attempts. Try again in ${Math.max(1, Math.ceil(retry / 60))} min.` });
  }
  const r = await pool.query(`SELECT s.id, s.client_code, s.full_name, s.username, s.phone, s.email, s.status, s.package_name, s.bandwidth_mbps, s.monthly_bill, s.current_due, s.expiry_date, s.expiry_at, s.address, s.connection_type, s.password, s.portal_password
    FROM subscribers s WHERE (lower(s.client_code)=lower($1) OR lower(s.username)=lower($1) OR s.phone=$1) LIMIT 1`, [id]);
  const s = r.rows[0];
  const ok = s ? await verifyPortalPassword(pass, s) : false;
  if (!ok) return res.status(401).json({ message: 'Invalid credentials' });
  await portalLoginLimiter.reset(key);
  const token = await issuePortalToken(s, req);
  // `password` is the PPPoE secret and `portal_password` is the customer
  // credential hash. Neither belongs in a browser response.
  const { password, portal_password, ...safe } = s;
  await auditLog({ actor_id: s.id, actor_role: 'PORTAL_SUBSCRIBER', action: 'PORTAL_LOGIN', entity_type: 'subscriber', entity_id: s.id, ip_address: req.ip });
  res.json({ ok: true, token, subscriber: safe });
}));

/** Explicit logout revokes this JWT immediately, including on shared phones. */
router.post('/logout', portalAuth, asyncHandler(async (req, res) => {
  await pool.query('UPDATE portal_sessions SET revoked_at=now() WHERE id=$1 AND subscriber_id=$2', [(req as any).portal.jti, (req as any).portal.sub]);
  await auditLog({ actor_id: (req as any).portal.sub, actor_role: 'PORTAL_SUBSCRIBER', action: 'PORTAL_LOGOUT', entity_type: 'subscriber', entity_id: (req as any).portal.sub, ip_address: req.ip });
  res.json({ ok: true });
}));

router.post('/forgot-password', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const identifier = String(b.client_code || b.username || b.phone || b.email || '').trim();
  // Always generic response to prevent enumeration.
  const generic = { ok: true, message: 'If the account exists, a reset code has been sent.' };
  if (!identifier) return res.json(generic);
  const ip = String(req.ip || 'unknown');
  const limit = await portalLoginIpLimiter.checkDistributed(`forgot:${crypto.createHash('sha256').update(ip + ':' + identifier.toLowerCase()).digest('hex').slice(0, 32)}`);
  if (!limit.allowed) return res.json(generic);
  try {
    const r = await pool.query(
      `SELECT id, client_code, full_name, username, phone, email, status
       FROM subscribers
       WHERE (lower(client_code)=lower($1) OR lower(username)=lower($1) OR phone=$1 OR lower(email)=lower($1))
       LIMIT 1`,
      [identifier]
    );
    const s = r.rows[0];
    if (s && String(s.status || '').toUpperCase() !== 'TERMINATED') {
      const { otp } = await createPasswordResetOtp({ channel: 'portal', targetId: String(s.id), identifier, requestedIp: ip });
      await dispatchPortalResetOtp(s, otp);
      await auditLog({ actor_id: s.id, actor_role: 'PORTAL_SUBSCRIBER', action: 'PORTAL_PASSWORD_RESET_REQUEST', entity_type: 'subscriber', entity_id: s.id, ip_address: req.ip, details: { via: s.phone ? 'sms_or_email' : (s.email ? 'email' : 'none') } });
    }
  } catch (e) {
    // Never leak existence or internal errors.
  }
  res.json(generic);
}));

router.post('/reset-password', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const identifier = String(b.client_code || b.username || b.phone || b.email || '').trim();
  const otp = String(b.otp || b.code || '').trim();
  const newPassword = String(b.new_password || b.password || '');
  if (!identifier || !otp || !newPassword) return res.status(400).json({ message: 'identifier, otp, and new_password are required' });
  const ip = String(req.ip || 'unknown');
  const limit = await portalLoginLimiter.checkDistributed(`reset:${crypto.createHash('sha256').update(ip + ':' + identifier.toLowerCase()).digest('hex').slice(0, 32)}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
    return res.status(429).json({ message: 'Too many attempts. Try again later.' });
  }
  const policyError = await validatePasswordPolicy(newPassword);
  if (policyError) return res.status(400).json({ message: policyError });
  const verified = await verifyPasswordResetOtp({ channel: 'portal', identifier, otp });
  if (!verified.ok) return res.status(400).json({ message: 'Invalid or expired reset code.' });
  const hashed = await hashPassword(newPassword);
  const r = await pool.query(`UPDATE subscribers SET portal_password=$2, updated_at=now() WHERE id=$1 RETURNING id`, [verified.targetId, hashed]);
  if (!r.rows[0]) return res.status(400).json({ message: 'Invalid or expired reset code.' });
  await pool.query('UPDATE portal_sessions SET revoked_at=now() WHERE subscriber_id=$1 AND revoked_at IS NULL', [verified.targetId]).catch(() => {});
  await auditLog({ actor_id: verified.targetId, actor_role: 'PORTAL_SUBSCRIBER', action: 'PORTAL_PASSWORD_RESET', entity_type: 'subscriber', entity_id: verified.targetId, ip_address: req.ip });
  res.json({ ok: true, message: 'Password reset successful. Please sign in with your new password.' });
}));

router.get('/brand', asyncHandler(async (req, res) => {
  res.json({ ok: true, brand: await resolvePortalBrand({ host: reqHost(req) }) });
}));

/** List active portal sessions so customers can see and revoke other devices. */
router.get('/sessions', portalAuth, asyncHandler(async (req, res) => {
  const r = await pool.query(`SELECT id, ip_address, user_agent, created_at, expires_at, last_seen_at
    FROM portal_sessions WHERE subscriber_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 25`, [(req as any).portal.sub]);
  res.json({ ok: true, data: r.rows, current_id: (req as any).portal.jti });
}));

router.post('/sessions/revoke-others', portalAuth, asyncHandler(async (req, res) => {
  const p = (req as any).portal;
  const r = await pool.query('UPDATE portal_sessions SET revoked_at=now() WHERE subscriber_id=$1 AND id<>$2 AND revoked_at IS NULL', [p.sub, p.jti]);
  res.json({ ok: true, revoked: r.rowCount || 0 });
}));

router.delete('/sessions/:id', portalAuth, asyncHandler(async (req, res) => {
  try {
    await pool.query('UPDATE portal_sessions SET revoked_at=now() WHERE id=$1 AND subscriber_id=$2', [req.params.id, (req as any).portal.sub]);
    res.json({ ok: true });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Session not found' });
    throw e;
  }
}));

router.get('/me', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  if (!(await readAllowed(req, res, id))) return;
  const sub = await getSubscriber(id);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  // subscriber_sessions is authoritative. RADIUS is only an overlay while its
  // accounting update is fresh — an old OPEN row is not proof of a live session.
  let session = usableSession((await pool.query(`SELECT status, rx_bps, tx_bps, rx_bytes, tx_bytes, uptime_sec as uptime_seconds, ip_address, updated_at, snmp_collected_at, username FROM subscriber_sessions WHERE subscriber_id=$1 ORDER BY updated_at DESC LIMIT 1`, [id])).rows[0], sub);
  try {
    const rad = (await pool.query(`
      SELECT username, framedipaddress::text as ip_address, acctstarttime, COALESCE(acctupdatetime, acctstarttime) as last_seen,
             COALESCE(acctsessiontime,0) as uptime_seconds, COALESCE(acctoutputoctets,0) as rx_bytes, COALESCE(acctinputoctets,0) as tx_bytes
      FROM radacct
      WHERE (username=$1 OR username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL))
        AND acctstoptime IS NULL
      ORDER BY COALESCE(acctupdatetime, acctstarttime) DESC NULLS LAST, acctstarttime DESC NULLS LAST
      LIMIT 1
    `, [sub.username || '', id])).rows[0] || null;
    if (rad && freshEnough(rad.last_seen, RADIUS_FRESH_MS)) {
      session = {
        ...session,
        status: 'ONLINE',
        ip_address: rad.ip_address || session?.ip_address || null,
        uptime_seconds: Number(rad.uptime_seconds || 0),
        updated_at: rad.last_seen || session?.updated_at || null,
        username: rad.username || session?.username || sub.username,
        rx_bytes: Number(rad.rx_bytes || 0),
        tx_bytes: Number(rad.tx_bytes || 0),
        source: 'radacct',
        source_label: 'last reported',
      };
    }
  } catch {}
  if (snmpRateFresh(session)) {
    // RADIUS supplies bytes/uptime, SNMP supplies the only measured rate.
    session = { ...session, source: 'snmp', rate_available: true };
  }
  let pkg: any = null;
  let quota: any = null;
  let quotaError: string | null = null;
  try {
    if (sub.package_name) {
      pkg = (await pool.query('SELECT id,name,download_mbps,upload_mbps,price,data_cap_gb,fup_speed_mbps,validity_value,validity_unit,description FROM bandwidth_packages WHERE name=$1 LIMIT 1', [sub.package_name])).rows[0] || null;
    }
    if (pkg?.data_cap_gb != null) {
      const usage = await getSubscriberMonthlyUsage(id, sub.username);
      quota = buildMonthlyQuota(pkg, usage, { exempt: !!sub.fup_exempt, throttled: !!sub.fup_exceeded });
      if (usage.source === 'none' && usage.error) quotaError = usage.error;
    }
  } catch (e: any) {
    quotaError = String(e?.message || e || 'quota unavailable');
    quota = null;
  }
  // A single normalized state (plus the underlying expiry/grace dates) is what
  // self-care clients use for banners and purchase CTAs — no RADIUS secret is
  // ever part of this payload, and the portal token is independent of PPPoE.
  const state = await describePortalState(sub);
  const brand = await resolvePortalBrand({ host: reqHost(req), resellerId: sub.reseller_id });
  const advanceCredit = Number(sub.excess_amount || 0);
  const subscriberOut = {
    ...sub,
    bandwidth_mbps: sub.bandwidth_mbps ?? pkg?.download_mbps ?? null,
    advance_credit: advanceCredit,
    ...state,
  };
  res.json({
    ok: true,
    subscriber: subscriberOut,
    session, package: pkg, quota, brand,
    advance_credit: advanceCredit,
    quota_error: quotaError || undefined,
    ...state,
  });
}));

router.put('/profile', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const b = req.body || {};
  const hasPhone = Object.prototype.hasOwnProperty.call(b, 'phone');
  const hasEmail = Object.prototype.hasOwnProperty.call(b, 'email');
  const hasAddress = Object.prototype.hasOwnProperty.call(b, 'address');
  const phone = hasPhone ? (b.phone == null ? null : String(b.phone).trim().slice(0, 30) || null) : undefined;
  const email = hasEmail ? (b.email == null ? null : String(b.email).trim().toLowerCase().slice(0, 160) || null) : undefined;
  const address = hasAddress ? (b.address == null ? null : String(b.address).trim().slice(0, 300) || null) : undefined;
  if (phone && !/^\+?[0-9][0-9\s-]{6,19}$/.test(phone)) return res.status(400).json({ message: 'Invalid phone number' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'Invalid email address' });
  // NID/KYC identity is deliberately not self-editable here; customers upload
  // a document and staff verify it through the KYC workflow.
  const r = await pool.query(
    `UPDATE subscribers SET
       phone = CASE WHEN $1::boolean THEN $2 ELSE phone END,
       email = CASE WHEN $3::boolean THEN $4 ELSE email END,
       address = CASE WHEN $5::boolean THEN $6 ELSE address END,
       updated_at = now()
     WHERE id=$7
     RETURNING id, client_code, full_name, username, phone, email, status, package_name, address, nid_number`,
    [hasPhone, phone ?? null, hasEmail, email ?? null, hasAddress, address ?? null, id],
  );
  res.json({ ok: true, subscriber: r.rows[0] || await getSubscriber(id) });
}));

router.post('/change-password', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  if (!(await writeAllowed(req, res, id))) return;
  const b = req.body || {};
  const newPass = String(b.new_password || b.password || '');
  const cur = String(b.current_password || '');
  const pwErr = await validatePasswordPolicy(newPass);
  if (pwErr) return res.status(400).json({ message: pwErr });
  const row = (await pool.query('SELECT password, portal_password, client_code, username, phone FROM subscribers WHERE id=$1', [id])).rows[0];
  if (!row) return res.status(404).json({ message: 'Subscriber not found' });
  if (!(await verifyPortalPassword(cur, row))) return res.status(401).json({ message: 'Current password is incorrect' });
  // Only the portal credential changes. The PPPoE/RADIUS secret in `password`
  // must stay intact or the subscriber's broadband session would break.
  await pool.query('UPDATE subscribers SET portal_password=$1, updated_at=now() WHERE id=$2', [await hashPassword(newPass), id]);
  await pool.query('UPDATE portal_sessions SET revoked_at=now() WHERE subscriber_id=$1 AND revoked_at IS NULL', [id]);
  await auditLog({ actor_id: id, actor_role: 'PORTAL_SUBSCRIBER', action: 'PORTAL_PASSWORD_CHANGED', entity_type: 'subscriber', entity_id: id, ip_address: req.ip });
  res.json({ ok: true, message: 'Password updated' });
}));

router.get('/invoices', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const currency = String(await getCached('general.currency', 'BDT').catch(() => 'BDT') || 'BDT');
  const r = await pool.query(`SELECT id, invoice_number, bill_month, period_start, period_end, issue_date, due_date, total_amount, paid_amount, due_amount, status, $2::text as currency FROM invoices WHERE subscriber_id=$1 ORDER BY issue_date DESC, created_at DESC LIMIT 100`, [id, currency]);
  res.json({ ok: true, data: r.rows });
}));

router.get('/invoices/:id', portalAuth, asyncHandler(async (req, res) => {
  try {
    const inv = await getInvoiceWithItems(req.params.id);
    if (!inv || String(inv.subscriber_id) !== String((req as any).portal.sub)) return res.status(404).json({ message: 'Invoice not found' });
    const currency = String(await getCached('general.currency', 'BDT').catch(() => 'BDT') || 'BDT');
    res.json({ ok: true, invoice: { ...inv, currency: inv.currency || currency } });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Invoice not found' });
    throw e;
  }
}));

router.get('/invoices/:id/pdf', portalAuth, asyncHandler(async (req, res) => {
  try {
    const inv = await getInvoiceWithItems(req.params.id);
    if (!inv || String(inv.subscriber_id) !== String((req as any).portal.sub)) return res.status(404).json({ message: 'Invoice not found' });
    const currency = String(await getCached('general.currency', 'BDT').catch(() => 'BDT') || 'BDT');
    const pdf = renderSimpleInvoicePdf({ ...inv, currency: inv.currency || currency });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="invoice-${inv.invoice_number || inv.id}.pdf"`);
    res.send(pdf);
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Invoice not found' });
    throw e;
  }
}));

router.get('/payments', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const r = await pool.query(
    `SELECT p.id, p.payment_ref, p.invoice_id, i.invoice_number, p.gateway, p.method, p.amount, p.currency, p.status, p.trx_id, p.purpose, p.package_id,
            bp.name AS package_name,
            CASE WHEN upper(p.status)='PENDING' THEN p.checkout_url ELSE NULL END AS checkout_url,
            p.created_at, p.verified_at
     FROM payments p
     LEFT JOIN invoices i ON i.id = p.invoice_id
     LEFT JOIN bandwidth_packages bp ON bp.id = p.package_id
     WHERE p.subscriber_id=$1
     ORDER BY p.created_at DESC LIMIT 100`,
    [id],
  );
  res.json({ ok: true, data: r.rows });
}));

router.get('/gateways', asyncHandler(async (_req, res) => {
  // public list of enabled gateways for portal checkout (no secrets)
  res.json({ ok: true, data: await listEnabledGateways() });
}));

async function checkoutAllowed(req: any, res: any, subId: string) {
  const limit = await portalCheckoutLimiter.checkDistributed(identifierKey(subId, String(req.ip || 'unknown')));
  if (limit.allowed) return true;
  res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
  res.status(429).json({ message: 'Too many checkout attempts. Please wait before trying again.' });
  return false;
}

/** Sandbox confirmation: requires the subscriber's portal token and ownership
 *  of the payment; completion still goes through the signed billing webhook. */
router.post('/sandbox-checkout/confirm', portalAuth, asyncHandler(async (req, res) => {
  const ref = String(req.body?.payment_ref || '').trim();
  if (!ref) return res.status(400).json({ message: 'payment_ref is required' });
  const subId = (req as any).portal.sub;
  const limit = await portalCheckoutLimiter.checkDistributed(identifierKey(`sandbox:${subId}:${ref}`, String(req.ip || 'unknown')));
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
    return res.status(429).json({ message: 'Too many confirmation attempts. Please wait before trying again.' });
  }
  res.json(await confirmSandboxCheckout(ref, subId));
}));

router.post('/payments/checkout', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  if (!(await checkoutAllowed(req, res, subId))) return;
  const b = req.body || {};
  const result = await createCheckoutForSubscriber(subId, { ...b, public_origin: reqOrigin(req) });
  res.json(result);
}));

/** Poll a single payment for this subscriber only. The gateway callback may
 *  redirect back with extra query params; the server is the source of truth. */
router.get('/payments/:ref', portalAuth, asyncHandler(async (req, res) => {
  const status = await getPaymentStatusForSubscriber((req as any).portal.sub, String(req.params.ref || ''));
  if (!status) return res.status(404).json({ message: 'Payment not found' });
  res.json(status);
}));

/** Self-service package purchase: price and validity always come from the
 *  server-side package row; the caller cannot choose the amount. */
router.post('/packages/:id/checkout', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  if (!(await checkoutAllowed(req, res, subId))) return;
  const b = req.body || {};
  const result = await createCheckoutForSubscriber(subId, {
    ...b,
    purpose: 'PACKAGE_PURCHASE',
    package_id: String(req.params.id || ''),
    method: b.method || 'portal',
    public_origin: reqOrigin(req),
    return_url: b.return_url || (process.env.PORTAL_URL || process.env.PUBLIC_BASE_URL
      ? `${(process.env.PORTAL_URL || process.env.PUBLIC_BASE_URL).replace(/\/$/, '')}/portal`
      : '/portal'),
  });
  res.json(result);
}));

router.get('/tickets', portalAuth, asyncHandler(async (req, res) => {
  const sub = await getSubscriber((req as any).portal.sub);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  const r = await pool.query(`SELECT t.*, (SELECT COUNT(*)::int FROM ticket_comments c WHERE c.ticket_id=t.id AND COALESCE(c.is_internal,false)=false) as comment_count
    FROM tickets t WHERE t.subscriber_id=$1 ORDER BY t.created_at DESC LIMIT 100`, [sub.id]);
  res.json({ ok: true, data: r.rows });
}));

router.post('/tickets', portalAuth, asyncHandler(async (req, res) => {
  if (!(await writeAllowed(req, res, (req as any).portal.sub))) return;
  const sub = await getSubscriber((req as any).portal.sub);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  const b = req.body || {};
  const subject = String(b.subject || '').trim().slice(0, 200);
  if (!subject) return res.status(400).json({ message: 'subject is required' });
  const priority = String(b.priority || 'MEDIUM').trim().toUpperCase();
  if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) {
    return res.status(400).json({ message: 'Invalid priority' });
  }
  const category = String(b.category || 'SUPPORT').trim().toUpperCase();
  if (!['SUPPORT', 'BILLING', 'NETWORK', 'INSTALLATION', 'OTHER'].includes(category)) {
    return res.status(400).json({ message: 'Invalid category' });
  }
  const description = b.description == null ? null : String(b.description).trim().slice(0, 5000) || null;
  const hours = priority === 'CRITICAL' ? 4 : priority === 'HIGH' ? 8 : priority === 'LOW' ? 48 : 24;
  const due = new Date(Date.now() + hours*3600*1000);
  const ticketNo = await nextTicketNo();
  // try to include site coords if present
  const full = (await pool.query('SELECT latitude, longitude, address, reseller_id FROM subscribers WHERE id=$1', [sub.id])).rows[0] || {};
  const lat = full.latitude ?? null; const lng = full.longitude ?? null;
  const siteAddr = b.site_address || full.address || sub.address || null;
  const gpsUrl = (lat!=null && lng!=null) ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : (siteAddr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(siteAddr)}` : null);
  const r = await pool.query(`INSERT INTO tickets(ticket_no,subscriber_id,reseller_id,subject,description,category,priority,status,sla_policy,sla_due_at,dispatch_status,site_latitude,site_longitude,site_address,gps_nav_url,source,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,'UNASSIGNED',$10,$11,$12,$13,'PORTAL',$14) RETURNING *`,
    [ticketNo, sub.id, full.reseller_id || null, subject, description, category, priority, `${priority} SLA`, due, lat, lng, siteAddr, gpsUrl, sub.client_code || sub.username || sub.id]);
  res.status(201).json({ ok: true, data: r.rows[0] });
}));

router.get('/tickets/:id', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  try {
    const r = await pool.query(`SELECT * FROM tickets WHERE id=$1 AND subscriber_id=$2`, [req.params.id, subId]);
    if (!r.rows[0]) return res.status(404).json({ message: 'Ticket not found' });
    const comments = await pool.query(`SELECT id, ticket_id, author_name, author_role, body, is_internal, created_at FROM ticket_comments WHERE ticket_id=$1 AND COALESCE(is_internal,false)=false ORDER BY created_at ASC`, [req.params.id]);
    res.json({ ok: true, data: { ...r.rows[0], comments: comments.rows } });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Ticket not found' });
    throw e;
  }
}));

router.post('/tickets/:id/comments', portalAuth, asyncHandler(async (req, res) => {
  const sub = await getSubscriber((req as any).portal.sub);
  const b = req.body || {};
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  const body = String(b.body || '').trim().slice(0, 5000);
  if (!body) return res.status(400).json({ message: 'body is required' });
  try {
    const t = (await pool.query('SELECT id FROM tickets WHERE id=$1 AND subscriber_id=$2', [req.params.id, sub.id])).rows[0];
    if (!t) return res.status(404).json({ message: 'Ticket not found' });
    const r = await pool.query(`INSERT INTO ticket_comments(ticket_id,author_name,author_role,body,is_internal) VALUES($1,$2,'CUSTOMER',$3,false) RETURNING id, ticket_id, author_name, author_role, body, is_internal, created_at`,
      [req.params.id, sub.full_name || sub.client_code || 'Customer', body]);
    await pool.query('UPDATE tickets SET updated_at=now() WHERE id=$1', [req.params.id]);
    res.status(201).json({ ok: true, data: r.rows[0] });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Ticket not found' });
    throw e;
  }
}));

router.get('/usage', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  if (!(await readAllowed(req, res, subId))) return;
  const sub = await getSubscriber(subId);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  let sessions: any[] = [];
  let daily: any[] = [];
  let usageError: string | null = null;
  let radErrors: string[] = [];
  try {
    // RouterOS/FreerADIUS output octets are bytes DOWNLOADed by the customer.
    const r = await pool.query(`
      SELECT radacctid, username, acctstarttime, acctstoptime, acctsessiontime,
             COALESCE(acctoutputoctets,0) as rx_bytes, COALESCE(acctinputoctets,0) as tx_bytes,
             framedipaddress::text as ip_address, nasipaddress::text as nas_ip, acctterminatecause
      FROM radacct
      WHERE (username=$1 OR username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL))
        AND acctstarttime >= now() - interval '31 days'
      ORDER BY acctstarttime DESC NULLS LAST
      LIMIT 100
    `, [sub.username || '', sub.id]);
    sessions = r.rows;
  } catch (e: any) { radErrors.push(String(e?.message || e || 'session history unavailable')); }
  try {
    const r = await pool.query(`
      WITH bounds AS (
        SELECT generate_series(
          date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') - interval '29 days',
          date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka'),
          interval '1 day'
        ) AS day
      ), rad_sessions AS (
        SELECT a.*, ${radiusSessionEndSql('a')} AS session_end
        FROM radacct a
        WHERE (a.username=$1 OR a.username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL))
          AND a.acctstarttime >= now() - interval '31 days'
      ), daily_alloc AS (
        SELECT b.day, a.radacctid, a.acctsessiontime, a.acctoutputoctets, a.acctinputoctets,
               COALESCE(LEAST(1::double precision, GREATEST(0::double precision,
                 EXTRACT(EPOCH FROM (
                   LEAST(a.session_end, (b.day + interval '1 day') AT TIME ZONE 'Asia/Dhaka')
                   - GREATEST(a.acctstarttime, b.day AT TIME ZONE 'Asia/Dhaka')
                 )) / NULLIF(
                   COALESCE(NULLIF(a.acctsessiontime,0)::double precision,
                            EXTRACT(EPOCH FROM (a.session_end - a.acctstarttime))),
                   0)
               )), 1) AS fraction
        FROM bounds b
        JOIN rad_sessions a
          ON a.acctstarttime < ((b.day + interval '1 day') AT TIME ZONE 'Asia/Dhaka')
         AND a.session_end > (b.day AT TIME ZONE 'Asia/Dhaka')
      )
      SELECT b.day,
             COUNT(DISTINCT a.radacctid)::int as sessions,
             COALESCE(SUM(a.acctsessiontime::double precision * a.fraction),0)::bigint as session_seconds,
             COALESCE(SUM(COALESCE(a.acctoutputoctets,0)::double precision * a.fraction),0)::bigint as rx_bytes,
             COALESCE(SUM(COALESCE(a.acctinputoctets,0)::double precision * a.fraction),0)::bigint as tx_bytes
      FROM bounds b LEFT JOIN daily_alloc a ON a.day=b.day
      GROUP BY b.day ORDER BY 1 ASC LIMIT 30
    `, [sub.username || '', sub.id]);
    daily = r.rows;
  } catch (e: any) {
    radErrors.push(String(e?.message || e || 'daily usage unavailable'));
  }

  // Many staging NAS devices authenticate but never send Accounting-Request
  // packets, leaving radacct empty. Use recorded interval deltas so the page
  // reports real traffic from the same source the monthly quota uses.
  let source: 'radacct' | 'session_history' | 'none' = 'radacct';
  // `daily` always contains 30 generated day buckets, even with empty radacct.
  // Ignore all-zero buckets so a NAS without accounting falls back to real
  // recorded session deltas instead of showing a month of fabricated zeros.
  const hasRadacctData = sessions.length > 0 || daily.some((d: any) =>
    Number(d.sessions || 0) > 0 || Number(d.rx_bytes || 0) > 0 || Number(d.tx_bytes || 0) > 0);
  if (!hasRadacctData) {
    source = 'none';
    let histErrors: string[] = [];
    try {
      const r = await pool.query(`
        SELECT username,
               (date_trunc('day', recorded_at AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka') as acctstarttime,
               NULL::timestamptz as acctstoptime, 0::bigint as acctsessiontime,
               SUM(COALESCE(rx_bytes,0))::bigint as rx_bytes,
               SUM(COALESCE(tx_bytes,0))::bigint as tx_bytes,
               NULL::text as ip_address, NULL::text as nas_ip, MAX(status) as acctterminatecause
        FROM subscriber_session_history
        WHERE recorded_at >= now() - interval '30 days'
          AND (username=$1 OR ($2::text IS NOT NULL AND subscriber_id::text=$2::text))
        GROUP BY 1, 2 ORDER BY 2 DESC NULLS LAST LIMIT 100
      `, [sub.username || '', sub.id]);
      sessions = r.rows;
    } catch (e: any) { histErrors.push(String(e?.message || e || 'session history unavailable')); }
    try {
      const r = await pool.query(`
        SELECT date_trunc('day', recorded_at AT TIME ZONE 'Asia/Dhaka') as day,
               COUNT(DISTINCT username)::int as sessions, 0::bigint as session_seconds,
               SUM(COALESCE(rx_bytes,0))::bigint as rx_bytes,
               SUM(COALESCE(tx_bytes,0))::bigint as tx_bytes
        FROM subscriber_session_history
        WHERE recorded_at >= now() - interval '30 days'
          AND (username=$1 OR ($2::text IS NOT NULL AND subscriber_id::text=$2::text))
        GROUP BY 1 ORDER BY 1 ASC LIMIT 30
      `, [sub.username || '', sub.id]);
      daily = r.rows;
    } catch (e: any) { histErrors.push(String(e?.message || e || 'daily usage unavailable')); }
    if (sessions.length || daily.length) {
      source = 'session_history';
      // A successful derived source supersedes an empty/failed radacct read;
      // only a total failure is surfaced as `error` to the customer.
      usageError = null;
    } else {
      usageError = [...radErrors, ...histErrors].join('; ') || null;
    }
  } else if (radErrors.length) {
    usageError = radErrors.join('; ');
  }
  res.json({ ok: true, sessions, daily, source, ...(usageError ? { error: usageError } : {}) });
}));

router.get('/announcements', asyncHandler(async (_req, res) => {
  res.json({ ok: true, data: await loadPortalAnnouncements(null) });
}));

/** Customer running ledger (charges − payments with running balance). */
router.get('/ledger', portalAuth, asyncHandler(async (req, res) => {
  const ledger = await getSubscriberLedger(String((req as any).portal.sub));
  res.json({ ok: true, data: ledger });
}));

/** Movie / streaming server links configured by staff. */
router.get('/movie-servers', portalAuth, asyncHandler(async (_req, res) => {
  const r = await pool.query(
    `SELECT id, name, url, category FROM portal_movie_servers
     WHERE is_active=true ORDER BY sort_order ASC, name ASC LIMIT 200`,
  );
  res.json({ ok: true, data: r.rows });
}));



router.get('/packages', portalAuth, asyncHandler(async (_req, res) => {
  res.json({ ok: true, data: await listActivePackages() });
}));

router.post('/package-request', portalAuth, asyncHandler(async (req, res) => {
  if (!(await writeAllowed(req, res, (req as any).portal.sub))) return;
  const sub = await getSubscriber((req as any).portal.sub);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  const b = req.body || {};
  const pkg = b.package_id ? (await pool.query('SELECT * FROM bandwidth_packages WHERE id=$1', [b.package_id])).rows[0] : (b.package_name ? (await pool.query('SELECT * FROM bandwidth_packages WHERE name=$1 LIMIT 1', [b.package_name])).rows[0] : null);
  const pkgName = pkg?.name || b.package_name || 'Requested package';
  const priority = 'MEDIUM';
  const hours = 24; const due = new Date(Date.now() + hours*3600*1000);
  const ticketNo = await nextTicketNo();
  const full = (await pool.query('SELECT latitude, longitude, address, reseller_id FROM subscribers WHERE id=$1', [sub.id])).rows[0] || {};
  const desc = `Package change/upgrade request from customer portal.\nCurrent: ${sub.package_name || '-'} (${sub.bandwidth_mbps || '-'} Mbps)\nRequested: ${pkgName}${pkg ? ` (${pkg.download_mbps}/${pkg.upload_mbps} Mbps, ${pkg.price})` : ''}\nNotes: ${b.notes || '-'}`;
  const gpsUrl = (full.latitude!=null && full.longitude!=null) ? `https://www.google.com/maps/search/?api=1&query=${full.latitude},${full.longitude}` : (full.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(full.address)}` : null);
  const r = await pool.query(`INSERT INTO tickets(ticket_no,subscriber_id,reseller_id,subject,description,category,priority,status,sla_policy,sla_due_at,dispatch_status,site_latitude,site_longitude,site_address,gps_nav_url,source,created_by)
    VALUES($1,$2,$3,$4,$5,'BILLING',$6,'OPEN',$7,$8,'UNASSIGNED',$9,$10,$11,$12,'PORTAL',$13) RETURNING *`,
    [ticketNo, sub.id, full.reseller_id || null, `Package change request: ${pkgName}`, desc, priority, `${priority} SLA`, due, full.latitude ?? null, full.longitude ?? null, full.address || null, gpsUrl, sub.client_code || sub.username || sub.id]);
  res.status(201).json({ ok: true, data: r.rows[0], requested_package: pkg || { name: pkgName } });
}));

router.get('/documents', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const r = await pool.query(
    `SELECT id, doc_type, file_name, mime_type, uploaded_at, status, rejection_reason,
      expires_at, reviewed_at, verification_method, source
     FROM kyc_documents WHERE subscriber_id=$1 ORDER BY uploaded_at DESC`,
    [id]
  );
  res.json({ ok: true, data: r.rows });
}));

router.get('/documents/:docId/download', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  let r;
  try {
    r = await pool.query('SELECT * FROM kyc_documents WHERE id=$1 AND subscriber_id=$2', [req.params.docId, id]);
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Document not found' });
    throw e;
  }
  const doc = r.rows[0];
  if (!doc) return res.status(404).json({ message: 'Document not found' });
  const plain = readKycDocument(doc); // decrypted and authenticated before anything is sent
  const mime = String(doc.mime_type || '');
  const safeName = String(doc.file_name || 'document').replace(/[^a-zA-Z0-9._-]/g, '_');
  res.setHeader('Content-Type', KYC_MIME_RE.test(mime) ? mime : 'application/octet-stream');
  res.setHeader('Content-Length', String(plain.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  await auditLog({ actor_id: id, actor_role: 'PORTAL_SUBSCRIBER', action: 'KYC_DOCUMENT_DOWNLOADED', entity_type: 'kyc_document', entity_id: doc.id, details: { subscriber_id: id }, ip_address: req.ip });
  res.end(plain);
}));

router.post('/documents', portalAuth, upload.single('file'), asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  if (!(await writeAllowed(req, res, id, true))) return;
  if (!(req as any).file) return res.status(400).json({ message: 'file is required' });
  const f = (req as any).file;
  assertAllowedKycFileBuffer(f.buffer, f.mimetype);
  const sub = await pool.query('SELECT client_code, full_name FROM subscribers WHERE id=$1', [id]);
  let encrypted: ReturnType<typeof encryptKycBuffer> | null = null;
  let doc;
  try {
    const checksum = sha256Buffer(f.buffer); // checksum of plaintext before encryption
    encrypted = encryptKycBuffer(f.buffer, uploadDir);
    doc = await createKycDocument({
      subscriberId: id,
      docType: normalizeDocType(req.body.doc_type),
      fileName: f.originalname,
      filePath: path.basename(encrypted.filePath),
      mimeType: f.mimetype,
      source: 'PORTAL',
      actor: { id, name: sub.rows[0]?.full_name || sub.rows[0]?.client_code || id, role: 'PORTAL_SUBSCRIBER', ip: req.ip },
      checksum,
      documentNumber: req.body.document_number,
      issuer: req.body.issuer,
      issueDate: req.body.issue_date,
      expiresAt: req.body.expires_at,
      reuploadOf: req.body.reupload_of || null,
      encryption: encrypted,
    });
  } catch (e) {
    secureUnlinkKycFile(encrypted?.filePath);
    throw e;
  }
  res.status(201).json({ ok: true, data: doc });
}));

router.get('/notifications', portalAuth, asyncHandler(async (req, res) => {
  const sub = await getSubscriber((req as any).portal.sub);
  if (!sub) return res.json({ ok: true, announcements: [], messages: [] });
  const phone = sub.phone ? String(sub.phone) : null;
  const email = sub.email ? String(sub.email).toLowerCase() : null;
  let msgs: any[] = [];
  try {
    const r = await pool.query(
      `SELECT id, channel_type, provider, recipient, subject, body, status, related_type, created_at, sent_at
       FROM message_logs
       WHERE (related_type IN ('SUBSCRIBER', 'VALIDITY_EXPIRY_REMINDER') AND related_id=$3)
          OR (related_type='INVOICE_DUE_REMINDER' AND related_id IN (SELECT id::text FROM invoices WHERE subscriber_id=$4))
          OR (
             related_id IS NULL
             AND (($1::text IS NOT NULL AND recipient = $1) OR ($2::text IS NOT NULL AND lower(recipient) = $2))
             -- Shared/reused phone or email must never expose another customer's messages.
             AND NOT EXISTS (
               SELECT 1 FROM subscribers s2 WHERE s2.id <> $4
                 AND (($1::text IS NOT NULL AND s2.phone = $1) OR ($2::text IS NOT NULL AND lower(s2.email) = $2))
             )
          )
       ORDER BY created_at DESC LIMIT 50`,
      [phone, email, String(sub.id), sub.id],
    );
    msgs = r.rows;
  } catch {}
  const ann = await loadPortalAnnouncements(sub.reseller_id);
  res.json({ ok: true, announcements: ann, marquee: ann.filter((a: any) => a.is_marquee), messages: msgs });
}));

router.get('/preferences', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const r = await pool.query('SELECT auto_pay_enabled, preferred_gateway FROM subscribers WHERE id=$1', [id]);
  res.json({ ok: true, preferences: r.rows[0] || { auto_pay_enabled: false, preferred_gateway: null } });
}));

router.put('/preferences', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const b = req.body || {};
  const auto = b.auto_pay_enabled === true || b.auto_pay_enabled === 'true';
  const gw = b.preferred_gateway ? String(b.preferred_gateway).toLowerCase().trim() : null;
  if (gw) {
    const enabled = await listEnabledGateways();
    if (!enabled.some((g: any) => String(g.gateway).toLowerCase() === gw)) {
      return res.status(400).json({ message: `Gateway '${gw}' is not available` });
    }
  }
  const r = await pool.query('UPDATE subscribers SET auto_pay_enabled=$1, preferred_gateway=$2, updated_at=now() WHERE id=$3 RETURNING auto_pay_enabled, preferred_gateway', [auto, gw, id]);
  res.json({ ok: true, preferences: r.rows[0] });
}));

router.get('/live', portalAuth, asyncHandler(async (req, res) => {
  const sub = await getSubscriber((req as any).portal.sub);
  if (!sub) return res.status(404).json({ message: 'Subscriber not found' });
  let live = usableSession((await pool.query(`SELECT status, rx_bps, tx_bps, rx_bytes, tx_bytes, uptime_sec as uptime_seconds, ip_address, updated_at, snmp_collected_at, username FROM subscriber_sessions WHERE subscriber_id=$1 ORDER BY updated_at DESC LIMIT 1`, [sub.id])).rows[0], sub);
  let liveError: string | null = null;
  try {
    const rad = (await pool.query(`
      SELECT username, framedipaddress::text as ip_address, COALESCE(acctsessiontime,0) as uptime_seconds,
             COALESCE(acctoutputoctets,0) as rx_bytes, COALESCE(acctinputoctets,0) as tx_bytes, COALESCE(acctupdatetime, acctstarttime) as last_seen
      FROM radacct WHERE (username=$1 OR username IN (SELECT username FROM subscribers WHERE id=$2 AND username IS NOT NULL)) AND acctstoptime IS NULL
      ORDER BY COALESCE(acctupdatetime, acctstarttime) DESC NULLS LAST LIMIT 1`, [sub.username || '', sub.id])).rows[0];
    if (rad && freshEnough(rad.last_seen, RADIUS_FRESH_MS)) {
      live = {
        ...live,
        status: 'ONLINE',
        ip_address: rad.ip_address || live?.ip_address,
        uptime_seconds: Number(rad.uptime_seconds || 0),
        rx_bytes: Number(rad.rx_bytes || 0),
        tx_bytes: Number(rad.tx_bytes || 0),
        updated_at: rad.last_seen || live?.updated_at,
        source: 'radacct',
        source_label: 'last reported',
      };
    }
  } catch (e: any) { liveError = String(e?.message || e || 'RADIUS overlay unavailable'); }
  const rateAvailable = snmpRateFresh(live);
  if (rateAvailable) {
    live = { ...live, source: 'snmp', rate_available: true };
    liveError = null; // measured SNMP rates remain valid even if RADIUS overlay failed
  }
  // This endpoint never polls a router; it only reports already-collected rates.
  // They count as live only while the SNMP collector timestamp is fresh.
  res.json({ ok: true, session: live, t: Date.now(), rate_available: rateAvailable, ...(liveError ? { error: liveError } : {}) });
}));

/** High-frequency SNMP sample for the customer's own live-traffic popup. */
router.post('/live/focus', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  const limit = await portalFocusLimiter.checkDistributed(`${req.ip || 'unknown'}|${subId}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
    return res.status(429).json({ message: 'Live traffic refresh limit reached. Please wait a moment.' });
  }
  const sample = await snmpPollSubscriber(subId);
  if (!sample || !sample.online) {
    return res.status(422).json({ ok: false, message: 'Live traffic is unavailable for this connection right now' });
  }
  res.json({
    ok: true, at: new Date().toISOString(),
    rx_bps: sample.rxBps, tx_bps: sample.txBps,
    in_discards: Number(sample.inDiscards), out_discards: Number(sample.outDiscards),
    in_errors: Number(sample.inErrors), out_errors: Number(sample.outErrors),
  });
}));

router.get('/payment-methods', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  const r = await pool.query(`SELECT id, gateway, label, masked_identifier, is_default, status, created_at, updated_at FROM saved_payment_methods WHERE subscriber_id=$1 ORDER BY is_default DESC, created_at DESC`, [id]);
  res.json({ ok: true, data: r.rows });
}));

router.post('/payment-methods', portalAuth, asyncHandler(async (req, res) => {
  const id = (req as any).portal.sub;
  if (!(await writeAllowed(req, res, id))) return;
  const b = req.body || {};
  const gateway = String(b.gateway || '').toLowerCase().trim();
  if (!gateway) return res.status(400).json({ message: 'gateway is required' });
  const enabled = await listEnabledGateways();
  if (!enabled.some((g: any) => String(g.gateway).toLowerCase() === gateway)) {
    return res.status(400).json({ message: `Gateway '${gateway}' is not available` });
  }
  // Scaffolding: stores a method reference/label. Real tokenization/mandates must be established via gateway-specific flows/callbacks.
  const label = b.label ? String(b.label).trim().slice(0, 120) : null;
  const masked = b.masked_identifier ? String(b.masked_identifier).trim().slice(0, 120) : null;
  if (!label && !masked) {
    return res.status(400).json({ message: 'Provide a label or masked reference for the payment method' });
  }
  const tokenRef = b.token_ref ? String(b.token_ref).slice(0, 255) : null;
  const isDefault = !!b.is_default;
  if (isDefault) await pool.query('UPDATE saved_payment_methods SET is_default=false WHERE subscriber_id=$1', [id]);
  const r = await pool.query(`INSERT INTO saved_payment_methods(subscriber_id,gateway,label,token_ref,masked_identifier,is_default,status,metadata)
    VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',$7::jsonb) RETURNING id,gateway,label,masked_identifier,is_default,status,created_at,updated_at`,
    [id, gateway, label, tokenRef, masked, isDefault, JSON.stringify({ source: 'portal_scaffold', note: 'Requires gateway tokenization/mandate flow for real auto-pay' })]);
  res.status(201).json({ ok: true, data: r.rows[0], note: 'Saved as a payment method reference. Automatic charging requires gateway tokenization/mandate integration.' });
}));

router.patch('/payment-methods/:id/default', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  try {
    const found = (await pool.query('SELECT id FROM saved_payment_methods WHERE id=$1 AND subscriber_id=$2', [req.params.id, subId])).rows[0];
    if (!found) return res.status(404).json({ message: 'Payment method not found' });
    await pool.query('UPDATE saved_payment_methods SET is_default=false WHERE subscriber_id=$1', [subId]);
    const r = await pool.query('UPDATE saved_payment_methods SET is_default=true, updated_at=now() WHERE id=$1 AND subscriber_id=$2 RETURNING id,gateway,label,masked_identifier,is_default,status,created_at,updated_at', [req.params.id, subId]);
    res.json({ ok: true, data: r.rows[0] });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Payment method not found' });
    throw e;
  }
}));

router.delete('/payment-methods/:id', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  try {
    await pool.query('DELETE FROM saved_payment_methods WHERE id=$1 AND subscriber_id=$2', [req.params.id, subId]);
    res.json({ ok: true });
  } catch (e: any) {
    if (isInvalidUuidErr(e)) return res.status(404).json({ message: 'Payment method not found' });
    throw e;
  }
}));

// Customer-scoped TR-069 status and Wi-Fi update. The staff /api/acs routes
// remain admin-only; these endpoints never accept a staff token.
router.get('/acs/status', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  res.json(await getPortalAcsStatus(subId));
}));

router.post('/acs/wifi', portalAuth, asyncHandler(async (req, res) => {
  const subId = (req as any).portal.sub;
  const result = await updatePortalSubscriberWifi(subId, req.body || {});
  res.json(result);
}));


async function speedtestAllowed(req: any, res: any, subId: string) {
  const limit = await portalSpeedtestLimiter.checkDistributed(identifierKey(subId, String(req.ip || 'unknown')));
  if (limit.allowed) return true;
  res.setHeader('Retry-After', String(Math.max(1, limit.retryAfterSec)));
  res.status(429).json({ message: 'Speed test rate limit reached. Please wait a minute.' });
  return false;
}

router.get('/speedtest/download', portalAuth, asyncHandler(async (req, res) => {
  if (!(await speedtestAllowed(req, res, (req as any).portal.sub))) return;
  const size = 2 * 1024 * 1024;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(size));
  res.end(Buffer.alloc(size, 'a'));
}));
router.post('/speedtest/upload', portalAuth, express.raw({ type: '*/*', limit: '10mb' }), asyncHandler(async (req: any, res) => {
  if (!(await speedtestAllowed(req, res, req.portal.sub))) return;
  const bytes = req.body ? (Buffer.isBuffer(req.body) ? req.body.length : Buffer.byteLength(String(req.body))) : 0;
  res.json({ ok: true, received: bytes });
}));

export default router;
