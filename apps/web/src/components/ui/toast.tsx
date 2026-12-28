'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

type ToastTone = 'success' | 'error' | 'warning' | 'info';
type ToastInput = { tone?: ToastTone; title?: string; message: string; duration?: number; action?: { label: string; onClick: () => void } };
type ToastItem = ToastInput & { id: string; tone: ToastTone; leaving?: boolean };

type ToastCtx = {
  push: (t: ToastInput) => string;
  dismiss: (id: string) => void;
  success: (message: string, opts?: Partial<ToastInput>) => string;
  error: (message: string, opts?: Partial<ToastInput>) => string;
  warning: (message: string, opts?: Partial<ToastInput>) => string;
  info: (message: string, opts?: Partial<ToastInput>) => string;
};

const Ctx = createContext<ToastCtx | null>(null);

const ICON: Record<ToastTone, React.ComponentType<any>> = { success: CheckCircle2, error: XCircle, warning: AlertTriangle, info: Info };
const TONE_CLASS: Record<ToastTone, string> = {
  success: 'border-[var(--success)]/30 bg-[var(--card)]',
  error: 'border-[var(--danger)]/30 bg-[var(--card)]',
  warning: 'border-[var(--warning)]/30 bg-[var(--card)]',
  info: 'border-[var(--primary)]/30 bg-[var(--card)]',
};
const ICON_CLASS: Record<ToastTone, string> = {
  success: 'text-[var(--success)] bg-[var(--success)]/10',
  error: 'text-[var(--danger)] bg-[var(--danger)]/10',
  warning: 'text-[var(--warning)] bg-[var(--warning)]/10',
  info: 'text-[var(--primary)] bg-[var(--primary-soft)]',
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<string, any>>(new Map());

  const dismiss = useCallback((id: string) => {
    const t = timers.current.get(id);
    if (t) { clearTimeout(t); timers.current.delete(id); }
    setItems((prev) => prev.map((x) => x.id === id ? { ...x, leaving: true } : x));
    setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== id)), 180);
  }, []);

  const push = useCallback((input: ToastInput) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const item: ToastItem = { id, tone: input.tone || 'info', duration: input.duration ?? 3800, ...input };
    setItems((prev) => [...prev.slice(-4), item]);
    if (item.duration && item.duration > 0) {
      timers.current.set(id, setTimeout(() => dismiss(id), item.duration));
    }
    return id;
  }, [dismiss]);

  useEffect(() => () => { timers.current.forEach((t) => clearTimeout(t)); timers.current.clear(); }, []);

  const api = useMemo<ToastCtx>(() => ({
    push,
    dismiss,
    success: (message, opts) => push({ ...opts, message, tone: 'success' }),
    error: (message, opts) => push({ ...opts, message, tone: 'error', duration: opts?.duration ?? 5200 }),
    warning: (message, opts) => push({ ...opts, message, tone: 'warning' }),
    info: (message, opts) => push({ ...opts, message, tone: 'info' }),
  }), [push, dismiss]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="fixed z-[70] right-3 sm:right-4 bottom-4 sm:bottom-5 flex flex-col gap-2 w-[min(92vw,360px)] pointer-events-none" aria-live="polite" aria-atomic="false">
        {items.map((item) => {
          const Icon = ICON[item.tone];
          return (
            <div
              key={item.id}
              role={item.tone === 'error' || item.tone === 'warning' ? 'alert' : 'status'}
              className={`pointer-events-auto card border shadow-lg p-3 flex items-start gap-2.5 transition-all duration-200 ${TONE_CLASS[item.tone]} ${item.leaving ? 'opacity-0 translate-y-2' : 'opacity-100 translate-y-0'}`}
            >
              <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${ICON_CLASS[item.tone]}`}><Icon className="w-3.5 h-3.5" /></span>
              <div className="min-w-0 flex-1">
                {item.title ? <div className="text-[12.5px] font-semibold leading-tight">{item.title}</div> : null}
                <div className="text-[12px] text-muted-foreground leading-relaxed break-words">{item.message}</div>
                {item.action ? (
                  <button type="button" className="mt-1.5 text-[11px] font-semibold text-primary hover:underline" onClick={() => { item.action?.onClick(); dismiss(item.id); }}>
                    {item.action.label}
                  </button>
                ) : null}
              </div>
              <button type="button" className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted shrink-0" aria-label="Dismiss" onClick={() => dismiss(item.id)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
