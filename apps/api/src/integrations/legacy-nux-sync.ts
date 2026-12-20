/**
 * Legacy phpNuxBill sync — "IDC Network" admin panel (http://103.112.150.52:9992).
 *
 * The ISP's existing Wi-Fi customers live in the legacy panel: hotspot users
 * (username = phone number) with their subscription expiry dates. This module
 * logs into the panel, scrapes the Hotspot-service customers and their latest
 * invoice expiry, and upserts them into `hotspot_subscriptions` so IzanDesk can
 * display/track expiry and later take over enforcement when the legacy system
 * is retired.
 *
 * Read-only against the legacy panel (list + view pages only; never posts
 * changes). Idempotent; safe to run on a schedule (every 6h) or from the admin
 * UI (Hotspot > Subscriptions > Sync).
 *
 * Credentials come from env: NUX_SYNC_URL / NUX_SYNC_USER / NUX_SYNC_PASS.
 * Panel times are Asia/Dhaka (UTC+6, no DST) and are stored as UTC.
 */
import { pool } from '../db';
import { logger } from '../infra/logger';

const NUX_URL = (process.env.NUX_SYNC_URL || 'http://103.112.150.52:9992').replace(/\/$/, '');
const NUX_USER = process.env.NUX_SYNC_USER || '';
const NUX_PASS = process.env.NUX_SYNC_PASS || '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface NuxSyncResult {
  ok: boolean;
  url?: string;
  total_customers?: number;
  hotspot_customers?: number;
  imported?: number;
  updated?: number;
  future_expiry?: number;
  expired?: number;
  errors?: string[];
  message?: string;
  duration_ms?: number;
}

interface NuxCustomer {
  nux_id: string;
  username: string;
  full_name: string;
  service: string;
  status: string;
  expires_on?: string | null;
  plan_row?: string[];
}

const STATUS_WORDS = new Set(['Active', 'Banned', 'Disabled', 'Inactive', 'Limited', 'Suspended']);
const SVC_WORDS = new Set(['Hotspot', 'PPPoE', 'PPPoe', 'VPN']);
const MONTHS: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

function stripTags(c: string): string {
  return c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
}

/** "20 May 2026 07:48" (Asia/Dhaka) -> UTC ISO string, or null. */
function parseNuxDate(s: string): string | null {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s || '');
  if (!m) return null;
  const mo = MONTHS[m[2]];
  if (!mo) return null;
  const dt = Date.UTC(+m[3], mo - 1, +m[1], +((m[4] as any) || 0) - 6, +((m[5] as any) || 0)); // Dhaka = UTC+6
  if (!Number.isFinite(dt)) return null;
  return new Date(dt).toISOString();
}

class NuxClient {
  private cookie = '';

  private async req(url: string, init: RequestInit = {}, tries = 3): Promise<string> {
    let lastErr: any = null;
    for (let i = 0; i < tries; i++) {
      try {
        const headers: Record<string, string> = { 'User-Agent': 'IzanDesk-LegacySync/1.0', ...(init.headers as any) };
        if (this.cookie) headers.Cookie = this.cookie;
        const res = await fetch(url, { ...init, headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
        const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        for (const c of sc) { const kv = c.split(';')[0]; if (kv) this.cookie = this.cookie ? this.cookie + '; ' + kv : kv; }
        const text = await res.text();
        if (!res.ok && res.status >= 500) throw new Error(`HTTP ${res.status}`);
        return text;
      } catch (e: any) {
        lastErr = e;
        await sleep(1500 * (i + 1));
      }
    }
    throw lastErr || new Error('request failed');
  }

  async login(): Promise<void> {
    if (!NUX_USER || !NUX_PASS) throw new Error('NUX_SYNC_USER / NUX_SYNC_PASS are not configured');
    const html = await this.req(`${NUX_URL}/admin/`);
    const csrf = /name="csrf_token" value="([a-f0-9]+)"/.exec(html)?.[1];
    if (!csrf) throw new Error('Legacy panel login page did not expose a csrf token (is NUX_SYNC_URL correct?)');
    const body = new URLSearchParams({ csrf_token: csrf, username: NUX_USER, password: NUX_PASS }).toString();
    const out = await this.req(`${NUX_URL}/?_route=admin/post`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!/Success|dashboard/i.test(out)) throw new Error('Legacy panel login failed (check NUX_SYNC_USER / NUX_SYNC_PASS)');
  }

  async listAllCustomers(): Promise<NuxCustomer[]> {
    const byId = new Map<string, NuxCustomer>();
    for (const filt of ['Active', 'Banned', 'Disabled', 'Inactive', 'Limited', 'Suspended']) {
      for (let p = 0; p < 40; p++) {
        const url = `${NUX_URL}/?_route=customers/list&search=&order=username&filter=${encodeURIComponent(filt)}&orderby=asc&p=${p}`;
        const html = await this.req(url);
        const rows = this.parseList(html);
        if (!rows.length) break;
        for (const r of rows) if (!byId.has(r.nux_id)) byId.set(r.nux_id, r);
        await sleep(300);
      }
    }
    return [...byId.values()];
  }

  private parseList(html: string): NuxCustomer[] {
    const out: NuxCustomer[] = [];
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
    let tr: RegExpExecArray | null;
    while ((tr = trRe.exec(html)) !== null) {
      const row = tr[1];
      const vid = /customers\/view\/(\d+)/.exec(row)?.[1];
      if (!vid) continue;
      const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => stripTags(m[1]));
      if (cells.length < 6) continue;
      const svc = cells.find((c) => SVC_WORDS.has(c)) || '';
      const st = cells.find((c) => STATUS_WORDS.has(c)) || '';
      out.push({ nux_id: vid, username: cells[1] || '', full_name: cells[4] || '', service: svc, status: st });
    }
    return out;
  }

  async viewCustomer(c: NuxCustomer): Promise<NuxCustomer> {
    const html = await this.req(`${NUX_URL}/?_route=customers/view/${c.nux_id}`);
    // Invoice/subscription rows: find the row whose cells include a date and a
    // non-date label; the LAST date cell is "Expires On". Multiple renewals may
    // exist — the max expiry wins.
    let best: { expires: string; row: string[] } | null = null;
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
    let tr: RegExpExecArray | null;
    while ((tr = trRe.exec(html)) !== null) {
      const cells = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => stripTags(m[1]));
      const dateCells = cells.filter((x) => /\d{1,2}\s+[A-Za-z]{3}/.test(x));
      if (!dateCells.length) continue;
      const labels = cells.filter((x) => x && !/\d{1,2}\s+[A-Za-z]{3}/.test(x));
      if (!labels.length) continue;
      const exp = parseNuxDate(dateCells[dateCells.length - 1]);
      if (exp && (!best || exp > best.expires)) best = { expires: exp, row: cells.filter(Boolean).slice(0, 8) };
    }
    if (!best) {
      const all = [...html.matchAll(/\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}(?:\s+\d{1,2}:\d{2})?/g)]
        .map((m) => parseNuxDate(m[0])).filter(Boolean) as string[];
      if (all.length) best = { expires: all.sort()[all.length - 1], row: [] };
    }
    return { ...c, expires_on: best?.expires || null, plan_row: best?.row || [] };
  }
}

/** Scrape the legacy panel and upsert hotspot subscriptions. */
export async function runLegacyNuxSync(): Promise<NuxSyncResult> {
  const t0 = Date.now();
  const errors: string[] = [];
  try {
    const client = new NuxClient();
    await client.login();
    const all = await client.listAllCustomers();
    const hot = all.filter((c) => c.service === 'Hotspot');
    let imported = 0, updated = 0;
    const detailed: NuxCustomer[] = [];
    for (let i = 0; i < hot.length; i++) {
      try {
        detailed.push(await client.viewCustomer(hot[i]));
      } catch (e: any) {
        errors.push(`${hot[i].username}: ${e?.message || e}`);
        detailed.push(hot[i]);
      }
      if (i % 10 === 0) await sleep(350);
    }
    for (const r of detailed) {
      if (!r.username) continue;
      const pr = r.plan_row || [];
      const priceCell = pr.find((c) => /^Tk/i.test(String(c))) || '';
      const priceRaw = String(priceCell).replace(/[^0-9.]/g, '').replace(/^[.]+/, '');
      const price = priceRaw && !isNaN(Number(priceRaw)) ? Number(priceRaw) : null;
      const res = await pool.query(
        `INSERT INTO hotspot_subscriptions(username, full_name, phone, plan_name, invoice_no, price, account_status, expires_at, source, source_id, synced_at, updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,'phpnuxbill',$9,now(),now())
         ON CONFLICT (username) DO UPDATE SET
           full_name=EXCLUDED.full_name, phone=EXCLUDED.phone, plan_name=EXCLUDED.plan_name,
           invoice_no=EXCLUDED.invoice_no, price=EXCLUDED.price, account_status=EXCLUDED.account_status,
           expires_at=EXCLUDED.expires_at, source_id=EXCLUDED.source_id, synced_at=now(), updated_at=now()
         RETURNING (xmax=0) AS inserted`,
        [r.username, r.full_name || null, r.username, pr[2] || pr[4] || null, pr[0] || null, price, r.status || null, r.expires_on || null, String(r.nux_id || '') || null],
      );
      if (res.rows[0]?.inserted) imported++; else updated++;
    }
    const stat = await pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE expires_at > now())::int AS future,
              count(*) FILTER (WHERE expires_at <= now())::int AS past
         FROM hotspot_subscriptions`,
    );
    logger.info({ total: all.length, hotspot: hot.length, imported, updated }, '[LegacyNuxSync] hotspot subscriptions synced');
    return {
      ok: true, url: NUX_URL, total_customers: all.length, hotspot_customers: hot.length,
      imported, updated, future_expiry: stat.rows[0]?.future || 0, expired: stat.rows[0]?.past || 0,
      errors: errors.slice(0, 10), duration_ms: Date.now() - t0,
    };
  } catch (e: any) {
    logger.error({ err: e?.message }, '[LegacyNuxSync] sync failed');
    return { ok: false, message: e?.message || String(e), errors, duration_ms: Date.now() - t0 };
  }
}
