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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="card w-full max-w-sm p-5 space-y-3 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div className="flex items-start gap-3">
          <span className={`mt-0.5 shrink-0 ${tone === 'danger' ? 'text-red-500' : 'text-primary'}`}><AlertTriangle className="w-5 h-5" /></span>
          <div className="min-w-0">
            <h2 id="confirm-dialog-title" className="font-bold text-sm">{title}</h2>
            {message ? <div className="text-xs text-muted-foreground mt-1 break-words">{message}</div> : null}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button type="button" autoFocus className={`btn btn-sm ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
