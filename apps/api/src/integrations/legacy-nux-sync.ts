/**
 * Legacy phpNuxBill sync — "IDC Network" admin panel.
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
 * UI (Hotspot > Subscriptions > Sync). The sync runs as a single background
 * job with an in-process mutex and progress state (GET /subscriptions/sync/status).
 *
 * Credentials come from env: NUX_SYNC_URL / NUX_SYNC_USER / NUX_SYNC_PASS.
 * NUX_SYNC_URL must be HTTPS unless NUX_SYNC_ALLOW_HTTP=true is set explicitly.
 * Panel times are Asia/Dhaka (UTC+6, no DST) and are stored as UTC.
 */
import { pool } from '../db';
import { logger } from '../infra/logger';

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

export interface NuxSyncState {
  running: boolean;
  started_at?: string | null;
  finished_at?: string | null;
  phase?: string | null;
  processed?: number;
  total?: number;
  last_result?: NuxSyncResult | null;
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
export function parseNuxDate(s: string): string | null {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s || '');
  if (!m) return null;
  const mo = MONTHS[m[2]];
  if (!mo) return null;
  const dt = Date.UTC(+m[3], mo - 1, +m[1], +((m[4] as any) || 0) - 6, +((m[5] as any) || 0)); // Dhaka = UTC+6
  if (!Number.isFinite(dt)) return null;
  return new Date(dt).toISOString();
}

/** Parse a phpNuxBill customer list page into rows (pure; unit-testable). */
export function parseNuxListHtml(html: string): NuxCustomer[] {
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

/** Extract the latest expiry + plan row from a customer view page (pure). */
export function parseNuxCustomerHtml(html: string): { expires_on: string | null; row: string[] } {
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
  return { expires_on: best?.expires || null, row: best?.row || [] };
}

function nuxConfig() {
  return {
    url: String(process.env.NUX_SYNC_URL || '').trim().replace(/\/$/, ''),
    user: String(process.env.NUX_SYNC_USER || ''),
    pass: String(process.env.NUX_SYNC_PASS || ''),
    allowHttp: /^(1|true|yes)$/i.test(String(process.env.NUX_SYNC_ALLOW_HTTP || '')),
  };
}

class NuxClient {
  private cookie = '';
  constructor(private baseUrl: string, private user: string, private pass: string) {}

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
    if (!this.user || !this.pass) throw new Error('NUX_SYNC_USER / NUX_SYNC_PASS are not configured');
    const html = await this.req(`${this.baseUrl}/admin/`);
    const csrf = /name="csrf_token" value="([a-f0-9]+)"/.exec(html)?.[1];
    if (!csrf) throw new Error('Legacy panel login page did not expose a csrf token (is NUX_SYNC_URL correct?)');
    const body = new URLSearchParams({ csrf_token: csrf, username: this.user, password: this.pass }).toString();
    const out = await this.req(`${this.baseUrl}/?_route=admin/post`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!/Success|dashboard/i.test(out)) throw new Error('Legacy panel login failed (check NUX_SYNC_USER / NUX_SYNC_PASS)');
  }

  async listAllCustomers(onProgress?: (n: number) => void): Promise<NuxCustomer[]> {
    const byId = new Map<string, NuxCustomer>();
    for (const filt of ['Active', 'Banned', 'Disabled', 'Inactive', 'Limited', 'Suspended']) {
      for (let p = 0; p < 40; p++) {
        const url = `${this.baseUrl}/?_route=customers/list&search=&order=username&filter=${encodeURIComponent(filt)}&orderby=asc&p=${p}`;
        const html = await this.req(url);
        const rows = parseNuxListHtml(html);
        if (!rows.length) break;
        for (const r of rows) if (!byId.has(r.nux_id)) byId.set(r.nux_id, r);
        onProgress?.(byId.size);
        await sleep(300);
      }
    }
    return [...byId.values()];
  }

  async viewCustomer(c: NuxCustomer): Promise<NuxCustomer> {
    const html = await this.req(`${this.baseUrl}/?_route=customers/view/${c.nux_id}`);
    const parsed = parseNuxCustomerHtml(html);
    return { ...c, expires_on: parsed.expires_on, plan_row: parsed.row };
  }
}

let inFlight: Promise<NuxSyncResult> | null = null;
let state: NuxSyncState = { running: false, started_at: null, finished_at: null, phase: null, processed: 0, total: 0, last_result: null };

export function getLegacyNuxSyncState(): NuxSyncState {
  return { ...state, last_result: state.last_result ? { ...state.last_result } : null };
}

function setState(patch: Partial<NuxSyncState>) { state = { ...state, ...patch }; }

async function performLegacyNuxSync(): Promise<NuxSyncResult> {
  const t0 = Date.now();
  const errors: string[] = [];
  const cfg = nuxConfig();
  try {
    if (!cfg.url) throw new Error('NUX_SYNC_URL is not configured');
    if (!/^https:\/\//i.test(cfg.url) && !cfg.allowHttp) {
      throw new Error('NUX_SYNC_URL must use https:// (set NUX_SYNC_ALLOW_HTTP=true only for a trusted private tunnel)');
    }
    setState({ phase: 'logging-in', processed: 0, total: 0 });
    const client = new NuxClient(cfg.url, cfg.user, cfg.pass);
    await client.login();
    setState({ phase: 'listing-customers' });
    const all = await client.listAllCustomers((n) => setState({ processed: n }));
    const hot = all.filter((c) => c.service === 'Hotspot');
    setState({ phase: 'reading-customers', processed: 0, total: hot.length });
    let imported = 0, updated = 0;
    const detailed: NuxCustomer[] = [];
    for (let i = 0; i < hot.length; i++) {
      try {
        detailed.push(await client.viewCustomer(hot[i]));
      } catch (e: any) {
        errors.push(`${hot[i].username}: ${e?.message || e}`);
        detailed.push(hot[i]);
      }
      setState({ processed: i + 1 });
      if (i % 10 === 0) await sleep(350);
    }
    setState({ phase: 'importing' });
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
    const result: NuxSyncResult = {
      ok: true, url: cfg.url, total_customers: all.length, hotspot_customers: hot.length,
      imported, updated, future_expiry: stat.rows[0]?.future || 0, expired: stat.rows[0]?.past || 0,
      errors: errors.slice(0, 10), duration_ms: Date.now() - t0,
    };
    setState({ phase: 'done', finished_at: new Date().toISOString(), last_result: result });
    return result;
  } catch (e: any) {
    logger.error({ err: e?.message }, '[LegacyNuxSync] sync failed');
    const result: NuxSyncResult = { ok: false, message: e?.message || String(e), errors, duration_ms: Date.now() - t0 };
    setState({ phase: 'failed', finished_at: new Date().toISOString(), last_result: result });
    return result;
  }
}

function launch(): Promise<NuxSyncResult> {
  setState({ running: true, started_at: new Date().toISOString(), finished_at: null, phase: 'starting', processed: 0, total: 0 });
  const p = performLegacyNuxSync().finally(() => {
    inFlight = null;
    setState({ running: false, finished_at: new Date().toISOString() });
  });
  inFlight = p;
  return p;
}

/**
 * Start the legacy sync in the background (admin UI + scheduler). Returns the
 * current state immediately; poll getLegacyNuxSyncState() for completion.
 */
export function startLegacyNuxSync(): NuxSyncState & { started: boolean } {
  if (inFlight) return { ...getLegacyNuxSyncState(), started: false };
  void launch().catch(() => {});
  return { ...getLegacyNuxSyncState(), started: true };
}

/** Scrape the legacy panel and upsert hotspot subscriptions (awaits result). */
export async function runLegacyNuxSync(): Promise<NuxSyncResult & { running?: boolean }> {
  if (inFlight) return { ok: false, message: 'A legacy sync is already running', running: true };
  return launch();
}
