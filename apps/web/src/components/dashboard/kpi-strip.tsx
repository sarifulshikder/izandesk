'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, CreditCard, Radio, Receipt, Router, UserCheck, Wallet, Wifi } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

type Kpi = {
  key: string;
  icon: any;
  label: string;
  value: string;
  sub: string;
  hint: string;
  href: string;
  tone?: 'good' | 'warn' | 'bad' | 'info';
  pct?: number;
};

export function KpiStrip({ d, canBilling, canNetwork }: { d: any; canBilling: boolean; canNetwork: boolean }) {
  const t = useT();
  const s = d?.summary || {};
  const b = d?.billing || {};
  const sess = d?.sessions || { online: 0 };
  const routers = d?.routers || [];
  const olts = d?.olts || [];
  const onus = d?.onus || [];
  const total = Number(s.total || 0);
  const active = Number(s.active || b.activeSubscribers || 0);
  const online = Number(sess.online || 0);
  const dueCount = Number(s.overdue || 0);
  const expired = Number(s.expired_validity ?? s.expired ?? 0);
  const criticalOnus = onus.filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS').length;
  const routersOn = routers.filter((r: any) => String(r.status).toUpperCase() === 'ONLINE').length;
  const oltsOn = olts.filter((o: any) => String(o.status).toUpperCase() === 'ONLINE').length;
  const billed = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const outstanding = Number(b.totalDueOutstanding || 0);
  const collectPct = billed > 0 ? Math.min(100, Math.round((collected / billed) * 100)) : (collected > 0 ? 100 : 0);

  const items: Kpi[] = [];
  items.push({ key: 'active', icon: UserCheck, label: t('Active subscribers'), value: active.toLocaleString(), sub: `/ ${total.toLocaleString()}`, hint: t('{n} total accounts', { n: total }), href: '/subscribers?status=ACTIVE', tone: active < total * 0.7 ? 'warn' : 'good', pct: total ? (active / total) * 100 : 0 });
  if (canNetwork) items.push({ key: 'online', icon: Wifi, label: t('Online now'), value: online.toLocaleString(), sub: total ? `${Math.round((online / Math.max(total,1)) * 100)}%` : '', hint: t('Live PPPoE sessions / last-known state'), href: '/subscribers/live', tone: online > 0 ? 'good' : 'warn', pct: total ? (online / total) * 100 : 0 });
  if (canBilling) items.push({ key: 'collected', icon: Wallet, label: t('Collected this month'), value: money(collected), sub: `/ ${money(billed)}`, hint: t('{pct}% collection rate', { pct: collectPct }), href: '/billing', tone: collectPct >= 90 ? 'good' : collectPct >= 70 ? 'warn' : 'bad', pct: collectPct });
  if (canBilling) items.push({ key: 'outstanding', icon: Receipt, label: t('Outstanding due'), value: money(outstanding), sub: dueCount ? t('{n} clients', { n: dueCount }) : '', hint: t('Overdue invoices: {n}', { n: Number(b.overdueInvoices || 0) }), href: '/subscribers?due=1', tone: outstanding > 0 ? 'warn' : 'good', pct: billed ? Math.min(100, (outstanding / Math.max(billed,1)) * 100) : 0 });
  items.push({ key: 'expired', icon: CreditCard, label: t('Expired / suspended'), value: expired.toLocaleString(), sub: t('{n} suspended', { n: Number(s.suspended || 0) }), hint: t('Accounts needing renewal or review'), href: '/subscribers?validity_expired=1', tone: (expired + Number(s.suspended || 0)) > 0 ? 'warn' : 'good' });
  if (canNetwork) items.push({ key: 'infra', icon: Router, label: t('Infrastructure health'), value: `${routersOn + oltsOn}/${routers.length + olts.length}`, sub: t('devices up'), hint: t('Routers {r}/{rt} · OLTs {o}/{ot}', { r: routersOn, rt: routers.length, o: oltsOn, ot: olts.length }), href: '/routers', tone: (routersOn === routers.length && oltsOn === olts.length && routers.length + olts.length > 0) ? 'good' : (routers.length + olts.length === 0 ? 'info' : 'bad') });
  if (canNetwork) items.push({ key: 'onus', icon: Radio, label: t('Critical ONUs'), value: criticalOnus.toLocaleString(), sub: `/ ${onus.length.toLocaleString()}`, hint: t('LOS or critical optical signal'), href: '/olts?onu_status=CRITICAL_LOS', tone: criticalOnus > 0 ? 'bad' : 'good', pct: onus.length ? (criticalOnus / onus.length) * 100 : 0 });

  return (
    <div className="kpi-strip" data-testid="dash-kpis">
      {items.slice(0, 6).map((k) => {
        const Icon = k.icon;
        return (
          <Link key={k.key} href={k.href} className={`kpi-card kpi-card--${k.tone || 'info'}`}>
            <div className="kpi-card-top">
              <span className="kpi-card-label"><Icon aria-hidden="true" />{k.label}</span>
              <ArrowUpRight className="kpi-card-open" aria-hidden="true" />
            </div>
            <div className="kpi-card-value">{k.value}{k.sub ? <small>{k.sub}</small> : null}</div>
            {typeof k.pct === 'number' && (
              <div className="kpi-card-meter" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, k.pct))}%` }} /></div>
            )}
            <div className="kpi-card-hint">{k.hint}</div>
          </Link>
        );
      })}
    </div>
  );
}
