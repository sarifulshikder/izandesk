'use client';

import React, { useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';

export function LiveIndicator({
  updatedAt,
  polling = true,
  onToggle,
  onRefresh,
  label = 'Live',
}: {
  updatedAt?: Date | null;
  polling?: boolean;
  onToggle?: () => void;
  onRefresh?: () => void;
  label?: string;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = updatedAt ? Math.max(0, Math.floor((Date.now() - updatedAt.getTime()) / 1000)) : null;
  const text = secs === null ? 'not updated yet' : secs < 2 ? 'just now' : `${secs}s ago`;

  return (
    <div className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">
      <span className={`inline-flex items-center gap-1.5 font-semibold ${polling ? 'text-[var(--success)]' : 'text-muted-foreground'}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${polling ? 'bg-[var(--success)] animate-pulse' : 'bg-muted-foreground/50'}`} />
        {label}
      </span>
      <span className="font-mono text-[10.5px]">updated {text}</span>
      {onToggle ? (
        <button type="button" className="topbar-icon-btn w-7 h-7" onClick={onToggle} title={polling ? 'Pause live updates' : 'Resume live updates'} aria-label={polling ? 'Pause live updates' : 'Resume live updates'}>
          {polling ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
        </button>
      ) : null}
      {onRefresh ? (
        <button type="button" className="topbar-icon-btn w-7 h-7" onClick={onRefresh} title="Refresh now" aria-label="Refresh now">
          <RefreshCw className="w-3 h-3" />
        </button>
      ) : null}
    </div>
  );
}
