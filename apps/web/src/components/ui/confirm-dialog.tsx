'use client';

import React, { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';

/** Accessible confirmation dialog used instead of `window.confirm`. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 modal-backdrop items-center justify-center p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="card palette-panel w-full max-w-sm p-4.5 space-y-3.5 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div className="flex items-start gap-3">
          <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${tone === 'danger' ? 'bg-danger/10 text-danger border-danger/20' : 'bg-primary-soft text-primary border-primary/20'}`}>
            <AlertTriangle className="w-4 h-4" />
          </span>
          <div className="min-w-0 pt-0.5">
            <h2 id="confirm-dialog-title" className="font-bold text-[13.5px] leading-tight">{title}</h2>
            {message ? <div className="text-[12px] text-muted-foreground mt-1 leading-relaxed break-words">{message}</div> : null}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1.5 border-t border-border/70">
          <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button type="button" autoFocus className={`btn btn-sm ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
