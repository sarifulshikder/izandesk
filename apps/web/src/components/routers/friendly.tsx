'use client';

import React from 'react';

export function friendlyRouterStatus(status: string | null | undefined): { label: string; cls: string } {
  const s = String(status || 'UNKNOWN').toUpperCase();
  if (s === 'ONLINE') return { label: 'Online', cls: 'badge badge-success' };
  if (s === 'OFFLINE') return { label: 'Offline', cls: 'badge badge-danger' };
  if (s === 'DISABLED') return { label: 'Disabled', cls: 'badge badge-secondary' };
  if (s === 'DEGRADED' || s === 'WARNING') return { label: 'Degraded', cls: 'badge badge-warning' };
  return { label: s === 'UNKNOWN' ? 'Unchecked' : s.charAt(0) + s.slice(1).toLowerCase(), cls: 'badge badge-secondary' };
}

export function RouterStatusBadge({ status, title }: { status: string | null | undefined; title?: string }) {
  const f = friendlyRouterStatus(status);
  return <span className={f.cls} title={title || String(status || 'UNKNOWN')}>{f.label}</span>;
}

export function modeBadge(mode: string | null | undefined): string {
  const v = String(mode || 'API').toUpperCase();
  if (v === 'RADIUS') return 'badge badge-purple';
  if (v === 'REST') return 'badge badge-teal';
  return 'badge badge-info';
}

export function fmtBps(bps: number): string {
  const n = Number(bps || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 Kbps';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} Mbps`;
  return `${(n / 1e3).toFixed(1)} Kbps`;
}

export function fmtUptime(sec: number): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (!s) return '-';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function csvEscape(value: unknown): string {
  const s = value == null ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<unknown>>) {
  const lines = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
