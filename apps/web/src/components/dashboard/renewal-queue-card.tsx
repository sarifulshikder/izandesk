'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, CalendarDays, CheckCircle2, MessageSquare, Activity, CreditCard } from 'lucide-react';
import { useT } from '@/lib/use-translation';
import { sendSmsMessage } from '@/lib/messaging';
import { useToast } from '@/components/ui/toast';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

function expiryLabel(value: any, timezone: string) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: timezone });
}

function money(value: any) {
  return `৳${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export function RenewalQueueCard({ renewals, total, days = 7, timezone = 'Asia/Dhaka', token }: { renewals: any[]; total?: number; days?: number; timezone?: string; token?: string | null }) {
  const router = useRouter();
  const t = useT();
  const toast = useToast();
  const [smsTarget, setSmsTarget] = useState<any | null>(null);
  const [renewTarget, setRenewTarget] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  const sendReminder = async () => {
    if (!token || !smsTarget?.phone) { toast.error(t('No phone number available for this subscriber')); return; }
    setBusy(true);
    try {
      const body = `Dear ${smsTarget.full_name || 'Customer'}, your internet package${smsTarget.package_name ? ` (${smsTarget.package_name})` : ''} is due for renewal. Please pay ${money(smsTarget.monthly_bill || 0)} to keep service active.`;
      const out = await sendSmsMessage({
        to: smsTarget.phone,
        body,
        relatedType: 'SUBSCRIBER',
        relatedId: smsTarget.id,
        requireEnabled: false,
      }, token);
      if (out.simulated) {
        toast.warning(t('Reminder SMS simulated — provider is not configured, nothing was sent.'));
      } else {
        toast.success(t('Reminder SMS sent'));
      }
      setSmsTarget(null);
    } catch (e: any) {
      toast.error(e?.message || t('Failed to send reminder SMS'));
    } finally { setBusy(false); }
  };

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
            <div key={subscriber.id} className="q-row !items-start">
              <Link href={`/subscribers/${subscriber.id}`} className="q-main min-w-0 flex-1">
                <div className="q-title">{subscriber.full_name || subscriber.username || subscriber.client_code}</div>
                <div className="q-sub" title={detail}>{detail}</div>
              </Link>
              <div className="flex flex-col items-end gap-1.5 shrink-0">
                <span className={`q-badge ${daysLeft <= 1 ? 'is-bad' : 'is-warn'}`}>{timing}</span>
                <div className="flex items-center gap-1">
                  <button type="button" className="btn btn-ghost btn-sm h-6 px-1.5 text-[10px]" title={t('Send reminder SMS')} onClick={() => setSmsTarget(subscriber)}><MessageSquare className="w-3 h-3" /></button>
                  <button type="button" className="btn btn-ghost btn-sm h-6 px-1.5 text-[10px]" title={t('One-Click Renew')} onClick={() => setRenewTarget(subscriber)}><CreditCard className="w-3 h-3" /></button>
                  <Link href={`/subscribers/${subscriber.id}/live`} className="btn btn-ghost btn-sm h-6 px-1.5 text-[10px]" title={t('Open Live Diagnostics')}><Activity className="w-3 h-3" /></Link>
                </div>
              </div>
            </div>
          );
        }) : (
          <div className="q-empty">
            <CheckCircle2 aria-hidden="true" />
            <span>{t('No renewals due in the next {days} days.', { days })}</span>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!smsTarget}
        title={t('Send renewal reminder SMS')}
        message={smsTarget ? t('Send a renewal reminder to {name} ({phone})?', { name: smsTarget.full_name || smsTarget.client_code, phone: smsTarget.phone || t('no phone') }) : undefined}
        confirmLabel={t('Send SMS')}
        tone="primary"
        busy={busy}
        onConfirm={() => void sendReminder()}
        onCancel={() => setSmsTarget(null)}
      />

      <ConfirmDialog
        open={!!renewTarget}
        title={t('Renew subscriber')}
        message={renewTarget ? t('Open billing collection for {name} to record payment and renew service.', { name: renewTarget.full_name || renewTarget.client_code }) : undefined}
        confirmLabel={t('Open collection')}
        tone="primary"
        onConfirm={() => { if (renewTarget) router.push(`/billing?subscriber_id=${encodeURIComponent(renewTarget.id)}`); }}
        onCancel={() => setRenewTarget(null)}
      />
    </div>
  );
}
