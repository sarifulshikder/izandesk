'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { useT } from '@/lib/use-translation';

type LedgerTone = '' | 'tone-warn' | 'tone-bad' | 'tone-good';

type LedgerRow = {
  label: string;
  value: string;
  small?: string;
  tone?: LedgerTone;
  href: string;
};

type LedgerGroup = {
  index: string;
  title: string;
  href: string;
  rows: LedgerRow[];
};

/**
 * Vital ledger — three hairline-divided groups of dot-leader rows instead of
 * a wall of identical KPI tiles. Every row still links to the same filtered
 * views as before.
 */
export function VitalLedger({ summary, billing, sessions, routers, olts, onus = [], canNetwork = true }: {
  summary: any;
  billing: any;
  sessions: any;
  routers: any[];
  olts: any[];
  onus?: any[];
  canNetwork?: boolean;
}) {
  const t = useT();
  const s = summary || {};
  const b = billing || {};
  const total = Number(s.total || 0);
  const active = Number(s.active || b.activeSubscribers || 0);
  const online = Number(sessions?.online || 0);
  const offline = Number(s.offline ?? Math.max(total - online, 0));
  const routersOnline = (routers || []).filter((r: any) => String(r.status || '').toUpperCase() === 'ONLINE').length;
  const oltsOnline = (olts || []).filter((o: any) => String(o.status || '').toUpperCase() === 'ONLINE').length;
  const criticalOnus = (onus || []).filter((u: any) =>
    String(u.optical_status || '').toUpperCase() === 'CRITICAL' || String(u.status || '').toUpperCase() === 'LOS'
  ).length;

  const suspended = Number(s.suspended || 0);
  const expiredValidity = Number(s.expired_validity ?? s.expired ?? 0);
  const withDue = Number(s.overdue || 0);
  const expiringTomorrow = Number(s.expiring_tomorrow || 0);
  const expiring7 = Number(s.expiring_soon || 0);

  const groups: LedgerGroup[] = [
    {
      index: '01',
      title: t('Subscriber base'),
      href: '/subscribers',
      rows: [
        { label: t('Total Clients'), value: total.toLocaleString(), small: t('clients'), href: '/subscribers' },
        { label: t('Active Lines'), value: active.toLocaleString(), small: t('active'), href: '/subscribers?status=ACTIVE' },
        ...(canNetwork ? [
          { label: t('Online Now'), value: online.toLocaleString(), small: `/ ${total.toLocaleString()}`, href: '/subscribers/live' },
          { label: t('Offline'), value: offline.toLocaleString(), small: `/ ${total.toLocaleString()}`, href: '/subscribers?status=OFFLINE' },
        ] : []),
      ],
    },
    {
      index: '02',
      title: t('Renewal exposure'),
      href: '/subscribers?due=1',
      rows: [
        { label: t('With Due'), value: withDue.toLocaleString(), tone: withDue > 0 ? 'tone-warn' : '', href: '/subscribers?due=1' },
        { label: t('Suspended'), value: suspended.toLocaleString(), tone: suspended > 0 ? 'tone-bad' : '', href: '/subscribers?status=SUSPENDED' },
        { label: t('Expired Validity'), value: expiredValidity.toLocaleString(), tone: expiredValidity > 0 ? 'tone-bad' : '', href: '/subscribers?validity_expired=1' },
        { label: t('Expiring Tomorrow'), value: expiringTomorrow.toLocaleString(), tone: expiringTomorrow > 0 ? 'tone-warn' : '', href: '/subscribers?expiring=tomorrow' },
        { label: t('Expiring · 7 days'), value: expiring7.toLocaleString(), tone: expiring7 > 0 ? 'tone-warn' : '', href: '/subscribers?expiring=7' },
      ],
    },
  ];

  if (canNetwork) {
    groups.push({
      index: '03',
      title: t('Infrastructure'),
      href: '/olts',
      rows: [
        {
          label: t('Critical ONUs'),
          value: criticalOnus.toLocaleString(),
          small: `/ ${onus.length.toLocaleString()}`,
          tone: criticalOnus > 0 ? 'tone-bad' : '',
          href: '/olts?onu_status=CRITICAL_LOS',
        },
        {
          label: t('Routers Online'),
          value: `${routersOnline}/${(routers || []).length}`,
          tone: routers.length ? (routersOnline < routers.length ? 'tone-bad' : 'tone-good') : '',
          href: '/routers',
        },
        {
          label: t('OLTs Online'),
          value: `${oltsOnline}/${(olts || []).length}`,
          tone: olts.length ? (oltsOnline < olts.length ? 'tone-bad' : 'tone-good') : '',
          href: '/olts',
        },
      ],
    });
  }

  return (
    <div
      className={`ledger-board ${groups.length === 2 ? 'ledger-board--two' : ''}`}
      data-testid="dash-kpis"
    >
      {groups.map((g) => (
        <section key={g.index} className="ledger-group" aria-label={g.title}>
          <div className="ledger-head">
            <span className="ledger-index" aria-hidden="true">{g.index}</span>
            <h3 className="ledger-head-title">{g.title}</h3>
            <Link href={g.href} className="ledger-open" aria-label={`${t('Open')} ${g.title}`} title={t('Open')}>
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </div>
          <div className="ledger-rows">
            {g.rows.map((r) => (
              <Link key={r.label} href={r.href} className="ledger-row" title={r.label}>
                <span className="ledger-row-label">{r.label}</span>
                <span className="ledger-row-dots" aria-hidden="true" />
                <span className={`ledger-row-value ${r.tone || ''}`}>
                  {r.value}
                  {r.small ? <small>{r.small}</small> : null}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
