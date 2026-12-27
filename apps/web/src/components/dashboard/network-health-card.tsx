'use client';

import React from 'react';
import Link from 'next/link';
import {
  AlertOctagon, ArrowUpRight, Cpu, HardDrive, Network as NetworkIcon, Radio, RadioTower,
} from 'lucide-react';
import { useT } from '@/lib/use-translation';

const isOnline = (x: any) => String(x?.status || '').toUpperCase() === 'ONLINE';

export function NetworkHealthCard({ routers, olts, onus }: { routers: any[]; olts: any[]; onus: any[] }) {
  const t = useT();
  const routerList = routers || [];
  const oltList = olts || [];
  const onuList = onus || [];
  const rOn = routerList.filter(isOnline).length;
  const oOn = oltList.filter(isOnline).length;
  const worstCpu = [...routerList].sort((a, b) => Number(b.cpu_load || 0) - Number(a.cpu_load || 0))[0];
  const onuOnline = onuList.filter((u) => String(u.status).toUpperCase() === 'ONLINE').length;
  const onuCritical = onuList.filter((u) =>
    String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS'
  ).length;

  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><NetworkIcon /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Network Health')}</h3>
            <div className="card-subtitle">{t('Edge, NAS & optical plants')}</div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Link href="/routers" className="ledger-open" title={t('Routers')} aria-label={t('Routers')}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
          <Link href="/olts" className="ledger-open" title={t('OLTs')} aria-label={t('OLTs')}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="net-body">
        <section aria-label={t('Edge / NAS')}>
          <div className="net-sub">
            <h4 className="net-sub-title">{t('Edge / NAS')}</h4>
            <div className="net-sub-badges">
              <span className={`badge ${routerList.length && rOn === routerList.length ? 'badge-success' : 'badge-warning'}`}>
                {routerList.length ? t('{on}/{total} online', { on: rOn, total: routerList.length }) : t('none set')}
              </span>
            </div>
          </div>
          {routerList.length > 0 ? routerList.slice(0, 3).map((r) => {
            const cpu = Number(r.cpu_load || 0);
            const memPct = r.memory_total_mb
              ? Math.round((Number(r.memory_used_mb || 0) / Number(r.memory_total_mb || 1)) * 100)
              : null;
            const cpuTone = cpu >= 85 ? 'is-bad' : cpu >= 70 ? 'is-warn' : '';
            return (
              <div key={r.id} className="net-row">
                <div className="net-main">
                  <span className={`net-dot ${isOnline(r) ? 'is-good' : 'is-bad'}`} aria-hidden="true" />
                  <div className="net-copy">
                    <div className="net-name">{r.name}</div>
                    <div className="net-meta">{r.host}{r.identity ? ` · ${r.identity}` : ''}</div>
                  </div>
                </div>
                <div className="net-metrics">
                  {r.cpu_load != null && (
                    <div className="flex items-center gap-1.5">
                      <span className={`net-metric ${cpuTone}`}>
                        <Cpu aria-hidden="true" />{t('CPU')} <b>{Math.round(cpu)}%</b>
                      </span>
                      <span className="hidden sm:block w-10 h-1 rounded-full bg-muted overflow-hidden" aria-hidden="true">
                        <span
                          className={`block h-full rounded-full ${cpu >= 85 ? 'bg-danger' : cpu >= 70 ? 'bg-warning' : 'bg-success'}`}
                          style={{ width: `${Math.max(4, Math.min(100, cpu))}%` }}
                        />
                      </span>
                    </div>
                  )}
                  {memPct != null && (
                    <span className="net-metric">
                      <HardDrive aria-hidden="true" />{t('Memory')} <b>{memPct}%</b>
                    </span>
                  )}
                </div>
              </div>
            );
          }) : (
            <div className="net-empty">{t('No routers configured.')}</div>
          )}
          {worstCpu && worstCpu.cpu_load != null && (
            <div className="net-note">
              <Cpu aria-hidden="true" />
              {t('Peak CPU {pct}% on {name}', { pct: Math.round(Number(worstCpu.cpu_load)), name: worstCpu.name })}
            </div>
          )}
        </section>

        <section aria-label={t('Optical / FTTH')}>
          <div className="net-sub">
            <h4 className="net-sub-title">{t('Optical / FTTH')}</h4>
            <div className="net-sub-badges">
              <span className={`badge ${oltList.length && oOn === oltList.length ? 'badge-success' : 'badge-warning'}`}>
                {oltList.length ? t('{on}/{total} online', { on: oOn, total: oltList.length }) : t('none set')}
              </span>
              {onuCritical > 0 && (
                <Link href="/olts?onu_status=CRITICAL_LOS" className="badge badge-danger hover:opacity-90">
                  <AlertOctagon aria-hidden="true" />{onuCritical}
                </Link>
              )}
            </div>
          </div>
          <div className="net-note" style={{ marginTop: 0, marginBottom: '.42rem' }}>
            <Radio aria-hidden="true" />
            {t('{total} ONUs discovered · {online} online', { total: onuList.length, online: onuOnline })}
          </div>
          {oltList.length > 0 ? oltList.slice(0, 2).map((o) => {
            const count = onuList.filter((u) => u.olt_id === o.id).length;
            const crit = onuList.filter((u) => u.olt_id === o.id && (
              String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS'
            )).length;
            return (
              <div key={o.id} className="net-row">
                <div className="net-main">
                  <span className={`net-dot ${isOnline(o) ? 'is-good' : 'is-bad'}`} aria-hidden="true" />
                  <div className="net-copy">
                    <div className="net-name">{o.name}</div>
                    <div className="net-meta">{[o.vendor, o.model].filter(Boolean).join(' · ')}</div>
                  </div>
                </div>
                <div className="net-metrics">
                  <span className="net-metric">
                    <RadioTower aria-hidden="true" />{t('{n} ONUs', { n: count })}
                  </span>
                  {crit > 0 && (
                    <span className="net-metric is-bad">
                      <AlertOctagon aria-hidden="true" /><b>{t('{n} critical', { n: crit })}</b>
                    </span>
                  )}
                </div>
              </div>
            );
          }) : (
            <div className="net-empty">{t('No OLTs configured.')}</div>
          )}
        </section>
      </div>
    </div>
  );
}
