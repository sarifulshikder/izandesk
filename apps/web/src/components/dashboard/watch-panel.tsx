'use client';

import React from 'react';
import Link from 'next/link';
import { Activity, CreditCard, Radio, RefreshCw, Ticket, UserPlus, Wallet } from 'lucide-react';
import { useT } from '@/lib/use-translation';

type QuickAction = { icon: any; label: string; desc: string; href: string };

type WatchPanelProps = {
  loaded: boolean;
  greeting: string;
  firstName: string;
  dateLabel: string;
  company: string;
  apiStatus: boolean | null | undefined;
  apiStatusLabel: string;
  isRefreshing: boolean;
  lastUpdatedAt: Date | null;
  onRefresh: () => void;
  canBilling: boolean;
  canNetwork: boolean;
  roleLabel: string;
  priorityCount: number;
};

export function WatchPanel({
  loaded, greeting, firstName, dateLabel, company,
  apiStatus, apiStatusLabel, isRefreshing, lastUpdatedAt, onRefresh, canBilling, canNetwork,
  roleLabel, priorityCount,
}: WatchPanelProps) {
  const t = useT();
  const statusClass = apiStatus === true ? '' : apiStatus === false ? 'is-bad' : 'is-warn';
  const actions: QuickAction[] = [
    { icon: UserPlus, label: t('Add Client'), desc: t('New subscriber'), href: '/subscribers?new=1' },
    ...(canNetwork ? [{ icon: Activity, label: t('Live Sessions'), desc: t('Who is online'), href: '/subscribers/live' }] : []),
    ...(canBilling ? [{ icon: CreditCard, label: t('Collect Payment'), desc: t('Billing & invoices'), href: '/billing' }] : []),
    ...(canNetwork ? [{ icon: Radio, label: t('OLT / ONU'), desc: t('Fiber health'), href: '/olts' }] : []),
    { icon: Ticket, label: t('Tickets'), desc: t('Support queue'), href: '/tickets' },
  ].slice(0, 5);
  if (actions.length < 5 && canBilling) actions.push({ icon: Wallet, label: t('Reports'), desc: t('Revenue view'), href: '/reports' });

  return (
    <section className="watch-panel watch-panel--compact" aria-label={t('Operations watch')}>
      <div className="watch-top">
        <div className="watch-top-left">
          <span className={`watch-status ${statusClass}`} role="status">
            <span className="watch-status-dot" aria-hidden="true" />
            {apiStatusLabel}
          </span>
          <span className="watch-meta">{dateLabel}</span>
          <span className="watch-meta watch-meta-sep" aria-hidden="true">/</span>
          <span className="watch-meta watch-meta-company"><b>{company}</b></span>
        </div>
        <div className="watch-top-right">
          <span className="watch-sync" aria-live="polite">
            {lastUpdatedAt ? (<><b>{lastUpdatedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</b><span className="watch-sync-extra"> · {t('Auto-refresh every minute')}</span></>) : t('Waiting for first sync')}
          </span>
          <button type="button" onClick={onRefresh} disabled={isRefreshing} aria-busy={isRefreshing} className="watch-refresh">
            <RefreshCw className={isRefreshing ? 'animate-spin' : ''} aria-hidden="true" />
            {isRefreshing ? t('Refreshing…') : t('Refresh')}
          </button>
        </div>
      </div>

      <div className="watch-main watch-main--compact">
        <div className="watch-greeting">
          <p className="watch-eyebrow">{t('IzanDesk control room')} <span className="watch-role">{roleLabel}</span></p>
          <h1 className="watch-title">{greeting}, <em>{firstName}</em>.</h1>
          <p className="watch-copy">{t('A focused command center for billing, network, support, and daily ISP operations.')}</p>
          {loaded && (
            <a href="#action-center" className={`watch-directive ${priorityCount > 0 ? 'is-alert' : 'is-clear'}`}>
              <span className="watch-directive-dot" aria-hidden="true" />
              {priorityCount > 0 ? t('{n} items need your attention', { n: priorityCount }) : t('All priorities clear')}
              <span className="watch-directive-go">{t('Go to action center')} →</span>
            </a>
          )}
        </div>
        <div className="watch-quick watch-quick--hero">
          {actions.map((q) => (
            <Link key={q.href} href={q.href} className="watch-quick-tile">
              <q.icon aria-hidden="true" />
              <span className="watch-quick-label">{q.label}</span>
              <span className="watch-quick-desc">{q.desc}</span>
            </Link>
          ))}
        </div>
      </div>

      {!loaded && (
        <div className="watch-attention">
          <span className="watch-allclear"><Activity aria-hidden="true" style={{width:13,height:13}} />{t('Loading live operations data...')}</span>
        </div>
      )}
    </section>
  );
}
