'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { WatchPanel } from '@/components/dashboard/watch-panel';
import { ActionQueue, buildActionItems } from '@/components/dashboard/action-queue';
import { OperationsBriefing } from '@/components/dashboard/operations-briefing';
import { SubscriberFlow } from '@/components/dashboard/subscriber-flow';
import { KpiStrip } from '@/components/dashboard/kpi-strip';
import { RevenueSnapshotCard } from '@/components/dashboard/revenue-snapshot-card';
import { NetworkHealthCard } from '@/components/dashboard/network-health-card';
import { SystemStatusCard } from '@/components/dashboard/system-status-card';
import { AreaHealthCard } from '@/components/dashboard/area-health-card';
import { ZoneHealthCard } from '@/components/dashboard/zone-health-card';
import { RenewalQueueCard } from '@/components/dashboard/renewal-queue-card';
import { RecentCollectionsCard } from '@/components/dashboard/recent-collections-card';
import { CommercialPulseCard } from '@/components/dashboard/commercial-pulse-card';
import { SupportPipelineCard } from '@/components/dashboard/support-pipeline-card';
import { ErrorState } from '@/components/ui/state-panels';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { useToast } from '@/components/ui/toast';

function DeckBand({ index, title, meta }: { index: string; title: string; meta?: string }) {
  return (
    <div className="deck-band">
      <span className="deck-band-index" aria-hidden="true">{index}</span>
      <h2 className="deck-band-title">{title}</h2>
      <span className="deck-band-rule" aria-hidden="true" />
      {meta && <span className="deck-band-meta">{meta}</span>}
    </div>
  );
}

export default function DashboardPage() {
  const { user, activeRole, token } = useAuth();
  const tr = useT();
  const toast = useToast();
  const [d, setD] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [view, setView] = useState<'overview' | 'network' | 'revenue'>('overview');
  const [range, setRange] = useState<'today' | '7d' | '30d'>(() => (typeof window !== 'undefined' && (localStorage.getItem('izandesk.dashboard.range') as any)) || '7d');
  const [compact, setCompact] = useState<boolean>(() => typeof window !== 'undefined' && localStorage.getItem('izandesk.dashboard.compact') === '1');
  const [polling, setPolling] = useState(true);
  const hasDataRef = useRef(false);
  const loadingRef = useRef(false);

  const role = String(activeRole || user?.role || '');
  const roleFocus = role === 'BILLING_OPERATOR' ? 'billing' : (role === 'NOC_ENGINEER' || role === 'TECHNICIAN') ? 'network' : 'all';
  const roleLabel = roleFocus === 'billing' ? tr('Billing desk')
    : roleFocus === 'network' ? tr('NOC desk')
    : role === 'RESELLER' ? tr('Partner view') : tr('Command view');
  const canBilling = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(role);
  const canDiagnostics = ['SUPER_ADMIN', 'NOC_ENGINEER', 'TECHNICIAN'].includes(role);
  const canNetwork = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER', 'TECHNICIAN'].includes(role);

  useEffect(() => {
    setView(roleFocus === 'billing' ? 'revenue' : roleFocus === 'network' ? 'network' : 'overview');
  }, [roleFocus]);

  useEffect(() => { localStorage.setItem('izandesk.dashboard.range', range); }, [range]);
  useEffect(() => { localStorage.setItem('izandesk.dashboard.compact', compact ? '1' : '0'); }, [compact]);

  const load = useCallback(async () => {
    if (!token || loadingRef.current) return;
    loadingRef.current = true;
    setIsRefreshing(true);
    setRefreshError(null);
    const renewalDays = range === 'today' ? 1 : range === '30d' ? 30 : 7;
    const trendRange = range === 'today' ? '7d' : range;
    try {
      const [sum, sessions, billing, billingTrend, areaHealth, zoneHealth, renewals, collections, routers, olts, onus, health, apiHealth, diag, general, kpis] = await Promise.all([
        apiFetch<any>('/api/subscribers/summary', {}, token).catch(() => null),
        canNetwork ? apiFetch<any>('/api/network/sessions?nopoll=1', {}, token).catch(() => null) : Promise.resolve(null),
        canBilling ? apiFetch<any>('/api/billing/metrics', {}, token).catch(() => null) : Promise.resolve(null),
        canBilling ? apiFetch<any>(`/api/billing/trend?range=${encodeURIComponent(trendRange)}`, {}, token).catch(() => apiFetch<any>('/api/billing/trend', {}, token).catch(() => null)) : Promise.resolve(null),
        apiFetch<any>('/api/subscribers/area-health', {}, token).catch(() => null),
        apiFetch<any>('/api/subscribers/zone-health', {}, token).catch(() => null),
        apiFetch<any>(`/api/subscribers/renewals?days=${renewalDays}&limit=6`, {}, token).catch(() => null),
        canBilling ? apiFetch<any>('/api/billing/payments/recent?limit=6', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/network/routers?nopoll=1', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/olt/olts', {}, token).catch(() => null) : Promise.resolve(null),
        canNetwork ? apiFetch<any>('/api/olt/onus', {}, token).catch(() => null) : Promise.resolve(null),
        canDiagnostics ? fetch(`${getApiBaseUrl()}/api/system/health`).then((r) => r.json()).catch(() => null) : Promise.resolve(null),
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
        renewalDays: Number(renewals?.days || renewalDays),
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
  }, [token, canBilling, canDiagnostics, canNetwork, range]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    const onVis = () => { if (!document.hidden && polling) void load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [load, polling]);

  const actionItems = useMemo(() => buildActionItems(d, canBilling, canNetwork), [d, canBilling, canNetwork]);

  const markNotificationsRead = async () => {
    if (!token) return;
    try {
      await apiFetch('/api/system/notifications/read-all', { method: 'POST' }, token);
      toast.success(tr('Notifications marked as read'));
    } catch (e: any) {
      toast.error(e?.message || tr('Failed to mark notifications read'));
    }
  };

  const runDuePolicy = async () => {
    if (!token) return;
    try {
      await apiFetch('/api/billing/due-policy/evaluate', { method: 'POST' }, token);
      toast.success(tr('Due policy evaluation started'));
      void load();
    } catch (e: any) {
      toast.error(e?.message || tr('Failed to run due policy'));
    }
  };

  if (!user || !activeRole) return null;

  const firstName = String(user.name || '').split(' ')[0] || 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? tr('Good morning') : hour < 18 ? tr('Good afternoon') : tr('Good evening');
  const dateLabel = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const apiStatus = d?.apiHealth?.ok;
  const apiStatusLabel = apiStatus === true ? tr('System operational') : apiStatus === false ? tr('Service degraded') : tr('System status unavailable');

  const activeView = (canBilling || canNetwork) ? view : 'overview';
  const showRevenue = !!d && canBilling && (activeView === 'overview' || activeView === 'revenue');
  const showNetwork = !!d && canNetwork && (activeView === 'overview' || activeView === 'network');
  const showCoverage = !!d && (activeView === 'overview' || activeView === 'network');
  const showPulse = showRevenue && canBilling;
  const queueIndex = showPulse ? '05' : '04';

  const opsSlots: { key: string; rank: number; node: React.ReactNode }[] = [];
  if (showRevenue) opsSlots.push({
    key: 'rev',
    rank: roleFocus === 'billing' ? 0 : 1,
    node: <RevenueSnapshotCard billing={d.billing} trend={d.billingTrend} activeSubscribers={Number(d.summary?.active || 0)} kpis={d.kpis} />,
  });
  if (showNetwork) opsSlots.push({
    key: 'net',
    rank: roleFocus === 'network' ? 0 : 2,
    node: <NetworkHealthCard routers={d.routers} olts={d.olts} onus={d.onus} />,
  });
  if (d) opsSlots.push({ key: 'sys', rank: 3, node: <SystemStatusCard health={d.health} apiHealth={d.apiHealth} diag={d.diag} /> });
  const opsCards = opsSlots.sort((a, b) => a.rank - b.rank).map((s) => <React.Fragment key={s.key}>{s.node}</React.Fragment>);

  return (
    <div className={`deck ${compact ? 'deck--compact' : ''}`} data-testid="signal-deck">
      <WatchPanel
        loaded={!!d}
        greeting={greeting}
        firstName={firstName}
        dateLabel={dateLabel}
        company={d?.company || 'IzanDesk'}
        apiStatus={apiStatus}
        apiStatusLabel={apiStatusLabel}
        isRefreshing={isRefreshing}
        lastUpdatedAt={lastUpdatedAt}
        onRefresh={() => void load()}
        canBilling={canBilling}
        canNetwork={canNetwork}
        roleLabel={roleLabel}
        priorityCount={actionItems.length}
      />

      {!d && loadError && (
        <ErrorState title={tr('Could not load dashboard')} message={loadError} onRetry={() => void load()} retryLabel={tr('Retry')} />
      )}

      {!d && !loadError && (
        <div aria-hidden="true" className="space-y-3">
          <div className="skeleton h-[138px] rounded-xl" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-32 rounded-xl" />)}</div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{[0, 1].map((i) => <div key={i} className="skeleton h-52 rounded-xl" />)}</div>
        </div>
      )}

      {d && refreshError && (
        <div className="alert alert-warning" role="status">
          {tr('Could not refresh dashboard. Showing the last successful snapshot.')} {refreshError}
        </div>
      )}

      {d && (
        <>
          <div className="deck-viewbar">
            <div className="flex flex-wrap items-center gap-3">
              <div className="deck-viewtabs" role="tablist" aria-label={tr('Dashboard view')}>
                {(['overview', 'network', 'revenue'] as const)
                  .filter((v) => v === 'overview' || (v === 'network' && canNetwork) || (v === 'revenue' && canBilling))
                  .map((v) => (
                    <button key={v} role="tab" aria-selected={activeView === v} className={`deck-viewtab ${activeView === v ? 'is-active' : ''}`} onClick={() => setView(v)}>
                      {tr(v === 'overview' ? 'Overview' : v === 'network' ? 'Network' : 'Revenue')}
                    </button>
                  ))}
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-border bg-card p-1">
                {(['today', '7d', '30d'] as const).map((r) => (
                  <button key={r} type="button" onClick={() => setRange(r)} className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${range === r ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                    {r === 'today' ? tr('Today') : r === '7d' ? tr('7d') : tr('30d')}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="deck-viewhint">
                {activeView === 'network' ? tr('Focus on sessions, routers, OLTs and fiber issues.')
                  : activeView === 'revenue' ? tr('Focus on billing, collections and renewals.')
                    : tr('A balanced view of actions, health and revenue.')}
              </div>
              {canBilling && <button type="button" className="btn btn-outline btn-sm h-8" onClick={() => void runDuePolicy()}>{tr('Run due policy')}</button>}
              <button type="button" className="btn btn-outline btn-sm h-8" onClick={() => void markNotificationsRead()}>{tr('Mark alerts read')}</button>
              <button type="button" className="btn btn-outline btn-sm h-8" onClick={() => setCompact((v) => !v)}>{compact ? tr('Comfortable') : tr('Compact')}</button>
              <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={() => setPolling((p) => !p)} onRefresh={() => void load()} label={tr('Live')} />
            </div>
          </div>

          <div id="action-center" className="deck-anchor">
            <DeckBand index="01" title={tr('Action center')} meta={tr('Prioritized by impact')} />
            <div className="deck-action-grid">
              <ActionQueue items={actionItems} loaded={!!d} token={token} onRefresh={() => void load()} />
              <OperationsBriefing d={d} canBilling={canBilling} canNetwork={canNetwork} />
            </div>
          </div>

          <DeckBand index="02" title={tr('Subscriber flow')} meta={tr('From active to at-risk')} />
          <SubscriberFlow d={d} canBilling={canBilling} canNetwork={canNetwork} />

          <DeckBand index="03" title={tr('Key metrics')} meta={tr('Single source of truth')} />
          <KpiStrip d={d} canBilling={canBilling} canNetwork={canNetwork} />

          <DeckBand
            index="04"
            title={activeView === 'revenue' ? tr('Revenue operations') : activeView === 'network' ? tr('Network operations') : tr('Operations workspace')}
            meta={activeView === 'overview' ? tr('Revenue · Network · System') : tr('Drill down from the cards')}
          />
          <div className={`deck-ops ${showRevenue ? 'deck-ops--with-revenue' : ''}`}>
            {opsCards}
          </div>

          {showPulse && (
            <>
              <DeckBand index="05" title={tr('Revenue & support pulse')} meta={tr('Month to date')} />
              <div className="card deck-card"><div className="pulse-board"><CommercialPulseCard kpis={d.kpis} /><SupportPipelineCard kpis={d.kpis} /></div></div>
            </>
          )}

          <DeckBand index={queueIndex} title={tr('Work queues')} meta={tr('Act, collect, renew')} />
          <div className={`deck-queues ${showPulse ? '' : 'deck-queues--three'}`}>
            <RenewalQueueCard renewals={d.renewals || []} total={d.renewalTotal} days={d.renewalDays} timezone={d.timezone} token={token} />
            {showRevenue && <RecentCollectionsCard payments={d.collections || []} timezone={d.timezone} />}
            {showCoverage && <AreaHealthCard areas={[...(d.areaHealth || [])].sort((a, b) => riskOf(b) - riskOf(a))} total={d.areaTotal} />}
            {showCoverage && <ZoneHealthCard zones={[...(d.zoneHealth || [])].sort((a, b) => riskOf(b) - riskOf(a))} total={d.zoneTotal} />}
          </div>
        </>
      )}
    </div>
  );
}

function riskOf(x: any) {
  return Number(x?.due || 0) + Number(x?.expired_validity || 0) + Number(x?.expiring || 0);
}
