'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Percent, TrendingDown, TrendingUp, UserPlus, Users, Wallet } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

/**
 * Commercial pulse: the money/retention view ISPs are judged on.
 * ARPU and MRR come from active subscribers, churn/net adds from the last
 * 30 days, collection rate from month-to-date invoices vs payments.
 */
export function CommercialPulseCard({ kpis }: { kpis: any }) {
  const t = useT();
  const c = kpis?.commercial || {};
  const mix = kpis?.payment_mix || [];
  const mixMax = Math.max(1, ...mix.map((m: any) => Number(m.total || 0)));
  const churn = Number(c.churn_rate_pct || 0);
  const netAdds = Number(c.net_adds_30d || 0);
  const collectPct = Math.min(100, Math.max(0, Number(c.collection_rate_pct || 0)));

  return (
    <div className="card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><Wallet /></span>
          <div className="min-w-0">
            <div className="card-title">{t('Commercial Pulse')}</div>
            <div className="card-subtitle">{t('ARPU, churn & collection this month')}</div>
          </div>
        </div>
        <Link href="/reports" className="topbar-icon-btn !w-8 !h-8" title={t('Reports & Analytics')}><ArrowUpRight className="w-3.5 h-3.5" /></Link>
      </div>
      <div className="card-body py-4 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[9.5px] uppercase tracking-wide text-muted-foreground flex items-center gap-1"><Users className="w-3 h-3" /> {t('ARPU')}</div>
            <div className="text-lg font-bold tabular-nums mt-0.5">{money(c.arpu)}</div>
            <div className="text-[9px] text-muted-foreground">{t('Avg monthly bill per active client')}</div>
          </div>
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[9.5px] uppercase tracking-wide text-muted-foreground flex items-center gap-1"><Wallet className="w-3 h-3" /> {t('MRR')}</div>
            <div className="text-lg font-bold tabular-nums mt-0.5">{money(c.mrr)}</div>
            <div className="text-[9px] text-muted-foreground">{t('Recurring revenue from active clients')}</div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className={`text-sm font-bold tabular-nums inline-flex items-center gap-1 ${churn > 2 ? 'text-danger' : 'text-success'}`}>
              {churn > 2 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}{churn}%
            </div>
            <div className="text-[9px] text-muted-foreground">{t('Churn · 30d')}</div>
            <div className="text-[8.5px] text-muted-foreground">{t('{n} clients churned', { n: c.churned_30d || 0 })}</div>
          </div>
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className={`text-sm font-bold tabular-nums ${netAdds >= 0 ? 'text-success' : 'text-danger'}`}>{netAdds >= 0 ? '+' : ''}{netAdds}</div>
            <div className="text-[9px] text-muted-foreground">{t('Net adds · 30d')}</div>
            <div className="text-[8.5px] text-muted-foreground">{t('{n} new clients', { n: c.new_30d || 0 })}</div>
          </div>
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <div className={`text-sm font-bold tabular-nums inline-flex items-center gap-1 ${collectPct >= 90 ? 'text-success' : collectPct >= 70 ? 'text-warning' : 'text-danger'}`}><Percent className="w-3 h-3" />{Number(c.collection_rate_pct || 0)}</div>
            <div className="text-[9px] text-muted-foreground">{t('Collection rate')}</div>
            <div className="text-[8.5px] text-muted-foreground">{t('{collected} of {billed} billed', { collected: money(c.collected_mtd), billed: money(c.billed_mtd) })}</div>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1.5">
            <span>{t('Collection progress')}</span><span className="font-mono">{collectPct}%</span>
          </div>
          <div className="progress"><div className={`progress-bar ${collectPct >= 90 ? 'bg-success' : collectPct >= 70 ? 'bg-warning' : 'bg-danger'}`} style={{ width: `${Math.max(collectPct, 1)}%` }} /></div>
        </div>

        <div>
          <div className="text-[10px] text-muted-foreground mb-1.5">{t('Payment mix · this month')}</div>
          {mix.length ? (
            <div className="space-y-1.5">
              {mix.slice(0, 5).map((m: any) => (
                <div key={m.method} className="flex items-center gap-2 text-[10px]">
                  <span className="w-14 shrink-0 truncate text-muted-foreground uppercase">{m.method}</span>
                  <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(2, Math.round((Number(m.total || 0) / mixMax) * 100))}%` }} /></div>
                  <span className="w-20 text-right tabular-nums font-semibold shrink-0">{money(m.total)}</span>
                </div>
              ))}
            </div>
          ) : <div className="text-[10px] text-muted-foreground">{t('No payments this month.')}</div>}
        </div>
      </div>
    </div>
  );
}
