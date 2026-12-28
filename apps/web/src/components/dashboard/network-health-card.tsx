'use client';

import React from 'react';
import Link from 'next/link';
import { AlertOctagon, ArrowUpRight, CheckCircle2, Cpu, Network as NetworkIcon, Radio, RadioTower, Router } from 'lucide-react';
import { useT } from '@/lib/use-translation';

const isOnline = (x: any) => String(x?.status || '').toUpperCase() === 'ONLINE';
const isCritical = (u: any) => String(u?.optical_status || '').toUpperCase() === 'CRITICAL' || String(u?.status || '').toUpperCase() === 'LOS';

type Finding = {
  id: string;
  icon: any;
  title: string;
  detail: string;
  count: number;
  href: string;
  tone: 'danger' | 'warning';
};

function Availability({ icon: Icon, label, up, total, href }: { icon: any; label: string; up: number; total: number; href: string }) {
  const pct = total > 0 ? Math.round((up / total) * 100) : 0;
  const tone = total === 0 ? 'is-muted' : pct === 100 ? 'is-good' : pct >= 80 ? 'is-warn' : 'is-bad';
  return (
    <Link href={href} className={`net-avail net-avail--${tone}`}>
      <div className="net-avail-top">
        <span className="net-avail-label"><Icon aria-hidden="true" />{label}</span>
        <span className="net-avail-value">{total > 0 ? `${up}/${total}` : '—'}</span>
      </div>
      <div className="net-avail-meter" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
    </Link>
  );
}

export function NetworkHealthCard({ routers, olts, onus }: { routers: any[]; olts: any[]; onus: any[] }) {
  const t = useT();
  const routerList = routers || [];
  const oltList = olts || [];
  const onuList = onus || [];

  const rOn = routerList.filter(isOnline).length;
  const oOn = oltList.filter(isOnline).length;
  const onuOnline = onuList.filter((u: any) => String(u.status).toUpperCase() === 'ONLINE').length;
  const criticalOnus = onuList.filter(isCritical);
  const routersOff = routerList.filter((r) => !isOnline(r));
  const oltsOff = oltList.filter((o) => !isOnline(o));
  const worstCpu = [...routerList].sort((a, b) => Number(b.cpu_load || 0) - Number(a.cpu_load || 0))[0];
  const peakCpu = worstCpu?.cpu_load != null ? Math.round(Number(worstCpu.cpu_load)) : 0;

  const findings: Finding[] = [];
  if (oltsOff.length > 0) {
    findings.push({
      id: 'olts-off',
      icon: RadioTower,
      title: t('OLTs offline'),
      detail: oltsOff.slice(0, 2).map((o) => o.name).join(', ') + (oltsOff.length > 2 ? ` +${oltsOff.length - 2}` : ''),
      count: oltsOff.length,
      href: '/olts?olt_status=OFFLINE',
      tone: 'danger',
    });
  }
  if (routersOff.length > 0) {
    findings.push({
      id: 'routers-off',
      icon: Router,
      title: t('Routers offline'),
      detail: routersOff.slice(0, 2).map((r) => r.name).join(', ') + (routersOff.length > 2 ? ` +${routersOff.length - 2}` : ''),
      count: routersOff.length,
      href: '/routers',
      tone: 'danger',
    });
  }
  if (criticalOnus.length > 0) {
    const byOlt = new Map<string, number>();
    for (const u of criticalOnus) {
      const key = String(u.olt_id || '');
      if (key) byOlt.set(key, (byOlt.get(key) || 0) + 1);
    }
    const topOlt = [...byOlt.entries()].sort((a, b) => b[1] - a[1])[0];
    const olt = topOlt ? oltList.find((o) => o.id === topOlt[0]) : null;
    findings.push({
      id: 'onu-crit',
      icon: Radio,
      title: t('Critical / LOS ONUs'),
      detail: olt ? `${topOlt![1]} on ${olt.name}` : t('Optical signal or loss-of-signal detected'),
      count: criticalOnus.length,
      href: '/olts?onu_status=CRITICAL_LOS',
      tone: 'danger',
    });
  }
  if (peakCpu >= 70) {
    findings.push({
      id: 'cpu',
      icon: Cpu,
      title: t('High router CPU'),
      detail: `${peakCpu}% on ${worstCpu.name}`,
      count: peakCpu,
      href: `/routers/${worstCpu.id}`,
      tone: 'warning',
    });
  }

  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><NetworkIcon /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Network health')}</h3>
            <div className="card-subtitle">{t('Top issues now · edge & optical')}</div>
          </div>
        </div>
        <span className={`badge ${findings.some((f) => f.tone === 'danger') ? 'badge-danger' : findings.length ? 'badge-warning' : 'badge-success'}`}>
          {findings.length ? t('{n} issues', { n: findings.length }) : t('All clear')}
        </span>
      </div>

      <div className="net-body">
        <div className="net-section-label">{t('Impact now')}</div>
        {findings.length > 0 ? (
          <div className="net-findings">
            {findings.slice(0, 4).map((f) => {
              const Icon = f.icon;
              return (
                <Link key={f.id} href={f.href} className={`net-finding net-finding--${f.tone}`}>
                  <span className="net-finding-icon"><Icon aria-hidden="true" /></span>
                  <div className="net-finding-main">
                    <div className="net-finding-title">{f.title}</div>
                    <div className="net-finding-detail">{f.detail}</div>
                  </div>
                  <span className="net-finding-count">{f.id === 'cpu' ? `${f.count}%` : f.count}</span>
                  <ArrowUpRight aria-hidden="true" />
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="net-clear">
            <CheckCircle2 aria-hidden="true" />
            <span>{t('No offline devices or critical optical alarms right now.')}</span>
          </div>
        )}

        <div className="net-section-label">{t('Device availability')}</div>
        <div className="net-avail-grid">
          <Availability icon={Router} label={t('Routers')} up={rOn} total={routerList.length} href="/routers" />
          <Availability icon={RadioTower} label={t('OLTs')} up={oOn} total={oltList.length} href="/olts" />
          <Availability icon={Radio} label={t('ONUs online')} up={onuOnline} total={onuList.length} href="/olts" />
        </div>
        {peakCpu >= 70 && worstCpu && (
          <div className="net-note"><Cpu aria-hidden="true" />{t('Peak CPU {pct}% on {name}', { pct: peakCpu, name: worstCpu.name })}</div>
        )}
        {criticalOnus.length > 0 && <div className="net-note is-bad"><AlertOctagon aria-hidden="true" />{t('{n} ONUs need fiber inspection', { n: criticalOnus.length })}</div>}
      </div>
    </div>
  );
}
