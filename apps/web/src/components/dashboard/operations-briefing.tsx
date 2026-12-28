'use client';

import React from 'react';
import Link from 'next/link';
import { Activity, ArrowUpRight, CircleAlert, Database, HardDrive, Server, Zap } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

type BriefLine = {
  id: string;
  label: string;
  text: string;
  href: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
};

export function readinessScore(d: any, canBilling: boolean, canNetwork: boolean) {
  const s = d?.summary || {};
  const b = d?.billing || {};
  const total = Number(s.total || 0);
  const billed = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const routers = d?.routers || [];
  const olts = d?.olts || [];
  const onus = d?.onus || [];
  let score = 100;

  if (canBilling && billed > 0) {
    const rate = Math.min(1, collected / billed);
    score -= Math.round((1 - rate) * 28);
  }
  if (total > 0) {
    const risk = Number(s.suspended || 0) + Number(s.expired_validity || s.expired || 0) + Number(s.overdue || 0);
    score -= Math.round(Math.min(18, (risk / total) * 45));
  }
  if (canNetwork) {
    const devices = routers.length + olts.length;
    const down = routers.filter((r: any) => String(r.status).toUpperCase() !== 'ONLINE').length
      + olts.filter((o: any) => String(o.status).toUpperCase() !== 'ONLINE').length;
    if (devices > 0) score -= Math.round((down / devices) * 22);
    const crit = onus.filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS').length;
    if (onus.length > 0) score -= Math.round(Math.min(14, (crit / onus.length) * 90));
  }
  const breached = Number(d?.kpis?.support?.sla_breached || 0);
  score -= Math.min(10, breached * 3);
  const disk = Number(d?.health?.checks?.disk?.usedPercent || 0);
  if (disk > 90) score -= 8;
  return Math.max(0, Math.min(100, score));
}

export function OperationsBriefing({ d, canBilling, canNetwork }: { d: any; canBilling: boolean; canNetwork: boolean }) {
  const t = useT();
  const s = d?.summary || {};
  const b = d?.billing || {};
  const routers = d?.routers || [];
  const olts = d?.olts || [];
  const onus = d?.onus || [];

  const billed = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const outstanding = Number(b.totalDueOutstanding || 0);
  const overdueInvoices = Number(b.overdueInvoices || 0);
  const gap = Math.max(0, billed - collected);
  const collectPct = billed > 0 ? Math.round((collected / billed) * 100) : (collected > 0 ? 100 : 0);

  const routersOff = routers.filter((r: any) => String(r.status).toUpperCase() !== 'ONLINE').length;
  const oltsOff = olts.filter((o: any) => String(o.status).toUpperCase() !== 'ONLINE').length;
  const criticalOnus = onus.filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS').length;
  const expiringTomorrow = Number(s.expiring_tomorrow || 0);
  const expiringSoon = Number(s.expiring_soon || 0);
  const breached = Number(d?.kpis?.support?.sla_breached || 0);

  const lines: BriefLine[] = [];
  if (canBilling) {
    lines.push({
      id: 'rev',
      label: t('Revenue'),
      text: gap > 0
        ? `${collectPct}% collected · ${money(gap)} gap${overdueInvoices > 0 ? ` · ${overdueInvoices} overdue` : ''}`
        : t('Monthly billing fully collected'),
      href: '/collections',
      tone: gap > billed * 0.25 ? 'bad' : gap > 0 ? 'warn' : 'good',
    });
  }
  if (canNetwork) {
    const down = routersOff + oltsOff;
    lines.push({
      id: 'net',
      label: t('Network'),
      text: down > 0 || criticalOnus > 0
        ? `${down} device${down === 1 ? '' : 's'} offline · ${criticalOnus} critical ONU${criticalOnus === 1 ? '' : 's'}`
        : 'Routers, OLTs and optical signal stable',
      href: down > 0 ? '/routers' : '/olts?onu_status=CRITICAL_LOS',
      tone: down > 0 || criticalOnus > 0 ? 'bad' : 'good',
    });
  }
  lines.push({
    id: 'renew',
    label: t('Renewals'),
    text: expiringTomorrow > 0
      ? `${expiringTomorrow} expiring tomorrow · ${expiringSoon} in 7 days`
      : `${expiringSoon} renewals in the next 7 days`,
    href: '/subscribers?expiring=7',
    tone: expiringTomorrow > 0 ? 'warn' : expiringSoon > 0 ? 'info' : 'good',
  });
  if (breached > 0 || outstanding > 0) {
    lines.push({
      id: 'follow',
      label: t('Follow-up'),
      text: breached > 0
        ? `${breached} SLA breach${breached === 1 ? '' : 'es'} · ${money(outstanding)} receivables`
        : `${money(outstanding)} in outstanding receivables`,
      href: breached > 0 ? '/tickets' : '/subscribers?due=1',
      tone: breached > 0 ? 'bad' : 'warn',
    });
  }

  const score = readinessScore(d, canBilling, canNetwork);
  const scoreTone = score >= 85 ? 'good' : score >= 65 ? 'warn' : 'bad';
  const radius = 27;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - score / 100);

  const c = d?.health?.checks || {};
  const sys = [
    { icon: Server, label: t('API'), ok: d?.apiHealth?.ok ?? c.api?.ok },
    { icon: Database, label: t('DB'), ok: c.db?.ok ?? d?.apiHealth?.dbReady },
    { icon: Zap, label: t('Redis'), ok: c.redis ? c.redis.ok : null },
    { icon: HardDrive, label: t('Disk'), ok: c.disk ? (c.disk.ok !== false && Number(c.disk.usedPercent || 0) < 95) : null },
  ];
  const sysHealthy = sys.filter((x) => x.ok !== false).length;

  return (
    <div className="card deck-card briefing-card">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><Activity /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Shift briefing')}</h3>
            <div className="card-subtitle">{t('The whole picture in 10 seconds')}</div>
          </div>
        </div>
        <Link href="/system/health" className="ledger-open" title={t('Diagnostics')} aria-label={t('Diagnostics')}>
          <ArrowUpRight aria-hidden="true" />
        </Link>
      </div>

      <div className="briefing-score">
        <div className={`briefing-ring briefing-ring--${scoreTone}`}>
          <svg viewBox="0 0 68 68" aria-hidden="true">
            <circle cx="34" cy="34" r={radius} className="briefing-ring-track" />
            <circle cx="34" cy="34" r={radius} className="briefing-ring-fill" strokeDasharray={circumference} strokeDashoffset={offset} />
          </svg>
          <span className="briefing-ring-value">{score}</span>
        </div>
        <div className="briefing-score-copy">
          <div className="briefing-score-label">{t('Operational readiness')}</div>
          <div className="briefing-score-hint">
            {score >= 85 ? t('Stable — routine follow-ups only') : score >= 65 ? t('Attention needed in priority areas') : t('Active issues require immediate action')}
          </div>
        </div>
      </div>

      <div className="briefing-lines">
        {lines.map((line) => (
          <Link key={line.id} href={line.href} className={`briefing-line briefing-line--${line.tone}`}>
            <span className="briefing-line-dot" aria-hidden="true" />
            <span className="briefing-line-label">{line.label}</span>
            <span className="briefing-line-text">{t(line.text)}</span>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        ))}
      </div>

      <div className="briefing-sys">
        <div className="briefing-sys-head">
          <span>{t('System pulse')}</span>
          <span className={`briefing-sys-count ${sysHealthy === sys.length ? 'is-good' : 'is-bad'}`}>{sysHealthy}/{sys.length}</span>
        </div>
        <div className="briefing-sys-items">
          {sys.map((item) => {
            const Icon = item.icon;
            const cls = item.ok === false ? 'is-bad' : item.ok === true ? 'is-good' : 'is-warn';
            return (
              <span key={item.label} className={`briefing-sys-chip ${cls}`} title={item.label}>
                <Icon aria-hidden="true" />{item.label}
              </span>
            );
          })}
          <Link href="/system/health" className="briefing-sys-more">{t('Diagnostics')} <ArrowUpRight aria-hidden="true" /></Link>
        </div>
        {sysHealthy < sys.length && <div className="briefing-sys-alert"><CircleAlert aria-hidden="true" />{t('One or more platform checks are degraded — open diagnostics.')}</div>}
      </div>
    </div>
  );
}
