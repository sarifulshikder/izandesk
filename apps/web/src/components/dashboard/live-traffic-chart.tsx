'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Activity } from 'lucide-react';

function fmtBps(bps: number) {
  const n = Number(bps || 0);
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} Mbps`;
  if (n > 1e3) return `${(n / 1e3).toFixed(1)} Kbps`;
  return `${Math.max(0, n).toFixed(0)} Bps`;
}

const HISTORY_LEN = 30;
type Point = { rx: number; tx: number };

export function LiveTrafficChart({ rx, tx, online }: { rx: number; tx: number; online: number }) {
  const [history, setHistory] = useState<Point[]>(() => Array.from({ length: HISTORY_LEN }, () => ({ rx: 0, tx: 0 })));

  useEffect(() => {
    setHistory((h) => [...h.slice(-(HISTORY_LEN - 1)), { rx: Number(rx || 0), tx: Number(tx || 0) }]);
  }, [rx, tx]);

  const { rxPoints, txPoints, areaPoints, peak } = useMemo(() => {
    const width = 640, height = 150, pad = 8;
    const vals = history.length ? history : [{ rx: 0, tx: 0 }];
    const peakVal = Math.max(1, ...vals.map((v) => Math.max(v.rx, v.tx)));
    const toPts = (key: 'rx' | 'tx') => vals.map((val, idx) => {
      const x = vals.length === 1 ? width : (idx / (vals.length - 1)) * width;
      const y = height - (val[key] / peakVal) * (height - 24) - pad;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return {
      rxPoints: toPts('rx'),
      txPoints: toPts('tx'),
      areaPoints: `0,${height} ${toPts('rx')} ${width},${height}`,
      peak: peakVal,
    };
  }, [history]);

  return (
    <div className="card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><Activity /></span>
          <div className="min-w-0">
            <div className="card-title">Live Throughput</div>
            <div className="card-subtitle">Aggregated sessions · {online} online · 10s poll</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-primary/20 bg-primary-soft">
            <ArrowDown className="w-3 h-3 text-primary" />
            <div className="leading-none">
              <span className="text-[9px] font-mono uppercase font-bold tracking-[0.06em] text-primary/80 block mb-0.5">Down</span>
              <span className="font-mono text-[11px] font-bold text-foreground tabular-nums">{fmtBps(rx)}</span>
            </div>
          </div>
          <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-info/20 bg-info/10">
            <ArrowUp className="w-3 h-3 text-info" />
            <div className="leading-none">
              <span className="text-[9px] font-mono uppercase font-bold tracking-[0.06em] text-info/80 block mb-0.5">Up</span>
              <span className="font-mono text-[11px] font-bold text-foreground tabular-nums">{fmtBps(tx)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="card-body">
        <div className="chart-shell w-full h-[180px] relative overflow-hidden p-2">
          <svg viewBox="0 0 640 150" className="w-full h-full overflow-visible" preserveAspectRatio="none">
            <defs>
              <linearGradient id="trafficGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.24" />
                <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="txStroke" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--info)" stopOpacity="0.55" />
                <stop offset="100%" stopColor="var(--info)" />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map((p) => (
              <line key={p} x1="0" x2="640" y1={150 * p} y2={150 * p} stroke="var(--border)" strokeWidth="0.6" strokeDasharray="3 5" opacity="0.7" />
            ))}
            <polygon points={areaPoints} fill="url(#trafficGradient)" />
            <polyline fill="none" stroke="url(#txStroke)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" points={txPoints} opacity="0.85" />
            <polyline fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={rxPoints} />
          </svg>
          <div className="absolute top-2 left-3 font-mono text-[9.5px] font-bold uppercase tracking-[0.09em] text-muted-foreground">
            Aggregate traffic
          </div>
          <div className="absolute top-2 right-3 text-[10px] font-mono text-muted-foreground tabular-nums">
            peak {fmtBps(peak)}
          </div>
          <div className="absolute bottom-1.5 left-3 right-3 flex items-center justify-between text-[10px] font-mono text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
              live
            </span>
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-[2px] rounded bg-primary" /> RX</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-[2px] rounded bg-info" /> TX</span>
              <span className="opacity-75">5 min</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
