'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, MapPin } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function ratioTone(pct: number) {
  return pct >= 70 ? 'is-good' : pct >= 50 ? 'is-warn' : 'is-bad';
}

export function AreaHealthCard({ areas, total }: { areas: any[]; total?: number }) {
  const t = useT();
  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><MapPin /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Area Health')}</h3>
            <div className="card-subtitle">{t('Clients, connectivity & renewal risk')}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {Number(total || 0) > 0 && <span className="badge badge-secondary">{t('{n} areas', { n: Number(total || 0) })}</span>}
          <Link href="/subscribers" className="ledger-open" title={t('View subscribers')} aria-label={t('View subscribers')}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div className="q-body">
        {areas.length > 0 ? areas.slice(0, 4).map((area, idx) => {
          const count = Number(area.total || 0);
          const active = Number(area.active || 0);
          const online = Number(area.online || 0);
          const due = Number(area.due || 0);
          const expired = Number(area.expired_validity || 0);
          const expiring = Number(area.expiring || 0);
          const activePct = count > 0 ? Math.round((active / count) * 100) : 0;
          const tone = ratioTone(activePct);
          const href = area.area_id ? `/subscribers?area_id=${encodeURIComponent(area.area_id)}` : '/subscribers';
          return (
            <Link key={area.area_id || `unassigned-${idx}`} href={href} className="q-row">
              <div className="q-main">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="q-title flex-1">{area.area_name || t('Unassigned')}</span>
                  <span className={`q-badge ${tone}`}>{activePct}%</span>
                </div>
                <div className="q-meter">
                  <span className={tone} style={{ width: `${Math.max(activePct, 1)}%` }} />
                </div>
                <div className="q-stats">
                  <span><b>{active}</b> {t('active')}</span>
                  <span><b>{online}</b> {t('online')}</span>
                  <span><b>{count}</b> {t('clients')}</span>
                  <span><b className={due > 0 ? 'is-warn' : ''}>{due}</b> {t('due')}</span>
                  <span><b className={expired > 0 ? 'is-bad' : ''}>{expired}</b> {t('expired')}</span>
                  <span><b>{expiring}</b> {t('expiring')}</span>
                </div>
              </div>
            </Link>
          );
        }) : (
          <div className="q-empty">
            <MapPin aria-hidden="true" />
            <span>{t('No subscriber areas available yet.')}</span>
          </div>
        )}
        <div className="q-foot">{t('Online counts reflect the last-known session state.')}</div>
      </div>
    </div>
  );
}
