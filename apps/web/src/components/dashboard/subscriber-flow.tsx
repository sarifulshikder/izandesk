'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, ArrowUpRight, GitBranch } from 'lucide-react';
import { useT } from '@/lib/use-translation';

type Stage = {
  id: string;
  label: string;
  value: number;
  pct: number;
  hint: string;
  href: string;
  tone: 'primary' | 'good' | 'info' | 'warn' | 'bad';
};

export function SubscriberFlow({ d, canBilling, canNetwork }: { d: any; canBilling: boolean; canNetwork: boolean }) {
  const t = useT();
  const s = d?.summary || {};
  const total = Number(s.total || 0);
  const active = Number(s.active || 0);
  const online = Number(d?.sessions?.online || 0);
  const expiring = Number(s.expiring_soon || 0) + Number(s.expiring_tomorrow || 0);
  const risk = Number(s.suspended || 0) + Number(s.expired_validity || s.expired || 0) + Number(s.overdue || 0);
  const pct = (n: number) => (total > 0 ? Math.max(0, Math.min(100, Math.round((n / total) * 100))) : 0);

  const stages: Stage[] = [
    { id: 'total', label: t('All accounts'), value: total, pct: 100, hint: t('Provisioned subscribers'), href: '/subscribers', tone: 'primary' },
    { id: 'active', label: t('Active'), value: active, pct: pct(active), hint: t('In good standing'), href: '/subscribers?status=ACTIVE', tone: 'good' },
    ...(canNetwork ? [{ id: 'online', label: t('Online now'), value: online, pct: pct(online), hint: t('Live / last-known sessions'), href: '/subscribers/live', tone: 'info' as const }] : []),
    { id: 'expiring', label: t('Renewal watch'), value: expiring, pct: pct(expiring), hint: t('Expiring in 7 days'), href: '/subscribers?expiring=7', tone: 'warn' },
    ...(canBilling ? [{ id: 'risk', label: t('At risk'), value: risk, pct: pct(risk), hint: t('Due, suspended or expired'), href: '/subscribers?due=1', tone: 'bad' as const }] : []),
  ];

  const offlineGap = Math.max(0, active - online);
  const focusCount = expiring + risk;

  return (
    <div className="card deck-card flow-card">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><GitBranch /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Subscriber flow')}</h3>
            <div className="card-subtitle">{t('Where the base stands right now — click any stage to act')}</div>
          </div>
        </div>
        <span className="deck-band-meta">{t('Total {n} accounts', { n: total.toLocaleString() })}</span>
      </div>
      <div className="flow-track">
        {stages.map((stage, i) => (
          <React.Fragment key={stage.id}>
            {i > 0 && <ArrowRight className="flow-arrow" aria-hidden="true" />}
            <Link href={stage.href} className={`flow-stage flow-stage--${stage.tone}`}>
              <div className="flow-stage-top">
                <span className="flow-stage-label">{stage.label}</span>
                <ArrowUpRight aria-hidden="true" />
              </div>
              <div className="flow-stage-value">{stage.value.toLocaleString()}<small>{stage.pct}%</small></div>
              <div className="flow-stage-meter" aria-hidden="true"><span style={{ width: `${Math.max(stage.value > 0 ? 4 : 0, stage.pct)}%` }} /></div>
              <div className="flow-stage-hint">{stage.hint}</div>
            </Link>
          </React.Fragment>
        ))}
      </div>
      <div className="flow-foot">
        <span>
          {canNetwork && offlineGap > 0
            ? t('{n} active accounts have no live session right now (last-known state)', { n: offlineGap.toLocaleString() })
            : t('Session state updates automatically every minute')}
        </span>
        <span className="flow-foot-cta">
          {focusCount > 0 ? t('{n} accounts in renewal or billing watch', { n: focusCount.toLocaleString() }) : t('No accounts in renewal or billing watch')}
        </span>
      </div>
    </div>
  );
}
