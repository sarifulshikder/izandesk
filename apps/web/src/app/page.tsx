'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { WatchPanel, type WatchAlert, type WatchVital } from '@/components/dashboard/watch-panel';
import { VitalLedger } from '@/components/dashboard/vital-ledger';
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
import {
  AlertTriangle, BellRing, HardDrive, Network as NetworkIcon, Radio, Receipt,
  UserCheck, Wallet, Wifi,
} from 'lucide-react';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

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

  const alerts = useMemo<WatchAlert[]>(() => {
    if (!d) return [];
    const a: WatchAlert[] = [];
    const sum = d.summary || {};
    if (Number(sum.suspended || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Suspended subscribers'), count: sum.suspended, href: '/subscribers?status=SUSPENDED', tone: 'warning' });
    if (Number(sum.expired_validity || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Expired Validity'), count: sum.expired_validity, href: '/subscribers?validity_expired=1', tone: 'warning' });
    if (Number(d.billing?.overdueInvoices || 0) > 0) a.push({ icon: Receipt, label: tr('Overdue invoices'), count: d.billing.overdueInvoices, href: '/billing', tone: 'danger' });
    if (Number(sum.overdue || 0) > 0) a.push({ icon: AlertTriangle, label: tr('Subscribers with due'), count: sum.overdue, href: '/subscribers?due=1', tone: 'warning' });
    const onuCritical = (d.onus || []).filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS');
    if (onuCritical.length > 0) a.push({ icon: Radio, label: tr('Critical / LOS ONUs'), count: onuCritical.length, href: '/olts?onu_status=CRITICAL_LOS', tone: 'danger' });
    const rOff = (d.routers || []).filter((r: any) => String(r.status).toUpperCase() !== 'ONLINE');
    if (rOff.length > 0) a.push({ icon: NetworkIcon, label: tr('Routers offline'), count: rOff.length, href: '/routers', tone: 'danger' });
    const oOff = (d.olts || []).filter((o: any) => String(o.status).toUpperCase() !== 'ONLINE');
    if (oOff.length > 0) a.push({ icon: Radio, label: tr('OLTs offline'), count: oOff.length, href: '/olts?olt_status=OFFLINE', tone: 'danger' });
    if (Number(sum.expiring_tomorrow || 0) > 0) a.push({ icon: BellRing, label: tr('Expiring tomorrow'), count: sum.expiring_tomorrow, href: '/subscribers?expiring=tomorrow', tone: 'warning' });
    if (Number(sum.expiring_soon || 0) > 0) a.push({ icon: BellRing, label: tr('Expiring in 7 days'), count: sum.expiring_soon, href: '/subscribers?expiring=7', tone: 'warning' });
    const disk = d.health?.checks?.disk;
    if (disk && Number(disk.usedPercent || 0) > 90) a.push({ icon: HardDrive, label: tr('Disk {pct}% full', { pct: disk.usedPercent }), href: '/system/health', tone: 'danger' });
    return a;
  }, [d, tr]);

  if (!user || !activeRole) return null;

  const sum = d?.summary || {};
  const b = d?.billing || {};
  const sess = d?.sessions || { online: 0, aggRxBps: 0, aggTxBps: 0 };
  const routers = d?.routers || [];
  const olts = d?.olts || [];
  const onus = d?.onus || [];
  const total = Number(sum.total || 0);
  const activeLines = Number(sum.active || b.activeSubscribers || 0);
  const online = Number(sess.online || 0);
  const onlinePct = total > 0 ? Math.round((online / total) * 100) : 0;
  const activePct = total > 0 ? Math.round((activeLines / total) * 100) : 0;
  const dueCount = Number(sum.overdue || 0);
  const duePct = total > 0 ? Math.round((dueCount / total) * 100) : 0;
  const criticalOnus = onus.filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS').length;
  const onuPct = onus.length > 0 ? Math.round((criticalOnus / onus.length) * 100) : 0;
  const bill = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const pct = bill > 0 ? Math.min(100, Math.round((collected / bill) * 100)) : (collected > 0 ? 100 : 0);
  const billingTrend = Array.isArray(d?.billingTrend) ? d.billingTrend : [];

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

  const vitals: WatchVital[] = d ? [
    ...(canNetwork ? [{
      icon: Wifi,
      label: tr('Online Now'),
      value: online.toLocaleString(),
      suffix: `/ ${total.toLocaleString()}`,
      pct: onlinePct,
      tone: '' as const,
      hint: tr('{pct}% of subscriber base', { pct: onlinePct }),
      href: '/subscribers/live',
    }] : []),
    {
      icon: UserCheck,
      label: tr('Active Lines'),
      value: activeLines.toLocaleString(),
      suffix: `/ ${total.toLocaleString()}`,
      pct: activePct,
      tone: activePct < 70 ? 'is-warn' : '',
      hint: tr('{n} inactive accounts', { n: Math.max(total - activeLines, 0) }),
      href: '/subscribers?status=ACTIVE',
    },
    {
      icon: Receipt,
      label: tr('With Due'),
      value: dueCount.toLocaleString(),
      pct: duePct,
      tone: dueCount > 0 ? 'is-warn' : '',
      hint: tr('Subscribers owing balance'),
      href: '/subscribers?due=1',
    },
    ...(canNetwork ? [{
      icon: Radio,
      label: tr('Critical ONUs'),
      value: criticalOnus.toLocaleString(),
      suffix: `/ ${onus.length.toLocaleString()}`,
      pct: onuPct,
      tone: (criticalOnus > 0 ? 'is-bad' : '') as WatchVital['tone'],
      hint: tr('LOS or critical optical'),
      href: '/olts?onu_status=CRITICAL_LOS',
    }] : []),
    ...(canBilling ? [{
      icon: Wallet,
      label: tr('Collection rate'),
      value: `${pct}%`,
      pct,
      tone: (pct >= 90 ? 'is-revenue' : pct >= 70 ? 'is-warn' : 'is-bad') as WatchVital['tone'],
      hint: (<><b>{money(collected)}</b> / {money(bill)}</>),
      href: '/billing',
    }] : []),
  ] : [];

  return (
    <div className="deck" data-testid="signal-deck">
      <WatchPanel
        loaded={!!d}
        greeting={greeting}
        firstName={firstName}
        dateLabel={dateLabel}
        company={d?.company || 'IzanDesk'}
        apiStatus={apiStatus}
        apiStatusLabel={apiStatusLabel}
        vitals={vitals}
        alerts={d ? alerts : []}
        isRefreshing={isRefreshing}
        lastUpdatedAt={lastUpdatedAt}
        onRefresh={() => void load()}
      />

      {!d && loadError && (
        <ErrorState
          title={tr('Could not load dashboard')}
          message={loadError}
          onRetry={() => void load()}
          retryLabel={tr('Retry')}
        />
      )}

      {!d && !loadError && (
        <div aria-hidden="true" className="space-y-3">
          <div className="skeleton h-[138px] rounded-xl" />
          <div className="skeleton h-[142px] rounded-xl" />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => <div key={i} className="skeleton h-52 rounded-xl" />)}
          </div>
        </div>
      )}

      {d && refreshError && (
        <div className="alert alert-warning" role="status">
          {tr('Could not refresh dashboard. Showing the last successful snapshot.')} {refreshError}
        </div>
      )}

      {d && (
        <>
          <DeckBand index="01" title={tr('Vital signs')} meta={tr('Realtime base & network snapshot')} />
          <VitalLedger
            summary={sum}
            billing={b}
            sessions={sess}
            routers={routers}
            olts={olts}
            onus={onus}
            canNetwork={canNetwork}
          />

          {canBilling && (
            <>
              <DeckBand index="02" title={tr('Revenue & support pulse')} meta={tr('Month to date')} />
              <div className="card deck-card">
                <div className="pulse-board">
                  <CommercialPulseCard kpis={d.kpis} />
                  <SupportPipelineCard kpis={d.kpis} />
                </div>
              </div>
            </>
          )}

          <DeckBand
            index={canBilling ? '03' : '02'}
            title={tr('Operations at a glance')}
            meta={canBilling ? tr('Revenue · Network · System') : tr('Network · System')}
          />
          <div className={`deck-ops ${canBilling ? 'deck-ops--with-revenue' : ''}`}>
            {canBilling && <RevenueSnapshotCard billing={b} trend={billingTrend} />}
            <NetworkHealthCard routers={routers} olts={olts} onus={onus} />
            <SystemStatusCard health={d.health} apiHealth={d.apiHealth} diag={d.diag} />
          </div>

          <DeckBand
            index={canBilling ? '04' : '03'}
            title={tr('Action queues')}
            meta={canBilling ? tr('Renewals · collections · coverage') : tr('Renewals · coverage')}
          />
          <div className={`deck-queues ${canBilling ? '' : 'deck-queues--three'}`}>
            <AreaHealthCard areas={d.areaHealth || []} total={d.areaTotal} />
            <ZoneHealthCard zones={d.zoneHealth || []} total={d.zoneTotal} />
            <RenewalQueueCard
              renewals={d.renewals || []}
              total={d.renewalTotal}
              days={d.renewalDays}
              timezone={d.timezone}
            />
            {canBilling && <RecentCollectionsCard payments={d.collections || []} timezone={d.timezone} />}
          </div>
        </>
      )}
    </div>
  );
}
