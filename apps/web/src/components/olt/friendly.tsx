'use client';

import React from 'react';

/**
 * Plain-language signal/status helpers for OLT screens.
 *
 * Non-technical operators should not need to know what Rx/dBm/LOS mean to
 * answer "is this customer's fiber working, and does it need a visit?".
 * Technical values stay visible as secondary detail.
 */

export type SignalTone = 'good' | 'warn' | 'bad' | 'unknown';

/** Map received optical power (dBm) to a 0-5 bar meter. Thresholds mirror
 *  the app's optical_status rules: NORMAL >= -27, WARNING < -27,
 *  CRITICAL <= -30 or >= -8 (too strong is also a fault). */
export function signalBars(rx: number | null | undefined): { bars: number; tone: SignalTone; label: string } {
  if (rx == null || !Number.isFinite(Number(rx))) return { bars: 0, tone: 'unknown', label: 'No signal data yet' };
  const v = Number(rx);
  if (v >= -8) return { bars: 1, tone: 'bad', label: 'Signal too strong' };
  if (v >= -20) return { bars: 5, tone: 'good', label: 'Excellent signal' };
  if (v >= -24) return { bars: 4, tone: 'good', label: 'Good signal' };
  if (v >= -27) return { bars: 3, tone: 'good', label: 'OK signal' };
  if (v >= -30) return { bars: 2, tone: 'warn', label: 'Weak signal' };
  return { bars: 1, tone: 'bad', label: 'Very weak signal' };
}

const TONE_COLOR: Record<SignalTone, string> = {
  good: 'var(--success)',
  warn: 'var(--warning)',
  bad: 'var(--danger)',
  unknown: 'var(--muted-foreground)',
};

export function SignalMeter({ rx, showValue = true }: { rx: number | null | undefined; showValue?: boolean }) {
  const { bars, tone, label } = signalBars(rx);
  const color = TONE_COLOR[tone];
  return (
    <span className="inline-flex items-center gap-1.5" title={`${label}${rx != null ? ` (${rx} dBm)` : ''}`}>
      <span className="inline-flex items-end gap-[2px]" aria-hidden="true">
        {[5, 8, 11, 14, 17].map((h, i) => (
          <span
            key={i}
            style={{ height: h, backgroundColor: i < bars ? color : 'color-mix(in srgb, var(--muted-foreground) 22%, transparent)' }}
            className="w-[3.5px] rounded-[1.5px] inline-block transition-colors"
          />
        ))}
      </span>
      <span className="text-[11px] font-semibold" style={{ color }}>{label}</span>
      {showValue && rx != null && <span className="font-mono text-[10px] text-muted-foreground tabular-nums">{rx} dBm</span>}
    </span>
  );
}

export function friendlyOptical(status: string | null | undefined): { label: string; cls: string; hint: string } {
  const s = String(status || 'UNKNOWN').toUpperCase();
  if (s === 'NORMAL' || s === 'OK' || s === 'GOOD') return { label: 'Signal good', cls: 'badge badge-success', hint: 'Signal strength is in the normal range.' };
  if (s === 'WARNING' || s === 'WARN') return { label: 'Signal weak', cls: 'badge badge-warning', hint: 'Signal is weaker than ideal — worth checking soon.' };
  if (s === 'CRITICAL') return { label: 'Signal problem', cls: 'badge badge-danger', hint: 'Signal is too weak (or too strong) — a technician visit is usually needed.' };
  return { label: 'No signal data', cls: 'badge badge-secondary', hint: 'No optical measurement recorded for this device yet.' };
}

export function OpticalBadge({ status }: { status: string | null | undefined }) {
  const f = friendlyOptical(status);
  return <span className={f.cls} title={`${String(status || 'UNKNOWN')} — ${f.hint}`}>{f.label}</span>;
}

export function friendlyOnuStatus(status: string | null | undefined): { label: string; cls: string } {
  const s = String(status || '').toUpperCase();
  if (s === 'ONLINE') return { label: 'Working', cls: 'badge badge-success' };
  if (s === 'OFFLINE') return { label: 'Not connected', cls: 'badge badge-danger' };
  if (s === 'LOS') return { label: 'No signal', cls: 'badge badge-danger' };
  if (s === 'DISCOVERED') return { label: 'New device', cls: 'badge badge-warning' };
  if (s === 'AUTHORIZED') return { label: 'Activated', cls: 'badge badge-success' };
  if (s === 'DEAUTHORIZED') return { label: 'Removed', cls: 'badge badge-secondary' };
  return { label: s ? s.charAt(0) + s.slice(1).toLowerCase() : 'Unknown', cls: 'badge badge-secondary' };
}

export function OnuStatusBadge({ status }: { status: string | null | undefined }) {
  const f = friendlyOnuStatus(status);
  return <span className={f.cls} title={String(status || '')}>{f.label}</span>;
}
