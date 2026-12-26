'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, CheckCircle2 } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function expiryLabel(value: any, timezone: string) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: timezone });
}

function money(value: any) {
  return `৳${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export function RenewalQueueCard({ renewals, total, days = 7, timezone = 'Asia/Dhaka' }: { renewals: any[]; total?: number; days?: number; timezone?: string }) {
  const t = useT();
  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><CalendarDays /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Renewal Queue')}</h3>
            <div className="card-subtitle">{t('Next {days} days · earliest first', { days })}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {Number(total || 0) > 0 && <span className="badge badge-warning">{total}</span>}
          <Link href={`/subscribers?expiring=${days}`} className="ledger-open" title={t('View upcoming renewals')} aria-label={t('View upcoming renewals')}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div className="q-body">
        {renewals.length > 0 ? renewals.slice(0, 4).map((subscriber) => {
          const daysLeft = Number(subscriber.days_left || 0);
          const timing = daysLeft === 0 ? t('Today') : daysLeft === 1 ? t('Tomorrow') : t('{n} days', { n: daysLeft });
          const detail = [
            subscriber.client_code || subscriber.username,
            subscriber.package_name,
            money(subscriber.monthly_bill),
            expiryLabel(subscriber.expiry_date, timezone),
          ].filter(Boolean).join(' · ');
          return (
            <Link key={subscriber.id} href={`/subscribers/${subscriber.id}`} className="q-row">
              <div className="q-main">
                <div className="q-title">{subscriber.full_name || subscriber.username || subscriber.client_code}</div>
                <div className="q-sub" title={detail}>{detail}</div>
              </div>
              <span className={`q-badge ${daysLeft <= 1 ? 'is-bad' : 'is-warn'}`}>{timing}</span>
            </Link>
          );
        }) : (
          <div className="q-empty">
            <CheckCircle2 aria-hidden="true" />
            <span>{t('No renewals due in the next {days} days.', { days })}</span>
          </div>
        )}
      </div>
    </div>
  );
}
