'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronDown, Clock3, Database, HardDrive, MemoryStick, Puzzle, Server, Table2, Zap } from 'lucide-react';
import { useT } from '@/lib/use-translation';

function Dot({ ok }: { ok: boolean | null | undefined }) {
  const cls = ok === true ? 'is-good' : ok === false ? 'is-bad' : 'is-warn';
  return <span className={`sys-dot ${cls}`} aria-hidden="true" />;
}

function humanUptime(sec: number) {
  if (!sec && sec !== 0) return '-';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

type Row = { icon: any; label: string; ok: boolean | null | undefined; value: string };

export function SystemStatusCard({ health, apiHealth, diag }: { health: any; apiHealth: any; diag: any }) {
  const t = useT();
  const c = health?.checks || {};
  const mem = c.memory || {};
  const disk = c.disk || {};
  const diskRaw = Number(disk.usedPercent);
  const hasDiskPct = Number.isFinite(diskRaw) && diskRaw > 0;
  const diskPct = hasDiskPct ? diskRaw : 0;
  const heapRaw = Number(mem.heapUsed);
  const hasHeap = !Number.isNaN(heapRaw) && Number(mem.heapTotal) > 0;
  const heapPct = hasHeap ? Math.round((heapRaw / Number(mem.heapTotal)) * 100) : null;

  const core: Row[] = [
    { icon: Server, label: t('API server'), ok: apiHealth?.ok ?? c.api?.ok, value: diag?.env?.node ? `node ${diag.env.node}` : t('running') },
    { icon: Database, label: t('PostgreSQL'), ok: c.db?.ok, value: apiHealth?.dbReady ? t('connected') : '—' },
    { icon: Zap, label: t('Redis cache'), ok: c.redis ? c.redis.ok : null, value: c.redis?.version ? `v${c.redis.version}` : (c.redis ? (c.redis.ok ? t('connected') : t('down')) : t('disabled')) },
    { icon: HardDrive, label: t('Disk'), ok: c.disk ? (hasDiskPct ? diskPct < 95 && c.disk.ok !== false : c.disk.ok) : null, value: hasDiskPct ? `${Math.round(diskPct)}%` : (c.disk ? (c.disk.ok === false ? t('down') : c.disk.ok === true ? t('OK') : '—') : '—') },
  ];
  const more: Row[] = [
    { icon: MemoryStick, label: t('Heap'), ok: heapPct == null ? (mem.ok ?? null) : heapPct < 90, value: heapPct != null ? `${heapPct}%` : (mem.ok === false ? t('down') : mem.ok === true ? t('OK') : '—') },
    { icon: Clock3, label: t('Uptime'), ok: true, value: humanUptime(Number(diag?.uptime_sec || 0)) },
    { icon: Puzzle, label: t('Plugins'), ok: true, value: `${Number(apiHealth?.pluginCount || 0)}` },
    { icon: Table2, label: t('DB tables'), ok: true, value: `${(diag?.tables || []).length}` },
  ];
  const all = [...core, ...more];
  const healthy = all.filter((r) => r.ok !== false).length;
  const failed = all.filter((r) => r.ok === false);
  const diskTone = diskPct > 95 ? 'is-bad' : diskPct > 85 ? 'is-warn' : '';

  return (
    <div className="card deck-card h-full">
      <div className="card-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><Server /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('System pulse')}</h3>
            <div className="card-subtitle">{t('Core platform health')}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`badge ${healthy === all.length ? 'badge-success' : 'badge-warning'}`}>{t('{n}/{total} healthy', { n: healthy, total: all.length })}</span>
          <Link href="/system/health" className="ledger-open" title={t('Diagnostics')} aria-label={t('Diagnostics')}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="sys-body">
        {failed.length > 0 && (
          <div className="sys-alert">
            {t('Degraded: {names}', { names: failed.map((r) => r.label).join(', ') })}
          </div>
        )}
        <div className="sys-list">
          {core.map((r) => (
            <div key={r.label} className="ledger-row">
              <Dot ok={r.ok} />
              <r.icon className="w-3 h-3 text-muted-foreground shrink-0" aria-hidden="true" />
              <span className="ledger-row-label">{r.label}</span>
              <span className="ledger-row-dots" aria-hidden="true" />
              <span className="ledger-row-value">{r.value}</span>
            </div>
          ))}
        </div>

        {diskPct > 0 && (
          <div className="sys-disk">
            <div className="sys-disk-head">
              <span className="inline-flex items-center gap-1"><HardDrive className="w-3 h-3" aria-hidden="true" /> {t('Disk usage')}</span>
              <b>{diskPct}%</b>
            </div>
            <div className="sys-disk-bar"><span className={diskTone} style={{ width: `${Math.min(100, diskPct)}%` }} /></div>
          </div>
        )}

        <details className="sys-more">
          <summary>{t('More platform checks')} <ChevronDown aria-hidden="true" /></summary>
          <div className="sys-list">
            {more.map((r) => (
              <div key={r.label} className="ledger-row">
                <Dot ok={r.ok} />
                <r.icon className="w-3 h-3 text-muted-foreground shrink-0" aria-hidden="true" />
                <span className="ledger-row-label">{r.label}</span>
                <span className="ledger-row-dots" aria-hidden="true" />
                <span className="ledger-row-value">{r.value}</span>
              </div>
            ))}
          </div>
          <Link href="/system/health" className="sys-more-link">{t('Open diagnostics')} <ArrowUpRight aria-hidden="true" /></Link>
        </details>
      </div>
    </div>
  );
}
