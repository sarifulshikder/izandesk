import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { pool } from '../db';
import { getChannel, logMessage } from './messaging';

const OTP_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;

function normalizeIdentifier(v: string) {
  return String(v || '').trim().toLowerCase();
}

export function hashIdentifier(channel: 'portal' | 'staff', identifier: string) {
  return crypto.createHash('sha256').update(`${channel}:${normalizeIdentifier(identifier)}`).digest('hex');
}

export function generateOtp() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export async function createPasswordResetOtp(opts: { channel: 'portal' | 'staff'; targetId: string; identifier: string; requestedIp?: string; }) {
  const identifierHash = hashIdentifier(opts.channel, opts.identifier);
  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, 10);
  await pool.query(
    `INSERT INTO password_reset_otps(channel, target_id, identifier_hash, otp_hash, expires_at, requested_ip)
     VALUES($1,$2,$3,$4, now() + ($5 || ' minutes')::interval, $6)`,
    [opts.channel, opts.targetId, identifierHash, otpHash, String(OTP_TTL_MINUTES), opts.requestedIp || null]
  );
  // invalidate older unused OTPs for same target
  await pool.query(
    `UPDATE password_reset_otps SET used_at = now()
     WHERE channel=$1 AND identifier_hash=$2 AND used_at IS NULL AND expires_at > now() AND otp_hash <> $3`,
    [opts.channel, identifierHash, otpHash]
  ).catch(() => {});
  return { otp, expiresInMinutes: OTP_TTL_MINUTES };
}

export async function verifyPasswordResetOtp(opts: { channel: 'portal' | 'staff'; identifier: string; otp: string; }) {
  const identifierHash = hashIdentifier(opts.channel, opts.identifier);
  const r = await pool.query(
    `SELECT * FROM password_reset_otps
     WHERE channel=$1 AND identifier_hash=$2 AND used_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC LIMIT 1`,
    [opts.channel, identifierHash]
  );
  const row = r.rows[0];
  if (!row) return { ok: false as const, reason: 'invalid_or_expired' };
  if (Number(row.attempts || 0) >= MAX_ATTEMPTS) return { ok: false as const, reason: 'too_many_attempts' };
  const match = await bcrypt.compare(String(opts.otp || '').trim(), String(row.otp_hash || ''));
  if (!match) {
    await pool.query(`UPDATE password_reset_otps SET attempts = attempts + 1 WHERE id=$1`, [row.id]).catch(() => {});
    return { ok: false as const, reason: 'invalid_or_expired' };
  }
  await pool.query(`UPDATE password_reset_otps SET used_at = now() WHERE id=$1`, [row.id]).catch(() => {});
  return { ok: true as const, targetId: String(row.target_id || '') };
}

export async function dispatchPortalResetOtp(subscriber: any, otp: string) {
  const text = `Your IzanDesk password reset code is ${otp}. It expires in ${OTP_TTL_MINUTES} minutes. If you did not request this, ignore this message.`;
  let delivered = false;
  if (subscriber?.phone) {
    const sms = await getChannel({ channel_type: 'SMS' }).catch(() => null) as any;
    if (sms?.enabled) {
      try {
        const out = await sms.send(String(subscriber.phone), text, {});
        await logMessage({ subscriber_id: subscriber.id, phone: subscriber.phone, channel: 'SMS', purpose: 'PORTAL_PASSWORD_RESET_OTP', body: text, status: out?.ok ? 'SENT' : 'FAILED', response: out });
        delivered = !!out?.ok;
      } catch (e: any) {
        await logMessage({ subscriber_id: subscriber.id, phone: subscriber.phone, channel: 'SMS', purpose: 'PORTAL_PASSWORD_RESET_OTP', body: text, status: 'FAILED', response: { error: String(e?.message || e) } });
      }
    }
  }
  if (!delivered && subscriber?.email) {
    const email = await getChannel({ channel_type: 'EMAIL' }).catch(() => null) as any;
    if (email?.enabled) {
      try {
        const out = await email.send(String(subscriber.email), 'Password reset code', text, {});
        await logMessage({ subscriber_id: subscriber.id, email: subscriber.email, channel: 'EMAIL', purpose: 'PORTAL_PASSWORD_RESET_OTP', body: text, status: out?.ok ? 'SENT' : 'FAILED', response: out });
        delivered = delivered || !!out?.ok;
      } catch (e: any) {
        await logMessage({ subscriber_id: subscriber.id, email: subscriber.email, channel: 'EMAIL', purpose: 'PORTAL_PASSWORD_RESET_OTP', body: text, status: 'FAILED', response: { error: String(e?.message || e) } });
      }
    }
  }
  return delivered;
}

export async function dispatchStaffResetOtp(staff: any, otp: string) {
  const text = `Your IzanDesk staff password reset code is ${otp}. It expires in ${OTP_TTL_MINUTES} minutes. If you did not request this, ignore this message.`;
  const email = await getChannel({ channel_type: 'EMAIL' }).catch(() => null) as any;
  if (!email?.enabled || !staff?.email) return false;
  try {
    const out = await email.send(String(staff.email), 'Staff password reset code', text, {});
    await logMessage({ email: staff.email, channel: 'EMAIL', purpose: 'STAFF_PASSWORD_RESET_OTP', body: text, status: out?.ok ? 'SENT' : 'FAILED', response: out });
    return !!out?.ok;
  } catch (e: any) {
    await logMessage({ email: staff.email, channel: 'EMAIL', purpose: 'STAFF_PASSWORD_RESET_OTP', body: text, status: 'FAILED', response: { error: String(e?.message || e) } });
    return false;
  }
}
