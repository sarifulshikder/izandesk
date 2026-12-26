'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, LifeBuoy, ShieldAlert } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function statusLabel(t: (k: string) => string, s: any) {
  const key = `status.${String(s || '').toLowerCase()}`;
  const out = t(key);
  return out === key ? String(s || '').replace(/_/g, ' ') : out;
}

/**
 * Support & pipeline: the operational load that is not visible on the network
 * cards. SLA breaches and open ticket volume drive staffing, while open leads
 * show the sales funnel feeding adds. Right half of the business-pulse card.
 */
export function SupportPipelineCard({ kpis }: { kpis: any }) {
  const t = useT();
  const s = kpis?.support || {};
  const l = kpis?.leads || {};
  const mttr = Number(s.mttr_hours || 0);
  const breached = Number(s.sla_breached || 0);
  const leadRows = Array.isArray(l.by_status) ? l.by_status : [];

  return (
    <section className="pulse-half" aria-label={t('Support & Pipeline')}>
      <div className="pulse-head">
        <span className="icon-tile pulse-icon pulse-icon--service"><LifeBuoy aria-hidden="true" /></span>
        <div className="pulse-head-copy">
          <h3 className="pulse-title">{t('Support & Pipeline')}</h3>
          <p className="pulse-sub">{t('Tickets, SLA & sales leads')}</p>
        </div>
        <Link href="/tickets" className="ledger-open" title={t('CRM & Tickets')} aria-label={t('CRM & Tickets')}>
          <ArrowUpRight aria-hidden="true" />
        </Link>
      </div>

      <div className="pulse-stats">
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('Open tickets')}</span>
          <span className="pulse-stat-value">{Number(s.open || 0)}</span>
          <span className="pulse-stat-hint">{t('{n} new', { n: Number(s.new_open || 0) })}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('In progress')}</span>
          <span className="pulse-stat-value tone-info">{Number(s.in_progress || 0)}</span>
          <span className="pulse-stat-hint">{t('Being handled')}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('SLA breached')}</span>
          <span className={`pulse-stat-value ${breached > 0 ? 'tone-bad' : 'tone-good'}`}>{breached}</span>
          <span className="pulse-stat-hint">{breached > 0 ? t('Needs review') : t('On target')}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('MTTR · 30d')}</span>
          <span className="pulse-stat-value">{mttr > 0 ? `${mttr}h` : '—'}</span>
          <span className="pulse-stat-hint">{t('Avg close time')}</span>
        </div>
      </div>

      <div className="service-note">
        <ShieldAlert className={breached > 0 ? 'tone-bad' : 'tone-good'} aria-hidden="true" />
        {breached > 0
          ? <span className="tone-bad font-semibold">{t('SLA breaches need attention')}</span>
          : <span className="tone-good font-semibold">{t('No SLA breaches')}</span>}
        <span className="sep" aria-hidden="true">·</span>
        <span>{t('{n} resolved tickets', { n: Number(s.resolved || 0) })}</span>
      </div>

      <div className="lead-wrap">
        <span className="lead-title">{t('Leads by status')}</span>
        {leadRows.length > 0 ? leadRows.slice(0, 8).map((row: any) => (
          <span key={row.status} className="lead-chip">
            <span className="capitalize">{statusLabel(t, row.status)}</span>
            <b>{row.count}</b>
          </span>
        )) : (
          <span className="lead-chip">{t('No leads yet.')}</span>
        )}
        <Link href="/leads" className="q-more ml-auto inline-flex items-center gap-1">
          {t('{n} open', { n: Number(l.open || 0) })}
          <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
