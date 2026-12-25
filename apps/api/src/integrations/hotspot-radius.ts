/**
 * Shared hotspot-voucher -> RADIUS synchronisation.
 *
 * Vouchers can be redeemed through the captive portal (router-side hotspot
 * user provisioning) and also referenced by FreeRADIUS (radcheck/radreply/
 * radusergroup). Keeping this in one module lets the portal login/expiry
 * lifecycle and the admin voucher endpoints update the same RADIUS state.
 */
import { pool } from '../db';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** FreeRADIUS `Expiration` attribute wants "DD Mon YYYY HH:MM:SS" (UTC). */
export function radiusExpiration(value: any): string | null {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** RADIUS group is a hotspot user-profile name; reject unsafe/empty values. */
export function radiusProfileName(v: any): string {
  const fallback = (process.env.HOTSPOT_PACKAGE_PROFILE || 'hs888').trim() || 'hs888';
  const candidate = String(v?.package_name || v?.plan_name || '').trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(candidate) ? candidate : fallback;
}

export async function syncVoucherToRadius(v: any, active: boolean): Promise<{ ok: boolean; active?: boolean; username?: string; profile?: string; reason?: string; error?: string }> {
  try {
    const username = String(v?.code || '').trim();
    if (!username) return { ok: false, reason: 'no code' };
    await pool.query('DELETE FROM radcheck WHERE username=$1', [username]);
    await pool.query('DELETE FROM radreply WHERE username=$1', [username]);
    await pool.query('DELETE FROM radusergroup WHERE username=$1', [username]);
    if (!active) {
      await pool.query("INSERT INTO radcheck(username,attribute,op,value) VALUES($1,'Auth-Type',':=','Reject')", [username]);
      await pool.query(`UPDATE hotspot_vouchers SET radius_synced=true WHERE id=$1`, [v.id]).catch(() => {});
      return { ok: true, active: false, username };
    }
    const pass = String(v.code);
    await pool.query("INSERT INTO radcheck(username,attribute,op,value) VALUES($1,'Cleartext-Password',':=',$2)", [username, pass]);
    const profile = radiusProfileName(v);
    await pool.query('INSERT INTO radusergroup(username,groupname,priority) VALUES($1,$2,1)', [username, profile]);
    if (v.expires_at) {
      const expiration = radiusExpiration(v.expires_at);
      if (expiration) {
        await pool.query("INSERT INTO radcheck(username,attribute,op,value) VALUES($1,'Expiration',':=',$2)", [username, expiration]);
      }
    }
    if (v.data_limit_mb) {
      await pool.query("INSERT INTO radreply(username,attribute,op,value) VALUES($1,'Mikrotik-Total-Limit',':=',$2)", [username, String(Math.max(0, Number(v.data_limit_mb)) * 1024 * 1024)]);
    }
    await pool.query(`UPDATE hotspot_vouchers SET radius_synced=true WHERE id=$1`, [v.id]).catch(() => {});
    return { ok: true, active: true, username, profile };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}
