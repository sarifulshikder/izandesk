'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { Wifi, Activity, Users, Ticket, CreditCard, Smartphone, Package, Server, Settings, Database, RefreshCw } from 'lucide-react';

/** Hotspot module overview — the landing page of the Hotspot navbar group. */
export default function HotspotOverview() {
  const { token } = useAuth();
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const currency = useCurrencySymbol();

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/stats', {}, token);
      setS(r);
    } catch (e: any) { setErr(e?.message || 'Could not load hotspot stats'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const money = (v: any) => formatMoney(v, currency);
  const statsErrors: string[] = Array.isArray(s?.stats_errors) ? s.stats_errors : [];

  const tiles = [
    { href: '/hotspot/live', icon: Activity, title: 'Live Sessions', desc: 'Who is online right now, traffic, disconnect' },
    { href: '/hotspot/users', icon: Users, title: 'Hotspot Users', desc: 'Router users, expiry overlay, bulk actions' },
    { href: '/hotspot/subscriptions', icon: Database, title: 'Subscriptions (Legacy)', desc: 'phpNuxBill expiries, sync & track takeover' },
    { href: '/hotspot/vouchers', icon: Ticket, title: 'Vouchers', desc: 'Generate batches, sell, activate, expire' },
    { href: '/hotspot/purchases', icon: CreditCard, title: 'Online Purchases', desc: 'bKash checkout sales & auto-provisioned passes' },
    { href: '/hotspot/portal-users', icon: Smartphone, title: 'Portal Users', desc: 'Mobile number + PIN sign-in registry' },
    { href: '/hotspot/packages', icon: Package, title: 'Packages', desc: 'Sellable Wi-Fi passes shown on the Buy tab' },
    { href: '/hotspot/servers', icon: Server, title: 'Servers & Profiles', desc: 'Hotspot servers, rate-limit profiles, walled garden' },
    { href: '/hotspot/portal', icon: Settings, title: 'Portal & Template', desc: 'Captive portal info + template provisioning' },
  ];

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Network · Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Wifi /></span>Wi-Fi Hotspot</h1>
          <p className="page-subtitle">Full captive-portal management: live sessions, users with expiry tracking, vouchers, online bKash sales, packages and the sign-in portal itself.</p>
        </div>
        <div className="page-actions">
          <button type="button" onClick={load} disabled={loading} className="btn btn-outline">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {err && <div className="alert alert-danger" role="alert">{err}</div>}
      {statsErrors.length > 0 && (
        <div className="alert alert-warning text-xs" role="status">
          Some statistics could not be loaded: {statsErrors.join(', ')}. Other figures are still current.
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7 gap-3">
        <Stat label="Online now" loading={loading && !s} value={s?.network?.ok ? s.network.online : '—'} tone="info" sub={s?.network?.ok ? `${s.network.users_total} router users` : (s?.network?.error || 'router offline')} />
        <Stat label="Today (revenue)" loading={loading && !s} value={money(s?.revenue_today?.revenue_today)} tone="success" sub={`${s?.purchases?.purchases_today || 0} online purchases today`} />
        <Stat label="Online sales total" loading={loading && !s} value={money(s?.purchases?.purchases_revenue)} tone="purple" sub={`${s?.purchases?.purchases_paid || 0} paid / ${s?.purchases?.purchases_total || 0} attempts`} />
        <Stat label="Vouchers available" loading={loading && !s} value={s?.vouchers?.vouchers_available ?? '—'} tone="warning" sub={`${s?.vouchers?.vouchers_sold ?? 0} sold · ${money(s?.vouchers?.voucher_revenue)} revenue`} />
        <Stat label="Active subs (legacy)" loading={loading && !s} value={s?.subscriptions?.subs_active ?? '—'} tone="teal" sub={`${s?.subscriptions?.subs_expired ?? 0} expired of ${s?.subscriptions?.subs_total ?? 0}`} />
        <Stat label="Portal accounts" loading={loading && !s} value={s?.portal_users?.portal_users ?? '—'} tone="primary" sub="mobile + PIN sign-in users" />
        <Stat label="Live tracked sessions" loading={loading && !s} value={s?.izandesk_sessions?.live_sessions ?? '—'} tone="success" sub="tracked ACTIVE sessions" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {tiles.map((t) => (
          <Link key={t.href} href={t.href} className="card p-4 hover:border-primary/50 transition-colors group">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 group-hover:bg-primary group-hover:text-white transition-colors">
                <t.icon className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <div className="font-bold text-sm">{t.title}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{t.desc}</div>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value, tone = 'primary', sub, loading }: any) {
  return (
    <div className={`dash-stat compact dash-stat-${tone}`}>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value">{loading ? '…' : value}</span>
        {sub ? <span className="text-[10px] text-muted-foreground">{sub}</span> : null}
      </span>
    </div>
  );
}
