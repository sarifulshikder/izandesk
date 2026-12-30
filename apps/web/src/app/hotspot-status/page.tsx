'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getApiBaseUrl } from '@/lib/api';
import { safeLoginTarget, loadPortalToken, clearPortalToken } from '@/lib/hotspot';
import { Wifi, Loader2, CheckCircle2, AlertCircle, CreditCard, LogOut, ArrowRight, Clock3, ArrowDownToLine, ArrowUpFromLine, CalendarClock, ShieldCheck, PhoneCall } from 'lucide-react';

/**
 * Premium post-login status page for the hs888 captive portal.
 *
 * Reached automatically right after a successful sign-in/install (server-side
 * /ip/hotspot/active/login, /connect, or the router form-login fallback via
 * alogin/status templates). Shows the live session: plan, connection uptime,
 * data used this session (live RouterOS counters via /session enrichment),
 * time remaining until expiry, plus Renew and Log out actions.
 *
 * Query params: ?mac=AA:BB:... (device MAC from the captive redirect) and
 * optional &dst=<original destination> for a "Continue" shortcut.
 */

type SessionData = {
  authenticated: boolean;
  session?: any;
  plan_name?: string | null;
  live?: {
    uptime?: string;
    session_time_left?: string;
    bytes_up?: number;
    bytes_down?: number;
    login_by?: string;
  } | null;
};

function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function elapsedLabel(startedAt: string | undefined, nowMs: number): string {
  if (!startedAt) return '—';
  const s = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function remainingLabel(expiresAt: string | undefined, nowMs: number): string | null {
  if (!expiresAt) return null;
  const s = Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000);
  if (s <= 0) return 'Expired';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${m}m left`;
  return `${m}m left`;
}

export default function HotspotStatusPage() {
  const router = useRouter();
  const [brand, setBrand] = useState<any>(null);
  const [mac, setMac] = useState('');
  const [dst, setDst] = useState('');
  const [data, setData] = useState<SessionData | null>(null);
  const [loading, setLoading] = useState(true);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async (m: string) => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/session?mac=${encodeURIComponent(m)}`, { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setData(d); setError(null); }
      else setError(d?.message || 'Could not load your session.');
    } catch {
      setError('Network hiccup — retrying automatically.')
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const m = String(q.get('mac') || '').trim();
    const rawDst = String(q.get('dst') || '').trim();
    setMac(m);
    // The query string is attacker-controlled: allow only the same safe
    // private/izan.zone http(s) targets the API accepts.
    let decodedDst = rawDst;
    try { decodedDst = decodeURIComponent(rawDst); } catch { /* keep raw */ }
    setDst(safeLoginTarget(decodedDst));
    fetch(`${getApiBaseUrl()}/api/hotspot/portal/brand`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.brand) setBrand(d.brand); })
      .catch(() => {});
    if (!m) { setLoading(false); return; }
    void load(m);
    pollRef.current = window.setInterval(() => { void load(m); }, 15_000);
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, [load]);

  // 1s display tick for smooth uptime / countdown rendering.
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const logout = async () => {
    if (!mac || logoutBusy) return;
    setLogoutBusy(true);
    setError(null);
    try {
      const token = loadPortalToken(mac);
      const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { 'x-portal-token': token } : {}) },
        cache: 'no-store',
        body: JSON.stringify({ mac, token: token || undefined }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        // If the token is missing we can still redirect back to sign-in; clear a stale token.
        clearPortalToken(mac);
        if (res.status !== 403 || token) {
          setError(d?.message || 'Could not log this device out. Please try again.');
          setLogoutBusy(false);
          return;
        }
      }
      clearPortalToken(mac);
    } catch {
      setError('Network error — could not log out. Please try again.');
      setLogoutBusy(false);
      return;
    }
    router.push(`/hotspot-login?mac=${encodeURIComponent(mac)}`);
  };

  const brandName = brand?.company_name || 'IzanDesk';
  const primary = brand?.primary_color || '#6366f1';
  const supportPhone = String(brand?.company_phone || '');
  const s = data?.session;
  const live = data?.live || null;
  const authed = !!data?.authenticated;
  const planLabel = s?.plan_name || data?.plan_name || 'Wi-Fi pass';
  const down = live?.bytes_down ?? Number(s?.bytes_out || 0);
  const up = live?.bytes_up ?? Number(s?.bytes_in || 0);
  const remain = remainingLabel(s?.expires_at, nowMs);
  const elapsed = live?.uptime ? live.uptime : elapsedLabel(s?.started_at, nowMs);
  // Time progress (started → expires) for the premium bar.
  const timePct = (() => {
    if (!s?.started_at || !s?.expires_at) return null;
    const t0 = new Date(s.started_at).getTime();
    const t1 = new Date(s.expires_at).getTime();
    if (!(t1 > t0)) return null;
    return Math.min(100, Math.max(0, ((nowMs - t0) / (t1 - t0)) * 100));
  })();
  const loginHref = `/hotspot-login?mac=${encodeURIComponent(mac)}`;
  const buyHref = `/hotspot-login?mac=${encodeURIComponent(mac)}&tab=buy`;

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4">
      <div className="card w-full max-w-md overflow-hidden shadow-lg">
        <div className="px-6 pt-6 pb-5 sm:px-7 text-center relative overflow-hidden" style={{ background: `linear-gradient(135deg, ${primary}, color-mix(in srgb, ${primary} 72%, #041d19))` }}>
          <div className="mx-auto mb-2.5 w-12 h-12 rounded-xl flex items-center justify-center bg-white/18 border border-white/20 backdrop-blur">
            {brand?.logo_url
              ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={brand.logo_url} alt={brandName} className="h-8 object-contain" />
              )
              : <Wifi className="w-6 h-6 text-white" />}
          </div>
          <div className="font-mono text-[10px] font-bold tracking-[0.14em] text-white/80 uppercase">{brandName} · Wi-Fi</div>
          {loading ? (
            <div className="mt-2 flex items-center justify-center gap-2 text-white"><Loader2 className="w-4 h-4 animate-spin" /><span className="font-semibold text-sm">Checking your session…</span></div>
          ) : authed ? (
            <>
              <div className="mx-auto mt-2 mb-1 relative w-20 h-20">
                <svg viewBox="0 0 36 36" className="w-20 h-20 -rotate-90">
                  <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="3" />
                  <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#34d399" strokeWidth="3" strokeDasharray={`${Math.max(0, Math.min(100, 100 - (timePct ?? 0)))} , 100`} />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center text-white text-[10px] font-bold">{remain ? remain.replace(' left','') : 'Live'}</div>
              </div>
              <h1 className="text-xl font-extrabold text-white mt-1 flex items-center justify-center gap-2 tracking-tight">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success/60 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-success" />
                </span>
                You&rsquo;re online
              </h1>
              <p className="text-xs text-white/85 mt-1">{planLabel} · enjoy the internet</p>
            </>
          ) : (
            <h1 className="text-lg font-extrabold text-white mt-1 tracking-tight">Session status</h1>
          )}
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          {error && <div className="alert alert-danger flex items-start gap-2 text-xs"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /><span>{error}</span></div>}

          {!mac ? (
            <div className="text-center space-y-3 py-2">
              <p className="text-xs text-muted-foreground">Open this page from the Wi-Fi sign-in popup so we can show your live session.</p>
              <a href="/hotspot-login" className="btn btn-primary btn-sm inline-flex">Go to sign-in</a>
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
          ) : !authed ? (
            <div className="space-y-3 text-center py-2">
              <div className="alert alert-warning text-xs">You are not signed in on this device yet.</div>
              <a href={loginHref} className="btn btn-primary w-full inline-flex"><Wifi className="w-4 h-4" /> Sign in now</a>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-border bg-card-cap/60 p-3">
                  <div className="flex items-center gap-1.5 font-mono text-[9.5px] font-bold text-muted-foreground uppercase tracking-[0.07em]"><ArrowDownToLine className="w-3 h-3 text-primary" /> Downloaded</div>
                  <div className="text-base font-extrabold font-mono tabular-nums mt-1">{humanBytes(down)}</div>
                </div>
                <div className="rounded-xl border border-border bg-card-cap/60 p-3">
                  <div className="flex items-center gap-1.5 font-mono text-[9.5px] font-bold text-muted-foreground uppercase tracking-[0.07em]"><ArrowUpFromLine className="w-3 h-3 text-info" /> Uploaded</div>
                  <div className="text-base font-extrabold font-mono tabular-nums mt-1">{humanBytes(up)}</div>
                </div>
                <div className="rounded-xl border border-border bg-card-cap/60 p-3">
                  <div className="flex items-center gap-1.5 font-mono text-[9.5px] font-bold text-muted-foreground uppercase tracking-[0.07em]"><Clock3 className="w-3 h-3 text-warning" /> Connected</div>
                  <div className="text-base font-extrabold font-mono tabular-nums mt-1">{elapsed}</div>
                </div>
                <div className="rounded-xl border border-border bg-card-cap/60 p-3">
                  <div className="flex items-center gap-1.5 font-mono text-[9.5px] font-bold text-muted-foreground uppercase tracking-[0.07em]"><CalendarClock className="w-3 h-3 text-success" /> Expires</div>
                  <div className="text-xs font-bold mt-1 leading-snug">
                    {s?.expires_at ? new Date(s.expires_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'No expiry'}
                    {remain && <span className="block font-mono text-[10.5px] font-bold text-success mt-0.5">{remain}</span>}
                  </div>
                </div>
              </div>

              {timePct !== null && (
                <div>
                  <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                    <span>Pass time used</span><span>{Math.round(timePct)}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-muted/60 mt-1.5 overflow-hidden">
                    <div className="h-full rounded-full transition-all duration-700" style={{ width: `${timePct}%`, background: `linear-gradient(90deg, ${primary}, #10b981)` }} />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <ShieldCheck className="w-4 h-4 text-success shrink-0" />
                <span>Secure connection via {brandName} hotspot{live?.login_by ? ` · signed in by ${live.login_by}` : ''}.</span>
              </div>

              <div className="space-y-2 pt-1">
                {dst ? (
                  <a href={dst} className="btn btn-primary w-full inline-flex">Continue to Internet <ArrowRight className="w-4 h-4" /></a>
                ) : (
                  <a href="https://www.google.com" className="btn btn-primary w-full inline-flex">Continue to Internet <ArrowRight className="w-4 h-4" /></a>
                )}
                <a href={buyHref} className="btn btn-outline w-full inline-flex"><CreditCard className="w-4 h-4" /> Buy / renew a pass</a>
                <button type="button" onClick={() => void logout()} disabled={logoutBusy} className="btn btn-ghost w-full inline-flex text-muted-foreground">
                  {logoutBusy ? <><Loader2 className="w-4 h-4 animate-spin" /> Logging out…</> : <><LogOut className="w-4 h-4" /> Log out this device</>}
                </button>
              </div>
            </>
          )}

          <div className="text-[11px] text-muted-foreground space-y-1 pt-1 border-t">
            {mac && <div>Device: <span className="font-mono">{mac}</span></div>}
            {supportPhone && (
              <div className="flex items-center gap-1"><PhoneCall className="w-3.5 h-3.5" /> Need help? Call <a href={`tel:${supportPhone}`} className="text-primary hover:underline">{supportPhone}</a></div>
            )}
            <div className="flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Usage updates automatically on this page.</div>
          </div>
        </div>
      </div>
    </div>
  );
}
