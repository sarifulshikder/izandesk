'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  RefreshCw, Plus, Pencil, Trash2, Server, Wifi, Cpu, HardDrive, ArrowDown, ArrowUp,
  Play, X, ShieldCheck, Link2, Globe, Download, ExternalLink, Radio, Gauge, Router,
  Search, AlertCircle, Activity, KeyRound,
} from 'lucide-react';
import { RouterStatusBadge, modeBadge, fmtBps, fmtUptime } from '@/components/routers/friendly';
import { RouterFormModal } from '@/components/routers/router-form-modal';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { SavedViewsBar } from '@/components/ui/saved-views-bar';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

export default function RoutersPage() {
  const { token } = useAuth();
  const searchParams = useSearchParams();
  const [routers, setRouters] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({ online: 0, total: 0, aggRxBps: 0, aggTxBps: 0 });
  const [loading, setLoading] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [modal, setModal] = useState<any | 'new' | null>(null);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<'ALL' | 'API' | 'REST' | 'RADIUS'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ONLINE' | 'OFFLINE' | 'DISABLED'>('ALL');

  // Ops drawers
  const [provLogs, setProvLogs] = useState<any[]>([]);
  const [provLogsBusy, setProvLogsBusy] = useState(false);
  const [sysNotifs, setSysNotifs] = useState<any[]>([]);
  const [driftRows, setDriftRows] = useState<any[]>([]);
  const [driftBusy, setDriftBusy] = useState(false);

  // MikroTik import modal
  const [importRouter, setImportRouter] = useState<any>(null);
  const [importType, setImportType] = useState<string>('ppp-secrets');
  const [importItems, setImportItems] = useState<any[]>([]);
  const [importSelected, setImportSelected] = useState<Record<string, boolean>>({});
  const [importSearch, setImportSearch] = useState('');
  const [importLoading, setImportLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const openNew = useCallback(() => {
    setModal('new');
  }, []);

  useEffect(() => {
    if (searchParams?.get('new') === '1') {
      openNew();
      try { window.history.replaceState(null, '', '/routers'); } catch {}
    }
  }, [searchParams, openNew]);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(t);
  }, [msg]);

  useEffect(() => {
    if (!importRouter) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) setImportRouter(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importRouter, importing]);

  const load = useCallback(async (live = false, silent = false) => {
    if (!token) return;
    if (live) setLivePolling(true); else if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const url = live ? '/api/network/routers' : '/api/network/routers?nopoll=1';
      const r = await apiFetch<{ data: any[]; summary?: any }>(url, {}, token);
      setRouters(r.data || []);
      if (r.summary) setSummary(r.summary);
      setUpdatedAt(new Date());
      if (live) setMsg('Live telemetry refreshed from enabled routers.');
    } catch (e: any) {
      setError(e?.message || 'Failed to load routers');
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLivePolling(false);
    }
  }, [token]);

  useEffect(() => { void load(false); }, [load]);
  useLiveRefresh(() => load(false, true), { intervalMs: 15000, enabled: !!token && !livePaused && !livePolling && !modal });

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(e?.message || 'Action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const del = (rtr: any) => {
    if (!token) return;
    setConfirmAction({ title: 'Delete router?', message: `Delete router "${rtr.name}"? Subscribers assigned to it will lose their router reference.`, onConfirm: () => void runAction(`del-${rtr.id}`, async () => {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}`, { method: 'DELETE' }, token);
      const extra = r?.affected_subscribers ? ` (${r.affected_subscribers} assigned subscriber(s) unlinked)` : '';
      setMsg(`Deleted router ${rtr.name}${extra}.`);
      await load(false);
    }) });
  };

  const testConn = (rtr: any) => {
    if (!token) return;
    void runAction(`test-${rtr.id}`, async () => {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}/test`, { method: 'POST' }, token);
      setMsg(r.message || `Connection OK: ${rtr.name}`);
      await load(false);
    });
  };

  const testSnmp = (rtr: any) => {
    if (!token) return;
    void runAction(`snmp-${rtr.id}`, async () => {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}/snmp-test`, { method: 'POST' }, token);
      setMsg(`${rtr.name}: ${r.message || 'SNMP OK'}`);
    });
  };

  const syncPlanSpeeds = (rtr: any) => {
    if (!token) return;
    void runAction(`speeds-${rtr.id}`, async () => {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}/sync-plan-speeds`, { method: 'POST' }, token);
      setMsg(`${rtr.name}: ${r.found || 0} profile rate-limit(s) found, ${r.updated || 0} package(s) updated.`);
    });
  };

  const provisionWalledGarden = (rtr: any) => {
    if (!token) return;
    void runAction(`wg-${rtr.id}`, async () => {
      const r = await apiFetch<any>('/api/billing/walled-garden/provision-router', { method: 'POST', body: JSON.stringify({ router_id: rtr.id }) }, token);
      setMsg(r.ok ? `Walled-garden redirect rules provisioned on ${rtr.name}. ${r.result?.steps?.redirect?.ok ? 'HTTP redirect ready.' : 'Check steps for details.'}` : (r.message || 'Provisioning completed with notes'));
    });
  };

  const provisionAllWalledGarden = () => {
    if (!token) return;
    setConfirmAction({ title: 'Provision walled garden on all routers?', message: 'Provision walled-garden + expired redirect rules on all enabled API/REST routers?', onConfirm: () => void runAction('wg-all', async () => {
      const r = await apiFetch<any>('/api/billing/walled-garden/provision-all', { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`Provisioned walled-garden rules on ${r.count || 0} router(s).`);
      void loadProvLogs();
    }) });
  };

  const syncRadiusNasAll = () => {
    if (!token) return;
    void runAction('nas-sync', async () => {
      const r = await apiFetch<any>('/api/network/routers/sync-radius-nas', { method: 'POST' }, token);
      const errNote = Array.isArray(r.errors) && r.errors.length ? ` (${r.errors.length} error(s))` : '';
      setMsg(`RADIUS NAS synced: ${r.synced || 0} active, ${r.removed || 0} removed${errNote}.`);
      await load(false);
    });
  };

  const loadDrift = async () => {
    if (!token) return;
    setDriftBusy(true);
    setError(null);
    try {
      const r = await apiFetch<any>('/api/reports/pppoe-drift', {}, token);
      const rows = Array.isArray(r?.data) ? r.data : [];
      setDriftRows(rows);
      if (!rows.length) setMsg('PPPoE drift audit clean — no mismatches found.');
    } catch (e: any) {
      setError(e?.message || 'Failed to load drift report');
    } finally {
      setDriftBusy(false);
    }
  };

  const loadProvLogs = async () => {
    if (!token) return;
    setProvLogsBusy(true);
    try {
      const [r, n] = await Promise.all([
        apiFetch<any>('/api/billing/provision-logs?limit=12', {}, token).catch(() => ({ data: [] })),
        apiFetch<any>('/api/system/notifications?limit=10', {}, token).catch(() => ({ data: [] })),
      ]);
      setProvLogs(Array.isArray(r?.data) ? r.data : []);
      setSysNotifs(Array.isArray(n?.data) ? n.data : []);
    } finally {
      setProvLogsBusy(false);
    }
  };

  const openImport = (rtr: any) => {
    setImportRouter(rtr);
    setImportType('ppp-secrets');
    setImportItems([]);
    setImportSelected({});
    setImportSearch('');
    setImportMsg(null);
    setImportError(null);
  };

  const fetchImportPreview = async () => {
    if (!token || !importRouter) return;
    setImportLoading(true);
    setImportMsg(null);
    setImportError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${importRouter.id}/mikrotik/import-preview?type=${encodeURIComponent(importType)}`, {}, token);
      const items = r.items || [];
      setImportItems(items);
      const sel: Record<string, boolean> = {};
      for (const it of items) { if (!it.exists) sel[it.name] = true; }
      setImportSelected(sel);
      setImportMsg(`Fetched ${items.length} item(s) from ${importRouter.name}. ${items.filter((x: any) => x.exists).length} already exist in IzanDesk (unchecked by default).`);
    } catch (e: any) {
      setImportError(e?.message || 'Failed to fetch from MikroTik');
    } finally {
      setImportLoading(false);
    }
  };

  const toggleImportItem = (name: string) => setImportSelected((s) => ({ ...s, [name]: !s[name] }));
  const selectAllImport = (checked: boolean) => {
    const sel: Record<string, boolean> = { ...importSelected };
    for (const it of visibleImportItems) sel[it.name] = checked;
    setImportSelected(sel);
  };
  const selectNewOnly = () => {
    const sel: Record<string, boolean> = {};
    for (const it of importItems) if (!it.exists) sel[it.name] = true;
    setImportSelected(sel);
  };

  const runImport = async () => {
    if (!token || !importRouter) return;
    const selected = importItems.map((i) => i.name).filter((n) => importSelected[n]);
    if (!selected.length) { setImportError('Select at least one item to import.'); return; }
    if (!selected.length) return;
    setImporting(true);
    setImportError(null);
    setImportMsg(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${importRouter.id}/mikrotik/import`, {
        method: 'POST',
        body: JSON.stringify({ type: importType, selected, options: { skip_existing: true } }),
      }, token);
      setImportMsg(`Import complete: ${r.imported || 0} imported, ${r.skipped || 0} skipped, ${r.failed || 0} failed.${r.note ? ' ' + r.note : ''}`);
      await fetchImportPreview();
      await load(false);
    } catch (e: any) {
      setImportError(e?.message || 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const stats = useMemo(() => ({
    online: routers.filter((r) => String(r.status || '').toUpperCase() === 'ONLINE').length,
    offline: routers.filter((r) => String(r.status || '').toUpperCase() === 'OFFLINE').length,
    total: routers.length,
    apiRest: routers.filter((r) => ['API', 'REST'].includes(String(r.integration_mode || '').toUpperCase())).length,
    radius: routers.filter((r) => String(r.integration_mode || '').toUpperCase() === 'RADIUS').length,
  }), [routers]);

  const filteredRouters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return routers.filter((r) => {
      const m = String(r.integration_mode || 'API').toUpperCase();
      const s = r.is_enabled === false ? 'DISABLED' : String(r.status || 'UNKNOWN').toUpperCase();
      if (modeFilter !== 'ALL' && m !== modeFilter) return false;
      if (statusFilter !== 'ALL' && s !== statusFilter) return false;
      if (q && !`${r.name || ''} ${r.host || ''} ${r.site || ''} ${r.identity || ''} ${r.nas_identifier || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [routers, search, modeFilter, statusFilter]);

  const visibleImportItems = useMemo(() => {
    const q = importSearch.trim().toLowerCase();
    if (!q) return importItems;
    return importItems.filter((it: any) => `${it.name || ''} ${it.profile || ''} ${it.comment || ''} ${it.remote_address || ''}`.toLowerCase().includes(q));
  }, [importItems, importSearch]);

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Network operations · Access layer"
        icon={<Router />}
        title="Routers &amp; NAS gateways"
        subtitle="Direct MikroTik API/REST routers and FreeRADIUS NAS clients — live health, sessions, drift audits, and bulk provisioning. Auto-refreshes every 15 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={updatedAt} polling={!livePaused} onToggle={() => setLivePaused((v) => !v)} onRefresh={() => void load(false, true)} refreshing={refreshing} staleAfterMs={60000} />
            <AutomationShortcut compact label="Automation" category="network" />
            <Link href="/radius" className="btn btn-outline inline-flex items-center gap-1.5"><KeyRound className="w-4 h-4" />RADIUS &amp; NAS</Link>
            <button onClick={() => load(true)} disabled={livePolling} className="btn btn-outline inline-flex items-center gap-1.5" title="Poll routers live for fresh CPU, memory, and traffic">
              <Activity className={`w-4 h-4 ${livePolling ? 'animate-pulse text-primary' : ''}`} />{livePolling ? 'Polling...' : 'Live poll'}
            </button>
            <button onClick={() => load(false)} disabled={loading} className="btn btn-outline inline-flex items-center gap-1.5">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh
            </button>
            <button onClick={openNew} className="btn btn-primary inline-flex items-center gap-1.5"><Plus className="w-4 h-4" />Add router</button>
          </>
        )}
      />

      {error && <ErrorState message={error} onRetry={() => void load(false)} retryLabel="Retry" />}
      {msg && <div className="alert alert-success flex items-center justify-between gap-2" role="status"><span>{msg}</span><button onClick={() => setMsg(null)} className="text-xs underline">Dismiss</button></div>}

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Stat label="Routers online" value={`${stats.online}/${stats.total}`} icon={Server} tone={stats.offline > 0 ? 'warning' : 'success'} />
        <Stat label="API / REST direct" value={stats.apiRest} icon={Link2} tone="info" />
        <Stat label="RADIUS NAS" value={stats.radius} icon={ShieldCheck} tone="purple" href="/radius" />
        <Stat label="Customers online" value={summary.online || 0} icon={Wifi} tone="teal" href="/subscribers/live" />
        <Stat label="Total download" value={fmtBps(summary.aggRxBps || 0)} icon={ArrowDown} tone="info" href="/bandwidth" />
        <Stat label="Total upload" value={fmtBps(summary.aggTxBps || 0)} icon={ArrowUp} tone="indigo" href="/bandwidth" />
      </div>

      <div className="card p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold flex items-center gap-2">
            <Server className="w-4 h-4 text-primary" />All routers &amp; NAS
            <span className="text-xs font-normal text-muted-foreground">({filteredRouters.length} of {routers.length})</span>
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            {stats.radius > 0 && (
              <button onClick={syncRadiusNasAll} disabled={!!busyKey} className="btn btn-outline btn-sm">
                <ShieldCheck className="w-3.5 h-3.5" />{busyKey === 'nas-sync' ? 'Syncing NAS...' : 'Sync RADIUS NAS'}
              </button>
            )}
            <button onClick={loadDrift} disabled={driftBusy} className="btn btn-outline btn-sm">{driftBusy ? 'Loading...' : 'PPPoE Drift Audit'}</button>
            <button onClick={loadProvLogs} disabled={provLogsBusy} className="btn btn-outline btn-sm">{provLogsBusy ? 'Loading...' : 'Provision Logs'}</button>
            <button onClick={provisionAllWalledGarden} disabled={!!busyKey} className="btn btn-outline btn-sm">
              <Globe className="w-3.5 h-3.5" />{busyKey === 'wg-all' ? 'Provisioning...' : 'Provision Walled/Expired (All)'}
            </button>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              className="form-control pl-8 text-xs"
              placeholder="Search name, host, site, identity..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {(['ALL', 'API', 'REST', 'RADIUS'] as const).map((m) => (
              <button key={m} onClick={() => setModeFilter(m)} className={`btn btn-xs ${modeFilter === m ? 'btn-primary' : 'btn-outline'}`}>
                {m === 'ALL' ? 'All modes' : m}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {(['ALL', 'ONLINE', 'OFFLINE', 'DISABLED'] as const).map((s) => (
              <button key={s} onClick={() => setStatusFilter(s)} className={`btn btn-xs ${statusFilter === s ? 'btn-primary' : 'btn-outline'}`}>
                {s === 'ALL' ? 'All statuses' : s.charAt(0) + s.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <SavedViewsBar
            scope="routers"
            currentFilters={{ search, mode: modeFilter, status: statusFilter }}
            onApply={(f) => {
              setSearch(String(f.search ?? ''));
              const m = String(f.mode ?? 'ALL').toUpperCase();
              setModeFilter((['ALL', 'API', 'REST', 'RADIUS'].includes(m) ? m : 'ALL') as any);
              const s = String(f.status ?? 'ALL').toUpperCase();
              setStatusFilter((['ALL', 'ONLINE', 'OFFLINE', 'DISABLED'].includes(s) ? s : 'ALL') as any);
            }}
          />
        </div>

        {driftRows.length > 0 && (
          <div className="rounded-lg border border-border bg-muted/10 p-2">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="text-xs font-semibold">PPPoE drift audit ({driftRows.length})</div>
              <button className="btn btn-ghost btn-xs" onClick={() => setDriftRows([])}>Hide</button>
            </div>
            <div className="space-y-1 max-h-52 overflow-auto">
              {driftRows.map((r: any) => (
                <div key={r.id} className="text-[11px] flex items-center justify-between gap-2 border-b border-border/40 py-1 last:border-0">
                  <div className="min-w-0">
                    <span className={`font-semibold mr-2 ${r.drift_state === 'EXPIRED_ONLINE_UNRESTRICTED' ? 'text-danger' : r.drift_state === 'ACTIVE_ONLINE_WALLED' ? 'text-warning' : 'text-muted-foreground'}`}>{r.drift_state}</span>
                    <span className="text-foreground">{r.full_name}</span> <span className="text-muted-foreground font-mono">{r.username}</span>
                    <span className="text-muted-foreground"> · {r.router_name || '-'} · {r.session_ip || '-'} · {r.suspension_stage || r.status}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Link className="btn btn-outline btn-xs" href={`/subscribers/${r.id}`}>Open</Link>
                    <button
                      className="btn btn-outline btn-xs"
                      disabled={busyKey === `drift-${r.id}`}
                      onClick={() => runAction(`drift-${r.id}`, async () => {
                        await apiFetch(`/api/subscribers/${r.id}/fix-drift`, { method: 'POST', body: JSON.stringify({}) }, token!);
                        setMsg(`Fixed drift for ${r.username || r.full_name}.`);
                        await loadDrift();
                      })}
                    >{busyKey === `drift-${r.id}` ? '...' : 'Fix'}</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {(provLogs.length > 0 || sysNotifs.length > 0) && (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-2">
            {provLogs.length > 0 && (
              <div className="rounded-lg border border-border bg-muted/10 p-2">
                <div className="flex items-center justify-between mb-1">
                  <div className="text-xs font-semibold">Recent provisioning logs</div>
                  <button className="btn btn-ghost btn-xs" onClick={() => setProvLogs([])}>Hide</button>
                </div>
                <div className="space-y-1 max-h-40 overflow-auto">
                  {provLogs.map((l: any) => (
                    <div key={l.id} className="text-[10.5px] text-muted-foreground flex gap-2">
                      <span className="whitespace-nowrap tabular-nums">{new Date(l.created_at).toLocaleString()}</span>
                      <span className="font-medium text-foreground">{l.action}</span>
                      <span className="truncate">{l.reason || ''}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {sysNotifs.length > 0 && (
              <div className="rounded-lg border border-border bg-muted/10 p-2">
                <div className="flex items-center justify-between mb-1">
                  <div className="text-xs font-semibold">System notifications (drift / leak)</div>
                  <button className="btn btn-ghost btn-xs" onClick={() => setSysNotifs([])}>Hide</button>
                </div>
                <div className="space-y-1 max-h-40 overflow-auto">
                  {sysNotifs.map((n: any) => (
                    <div key={n.id} className="text-[10.5px] text-muted-foreground flex gap-2">
                      <span className="whitespace-nowrap tabular-nums">{new Date(n.created_at).toLocaleString()}</span>
                      <span className={`font-medium ${String(n.severity) === 'warning' ? 'text-warning' : 'text-foreground'}`}>{n.type}</span>
                      <span className="truncate">{n.title || n.message || ''}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="space-y-2.5">
          {filteredRouters.map((r) => {
            const m = String(r.integration_mode || 'API').toUpperCase();
            const isDirect = m === 'API' || m === 'REST';
            const displayStatus = r.is_enabled === false ? 'DISABLED' : r.status;
            return (
              <div key={r.id} className="p-3.5 rounded-xl border border-border bg-muted/20 hover:bg-muted/30 transition-colors">
                <div className="flex items-start justify-between gap-3 flex-wrap sm:flex-nowrap">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link href={`/routers/${r.id}`} className="font-semibold hover:text-primary inline-flex items-center gap-1.5 group">
                        {r.name} <ExternalLink className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100" />
                      </Link>
                      <span className={modeBadge(m)}>{m}</span>
                      <RouterStatusBadge status={displayStatus} title={r.last_error || displayStatus} />
                      {m === 'RADIUS' && (
                        <span className={`badge ${r.nas_synced ? 'badge-success' : 'badge-warning'}`}>
                          {r.nas_synced ? 'NAS synced' : 'NAS unsynced'}
                        </span>
                      )}
                      {r.snmp_enabled && <span className="badge badge-teal" title={`SNMP v2c • UDP ${r.snmp_port || 161}`}>SNMP</span>}
                      <span className="text-[10.5px] text-muted-foreground">{r.router_type} {r.ros_version}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                      <span className="font-mono">{r.host}{isDirect && r.api_port ? `:${r.api_port}` : ''}</span>
                      {isDirect && r.rest_port ? <span>• REST {r.rest_port}</span> : null}
                      {m === 'RADIUS' ? <span>• CoA {r.coa_port || 3799}{r.nas_identifier ? ` • NAS ${r.nas_identifier}` : ''}</span> : null}
                      {r.site ? <span>• {r.site}</span> : null}
                      {r.identity ? <span>• ID: {r.identity}</span> : null}
                    </div>
                  </div>
                  <div className="flex gap-1 shrink-0 flex-wrap justify-end">
                    <Link href={`/routers/${r.id}`} className="p-2 rounded-lg hover:bg-muted" title="Open details"><ExternalLink className="w-4 h-4" /></Link>
                    <button onClick={() => testConn(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-muted" title={m === 'RADIUS' ? 'Probe CoA reachability' : 'Test connection'}>
                      {busyKey === `test-${r.id}` ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                    </button>
                    <button onClick={() => testSnmp(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-teal/10 text-teal" title="Test SNMP">
                      {busyKey === `snmp-${r.id}` ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Radio className="w-4 h-4" />}
                    </button>
                    {isDirect && (
                      <>
                        <button onClick={() => syncPlanSpeeds(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-info/10 text-info" title="Sync plan speeds from router">
                          {busyKey === `speeds-${r.id}` ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Gauge className="w-4 h-4" />}
                        </button>
                        <button onClick={() => openImport(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-teal/10 text-teal" title="Import from MikroTik">
                          <Download className="w-4 h-4" />
                        </button>
                        <button onClick={() => provisionWalledGarden(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-warning/10 text-warning" title="Provision walled-garden">
                          {busyKey === `wg-${r.id}` ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                        </button>
                      </>
                    )}
                    <button onClick={() => setModal(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-muted" title="Edit"><Pencil className="w-4 h-4" /></button>
                    <button onClick={() => del(r)} disabled={!!busyKey} className="p-2 rounded-lg hover:bg-danger/10 text-danger" title="Delete"><Trash2 className="w-4 h-4" /></button>
                  </div>
                </div>

                {r.last_error && String(displayStatus).toUpperCase() === 'OFFLINE' && (
                  <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-danger/10 border border-danger/25 text-danger text-[11px] flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span className="break-all">{r.last_error}</span>
                  </div>
                )}

                {isDirect ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2.5 text-xs">
                    <Meter icon={Cpu} label="CPU load" value={r.cpu_load != null ? `${Number(r.cpu_load).toFixed(1)}%` : '—'} />
                    <Meter icon={HardDrive} label="Memory used" value={r.memory_total_mb ? `${Number(r.memory_used_mb || 0).toFixed(0)}/${Number(r.memory_total_mb || 0).toFixed(0)} MB` : '—'} />
                    <Meter icon={ArrowDown} label="Download" value={fmtBps(Number(r.rx_bps || r.agg_rx_bps || 0))} />
                    <Meter icon={ArrowUp} label="Upload" value={fmtBps(Number(r.tx_bps || r.agg_tx_bps || 0))} />
                  </div>
                ) : (
                  <div className="mt-2.5 text-xs p-2 rounded-lg bg-purple/5 border border-purple/20 text-purple inline-flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Centralized AAA/CoA via FreeRADIUS. {!r.nas_synced ? 'Run "Sync RADIUS NAS" to update clients.' : 'NAS entry is synced.'}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 mt-2 text-[11px] text-muted-foreground flex-wrap">
                  <span className="tabular-nums">
                    {Number(r.online_sessions || 0)} online · {Number(r.assigned_subscribers || 0)} assigned · Uptime: {fmtUptime(Number(r.uptime_seconds || 0))} · Last seen: {r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : '-'}
                  </span>
                  <Link href={`/routers/${r.id}`} className="text-primary hover:underline inline-flex items-center gap-1">Open details <ExternalLink className="w-3 h-3" /></Link>
                </div>
              </div>
            );
          })}
          {!filteredRouters.length && (
            <div className="text-sm text-muted-foreground py-8 text-center">
              {routers.length ? 'No routers match your current filter.' : 'No routers yet. Click “Add router” to get started.'}
            </div>
          )}
        </div>
      </div>

      {importRouter && (
        <div
          className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !importing) setImportRouter(null); }}
        >
          <div className="w-full max-w-4xl card my-8">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold">Import from MikroTik</h2>
                <div className="text-xs text-muted-foreground mt-0.5">{importRouter.name} ({importRouter.host}) — PPP/Hotspot users &amp; profiles</div>
              </div>
              <button onClick={() => setImportRouter(null)} disabled={importing} className="p-2 rounded-lg hover:bg-muted" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-3">
              {importError && <div className="alert alert-danger text-xs" role="alert">{importError}</div>}
              {importMsg && <div className="alert alert-success text-xs">{importMsg}</div>}

              <div className="flex flex-col md:flex-row gap-3 md:items-end">
                <label className="block flex-1">
                  <div className="text-xs font-semibold text-muted-foreground mb-1">Import Type</div>
                  <select className="form-select" value={importType} onChange={(e) => { setImportType(e.target.value); setImportItems([]); setImportSelected({}); setImportMsg(null); setImportError(null); }}>
                    <option value="ppp-secrets">PPPoE Users (PPP Secrets → Subscribers)</option>
                    <option value="ppp-profiles">PPPoE Packages (PPP Profiles → Bandwidth Packages)</option>
                    <option value="hotspot-users">Hotspot Users (→ Subscribers, HOTSPOT)</option>
                    <option value="hotspot-profiles">Hotspot Profiles (→ Bandwidth Packages)</option>
                  </select>
                </label>
                <div className="flex gap-2">
                  <button onClick={fetchImportPreview} disabled={importLoading} className="btn btn-outline">
                    <RefreshCw className={`w-4 h-4 ${importLoading ? 'animate-spin' : ''}`} />{importLoading ? 'Fetching...' : 'Fetch from Router'}
                  </button>
                  <button onClick={runImport} disabled={importing || !importItems.length} className="btn btn-primary">
                    <Download className="w-4 h-4" />{importing ? 'Importing...' : 'Import Selected'}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-border overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-muted/30 border-b border-border text-xs">
                  <div className="flex items-center gap-3 flex-wrap">
                    <label className="inline-flex items-center gap-2">
                      <input type="checkbox" checked={visibleImportItems.length > 0 && visibleImportItems.every((i) => importSelected[i.name])} onChange={(e) => selectAllImport(e.target.checked)} />
                      Select visible
                    </label>
                    <button type="button" onClick={selectNewOnly} className="btn btn-outline btn-xs">Select new only</button>
                    <span className="text-muted-foreground">{Object.values(importSelected).filter(Boolean).length} selected / {importItems.length} fetched</span>
                  </div>
                  <div className="relative min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                    <input className="form-control pl-7 py-1 text-xs" placeholder="Filter preview..." value={importSearch} onChange={(e) => setImportSearch(e.target.value)} />
                  </div>
                </div>
                <div className="max-h-[420px] overflow-auto">
                  <table className="table table-hover text-xs mobile-card-table">
                    <thead className="sticky top-0 bg-card text-muted-foreground uppercase border-b border-border">
                      <tr>
                        <th className="text-left py-2 px-3 w-10"></th>
                        <th className="text-left py-2 px-3">Name / Username</th>
                        <th className="text-left py-2 px-3">Profile / Service</th>
                        <th className="text-left py-2 px-3">Details</th>
                        <th className="text-left py-2 px-3">State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleImportItems.map((it: any) => (
                        <tr key={it.name} className="border-b border-border/50 hover:bg-muted/20">
                          <td data-label="Select" className="py-2 px-3"><input type="checkbox" checked={!!importSelected[it.name]} onChange={() => toggleImportItem(it.name)} /></td>
                          <td data-label="Name / Username" className="py-2 px-3"><div className="font-mono font-medium text-foreground">{it.name}</div>{it.comment ? <div className="text-muted-foreground truncate max-w-[220px]">{it.comment}</div> : null}</td>
                          <td data-label="Profile / Service" className="py-2 px-3">{it.profile || '-'} {it.service ? <span className="text-muted-foreground">({it.service})</span> : null}{it.rate_limit ? <div className="text-teal">{it.rate_limit}</div> : null}</td>
                          <td data-label="Details" className="py-2 px-3 text-muted-foreground">
                            {it.remote_address ? <div>remote: {it.remote_address}</div> : null}
                            {it.caller_id || it.mac_address ? <div>mac/caller: {it.caller_id || it.mac_address}</div> : null}
                            {it.address_pool ? <div>pool: {it.address_pool}</div> : null}
                          </td>
                          <td data-label="State" className="py-2 px-3">
                            <div className="flex flex-wrap gap-1">
                              {it.disabled ? <span className="badge badge-warning">disabled</span> : <span className="badge badge-success">enabled</span>}
                              {it.exists ? <span className="badge badge-info">exists</span> : <span className="badge badge-secondary">new</span>}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {!visibleImportItems.length && (
                        <tr><td colSpan={5} className="py-10 text-center text-muted-foreground">
                          {importLoading ? 'Fetching from MikroTik...' : importItems.length ? 'No preview rows match your filter.' : 'No items loaded. Choose a type and click "Fetch from Router".'}
                        </td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
              <button onClick={() => setImportRouter(null)} disabled={importing} className="btn btn-outline">Close</button>
            </div>
          </div>
        </div>
      )}

      {modal && token && (
        <RouterFormModal
          token={token}
          initial={modal}
          onClose={() => setModal(null)}
          onSaved={async (saved) => {
            const warn = Array.isArray(saved?.warnings) && saved.warnings.length ? ` Warning: ${saved.warnings.join('; ')}` : '';
            setMsg(`${modal === 'new' ? 'Added' : 'Updated'} router ${saved?.name || ''}.${warn}`);
            setModal(null);
            await load(false);
          }}
        />
      )}
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a = confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}

function Stat({ label, value, icon: Icon, tone = 'primary', href }: { label: string; value: React.ReactNode; icon: any; tone?: string; href?: string }) {
  const inner = (
    <>
      <span className="dash-stat-icon"><Icon /></span>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value">{value}</span>
      </span>
    </>
  );
  return href ? <Link href={href} className={`dash-stat dash-stat-${tone}`} title={label}>{inner}</Link> : <div className={`dash-stat dash-stat-${tone}`}>{inner}</div>;
}

function Meter({ icon: Icon, label, value }: { icon: any; label: string; value: string }) {
  return (
    <div className="px-2.5 py-2 rounded-lg bg-muted/35 border border-border/60">
      <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-[0.1em] text-muted-foreground"><Icon className="w-3 h-3" />{label}</div>
      <div className="font-semibold text-foreground text-[11px] tabular-nums mt-1">{value}</div>
    </div>
  );
}
