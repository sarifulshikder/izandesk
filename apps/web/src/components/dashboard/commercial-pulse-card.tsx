'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Wallet } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

const MIX_COLORS = [
  'var(--primary)', 'var(--success)', 'var(--warning)', 'var(--info)',
  'var(--purple)', 'var(--orange)', 'var(--teal)', 'var(--indigo)',
];

/**
 * Commercial pulse: the money/retention view ISPs are judged on.
 * ARPU and MRR come from active subscribers, churn/net adds from the last
 * 30 days, collection rate from month-to-date invoices vs payments.
 * Rendered as the left half of the shared business-pulse card.
 */
export function CommercialPulseCard({ kpis }: { kpis: any }) {
  const t = useT();
  const c = kpis?.commercial || {};
  const mix = Array.isArray(kpis?.payment_mix) ? kpis.payment_mix : [];
  const churn = Number(c.churn_rate_pct || 0);
  const netAdds = Number(c.net_adds_30d || 0);
  const collectPct = Math.min(100, Math.max(0, Number(c.collection_rate_pct || 0)));
  const mixTotal = mix.reduce((sum: number, m: any) => sum + Number(m.total || 0), 0);

  return (
    <section className="pulse-half" aria-label={t('Commercial Pulse')}>
      <div className="pulse-head">
        <span className="icon-tile pulse-icon"><Wallet aria-hidden="true" /></span>
        <div className="pulse-head-copy">
          <h3 className="pulse-title">{t('Commercial Pulse')}</h3>
          <p className="pulse-sub">{t('ARPU, churn & collection this month')}</p>
        </div>
        <Link href="/reports" className="ledger-open" title={t('Reports & Analytics')} aria-label={t('Reports & Analytics')}>
          <ArrowUpRight aria-hidden="true" />
        </Link>
      </div>

      <div className="pulse-stats">
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('ARPU')}</span>
          <span className="pulse-stat-value">{money(c.arpu)}</span>
          <span className="pulse-stat-hint">{t('Avg bill per active client')}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('MRR')}</span>
          <span className="pulse-stat-value">{money(c.mrr)}</span>
          <span className="pulse-stat-hint">{t('Recurring revenue · active')}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('Churn · 30d')}</span>
          <span className={`pulse-stat-value ${churn > 2 ? 'tone-bad' : 'tone-good'}`}>{churn}%</span>
          <span className="pulse-stat-hint">{t('{n} churned', { n: Number(c.churned_30d || 0) })}</span>
        </div>
        <div className="pulse-stat">
          <span className="pulse-stat-label">{t('Net adds · 30d')}</span>
          <span className={`pulse-stat-value ${netAdds >= 0 ? 'tone-good' : 'tone-bad'}`}>
            {netAdds >= 0 ? '+' : ''}{netAdds}
          </span>
          <span className="pulse-stat-hint">{t('{n} new', { n: Number(c.new_30d || 0) })}</span>
        </div>
      </div>

      <div className="mix-wrap">
        <div className="mix-block">
          <div className="mix-head">
            <span className="mix-title">{t('Collection rate')}</span>
            <span className="mix-total">
              <b className={collectPct >= 90 ? 'tone-good' : collectPct >= 70 ? 'tone-warn' : 'tone-bad'}>{collectPct}%</b>
              {' · '}
              {t('{collected} of {billed} billed', { collected: money(c.collected_mtd), billed: money(c.billed_mtd) })}
            </span>
          </div>
          <div className="q-meter">
            <span
              className={collectPct >= 90 ? 'is-good' : collectPct >= 70 ? 'is-warn' : 'is-bad'}
              style={{ width: `${Math.max(collectPct, 1)}%` }}
            />
          </div>
        </div>

        <div className="mix-block">
          <div className="mix-head">
            <span className="mix-title">{t('Payment mix · this month')}</span>
            {mixTotal > 0 && <span className="mix-total">{money(mixTotal)}</span>}
          </div>
          {mix.length > 0 ? (
            <>
              <div className="mix-bar" role="img" aria-label={t('Payment mix · this month')}>
                {mix.slice(0, 8).map((m: any, i: number) => {
                  const share = mixTotal > 0 ? (Number(m.total || 0) / mixTotal) * 100 : 0;
                  if (share <= 0) return null;
                  return (
                    <span
                      key={m.method || i}
                      className="mix-seg"
                      style={{ width: `${share}%`, background: MIX_COLORS[i % MIX_COLORS.length] }}
                      title={`${String(m.method || '').toUpperCase()} · ${money(m.total)}`}
                    />
                  );
                })}
              </div>
              <div className="mix-legend">
                {mix.slice(0, 8).map((m: any, i: number) => (
                  <span key={m.method || i} className="mix-legend-item">
                    <span className="mix-dot" style={{ background: MIX_COLORS[i % MIX_COLORS.length] }} aria-hidden="true" />
                    <span className="uppercase">{m.method}</span>
                    <b>{money(m.total)}</b>
                  </span>
                ))}
              </div>
            </>
          ) : (
            <span className="mix-total">{t('No payments this month.')}</span>
          )}
        </div>
      </div>
    </section>
  );
}
