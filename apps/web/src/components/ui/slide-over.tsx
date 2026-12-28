'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function SlideOver({
  open,
  title,
  description,
  onClose,
  wide = false,
  children,
  footer,
}: {
  open: boolean;
  title: React.ReactNode;
  description?: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return; }
      if (e.key === 'Tab') {
        const root = panelRef.current;
        if (!root) return;
        const focusable = Array.from(root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hasAttribute('disabled'));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => {
      const root = panelRef.current;
      const first = root?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      first?.focus();
    }, 0);
    return () => { document.body.style.overflow = prev; clearTimeout(t); };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'}>
      <div className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" onClick={onClose} />
      <div ref={panelRef} className={`absolute inset-y-0 right-0 w-full ${wide ? 'max-w-3xl' : 'max-w-xl'} bg-card border-l border-border shadow-2xl flex flex-col animate-in`}>
        <div className="px-4 sm:px-5 py-4 border-b border-border flex items-start justify-between gap-3 bg-card/95 backdrop-blur">
          <div className="min-w-0">
            <div className="text-[15px] font-bold leading-tight truncate">{title}</div>
            {description ? <div className="text-[12px] text-muted-foreground mt-1 leading-relaxed">{description}</div> : null}
          </div>
          <button type="button" className="topbar-icon-btn shrink-0" onClick={onClose} aria-label="Close panel"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4">{children}</div>
        {footer ? <div className="px-4 sm:px-5 py-3 border-t border-border bg-card-cap">{footer}</div> : null}
      </div>
    </div>
  );
}
