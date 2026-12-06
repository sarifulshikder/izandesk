'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, MapPin } from 'lucide-react';
import { useT } from '@/lib/use-translation';

export function ZoneHealthCard({ zones, total }: { zones: any[]; total?: number }) {
  const t = useT();
  return (
    <div className="card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><MapPin /></span>
          <div className="min-w-0">
            <div className="card-title">{t('Zone Health')}</div>
            <div className="card-subtitle">{t('Clients, connectivity & renewal risk by zone')}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {Number(total || 0) > 0 && <span className="badge badge-secondary">{t('{n} zones', { n: Number(total || 0) })}</span>}
          <Link href="/subscribers/zones" className="topbar-icon-btn !w-8 !h-8" title={t('View zone health')}><ArrowUpRight className="w-3.5 h-3.5" /></Link>
        </div>
      </div>
      <div className="card-body py-3">
        {zones.length > 0 ? (
          <div className="space-y-1">
            {zones.slice(0, 8).map((z, idx) => {
              const count = Number(z.total || 0);
              const active = Number(z.active || 0);
              const online = Number(z.online || 0);
              const offline = Number(z.offline || Math.max(count - online, 0));
              const activePct = count > 0 ? Math.round((active / count) * 100) : 0;
              const href = z.zone_id ? `/subscribers?zone_id=${encodeURIComponent(z.zone_id)}` : '/subscribers';
              return (
                <Link key={z.zone_id || `unassigned-${idx}`} href={href} className="group block px-2.5 py-2 rounded-lg border border-transparent hover:border-border hover:bg-muted/35 transition-colors">
                  <div className="flex items-center justify-between gap-3 mb-1.5">
                    <span className="text-[11.5px] font-semibold truncate group-hover:text-primary transition-colors">{z.area_name} / {z.zone_name}</span>
                    <span className="text-[9.5px] text-muted-foreground shrink-0 tabular-nums">{t('{n} clients', { n: count })}</span>
                  </div>
                  <div className="h-1 rounded-full bg-muted overflow-hidden mb-1.5">
                    <div className={`h-full rounded-full ${activePct < 70 ? 'bg-warning' : 'bg-primary'}`} style={{ width: `${activePct}%` }} />
                  </div>
                  <div className="flex items-center gap-x-2.5 gap-y-0.5 text-[9px] text-muted-foreground flex-wrap">
                    <span><b className="text-success font-semibold">{active}</b> {t('active')}</span>
                    <span><b className="text-foreground font-semibold">{online}</b> {t('online')}</span>
                    <span><b className="font-semibold">{offline}</b> {t('offline')}</span>
                    <span className={Number(z.due || 0) > 0 ? 'text-warning' : ''}><b className="font-semibold">{Number(z.due || 0)}</b> {t('due')}</span>
                    <span className={Number(z.expired_validity || 0) > 0 ? 'text-danger' : ''}><b className="font-semibold">{Number(z.expired_validity || 0)}</b> {t('expired')}</span>
                    <span><b className="font-semibold">{Number(z.expiring || 0)}</b> {t('expiring')}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        ) : (
          <div className="empty-state !py-10">{t('No subscriber zones available yet.')}</div>
        )}
        <div className="mt-2 pt-2 border-t border-border/60 text-[9px] text-muted-foreground">
          {t('Online counts reflect the last-known session state.')}
        </div>
      </div>
    </div>
  );
}
