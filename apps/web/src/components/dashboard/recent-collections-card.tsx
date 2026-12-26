'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle2, CreditCard } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(value: any, currency?: string) {
  const amount = Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(currency || 'BDT').toUpperCase() === 'BDT' ? `৳${amount}` : `${currency || ''} ${amount}`.trim();
}

function dateLabel(payment: any, timezone: string) {
  const value = payment.verified_at || payment.created_at;
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: timezone,
  });
}

export function RecentCollectionsCard({ payments, timezone = 'Asia/Dhaka' }: { payments: any[]; timezone?: string }) {
  const t = useT();
  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><CreditCard /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Recent Collections')}</h3>
            <div className="card-subtitle">{t('Latest completed payments')}</div>
          </div>
        </div>
        <Link href="/billing/payments" className="ledger-open" title={t('View all payments')} aria-label={t('View all payments')}>
          <ArrowUpRight aria-hidden="true" />
        </Link>
      </div>
      <div className="q-body">
        {payments.length > 0 ? payments.slice(0, 4).map((payment) => {
          const method = String(payment.method || payment.gateway || '').toUpperCase();
          const detail = [payment.invoice_number || payment.payment_ref, method].filter(Boolean).join(' · ');
          const content = (
            <>
              <span className="q-icon" aria-hidden="true"><CheckCircle2 /></span>
              <div className="q-main">
                <div className="q-title">{payment.full_name || payment.client_code || t('Account payment')}</div>
                <div className="q-sub" title={detail}>{detail}</div>
              </div>
              <div className="q-right">
                <span className="q-amount is-good">+{money(payment.amount, payment.currency)}</span>
                <span className="q-date">{dateLabel(payment, timezone)}</span>
              </div>
            </>
          );
          return payment.subscriber_id ? (
            <Link key={payment.id} href={`/subscribers/${payment.subscriber_id}`} className="q-row">{content}</Link>
          ) : (
            <div key={payment.id} className="q-row">{content}</div>
          );
        }) : (
          <div className="q-empty">
            <CreditCard aria-hidden="true" />
            <span>{t('No completed payments recorded yet.')}</span>
          </div>
        )}
      </div>
    </div>
  );
}
