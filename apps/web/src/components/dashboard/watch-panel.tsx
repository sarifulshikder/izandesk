'use client';

import React from 'react';
import Link from 'next/link';
import {
  Activity, BellRing, CheckCircle2, CreditCard, Radio, RefreshCw, UserPlus,
} from 'lucide-react';
import { useT } from '@/lib/use-translation';

export type WatchAlert = {
  icon: any;
  label: string;
  href: string;
  count?: number;
  tone?: 'danger' | 'warning';
};

export type WatchVital = {
  icon: any;
  label: string;
  value: string;
  suffix?: string;
  hint: React.ReactNode;
  pct?: number;
  tone?: '' | 'is-warn' | 'is-bad' | 'is-revenue';
  href: string;
};

type WatchPanelProps = {
  loaded: boolean;
  greeting: string;
  firstName: string;
  dateLabel: string;
  company: string;
  apiStatus: boolean | null | undefined;
  apiStatusLabel: string;
  vitals: WatchVital[];
  alerts: WatchAlert[];
  isRefreshing: boolean;
  lastUpdatedAt: Date | null;
  onRefresh: () => void;
};

const QUICK_ACTIONS = [
  { icon: UserPlus, label: 'Add Client', desc: 'New subscriber', href: '/subscribers?new=1' },
  { icon: Activity, label: 'Live Sessions', desc: 'Who is online', href: '/subscribers/live' },
  { icon: CreditCard, label: 'Billing', desc: 'Collect & invoice', href: '/billing' },
  { icon: Radio, label: 'OLT / ONU', desc: 'Fiber health', href: '/olts' },
];

/**
 * Watch panel — the dark command strip at the top of the dashboard.
 * Left: greeting + quick actions. Right: live vitals with meters.
 * Bottom rail: attention chips (or all-clear) built from the alert feed.
 */
export function WatchPanel({
  loaded, greeting, firstName, dateLabel, company,
  apiStatus, apiStatusLabel, vitals, alerts, isRefreshing, lastUpdatedAt, onRefresh,
}: WatchPanelProps) {
  const t = useT();
  const statusClass = apiStatus === true ? '' : apiStatus === false ? 'is-bad' : 'is-warn';
  const hasAlerts = alerts.length > 0;

  return (
    <section className="watch-panel" aria-label={t('Operations watch')}>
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
            {lastUpdatedAt ? (
              <>
                <b>{lastUpdatedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</b>
                <span className="watch-sync-extra"> · {t('Auto-refresh every minute')}</span>
              </>
            ) : (
              t('Waiting for first sync')
            )}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-busy={isRefreshing}
            className="watch-refresh"
          >
            <RefreshCw className={isRefreshing ? 'animate-spin' : ''} aria-hidden="true" />
            {isRefreshing ? t('Refreshing…') : t('Refresh')}
          </button>
        </div>
      </div>

      <div className="watch-main">
        <div className="watch-greeting">
          <h1 className="watch-title">{greeting}, <em>{firstName}</em>.</h1>
          <p className="watch-copy">
            {t('Monitor subscribers, revenue, network health, and today’s actions from one place.')}
          </p>
          <div className="watch-quick">
            {QUICK_ACTIONS.map((q) => (
              <Link key={q.href} href={q.href} className="watch-quick-tile">
                <q.icon aria-hidden="true" />
                <span className="watch-quick-label">{t(q.label)}</span>
                <span className="watch-quick-desc">{t(q.desc)}</span>
              </Link>
            ))}
          </div>
        </div>

        <div className="watch-vitals">
          {loaded && vitals.length > 0 ? vitals.map((v) => (
            <Link key={v.label} href={v.href} className="watch-vital" title={v.label}>
              <span className="watch-vital-label">
                <v.icon aria-hidden="true" />
                {v.label}
              </span>
              <span className="watch-vital-value">
                {v.value}
                {v.suffix ? <small>{v.suffix}</small> : null}
              </span>
              {typeof v.pct === 'number' && (
                <span className={`watch-meter ${v.tone || ''}`} aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, v.pct))}%` }} />
                </span>
              )}
              <span className="watch-vital-note">{v.hint}</span>
            </Link>
          )) : (
            <div className="watch-vital" aria-hidden="true">
              <span className="watch-vital-label"><Activity />{t('Vital signs')}</span>
              <span className="watch-vital-value">—</span>
              <span className="watch-vital-note">{t('Waiting for first sync')}</span>
            </div>
          )}
        </div>
      </div>

      <div className="watch-attention">
        {!loaded ? (
          <span className="watch-allclear">{t('Waiting for first sync')}</span>
        ) : hasAlerts ? (
          <>
            <span className="watch-attn-head">
              <BellRing aria-hidden="true" />
              {t('Needs attention')}
              <span className="watch-attn-count">{alerts.length}</span>
            </span>
            <div className="watch-attn-list">
              {alerts.map((a) => (
                <Link
                  key={a.label}
                  href={a.href}
                  className={`watch-chip watch-chip--${a.tone === 'danger' ? 'danger' : 'warning'}`}
                >
                  <span className="watch-chip-icon"><a.icon aria-hidden="true" /></span>
                  <span>{a.label}</span>
                  {a.count != null && <span className="watch-chip-count">{a.count}</span>}
                </Link>
              ))}
            </div>
          </>
        ) : (
          <>
            <span className="watch-attn-head">
              <CheckCircle2 aria-hidden="true" />
              {t('All clear')}
            </span>
            <span className="watch-allclear">{t('No active alerts across network, fiber and billing.')}</span>
          </>
        )}
      </div>
    </section>
  );
}
