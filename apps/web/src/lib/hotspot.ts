'use client';

import { useEffect, useState } from 'react';
import { APP_TIMEZONE } from './timezone';
import { getApiBaseUrl } from './api';

/**
 * Only allow navigation / form-post targets that make sense for the captive
 * portal: plain http(s) URLs on the private router networks or our own
 * hotspot domains. Mirrors `safeLoginTarget` on the API so a crafted
 * `?login_url=` / `?dst=` query string can never exfiltrate credentials or
 * produce a `javascript:` link.
 */
export function safeLoginTarget(value: unknown): string {
  const raw = String(value ?? '').trim();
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

function tzParts(date: Date): Record<string, string> {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const out: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) if (part.type !== 'literal') out[part.type] = part.value;
  return out;
}

/** ISO timestamp -> `datetime-local` value in the business timezone. */
export function toLocalDateTimeInput(iso: unknown): string {
  if (!iso) return '';
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return '';
  const p = tzParts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** `datetime-local` value (interpreted in the business timezone) -> ISO UTC. */
export function fromLocalDateTimeInput(value: unknown): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!m) return null;
  const target = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(new Date(guess));
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    const diff = asUtc - target;
    if (diff === 0) break;
    guess -= diff;
  }
  const out = new Date(guess);
  return Number.isNaN(out.getTime()) ? null : out.toISOString();
}

export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/** Store the short-lived portal token issued at login (scoped per device MAC). */
export function savePortalToken(mac: string, token: unknown): void {
  if (typeof window === 'undefined' || !mac || !token) return;
  try { sessionStorage.setItem(`izandesk_portal_token:${mac.toUpperCase()}`, String(token)); } catch { /* private mode */ }
}
export function loadPortalToken(mac: string): string {
  if (typeof window === 'undefined' || !mac) return '';
  try { return sessionStorage.getItem(`izandesk_portal_token:${mac.toUpperCase()}`) || ''; } catch { return ''; }
}
export function clearPortalToken(mac: string): void {
  if (typeof window === 'undefined' || !mac) return;
  try { sessionStorage.removeItem(`izandesk_portal_token:${mac.toUpperCase()}`); } catch { /* ignore */ }
}

/** Brand currency symbol from the public portal brand endpoint (cached). */
let brandCurrencyPromise: Promise<string> | null = null;
export function useCurrencySymbol(): string {
  const [symbol, setSymbol] = useState('৳');
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let alive = true;
    if (!brandCurrencyPromise) {
      brandCurrencyPromise = fetch(`${getApiBaseUrl()}/api/hotspot/portal/brand`, { cache: 'force-cache' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => String(d?.brand?.currency_symbol || '৳'))
        .catch(() => '৳');
    }
    brandCurrencyPromise.then((s) => { if (alive) setSymbol(s); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return symbol;
}

export function formatMoney(value: unknown, symbol = '৳'): string {
  const n = Number(value || 0);
  return `${symbol}${(Number.isFinite(n) ? n : 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
