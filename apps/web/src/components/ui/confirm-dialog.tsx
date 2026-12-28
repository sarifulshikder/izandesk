'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

/** Accessible confirmation dialog used instead of native browser confirm. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  requireReason = false,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Why are you doing this?',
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
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  onConfirm: (reason?: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => { if (open) setReason(''); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;
  const reasonOk = !requireReason || reason.trim().length > 0;
  return (
    <div className="fixed inset-0 z-50 modal-backdrop items-center justify-center p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="card palette-panel w-full max-w-sm p-4.5 space-y-3.5 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div className="flex items-start gap-3">
          <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${tone === 'danger' ? 'bg-danger/10 text-danger border-danger/20' : 'bg-primary-soft text-primary border-primary/20'}`}>
            <AlertTriangle className="w-4 h-4" />
          </span>
          <div className="min-w-0 pt-0.5 flex-1">
            <h2 id="confirm-dialog-title" className="font-bold text-[13.5px] leading-tight">{title}</h2>
            {message ? <div className="text-[12px] text-muted-foreground mt-1 leading-relaxed break-words">{message}</div> : null}
          </div>
        </div>
        {requireReason ? (
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-muted-foreground">{reasonLabel}</label>
            <textarea
              className="input min-h-[72px] resize-y text-[12px]"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              disabled={busy}
            />
          </div>
        ) : null}
        <div className="flex justify-end gap-2 pt-1.5 border-t border-border/70">
          <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button type="button" autoFocus={!requireReason} className={`btn btn-sm ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} onClick={() => onConfirm(reason.trim() || undefined)} disabled={busy || !reasonOk}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
