'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Banknote } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

const CHART_W = 300;
const CHART_H = 120;
const PAD_X = 6;
const PAD_TOP = 8;
const PAD_BOTTOM = 4;

function plotPoints(values: number[], max: number) {
  const n = values.length;
  const usableW = CHART_W - PAD_X * 2;
  const baseY = CHART_H - PAD_BOTTOM;
  const span = baseY - PAD_TOP;
  return values.map((value, i) => ({
    x: PAD_X + (n <= 1 ? usableW / 2 : (i * usableW) / (n - 1)),
    y: baseY - (max > 0 ? Math.min(1, value / max) * span : 0),
  }));
}

function linePath(points: { x: number; y: number }[]) {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}

export function RevenueSnapshotCard({ billing, trend = [], activeSubscribers = 0, kpis }: { billing: any; trend?: any[]; activeSubscribers?: number; kpis?: any }) {
  const t = useT();
  const b = billing || {};
  const bill = Number(b.monthlyBillGenerated || 0);
  const collected = Number(b.thisMonthCollections || 0);
  const outstanding = Number(b.totalDueOutstanding || 0);
  const pct = bill > 0 ? Math.min(100, Math.round((collected / bill) * 100)) : (collected > 0 ? 100 : 0);
  const pctClass = pct >= 90 ? 'is-good' : pct >= 70 ? 'is-warn' : 'is-bad';
  const gap = Math.max(0, bill - collected);
  const arpu = activeSubscribers > 0 ? collected / activeSubscribers : 0;
  const prevCollected = Number((kpis as any)?.revenue?.prev_month_collections || 0);
  const arpuDelta = prevCollected > 0 && activeSubscribers > 0 ? (((collected - prevCollected) / prevCollected) * 100) : null;
  const ringR = 18;
  const ringC = 2 * Math.PI * ringR;
  const ringOffset = ringC * (1 - pct / 100);

  const collectedWidth = bill > 0 ? Math.min(100, (collected / bill) * 100) : 0;
  const dueWidth = bill > 0 ? Math.max(0, Math.min(100 - collectedWidth, (outstanding / bill) * 100)) : 0;
  const barCollected = Math.max(0, collectedWidth - 0.6);
  const barDue = Math.max(0, dueWidth - 0.6);

  const trendRows = Array.isArray(trend) ? trend : [];
  const trendMax = Math.max(1, ...trendRows.map((row: any) => Math.max(Number(row.generated || 0), Number(row.collected || 0))));
  const genPts = plotPoints(trendRows.map((row: any) => Number(row.generated || 0)), trendMax);
  const colPts = plotPoints(trendRows.map((row: any) => Number(row.collected || 0)), trendMax);
  const baseY = CHART_H - PAD_BOTTOM;
  const genLine = genPts.length ? linePath(genPts) : '';
  const colLine = colPts.length ? linePath(colPts) : '';
  const genArea = genPts.length > 1
    ? `${genLine} L${genPts[genPts.length - 1].x.toFixed(1)},${baseY} L${genPts[0].x.toFixed(1)},${baseY} Z`
    : '';
  const colArea = colPts.length > 1
    ? `${colLine} L${colPts[colPts.length - 1].x.toFixed(1)},${baseY} L${colPts[0].x.toFixed(1)},${baseY} Z`
    : '';

  return (
    <div className="card deck-card deck-ops-wide h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><Banknote /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Revenue Snapshot')}</h3>
            <div className="card-subtitle">{t('Billing, collection, and receivables')}</div>
          </div>
        </div>
        <Link href="/billing" className="ledger-open" title={t('Open')} aria-label={`${t('Open')} ${t('Revenue Snapshot')}`}>
          <ArrowUpRight aria-hidden="true" />
        </Link>
      </div>

      <div className="rev-body">
        <div className="rev-top">
          <div className="rev-headline">
            <span className="rev-value">{money(collected)}</span>
            <span className="rev-caption">{t('collected of {billed}', { billed: money(bill) })}</span>
            <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
              <span>{t('ARPU')} <b className="text-foreground font-mono">{money(arpu)}</b></span>
              {arpuDelta !== null && (
                <span className={`font-mono font-semibold ${arpuDelta >= 0 ? 'text-success' : 'text-danger'}`}>{arpuDelta >= 0 ? '+' : ''}{arpuDelta.toFixed(1)}%</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative w-12 h-12 shrink-0" title={`${pct}% collected`}>
              <svg viewBox="0 0 44 44" className="w-12 h-12 -rotate-90">
                <circle cx="22" cy="22" r={ringR} fill="none" stroke="var(--muted)" strokeWidth="4" />
                <circle cx="22" cy="22" r={ringR} fill="none" stroke="var(--success)" strokeWidth="4" strokeLinecap="round" strokeDasharray={ringC} strokeDashoffset={ringOffset} />
              </svg>
              <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold font-mono">{pct}%</span>
            </div>
            <span className={`rev-pct ${pctClass}`}>{t('{pct}% collected', { pct })}</span>
          </div>
        </div>

        <div className={`rev-gap ${gap > 0 ? 'is-open' : 'is-clear'}`}>
          <div className="rev-gap-main">
            <span className="rev-gap-label">{t('Collection gap')}</span>
            <strong>{money(gap)}</strong>
          </div>
          <span className="rev-gap-hint">
            {gap > 0
              ? t('{overdue} overdue invoices · {outstanding} receivables', { overdue: Number(b.overdueInvoices || 0), outstanding: money(outstanding) })
              : t('Nothing left to collect from this cycle')}
          </span>
          <Link href="/collections" className="rev-gap-cta">{t('Work collections')} <ArrowUpRight aria-hidden="true" /></Link>
        </div>

        <div className="rev-bar" role="img" aria-label={`${t('Collected')} ${money(collected)} · ${t('Outstanding')} ${money(outstanding)}`}>
          {barCollected > 0 && <span className="rev-bar-collected" style={{ width: `${barCollected}%` }} />}
          {barDue > 0 && <span className="rev-bar-due" style={{ width: `${barDue}%` }} />}
        </div>

        <div className="rev-legend">
          <span><span className="rev-dot" style={{ background: 'var(--info)' }} aria-hidden="true" />{t('Billed')} <b>{money(bill)}</b></span>
          <span><span className="rev-dot" style={{ background: 'var(--success)' }} aria-hidden="true" />{t('Collected')} <b>{money(collected)}</b></span>
          <span><span className="rev-dot" style={{ background: 'var(--warning)' }} aria-hidden="true" />{t('Outstanding')} <b>{money(outstanding)}</b></span>
        </div>

        {trendRows.length > 0 && (
          <div>
            <div className="rev-chart-head">
              <span className="rev-chart-title">{t('Revenue trend · 6 months')}</span>
              <span className="rev-chart-legend">
                <span><span className="rev-dot" style={{ background: 'var(--info)' }} aria-hidden="true" />{t('Billed')}</span>
                <span><span className="rev-dot" style={{ background: 'var(--success)' }} aria-hidden="true" />{t('Collected')}</span>
              </span>
            </div>
            <svg
              className="rev-chart mt-1"
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={t('Six-month billed and collected revenue chart')}
            >
              <defs>
                <linearGradient id="revGenFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--info)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--info)" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="revColFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--success)" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="var(--success)" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[0.25, 0.5, 0.75, 1].map((f) => {
                const y = baseY - f * (baseY - PAD_TOP);
                return (
                  <line
                    key={f}
                    x1={PAD_X}
                    x2={CHART_W - PAD_X}
                    y1={y}
                    y2={y}
                    stroke="var(--border)"
                    strokeWidth="0.6"
                    strokeDasharray="2 3"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {genArea && <path d={genArea} fill="url(#revGenFill)" />}
              {colArea && <path d={colArea} fill="url(#revColFill)" />}
              <path d={genLine} fill="none" stroke="var(--info)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              <path d={colLine} fill="none" stroke="var(--success)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              {genPts.map((p, i) => (
                <circle key={`g${i}`} cx={p.x} cy={p.y} r="2.8" fill="var(--card)" stroke="var(--info)" strokeWidth="1.4" vectorEffect="non-scaling-stroke">
                  <title>{`${trendRows[i]?.label || ''}: Billed ${money(trendRows[i]?.generated || 0)} · Collected ${money(trendRows[i]?.collected || 0)}`}</title>
                </circle>
              ))}
              {colPts.map((p, i) => (
                <circle key={`c${i}`} cx={p.x} cy={p.y} r="2.8" fill="var(--card)" stroke="var(--success)" strokeWidth="1.4" vectorEffect="non-scaling-stroke">
                  <title>{`${trendRows[i]?.label || ''}: Collected ${money(trendRows[i]?.collected || 0)} · Billed ${money(trendRows[i]?.generated || 0)}`}</title>
                </circle>
              ))}
            </svg>
            <div className="rev-months" aria-hidden="true">
              {trendRows.map((row: any, i: number) => (
                <span key={row.month || i} className={i === trendRows.length - 1 ? 'is-current' : ''}>{row.label}</span>
              ))}
            </div>
          </div>
        )}

        <div className="rev-invoices">
          <Link href="/billing/unpaid" className="rev-invoice">
            <span>{t('Unpaid invoices')}</span>
            <b>{Number(b.unpaidInvoices || 0)}</b>
          </Link>
          <Link href="/billing/invoices" className="rev-invoice is-bad">
            <span>{t('Overdue invoices')}</span>
            <b>{Number(b.overdueInvoices || 0)}</b>
          </Link>
        </div>

        <div className="rev-actions">
          <Link href="/collections" className="btn btn-outline btn-sm justify-center">{t('Collections')}</Link>
          <Link href="/billing/invoices" className="btn btn-outline btn-sm justify-center">{t('Invoices')}</Link>
        </div>
      </div>
    </div>
  );
}
