'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { MetricsGrid } from '@/components/dashboard/metrics-grid';
import { NetworkHealthCard } from '@/components/dashboard/network-health-card';
import { SystemStatusCard } from '@/components/dashboard/system-status-card';
import { AttentionBar } from '@/components/dashboard/attention-bar';
import { AreaHealthCard } from '@/components/dashboard/area-health-card';
import { ZoneHealthCard } from '@/components/dashboard/zone-health-card';
import { RenewalQueueCard } from '@/components/dashboard/renewal-queue-card';
import { RecentCollectionsCard } from '@/components/dashboard/recent-collections-card';
import { CommercialPulseCard } from '@/components/dashboard/commercial-pulse-card';
import { SupportPipelineCard } from '@/components/dashboard/support-pipeline-card';
import { ErrorState } from '@/components/ui/state-panels';
import {
  UserPlus, Activity, CreditCard, AlertTriangle, BellRing, Radio,
  Network as NetworkIcon, ArrowUpRight, Receipt, HardDrive, RefreshCw,
} from 'lucide-react';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export default function DashboardPage() {
  const { user, activeRole, token } = useAuth();
  const tr = useT();
  const [d, setD] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const hasDataRef = useRef(false);
  const loadingRef = useRef(false);
  const canBilling = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(activeRole || user?.role));
  const canDiagnostics = canBilling;
  const canNetwork = canBilling;

  const load = useCallback(async () => {
    if (!token || loadingRef.current) return;
    loadingRef.current = true;
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      const [sum, sessions, billing, billingTrend, areaHealth, zoneHealth, renewals, collections, routers, olts, onus, health, apiHealth, diag, general, kpis] = await Promise.all([
        apiFetch<any>('/api/subscribers/summary', {}, token).catch(() => null),
        canNetwork ? apiFetch<any>('/api/network/sessions?nopoll=1', {}, token).catch(() => null) : Promise.resolve(null),
        canBilling ? apiFetch<any>('/api/billing/metrics', {}, token).catch(() => null) : Promise.resolve(null),
        canBilling ? apiFetch<any>('/api/billing/trend', {}, token).catch(() => null) : Promise.resolve(null),
        apiFetch<any>('/api/subscribers/area-health', {}, token).catch(() => null),
        apiFetch<any>('/api/subscribers/zone-health', {}, token).catch(() => null),
        apiFetch<any>('/api/subscribers/renewals?days=7&limit=6', {}, token).catch(() => null),
        canBilling ? apiFetch<any>('/api/billing/payments/recent?limit=6', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/network/routers?nopoll=1', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/olt/olts', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/olt/onus', {}, token).catch(() => null) : Promise.resolve(null),
        fetch(`${getApiBaseUrl()}/api/system/health`).then((r) => r.json()).catch(() => null),
        fetch(`${getApiBaseUrl()}/api/health`).then((r) => r.json()).catch(() => null),
        canDiagnostics ? apiFetch<any>('/api/system/diagnostics', {}, token).catch(() => null) : Promise.resolve(null),
        apiFetch<any>('/api/settings/general', {}, token).catch(() => null),
        canBilling ? apiFetch<any>('/api/reports/dashboard-kpis', {}, token).catch(() => null) : Promise.resolve(null),
      ]);
      setD({
        summary: sum?.summary || {},
        sessions: sessions?.summary || { online: 0, aggRxBps: 0, aggTxBps: 0 },
        billing: billing?.metrics || {},
        billingTrend: billingTrend?.trend || [],
        areaHealth: areaHealth?.data || [],
        areaTotal: Number(areaHealth?.total || 0),
        zoneHealth: zoneHealth?.data || [],
        zoneTotal: Number(zoneHealth?.total || 0),
        renewals: renewals?.data || [],
        renewalTotal: Number(renewals?.total || 0),
        renewalDays: Number(renewals?.days || 7),
        collections: collections?.data || [],
        routers: routers?.data || [],
        olts: olts?.data || [],
        onus: onus?.data || [],
        health, apiHealth, diag,
        kpis: kpis?.data || null,
        company: general?.data?.company_name || 'IzanDesk',
        timezone: general?.data?.timezone || 'Asia/Dhaka',
      });
      hasDataRef.current = true;
      setLastUpdatedAt(new Date());
      setLoadError(null);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Failed to load dashboard data.';
      if (!hasDataRef.current) setLoadError(message);
      else setRefreshError(message);
    } finally {
      loadingRef.current = false;
      setIsRefreshing(false);
    }
  }, [token, canBilling, canDiagnostics, canNetwork]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const alerts = useMemo(() => {
    if (!d) return [];
    const a: any[] = [];
    const sum = d.summary || {};
    if (Number(sum.suspended || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Suspended subscribers'), count: sum.suspended, href: '/subscribers?status=SUSPENDED' });
    if (Number(sum.expired_validity || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Expired Validity'), count: sum.expired_validity, href: '/subscribers?validity_expired=1' });
    if (Number(d.billing?.overdueInvoices || 0) > 0) a.push({ icon: Receipt, label: tr('Overdue invoices'), count: d.billing.overdueInvoices, href: '/billing' });
    if (Number(sum.overdue || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Subscribers with due'), count: sum.overdue, href: '/subscribers?due=1' });
    const onuCritical = (d.onus || []).filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS');
    if (onuCritical.length > 0) a.push({ icon: Radio, label: tr('Critical / LOS ONUs'), count: onuCritical.length, href: '/olts?onu_status=CRITICAL_LOS' });
    const rOff = (d.routers || []).filter((r: any) => String(r.status).toUpperCase() !== 'ONLINE');
    if (rOff.length > 0) a.push({ icon: NetworkIcon, label: tr('Routers offline'), count: rOff.length, href: '/routers' });
    const oOff = (d.olts || []).filter((o: any) => String(o.status).toUpperCase() !== 'ONLINE');
    if (oOff.length > 0) a.push({ icon: Radio, label: tr('OLTs offline'), count: oOff.length, href: '/olts?olt_status=OFFLINE' });
    if (Number(sum.expiring_tomorrow || 0) > 0) a.push({ icon: BellRing, label: tr('Expiring tomorrow'), count: sum.expiring_tomorrow, href: '/subscribers?expiring=tomorrow' });
    if (Number(sum.expiring_soon || 0) > 0) a.push({ icon: BellRing, label: tr('Expiring in 7 days'), count: sum.expiring_soon, href: '/subscribers?expiring=7' });
    const disk = d.health?.checks?.disk;
    if (disk && Number(disk.usedPercent || 0) > 90) a.push({ icon: HardDrive, label: tr('Disk {pct}% full', { pct: disk.usedPercent }), href: '/system/health' });
    return a;
  }, [d, tr]);

  if (!user || !activeRole) return null;
  const b = d?.billing || {};
  const s = d?.sessions || { online: 0, aggRxBps: 0, aggTxBps: 0 };
  const sum = d?.summary || {};
  const bill = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const pct = bill > 0 ? Math.min(100, Math.round((collected / bill) * 100)) : (collected > 0 ? 100 : 0);
  const routers = d?.routers || [];
  const olts = d?.olts || [];
  const firstName = String(user.name || '').split(' ')[0] || 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? tr('Good morning') : hour < 18 ? tr('Good afternoon') : tr('Good evening');
  const dateLabel = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const apiStatus = d?.apiHealth?.ok;
  const apiStatusLabel = apiStatus === true
    ? tr('System operational')
    : apiStatus === false
      ? tr('Service degraded')
      : tr('System status unavailable');
  const billingTrend = Array.isArray(d?.billingTrend) ? d.billingTrend : [];
  const trendMax = Math.max(1, ...billingTrend.map((t: any) => Math.max(Number(t.generated || 0), Number(t.collected || 0))));

  const attentionCount = alerts.length;
  const dueAmount = Number(sum.current_due_total || sum.total_due || b.totalDueOutstanding || 0);
  const heroLoaded = !!d;

  return (
    <div className="space-y-5">
      {/* ── Command center header ─────────────────────────────────────── */}
      <section className="command-hero overflow-hidden">
        <div className="px-5 py-5 sm:px-6 sm:py-6">
          <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <span className="hero-eyebrow">
                  {dateLabel}
                  <span className="text-[var(--hero-faint)]">/</span>
                  <span className="text-[var(--hero-muted)]">{d?.company || 'IzanDesk'}</span>
                </span>
                <span className="hero-eyebrow !py-1" role="status">
                  <span className={`status-dot ${apiStatus === true ? 'online' : apiStatus === false ? 'danger' : 'warning'}`} />
                  {apiStatusLabel}
                </span>
              </div>

              <h1 className="hero-title !text-[1.8rem] sm:!text-[2.2rem] !mb-1">{greeting}, <em>{firstName}</em>.</h1>
              <p className="hero-copy !max-w-2xl">
                {tr('Your ISP command center — monitor subscribers, revenue, network health, and today’s actions from one place.')}
              </p>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-5 max-w-4xl">
                <div className="rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm px-4 py-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--hero-subtle)]">{tr('Online now')}</div>
                  <div className="mt-1 text-2xl font-bold text-[var(--hero-strong)]">{heroLoaded ? Number(s.online || 0).toLocaleString() : '—'}</div>
                  <div className="text-[11px] text-[var(--hero-muted)] mt-1">{tr('active sessions')}</div>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm px-4 py-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--hero-subtle)]">{tr('Collected this month')}</div>
                  <div className="mt-1 text-2xl font-bold text-[var(--hero-strong)]">{heroLoaded ? money(collected) : '—'}</div>
                  <div className="text-[11px] text-[var(--hero-muted)] mt-1">{heroLoaded ? `${pct}% ${tr('of billed')}` : tr('Loading…')}</div>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm px-4 py-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--hero-subtle)]">{tr('Outstanding')}</div>
                  <div className="mt-1 text-2xl font-bold text-[var(--hero-strong)]">{heroLoaded ? money(dueAmount) : '—'}</div>
                  <div className="text-[11px] text-[var(--hero-muted)] mt-1">{heroLoaded ? `${Number(sum.overdue || 0)} ${tr('subscribers with due')}` : tr('Loading…')}</div>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm px-4 py-3">
                  <div className="text-[11px] uppercase tracking-wide text-[var(--hero-subtle)]">{tr('Needs attention')}</div>
                  <div className="mt-1 text-2xl font-bold text-[var(--hero-strong)]">{heroLoaded ? attentionCount : '—'}</div>
                  <div className="text-[11px] text-[var(--hero-muted)] mt-1">{heroLoaded ? tr('alerts to review') : tr('Loading…')}</div>
                </div>
              </div>
            </div>

            <aside className="flex shrink-0 flex-col gap-3 xl:items-end xl:min-w-[260px]">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void load()}
                  disabled={isRefreshing}
                  aria-busy={isRefreshing}
                  className="btn btn-outline btn-sm"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  {isRefreshing ? tr('Refreshing…') : tr('Refresh')}
                </button>
              </div>
              <p className="text-[10px] text-[var(--hero-subtle)]" aria-live="polite">
                {lastUpdatedAt
                  ? `${tr('Last synced')} ${lastUpdatedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
                  : tr('Waiting for first sync')}
                {' · '}{tr('Auto-refresh every minute')}
              </p>

              <div className="grid grid-cols-2 gap-2 w-full mt-1">
                <Link href="/subscribers?new=1" className="quick-action-tile"><span className="quick-action-icon"><UserPlus className="w-4 h-4" /></span><span><span className="quick-action-label">{tr('Add Client')}</span><span className="quick-action-desc">{tr('New subscriber')}</span></span></Link>
                <Link href="/subscribers/live" className="quick-action-tile"><span className="quick-action-icon"><Activity className="w-4 h-4" /></span><span><span className="quick-action-label">{tr('Live Sessions')}</span><span className="quick-action-desc">{tr('Who is online')}</span></span></Link>
                <Link href="/billing" className="quick-action-tile"><span className="quick-action-icon"><CreditCard className="w-4 h-4" /></span><span><span className="quick-action-label">{tr('Billing')}</span><span className="quick-action-desc">{tr('Collect & invoice')}</span></span></Link>
                <Link href="/olts" className="quick-action-tile"><span className="quick-action-icon"><Radio className="w-4 h-4" /></span><span><span className="quick-action-label">{tr('OLT / ONU')}</span><span className="quick-action-desc">{tr('Fiber health')}</span></span></Link>
              </div>
            </aside>
          </div>
        </div>
      </section>

      {!d && loadError && (
        <ErrorState title={tr('Could not load dashboard')} message={loadError} onRetry={() => void load()} retryLabel={tr('Retry')} />
      )}

      {!d && !loadError && (
        <div aria-hidden="true" className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (<div key={i} className="skeleton h-24" />))}
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="skeleton h-64 xl:col-span-2" />
            <div className="skeleton h-64" />
          </div>
        </div>
      )}

      {d && refreshError && (
        <div className="alert alert-warning" role="status">
          {tr('Could not refresh dashboard. Showing the last successful snapshot.')} {refreshError}
        </div>
      )}

      {d && attentionCount > 0 && <div className="section-label">{tr('Needs attention now')}</div>}
      {d && <AttentionBar alerts={alerts} />}

      {/* ── KPI board ─────────────────────────────────────────────────── */}
      {d && (<>
        <div className="section-label">{tr('Network & subscriber overview')}</div>
        <MetricsGrid summary={sum} billing={b} sessions={s} routers={routers} olts={olts} onus={d.onus} />
      </>)}

      {/* ── Commercial & support pulse ────────────────────────────────── */}
      {d && canBilling && (<>
        <div className="section-label">{tr('Revenue & support pulse')}</div>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <CommercialPulseCard kpis={d.kpis} />
          <SupportPipelineCard kpis={d.kpis} />
        </div>
      </>)}

      {/* ── Operations grid ───────────────────────────────────────────── */}
      {d && (<>
        <div className="section-label">{tr('Operations at a glance')}</div>
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="card xl:col-span-1">
            <div className="card-header">
              <div>
                <span className="card-title">{tr('Revenue Snapshot')}</span>
                <div className="card-subtitle">{tr('Billing, collection, and receivables')}</div>
              </div>
              <Link href="/billing" className="text-[10.5px] text-primary font-semibold inline-flex items-center gap-1 hover:underline underline-offset-2">{tr('Open')} <ArrowUpRight className="w-3 h-3" /></Link>
            </div>
            <div className="card-body space-y-4">
              <div className="flex items-center gap-4">
                <div className="ring-stat" style={{ ['--pct' as any]: Math.max(pct, 1) }}>
                  <div className="ring-stat-center">
                    <div className="ring-stat-value">{pct}%</div>
                    <div className="ring-stat-label">{tr('Collected')}</div>
                  </div>
                </div>
                <div className="min-w-0 flex-1 kpi-list">
                  <div className="kpi-row">
                    <span className="kpi-row-label"><span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" /> {tr('Billed')}</span>
                    <span className="kpi-row-value">{money(bill)}</span>
                  </div>
                  <div className="kpi-row">
                    <span className="kpi-row-label"><span className="w-1.5 h-1.5 rounded-full bg-[var(--success)]" /> {tr('Collected')}</span>
                    <span className="kpi-row-value text-success">{money(collected)}</span>
                  </div>
                  <div className="kpi-row">
                    <span className="kpi-row-label"><span className="w-1.5 h-1.5 rounded-full bg-[var(--warning)]" /> {tr('Outstanding')}</span>
                    <span className="kpi-row-value text-warning">{money(b.totalDueOutstanding)}</span>
                  </div>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1.5">
                  <span>{tr('Settlement rate')}</span><span className="font-mono">{pct}%</span>
                </div>
                <div className="progress"><div className="progress-bar" style={{ width: `${Math.max(pct, 1)}%` }} /></div>
              </div>

              {billingTrend.length > 0 && (
                <div>
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1.5">
                    <span>{tr('Revenue trend · 6 months')}</span>
                    <span className="inline-flex items-center gap-2">
                      <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" /> {tr('Billed')}</span>
                      <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[var(--success)]" /> {tr('Collected')}</span>
                    </span>
                  </div>
                  <div className="flex items-end gap-1.5 h-[64px] border-b border-border/70" role="img" aria-label={tr('Six-month billed and collected revenue chart')}>
                    {billingTrend.map((t: any) => {
                      const generated = Number(t.generated || 0);
                      const collected = Number(t.collected || 0);
                      const gh = generated > 0 ? Math.max(2, Math.round((generated / trendMax) * 100)) : 0;
                      const ch = collected > 0 ? Math.max(2, Math.round((collected / trendMax) * 100)) : 0;
                      return (
                        <div key={t.month} className="flex-1 flex flex-col items-center gap-1 min-w-0" title={`${t.label}: billed ${money(generated)} · collected ${money(collected)}`}>
                          <div className="w-full flex items-end justify-center gap-[3px] h-[52px]">
                            <div className="w-[45%] rounded-t-[3px] bg-[var(--primary)]/70" style={{ height: `${gh}%` }} />
                            <div className="w-[45%] rounded-t-[3px] bg-[var(--success)]/80" style={{ height: `${ch}%` }} />
                          </div>
                          <span className="text-[8.5px] text-muted-foreground font-medium">{t.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                  <div className="text-muted-foreground">{tr('Unpaid invoices')}</div>
                  <div className="font-semibold text-foreground mt-0.5">{Number(b.unpaidInvoices || 0)}</div>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                  <div className="text-muted-foreground">{tr('Overdue invoices')}</div>
                  <div className="font-semibold text-danger mt-0.5">{Number(b.overdueInvoices || 0)}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Link href="/collections" className="btn btn-outline btn-sm justify-center">{tr('Collections')}</Link>
                <Link href="/billing/invoices" className="btn btn-outline btn-sm justify-center">{tr('Invoices')}</Link>
              </div>
            </div>
          </div>

          <NetworkHealthCard routers={routers} olts={olts} onus={d.onus} />
          <SystemStatusCard health={d.health} apiHealth={d.apiHealth} diag={d.diag} />
        </div>
      </>)}

      {/* ── Actionable workload ────────────────────────────────────────── */}
      {d && <div className="section-label">{tr('Action queues')}</div>}
      {d && (
        <div className={`grid grid-cols-1 ${canBilling ? 'xl:grid-cols-4' : 'xl:grid-cols-3'} gap-4`}>
          <AreaHealthCard areas={d.areaHealth || []} total={d.areaTotal} />
          <ZoneHealthCard zones={d.zoneHealth || []} total={d.zoneTotal} />
          <RenewalQueueCard renewals={d.renewals || []} total={d.renewalTotal} days={d.renewalDays} timezone={d.timezone} />
          {canBilling && <RecentCollectionsCard payments={d.collections || []} timezone={d.timezone} />}
        </div>
      )}

    </div>
  );
}
