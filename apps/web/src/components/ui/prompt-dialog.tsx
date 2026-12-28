'use client';

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

type Field = {
  name: string;
  label: string;
  placeholder?: string;
  defaultValue?: string;
  type?: 'text' | 'textarea' | 'number';
  required?: boolean;
};

export function PromptDialog({
  open,
  title,
  description,
  label = 'Value',
  placeholder,
  defaultValue = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  multiline = false,
  fields,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  multiline?: boolean;
  fields?: Field[];
  busy?: boolean;
  onConfirm: (value: string | Record<string, string>) => void;
  onCancel: () => void;
}) {
  const single = !fields || fields.length === 0;
  const [value, setValue] = useState(defaultValue);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setValue(defaultValue);
    const init: Record<string, string> = {};
    (fields || []).forEach((f) => { init[f.name] = f.defaultValue ?? ''; });
    setValues(init);
  }, [open, defaultValue, fields]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;
  const canSubmit = single ? (!false) : (fields || []).every((f) => !f.required || String(values[f.name] || '').trim().length > 0);

  return (
    <div className="fixed inset-0 z-50 modal-backdrop items-center justify-center p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="card palette-panel w-full max-w-md p-4.5 space-y-3.5 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="prompt-dialog-title">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="prompt-dialog-title" className="font-bold text-[13.5px] leading-tight">{title}</h2>
            {description ? <div className="text-[12px] text-muted-foreground mt-1 leading-relaxed">{description}</div> : null}
          </div>
          <button type="button" className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted" onClick={onCancel} disabled={busy} aria-label="Close"><X className="w-4 h-4" /></button>
        </div>

        {single ? (
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-muted-foreground">{label}</label>
            {multiline ? (
              <textarea className="input min-h-[96px] resize-y text-[12px]" value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} disabled={busy} autoFocus />
            ) : (
              <input className="input text-[12px]" value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} disabled={busy} autoFocus
                onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit && !busy) onConfirm(value); }} />
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {(fields || []).map((f) => (
              <div key={f.name} className="space-y-1">
                <label className="text-[11px] font-semibold text-muted-foreground">{f.label}{f.required ? ' *' : ''}</label>
                {f.type === 'textarea' ? (
                  <textarea className="input min-h-[84px] resize-y text-[12px]" value={values[f.name] || ''} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} placeholder={f.placeholder} disabled={busy} />
                ) : (
                  <input className="input text-[12px]" type={f.type || 'text'} value={values[f.name] || ''} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} placeholder={f.placeholder} disabled={busy} />
                )}
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1.5 border-t border-border/70">
          <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !canSubmit} onClick={() => onConfirm(single ? value : values)}>{busy ? 'Working…' : confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
