'use client';

import React, { useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';

export function LiveIndicator({
  updatedAt,
  polling = true,
  onToggle,
  onRefresh,
  refreshing = false,
  label = 'Live',
  staleAfterMs,
}: {
  updatedAt?: Date | null;
  polling?: boolean;
  onToggle?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  label?: string;
  staleAfterMs?: number;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const ageMs = updatedAt ? Math.max(0, Date.now() - updatedAt.getTime()) : null;
  const secs = ageMs === null ? null : Math.floor(ageMs / 1000);
  const text = secs === null
    ? 'not updated yet'
    : secs < 2
      ? 'just now'
      : secs < 60
        ? `${secs}s ago`
        : secs < 3600
          ? `${Math.floor(secs / 60)}m ago`
          : `${Math.floor(secs / 3600)}h ago`;
  const stale = staleAfterMs != null && ageMs != null && ageMs > staleAfterMs;
  const liveColor = !polling ? 'text-muted-foreground' : stale ? 'text-warning' : 'text-[var(--success)]';
  const dotColor = !polling ? 'bg-muted-foreground/50' : stale ? 'bg-warning' : 'bg-[var(--success)]';

  return (
    <div className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">
      <span className={`inline-flex items-center gap-1.5 font-semibold ${liveColor}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor} ${polling && !stale ? 'animate-pulse' : ''}`} />
        {stale ? `${label} · stale` : label}
      </span>
      <span className="font-mono text-[10.5px] whitespace-nowrap" suppressHydrationWarning>updated {text}</span>
      {onToggle ? (
        <button type="button" className="topbar-icon-btn w-7 h-7" onClick={onToggle} title={polling ? 'Pause live updates' : 'Resume live updates'} aria-label={polling ? 'Pause live updates' : 'Resume live updates'}>
          {polling ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
        </button>
      ) : null}
      {onRefresh ? (
        <button type="button" className="topbar-icon-btn w-7 h-7" onClick={onRefresh} title="Refresh now" aria-label="Refresh now" disabled={refreshing}>
          <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      ) : null}
    </div>
  );
}
