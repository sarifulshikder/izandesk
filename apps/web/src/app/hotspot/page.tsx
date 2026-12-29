'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { Wifi, Activity, Users, Ticket, CreditCard, Smartphone, Package, Server, Settings, Database, RefreshCw, AlertTriangle, CircleDollarSign, Radio, Clock3, ArrowRight } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

type StatTone = 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'teal' | 'purple';

/** Hotspot module overview — operational landing page. */
export default function HotspotOverview() {
  const { token } = useAuth();
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const currency = useCurrencySymbol();

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setErr(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/stats', {}, token);
      setS(r);
      setUpdatedAt(new Date());
    } catch (e: any) { setErr(e?.message || 'Could not load hotspot stats'); }
    finally { if (silent) setRefreshing(false); else setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 30000, enabled: !!token && !livePaused });

  const money = (v: any) => formatMoney(v, currency);
  const statsErrors: string[] = Array.isArray(s?.stats_errors) ? s.stats_errors : [];
  const netOk = !!s?.network?.ok;
  const onlineNow = netOk ? Number(s.network.online || 0) : null;
  const routerUsers = netOk ? Number(s.network.users_total || 0) : null;
  const purchasesPaid = Number(s?.purchases?.purchases_paid || 0);
  const purchasesTotal = Number(s?.purchases?.purchases_total || 0);
  const purchaseRevenue = Number(s?.purchases?.purchases_revenue || 0);
  const purchaseRevenueToday = Number(s?.purchases?.purchases_revenue_today || 0);
  const voucherRevenue = Number(s?.vouchers?.voucher_revenue || 0);
  const vouchersAvailable = Number(s?.vouchers?.vouchers_available || 0);
  const vouchersSold = Number(s?.vouchers?.vouchers_sold || 0);
  const subsActive = Number(s?.subscriptions?.subs_active || 0);
  const subsExpired = Number(s?.subscriptions?.subs_expired || 0);
  const subsTotal = Number(s?.subscriptions?.subs_total || 0);
  const portalUsers = Number(s?.portal_users?.portal_users || 0);
  const liveTracked = Number(s?.izandesk_sessions?.live_sessions || 0);
  const pendingOrFailedPurchases = Math.max(0, purchasesTotal - purchasesPaid);

  const alerts: { tone: 'danger' | 'warning' | 'info'; text: string; href?: string }[] = [];
  if (!loading && s && !netOk) alerts.push({ tone: 'danger', text: `Router/network stats unavailable${s?.network?.error ? `: ${s.network.error}` : ''}.`, href: '/hotspot/servers' });
  if (subsExpired > 0) alerts.push({ tone: 'warning', text: `${subsExpired} legacy hotspot subscription(s) expired (of ${subsTotal}).`, href: '/hotspot/subscriptions' });
  if (pendingOrFailedPurchases > 0) alerts.push({ tone: 'warning', text: `${pendingOrFailedPurchases} online purchase attempt(s) not paid/confirmed.`, href: '/hotspot/purchases' });
  if (vouchersAvailable === 0 && (Number(s?.vouchers?.vouchers_sold || 0) > 0 || Number(s?.vouchers?.vouchers_active || 0) > 0)) alerts.push({ tone: 'info', text: 'No vouchers available to sell — generate a new batch if needed.', href: '/hotspot/vouchers' });

  const tiles = [
    { href: '/hotspot/live', icon: Activity, title: 'Live Sessions', desc: 'Who is online now, traffic, disconnect', meta: onlineNow == null ? 'Router offline' : `${onlineNow} online` },
    { href: '/hotspot/users', icon: Users, title: 'Router Users', desc: 'MikroTik hotspot users, expiry overlay, bulk actions', meta: routerUsers == null ? '—' : `${routerUsers} users` },
    { href: '/hotspot/subscriptions', icon: Database, title: 'Legacy Subscriptions', desc: 'phpNuxBill expiry import/sync (legacy source)', meta: `${subsActive} active / ${subsExpired} expired` },
    { href: '/hotspot/vouchers', icon: Ticket, title: 'Vouchers', desc: 'Generate, sell, activate, expire, reconcile', meta: `${vouchersAvailable} available` },
    { href: '/hotspot/purchases', icon: CreditCard, title: 'Online Purchases', desc: 'bKash checkout sales and provisioning status', meta: `${purchasesPaid} paid` },
    { href: '/hotspot/portal-users', icon: Smartphone, title: 'Portal Accounts', desc: 'Mobile number + PIN self-service accounts', meta: `${portalUsers} accounts` },
    { href: '/hotspot/packages', icon: Package, title: 'Packages', desc: 'Sellable Wi-Fi passes shown on portal Buy tab', meta: 'Manage offers' },
    { href: '/hotspot/servers', icon: Server, title: 'Servers & Profiles', desc: 'Hotspot servers, rate-limit profiles, walled garden', meta: netOk ? 'Router connected' : 'Check router' },
    { href: '/hotspot/portal', icon: Settings, title: 'Portal & Template', desc: 'Captive portal setup and MikroTik template sync', meta: 'Setup/sync' },
  ];

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Network · Hotspot"
        icon={<Wifi />}
        title="Wi-Fi Hotspot"
        subtitle="Operational view for captive portal, hotspot users, vouchers, online sales, and router-side hotspot setup. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator
              updatedAt={updatedAt}
              polling={!livePaused}
              onToggle={() => setLivePaused((v) => !v)}
              onRefresh={() => void load(true)}
              refreshing={refreshing}
              staleAfterMs={90000}
            />
            <AutomationShortcut compact label="Automation" category="network" />
            <button type="button" onClick={() => void load(true)} disabled={refreshing} className="btn btn-outline">
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </>
        )}
      />

      {err && !s && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {err && s && <div className="alert alert-warning" role="status">Latest refresh failed ({err}). Showing the most recent data from {updatedAt ? updatedAt.toLocaleTimeString() : 'earlier'}.</div>}
      {statsErrors.length > 0 && (
        <div className="alert alert-warning text-xs" role="status">
          Some statistics could not be loaded: {statsErrors.join(', ')}. Showing available data.
        </div>
      )}

      {(alerts.length > 0 || (!loading && s)) && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {alerts.length > 0 ? alerts.map((a, i) => (
            <Link key={i} href={a.href || '/hotspot'} className={`card p-3 border ${a.tone === 'danger' ? 'border-danger/30 bg-danger/5' : a.tone === 'warning' ? 'border-warning/30 bg-warning/5' : 'border-info/30 bg-info/5'} hover:shadow-sm transition-shadow`}>
              <div className="flex items-start gap-2">
                <AlertTriangle className={`w-4 h-4 mt-0.5 ${a.tone === 'danger' ? 'text-danger' : a.tone === 'warning' ? 'text-warning' : 'text-info'}`} />
                <div className="min-w-0"><div className="text-xs font-semibold">{a.tone === 'danger' ? 'Action needed' : a.tone === 'warning' ? 'Attention' : 'Info'}</div><div className="text-[11px] text-muted-foreground mt-0.5">{a.text}</div></div>
              </div>
            </Link>
          )) : (
            <div className="card p-3 border border-success/30 bg-success/5 md:col-span-2 xl:col-span-1">
              <div className="flex items-start gap-2"><Radio className="w-4 h-4 mt-0.5 text-success" /><div><div className="text-xs font-semibold">Hotspot looks healthy</div><div className="text-[11px] text-muted-foreground mt-0.5">No router/stat alerts detected.</div></div></div>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-8 gap-3">
        <Stat label="Online now" loading={loading && !s} value={onlineNow == null ? '—' : onlineNow} tone="info" sub={netOk ? `${routerUsers} router users` : (s?.network?.error || 'router offline')} href="/hotspot/live" />
        <Stat label="Revenue today" loading={loading && !s} value={money(purchaseRevenueToday)} tone="success" sub="Paid online purchases" href="/hotspot/purchases" />
        <Stat label="Online sales" loading={loading && !s} value={money(purchaseRevenue)} tone="purple" sub={`${purchasesPaid} paid / ${purchasesTotal} attempts`} href="/hotspot/purchases" />
        <Stat label="Voucher revenue" loading={loading && !s} value={money(voucherRevenue)} tone="teal" sub={`${vouchersSold} sold`} href="/hotspot/vouchers" />
        <Stat label="Vouchers available" loading={loading && !s} value={vouchersAvailable} tone={vouchersAvailable > 0 ? 'warning' : 'danger'} sub={`${Number(s?.vouchers?.vouchers_active || 0)} active`} href="/hotspot/vouchers" />
        <Stat label="Legacy active" loading={loading && !s} value={subsActive} tone="primary" sub={`${subsExpired} expired / ${subsTotal} total`} href="/hotspot/subscriptions" />
        <Stat label="Portal accounts" loading={loading && !s} value={portalUsers} tone="info" sub="Mobile + PIN" href="/hotspot/portal-users" />
        <Stat label="Tracked sessions" loading={loading && !s} value={liveTracked} tone="success" sub="IzanDesk active sessions" href="/hotspot/live" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="card p-4 xl:col-span-2">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="font-bold flex items-center gap-2"><CircleDollarSign className="w-4 h-4 text-primary" />Revenue snapshot</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">Split by source so voucher sales and online bKash purchases are not mixed up.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <MiniMetric label="Online purchases (all time)" value={money(purchaseRevenue)} hint={`${purchasesPaid} paid · ${pendingOrFailedPurchases} not paid`} tone="purple" />
            <MiniMetric label="Online purchases (today)" value={money(purchaseRevenueToday)} hint="Paid today" tone="success" />
            <MiniMetric label="Voucher sold value" value={money(voucherRevenue)} hint={`${vouchersSold} vouchers sold/used`} tone="teal" />
          </div>
          <div className="mt-3 text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
            <span>Package profile: <span className="font-medium text-foreground">{s?.package_profile || '—'}</span></span>
            <span>Router: <span className="font-medium text-foreground">{netOk ? 'Connected' : 'Offline/unknown'}</span></span>
            <span>Last updated: <span className="font-medium text-foreground">{loading ? 'loading…' : 'just now'}</span></span>
          </div>
        </div>

        <div className="card p-4">
          <h2 className="font-bold flex items-center gap-2"><Clock3 className="w-4 h-4 text-primary" />Needs attention</h2>
          <div className="mt-3 space-y-2 text-xs">
            <AttentionRow label="Expired legacy subs" value={subsExpired} href="/hotspot/subscriptions" tone={subsExpired > 0 ? 'warning' : 'muted'} />
            <AttentionRow label="Unpaid purchase attempts" value={pendingOrFailedPurchases} href="/hotspot/purchases" tone={pendingOrFailedPurchases > 0 ? 'warning' : 'muted'} />
            <AttentionRow label="Vouchers available" value={vouchersAvailable} href="/hotspot/vouchers" tone={vouchersAvailable === 0 ? 'danger' : 'muted'} />
            <AttentionRow label="Router status" value={netOk ? 'Connected' : 'Offline'} href="/hotspot/servers" tone={netOk ? 'muted' : 'danger'} />
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="font-bold">Hotspot areas</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">Clear separation: router users vs legacy imports vs portal accounts vs vouchers/sales.</p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {tiles.map((t) => (
            <Link key={t.href} href={t.href} className="quick-action-tile group !items-start">
              <div className="quick-action-icon group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                <t.icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="quick-action-label">{t.title}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary shrink-0 transition-colors" />
                </div>
                <span className="quick-action-desc">{t.desc}</span>
                <div className="text-[10.5px] font-mono font-semibold text-foreground/80 mt-1.5">{t.meta}</div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, tone = 'primary', sub, loading, href }: { label: string; value: React.ReactNode; tone?: StatTone; sub?: string; loading?: boolean; href?: string }) {
  const inner = (
    <div className={`dash-stat compact dash-stat-${tone} ${href ? 'hover:shadow-sm transition-shadow cursor-pointer' : ''}`}>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value">{loading ? '…' : value}</span>
        {sub ? <span className="text-[10px] text-muted-foreground">{sub}</span> : null}
      </span>
    </div>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}

function MiniMetric({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint: string; tone: StatTone }) {
  const toneClass = tone === 'success' ? 'text-success' : tone === 'purple' ? 'text-purple' : tone === 'teal' ? 'text-teal' : 'text-primary';
  return (
    <div className="rounded-lg border border-border bg-card-cap/60 p-3">
      <div className="text-[11px] text-muted-foreground font-medium">{label}</div>
      <div className={`text-lg font-extrabold font-mono tabular-nums mt-0.5 ${toneClass}`}>{value}</div>
      <div className="text-[10.5px] text-muted-foreground mt-0.5">{hint}</div>
    </div>
  );
}

function AttentionRow({ label, value, href, tone }: { label: string; value: React.ReactNode; href: string; tone: 'warning' | 'danger' | 'muted' }) {
  return (
    <Link href={href} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 hover:bg-muted/20 transition-colors">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-semibold ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-foreground'}`}>{value}</span>
    </Link>
  );
}
