'use client';

import React from 'react';
import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';

type Action = {
  label: string;
  onClick: () => void;
  variant?: 'primary' | 'outline';
};

export function TableSkeleton({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div aria-hidden="true" className="space-y-2 p-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((__, j) => (
            <div key={j} className="skeleton h-3.5" style={{ opacity: 1 - j * 0.08 }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ lines = 4 }: { lines?: number }) {
  return (
    <div aria-hidden="true" className="space-y-2.5 p-3.5">
      <div className="skeleton h-4 w-36" />
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton h-3.5" style={{ width: `${100 - i * 12}%` }} />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: Action;
}) {
  return (
    <div className="empty-state py-8 px-4">
      <div className="empty-panel-icon mb-2.5 mx-auto">
        {icon || <Inbox className="w-4 h-4" />}
      </div>
      <div className="text-[12.5px] font-bold text-foreground">{title}</div>
      {description ? <div className="text-[11.5px] text-muted-foreground mt-1 max-w-md mx-auto leading-relaxed">{description}</div> : null}
      {action ? (
        <button type="button" onClick={action.onClick} className={`btn btn-sm mt-3 ${action.variant === 'outline' ? 'btn-outline' : 'btn-primary'}`}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

export function ErrorState({
  title = 'Could not load data',
  message,
  onRetry,
  retryLabel = 'Retry',
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="alert alert-danger flex items-start justify-between gap-3" role="alert">
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
        <div className="min-w-0">
          <div className="font-bold text-[12.5px]">{title}</div>
          {message ? <div className="text-[11.5px] opacity-90 mt-0.5 break-words">{message}</div> : null}
        </div>
      </div>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="btn btn-outline btn-sm shrink-0">
          <RefreshCw className="w-3.5 h-3.5" />
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2.5 text-[12px] text-muted-foreground p-3.5" role="status" aria-live="polite">
      <span className="w-3.5 h-3.5 rounded-full border-2 border-primary/25 border-t-primary animate-spin" />
      <span>{label}</span>
    </div>
  );
}
