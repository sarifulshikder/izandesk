'use client';

import React, { useId } from 'react';

export function ReviewCard({ title, items }: { title: string; items: [string, any][] }) {
  return <div className="p-4 rounded-xl border border-border bg-muted/20"><div className="font-semibold mb-2 text-sm">{title}</div><div className="space-y-1.5 text-xs">{items.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><span className="text-muted-foreground">{k}</span><span className="text-foreground font-medium text-right break-words">{String(v ?? '-')}</span></div>)}</div></div>;
}

const fieldWrap = 'block';
const labelCls = 'text-xs font-semibold text-muted-foreground mb-1';

export function Input({
  label, value, onChange, type = 'text', placeholder = '', error, hint, disabled = false,
  name, id: idProp, trailing, required = false, autoComplete,
}: {
  label: string; value: any; onChange: (v: string) => void; type?: string; placeholder?: string;
  error?: string; hint?: string; disabled?: boolean; name?: string; id?: string;
  trailing?: React.ReactNode; required?: boolean; autoComplete?: string;
}) {
  const rid = useId();
  const id = idProp || `wiz-${rid.replace(/:/g, '')}`;
  return (
    <label className={fieldWrap} htmlFor={id}>
      <div className={labelCls}>{label}{required ? <span className="text-danger"> *</span> : null}</div>
      <div className="relative">
        <input
          id={id}
          name={name}
          data-field={name}
          type={type}
          value={value ?? ''}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete={autoComplete}
          onChange={e => onChange(e.target.value)}
          className={`form-control w-full text-foreground outline-none focus:border-primary/50 disabled:opacity-60 ${trailing ? 'pr-24' : ''} ${error ? 'border-danger/60' : ''}`}
        />
        {trailing && <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-1">{trailing}</div>}
      </div>
      {hint && !error && <div className="text-[11px] text-muted-foreground mt-1">{hint}</div>}
      {error && <div className="text-[11px] text-danger mt-1">{error}</div>}
    </label>
  );
}

export function Textarea({
  label, value, onChange, placeholder = '', error, hint, rows = 4, disabled = false, name, id: idProp,
}: {
  label: string; value: any; onChange: (v: string) => void; placeholder?: string; error?: string;
  hint?: string; rows?: number; disabled?: boolean; name?: string; id?: string;
}) {
  const rid = useId();
  const id = idProp || `wiz-ta-${rid.replace(/:/g, '')}`;
  return (
    <label className={fieldWrap} htmlFor={id}>
      <div className={labelCls}>{label}</div>
      <textarea
        id={id}
        name={name}
        data-field={name}
        rows={rows}
        value={value ?? ''}
        placeholder={placeholder}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        className={`form-control w-full text-foreground outline-none focus:border-primary/50 disabled:opacity-60 ${error ? 'border-danger/60' : ''}`}
      />
      {hint && !error && <div className="text-[11px] text-muted-foreground mt-1">{hint}</div>}
      {error && <div className="text-[11px] text-danger mt-1">{error}</div>}
    </label>
  );
}

export function Select({
  label, value, onChange, options, error, hint, disabled = false, name, id: idProp, required = false,
}: {
  label: string; value: any; onChange: (v: string) => void; options: any[]; error?: string;
  hint?: string; disabled?: boolean; name?: string; id?: string; required?: boolean;
}) {
  const rid = useId();
  const id = idProp || `wiz-sel-${rid.replace(/:/g, '')}`;
  const opts = options.map((o: any) => typeof o === 'string' ? { v: o, l: o } : o);
  return (
    <label className={fieldWrap} htmlFor={id}>
      <div className={labelCls}>{label}{required ? <span className="text-danger"> *</span> : null}</div>
      <select
        id={id}
        name={name}
        data-field={name}
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        className={`form-control w-full text-foreground outline-none focus:border-primary/50 disabled:opacity-60 ${error ? 'border-danger/60' : ''}`}
      >
        {opts.map((o: any) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
      {hint && !error && <div className="text-[11px] text-muted-foreground mt-1">{hint}</div>}
      {error && <div className="text-[11px] text-danger mt-1">{error}</div>}
    </label>
  );
}

export function ComboInput({
  label, value, onChange, options, placeholder = '', disabled = false, error, hint, name, id: idProp,
}: {
  label: string; value: any; onChange: (v: string) => void; options: string[]; placeholder?: string;
  disabled?: boolean; error?: string; hint?: string; name?: string; id?: string;
}) {
  const rid = useId();
  const id = idProp || `wiz-combo-${rid.replace(/:/g, '')}`;
  const listId = `${id}-list`;
  return (
    <label className={fieldWrap} htmlFor={id}>
      <div className={labelCls}>{label}</div>
      <input
        id={id}
        name={name}
        data-field={name}
        list={options.length ? listId : undefined}
        value={value ?? ''}
        placeholder={placeholder || (options.length ? 'Select or type...' : 'Type value...')}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        className={`form-control w-full text-foreground outline-none focus:border-primary/50 disabled:opacity-50 ${error ? 'border-danger/60' : ''}`}
      />
      {options.length > 0 && (
        <datalist id={listId}>
          {options.map((o) => <option key={o} value={o} />)}
        </datalist>
      )}
      {hint && !error && <div className="text-[11px] text-muted-foreground mt-1">{hint}</div>}
      {error && <div className="text-[11px] text-danger mt-1">{error}</div>}
    </label>
  );
}
