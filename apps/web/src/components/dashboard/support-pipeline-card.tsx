'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Clock3, LifeBuoy, ShieldAlert, UsersRound } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function statusLabel(t: (k: string) => string, s: any) {
  const key = `status.${String(s || '').toLowerCase()}`;
  const out = t(key);
  return out === key ? String(s || '').replace(/_/g, ' ') : out;
}

/**
 * Support & pipeline: the operational load that is not visible on the network
 * cards. SLA breaches and open ticket volume are the two NOC metrics that
 * actually drive staffing, and open leads show the sales funnel feeding adds.
 */
export function SupportPipelineCard({ kpis }: { kpis: any }) {
  const t = useT();
  const s = kpis?.support || {};
  const l = kpis?.leads || {};
  const mttr = Number(s.mttr_hours || 0);
  const breached = Number(s.sla_breached || 0);

  return (
    <div className="card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><LifeBuoy /></span>
          <div className="min-w-0">
            <div className="card-title">{t('Support & Pipeline')}</div>
            <div className="card-subtitle">{t('Tickets, SLA & sales leads')}</div>
          </div>
        </div>
        <Link href="/tickets" className="topbar-icon-btn !w-8 !h-8" title={t('CRM & Tickets')}><ArrowUpRight className="w-3.5 h-3.5" /></Link>
      </div>
      <div className="card-body py-4 space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className="text-sm font-bold tabular-nums">{Number(s.open || 0)}</div>
            <div className="text-[9px] text-muted-foreground">{t('Open tickets')}</div>
          </div>
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className="text-sm font-bold tabular-nums text-info">{Number(s.in_progress || 0)}</div>
            <div className="text-[9px] text-muted-foreground">{t('In progress')}</div>
          </div>
          <div className={`rounded-lg border px-2 py-2 ${breached > 0 ? 'border-danger/40 bg-danger/5' : 'border-border/60'}`}>
            <div className={`text-sm font-bold tabular-nums inline-flex items-center gap-1 ${breached > 0 ? 'text-danger' : ''}`}><ShieldAlert className="w-3 h-3" />{breached}</div>
            <div className="text-[9px] text-muted-foreground">{t('SLA breached')}</div>
          </div>
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className="text-sm font-bold tabular-nums inline-flex items-center gap-1"><Clock3 className="w-3 h-3" />{mttr > 0 ? `${mttr}h` : '—'}</div>
            <div className="text-[9px] text-muted-foreground">{t('MTTR · 30d')}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[10.5px] text-muted-foreground">
          <ShieldAlert className="w-3 h-3" />
          {t('{n} resolved tickets', { n: Number(s.resolved || 0) })}
          <span className="text-border">·</span>
          {breached > 0 ? <span className="text-danger font-semibold">{t('SLA breaches need attention')}</span> : <span className="text-success">{t('No SLA breaches')}</span>}
        </div>

        <div className="pt-3 border-t border-border/70">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] text-muted-foreground">{t('Leads by status')}</span>
            <span className="badge badge-secondary inline-flex items-center gap-1"><UsersRound className="w-2.5 h-2.5" />{t('{n} open', { n: Number(l.open || 0) })}</span>
          </div>
          {(l.by_status || []).length ? (
            <div className="flex flex-wrap gap-1.5">
              {(l.by_status || []).slice(0, 8).map((row: any) => (
                <span key={row.status} className="badge badge-outline capitalize">{statusLabel(t, row.status)}: <b className="ml-1 tabular-nums">{row.count}</b></span>
              ))}
            </div>
          ) : <div className="text-[10px] text-muted-foreground">{t('No leads yet.')}</div>}
        </div>
      </div>
    </div>
  );
}
