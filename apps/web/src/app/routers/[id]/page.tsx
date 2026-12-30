'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  ArrowLeft, RefreshCw, Play, Activity, Wifi, ShieldCheck, Link2, Globe,
  Network, Users, Signal, Search, Wrench, AlertTriangle, CheckCircle2, Router,
  Pencil, Trash2, Radio, Gauge, Download, AlertCircle, Power,
} from 'lucide-react';
import { RouterStatusBadge, modeBadge, fmtBps, fmtUptime, downloadCsv } from '@/components/routers/friendly';
import { RouterFormModal } from '@/components/routers/router-form-modal';
import { TelemetryChart } from '@/components/charts/telemetry-chart';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

function Stat({ label, value, sub, tone = 'primary' }: { label: string; value: React.ReactNode; sub?: string; tone?: string }) {
  return (
    <div className={`dash-stat dash-stat-${tone}`}>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value text-base tabular-nums">{value}</span>
        {sub ? <span className="dash-stat-hint">{sub}</span> : null}
      </span>
    </div>
  );
}

function KV({ k, v, mono = false }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 border-b border-border/50 last:border-0 text-sm">
      <span className="text-muted-foreground">{k}</span>
      <span className={`font-medium text-right break-all ${mono ? 'font-mono text-xs' : ''}`}>{v ?? '-'}</span>
    </div>
  );
}

export default function RouterDetailPage() {
  const params = useParams<{ id: string }>();
  const nav = useRouter();
  const id = String(params?.id || '');
  const { token } = useAuth();
  const [router, setRouter] = useState<any>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [sessionSummary, setSessionSummary] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [histHours, setHistHours] = useState(24);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);

  // Session filters
  const [sessSearch, setSessSearch] = useState('');
  const [sessStatus, setSessStatus] = useState<'ALL' | 'ONLINE' | 'OFFLINE'>('ALL');

  // PPPoE audit
  const [audit, setAudit] = useState<any | null>(null);
  const [auditBusy, setAuditBusy] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState('');
  const [auditIssueType, setAuditIssueType] = useState<string>('ALL');

  const load = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    try {
      const [r, s, h] = await Promise.all([
        apiFetch<any>(`/api/network/routers/${id}`, {}, token),
        apiFetch<{ data: any[]; summary?: any }>(`/api/network/sessions?nopoll=1&router_id=${encodeURIComponent(id)}&limit=500`, {}, token).catch(() => ({ data: [], summary: null })),
        apiFetch<{ data: any[] }>(`/api/network/routers/${id}/history?hours=${histHours}`, {}, token).catch(() => ({ data: [] })),
      ]);
      setRouter(r);
      setSessions(s.data || []);
      setSessionSummary(s.summary || null);
      setHistory(h.data || []);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Failed to load router');
    } finally {
      setLoading(false);
    }
  }, [token, id, histHours]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [autoRefresh, load]);
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); } }, [msg]);

  const run = async (key: string, label: string, fn: () => Promise<any>) => {
    if (!token || busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      const r = await fn();
      setMsg(typeof r?.message === 'string' ? r.message : label);
      await load();
      return r;
    } catch (e: any) {
      setError(e?.message || `${label} failed`);
    } finally {
      setBusyKey(null);
    }
  };

  const testConn = () => run('test', 'Test complete', () => apiFetch<any>(`/api/network/routers/${id}/test`, { method: 'POST' }, token!));
  const testSnmp = () => run('snmp', 'SNMP probe OK', () => apiFetch<any>(`/api/network/routers/${id}/snmp-test`, { method: 'POST' }, token!));
  const syncPlanSpeeds = () => run('speeds', 'Plan speeds synced', async () => {
    const r = await apiFetch<any>(`/api/network/routers/${id}/sync-plan-speeds`, { method: 'POST' }, token!);
    return { ...r, message: `${r.found || 0} profile rate-limit(s) found, ${r.updated || 0} package(s) updated.` };
  });
  const provisionWalledGarden = () => run('wg', 'Walled-garden provisioned', async () => {
    const r = await apiFetch<any>('/api/billing/walled-garden/provision-router', { method: 'POST', body: JSON.stringify({ router_id: id }) }, token!);
    return { ...r, message: r.ok ? 'Walled-garden redirect rules provisioned.' : (r.message || 'Provisioning completed with notes') };
  });
  const syncRadiusNas = () => run('nas', 'RADIUS NAS sync complete', async () => {
    const r = await apiFetch<any>('/api/network/routers/sync-radius-nas', { method: 'POST' }, token!);
    return { ...r, message: `RADIUS NAS synced: ${r.synced || 0} active, ${r.removed || 0} removed.` };
  });
  const toggleEnabled = () => {
    if (!router) return;
    const next = router.is_enabled === false;
    void run('toggle', next ? 'Router enabled' : 'Router disabled', () =>
      apiFetch<any>(`/api/network/routers/${id}`, { method: 'PUT', body: JSON.stringify({ is_enabled: next }) }, token!),
    );
  };
  const deleteRouter = async () => {
    if (!token || !router || busyKey) return;
    setConfirmAction({ title:'Delete router?', message:`Delete router "${router.name}"? Assigned subscribers will lose their router reference.`, onConfirm: () => { void (async () => {
      setBusyKey('delete');
      setError(null);
      try {
        await apiFetch(`/api/network/routers/${id}`, { method: 'DELETE' }, token);
        nav.push('/routers');
      } catch (e: any) {
        setError(e?.message || 'Delete failed');
        setBusyKey(null);
      }
    })(); } });
  };

  const runPppAudit = async () => {
    if (!token) return;
    setAuditBusy('audit');
    setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(r);
      setAuditIssueType('ALL');
    } catch (e: any) {
      setError(e?.message || 'PPPoE audit failed');
    } finally {
      setAuditBusy(null);
    }
  };

  const fixPpp = async (row: any, action: string) => {
    if (!token) return;
    setAuditBusy(`${action}-${row.username}`);
    setError(null);
    try {
      await apiFetch<any>(`/api/network/routers/${id}/ppp-audit/fix`, { method: 'POST', body: JSON.stringify({ action, username: row.username }) }, token);
      setMsg(`${action.replace(/_/g, ' ').toLowerCase()} completed for ${row.username}.`);
      const fresh = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(fresh);
    } catch (e: any) {
      setError(e?.message || 'Fix failed');
    } finally {
      setAuditBusy(null);
    }
  };

  const pushAllFixable = async () => {
    if (!token || !audit?.rows?.length) return;
    const targets = (audit.rows || []).filter((r: any) => r.subscriber_id && !(r.issues || []).every((i: any) => i.type === 'MISSING_IN_APP' || i.type === 'NO_STATIC_IP'));
    if (!targets.length) { setMsg('No pushable subscriber mismatches found.'); return; }
    setConfirmAction({ title:'Push PPP config?', message:`Push IzanDesk configuration to ${targets.length} subscriber PPP secret(s) on ${router?.name}?`, onConfirm: () => { void (async () => {
      setAuditBusy('bulk-push');
      setError(null);
      let ok = 0;
      let failed = 0;
      try {
        for (const row of targets) {
          try {
            await apiFetch<any>(`/api/network/routers/${id}/ppp-audit/fix`, { method: 'POST', body: JSON.stringify({ action: 'PUSH_TO_ROUTER', username: row.username }) }, token);
            ok++;
          } catch {
            failed++;
          }
        }
        setMsg(`Bulk push done: ${ok} succeeded, ${failed} failed.`);
        const fresh = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
        setAudit(fresh);
      } catch (e: any) {
        setError(e?.message || 'Bulk push failed');
      } finally {
        setAuditBusy(null);
      }
    })(); } });
  };

  const importPpp = async (row: any) => {
    if (!token) return;
    setAuditBusy(`import-${row.username}`);
    setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${id}/mikrotik/import`, { method: 'POST', body: JSON.stringify({ type: 'ppp-secrets', selected: [row.username], options: { skip_existing: true } }) }, token);
      setMsg(`Import ${row.username}: ${r.imported || 0} imported, ${r.skipped || 0} skipped, ${r.failed || 0} failed.`);
      const fresh = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(fresh);
    } catch (e: any) {
      setError(e?.message || 'Import failed');
    } finally {
      setAuditBusy(null);
    }
  };

  const derived = useMemo(() => {
    const online = sessions.filter((s) => s.status === 'ONLINE').length;
    const totalRx = sessions.reduce((a, s) => a + Number(s.rx_bps || 0), 0);
    const totalTx = sessions.reduce((a, s) => a + Number(s.tx_bps || 0), 0);
    return { online, offline: Math.max(0, sessions.length - online), totalRx, totalTx };
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = sessSearch.trim().toLowerCase();
    return sessions.filter((s: any) => {
      if (sessStatus !== 'ALL' && String(s.status || '').toUpperCase() !== sessStatus) return false;
      if (q && !`${s.username || ''} ${s.full_name || ''} ${s.client_code || ''} ${s.ip_address || ''} ${s.mac_address || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [sessions, sessSearch, sessStatus]);

  const filteredAuditRows = useMemo(() => {
    const rows = audit?.rows || [];
    const q = auditFilter.trim().toLowerCase();
    return rows.filter((r: any) => {
      const types: string[] = (r.issues || []).map((i: any) => String(i.type));
      if (auditIssueType !== 'ALL' && !types.includes(auditIssueType)) return false;
      if (q && !`${r.username} ${r.full_name || ''} ${r.client_code || ''} ${types.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [audit, auditFilter, auditIssueType]);

  const exportSessionsCsv = () => {
    downloadCsv(
      `router-${router?.name || id}-sessions.csv`,
      ['Username', 'Full Name', 'Client Code', 'IP', 'MAC', 'RX bps', 'TX bps', 'Mode', 'Status', 'Uptime'],
      filteredSessions.map((s: any) => [s.username, s.full_name, s.client_code, s.ip_address, s.mac_address, s.rx_bps, s.tx_bps, s.provisioning_mode, s.status, s.uptime]),
    );
  };

  const exportAuditCsv = () => {
    downloadCsv(
      `router-${router?.name || id}-ppp-audit.csv`,
      ['Username', 'Subscriber', 'Status', 'Issues', 'Router Profile', 'Router Disabled', 'Router IP', 'Router MAC', 'App Package', 'App Profile', 'App IP', 'App MAC'],
      filteredAuditRows.map((r: any) => [
        r.username, r.full_name || '', r.status || '',
        (r.issues || []).map((i: any) => `${i.type}: ${i.detail}`).join(' | '),
        r.router?.profile || '', r.router ? String(!!r.router.disabled) : '', r.router?.remote_address || '', r.router?.caller_id || '',
        r.app?.package_name || '', r.app?.profile || '', r.app?.ip_address || '', r.app?.mac_address || '',
      ]),
    );
  };

  if (loading && !router) return <div className="p-6 text-sm text-muted-foreground">Loading router...</div>;
  if (!router) return <div className="p-6 space-y-3"><div className="text-danger">{error || 'Router not found'}</div><Link href="/routers" className="text-primary underline">Back to Routers</Link></div>;

  const mode = String(router.integration_mode || 'API').toUpperCase();
  const isDirect = mode === 'API' || mode === 'REST';
  const st = router.stats || {};
  const displayStatus = router.is_enabled === false ? 'DISABLED' : router.status;

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div className="space-y-1">
          <Link href="/routers" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" />Back to Routers</Link>
          <span className="page-eyebrow">Network · Router Detail</span>
          <h1 className="page-title"><span className="page-title-icon"><Router /></span>{router.name}</h1>
          <div className="page-subtitle flex flex-wrap gap-x-3 gap-y-1 items-center">
            <span className={modeBadge(mode)}>{mode}</span>
            <RouterStatusBadge status={displayStatus} title={router.last_error || displayStatus} />
            <span>{router.router_type || 'Router'} {router.ros_version || ''}</span>
            <span>• Address: <span className="font-mono text-foreground">{router.host}</span></span>
            <span>• Site: {router.site || '—'}</span>
          </div>
        </div>
        <div className="page-actions flex-wrap">
          <AutomationShortcut compact category="network" label="Automation" />
          <button onClick={() => setAutoRefresh((v) => !v)} className={`btn btn-sm ${autoRefresh ? 'btn-primary' : 'btn-outline'}`} title="Auto-refresh every 15 seconds">
            <Activity className={`w-3.5 h-3.5 ${autoRefresh ? 'animate-pulse' : ''}`} />{autoRefresh ? 'Live 15s' : 'Auto'}
          </button>
          <button onClick={load} disabled={loading} className="btn btn-outline btn-sm"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          <button onClick={testConn} disabled={!!busyKey} className="btn btn-outline btn-sm"><Play className="w-3.5 h-3.5" />{busyKey === 'test' ? 'Testing...' : 'Test'}</button>
          <button onClick={testSnmp} disabled={!!busyKey} className="btn btn-outline btn-sm"><Radio className="w-3.5 h-3.5" />{busyKey === 'snmp' ? 'Probing...' : 'Test SNMP'}</button>
          {isDirect && (
            <>
              <button onClick={syncPlanSpeeds} disabled={!!busyKey} className="btn btn-outline btn-sm"><Gauge className="w-3.5 h-3.5" />{busyKey === 'speeds' ? 'Syncing...' : 'Sync speeds'}</button>
              <button onClick={provisionWalledGarden} disabled={!!busyKey} className="btn btn-outline btn-sm"><Globe className="w-3.5 h-3.5" />{busyKey === 'wg' ? 'Setting up...' : 'Walled-garden'}</button>
            </>
          )}
          {mode === 'RADIUS' && (
            <button onClick={syncRadiusNas} disabled={!!busyKey} className="btn btn-outline btn-sm"><ShieldCheck className="w-3.5 h-3.5" />{busyKey === 'nas' ? 'Syncing...' : 'Sync NAS'}</button>
          )}
          <button onClick={() => setEditOpen(true)} className="btn btn-outline btn-sm"><Pencil className="w-3.5 h-3.5" />Edit</button>
          <button onClick={toggleEnabled} disabled={!!busyKey} className="btn btn-outline btn-sm">
            <Power className="w-3.5 h-3.5" />{router.is_enabled === false ? 'Enable' : 'Disable'}
          </button>
          <button onClick={deleteRouter} disabled={!!busyKey} className="btn btn-outline btn-sm text-danger border-danger/30 hover:bg-danger/10"><Trash2 className="w-3.5 h-3.5" />Delete</button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success">{msg}</div>}
      {router.last_error && String(displayStatus).toUpperCase() === 'OFFLINE' && (
        <div className="alert alert-danger flex items-start gap-2 text-xs" role="alert">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div><b>Last connection error:</b> <span className="break-all">{router.last_error}</span></div>
        </div>
      )}

      {/* Single KPI Strip (duplicate row removed) */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
        <Stat label="Status" value={<RouterStatusBadge status={displayStatus} />} sub={router.last_seen_at ? `Seen ${new Date(router.last_seen_at).toLocaleString()}` : 'Never checked'} tone={displayStatus === 'ONLINE' ? 'success' : displayStatus === 'OFFLINE' ? 'danger' : 'secondary'} />
        <Stat label="Uptime" value={fmtUptime(Number(router.uptime_seconds || 0))} sub={router.identity || '-'} tone="info" />
        <Stat label="CPU load" value={router.cpu_load != null ? `${Number(router.cpu_load).toFixed(1)}%` : (isDirect ? '—' : 'N/A')} sub={isDirect ? 'Router CPU' : 'RADIUS NAS'} tone="warning" />
        <Stat label="Memory" value={router.memory_total_mb ? `${Number(router.memory_used_mb || 0).toFixed(0)}/${Number(router.memory_total_mb || 0).toFixed(0)} MB` : (isDirect ? '—' : 'N/A')} tone="purple" />
        <Stat label="Download now" value={fmtBps(Number(router.rx_bps || st.agg_rx_bps || derived.totalRx || 0))} sub="Combined RX" tone="teal" />
        <Stat label="Upload now" value={fmtBps(Number(router.tx_bps || st.agg_tx_bps || derived.totalTx || 0))} sub="Combined TX" tone="indigo" />
        <Stat label="Online sessions" value={st.online_sessions ?? sessionSummary?.online ?? derived.online} sub={`${st.total_sessions ?? sessions.length} tracked`} tone="success" />
        <Stat label="Assigned" value={st.assigned_subscribers ?? 0} sub="Subscribers" tone="primary" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-1 space-y-3.5">
          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Activity className="w-4 h-4 text-primary" />Identity &amp; Integration</h2>
            <KV k="Router ID" v={router.id} mono />
            <KV k="Name" v={router.name} />
            <KV k="Integration" v={<span className={modeBadge(mode)}>{mode}</span>} />
            <KV k="Type / Version" v={`${router.router_type || '-'} ${router.ros_version || ''}`} />
            <KV k="Identity" v={router.identity || '-'} />
            <KV k="Board" v={router.board_name || '-'} />
            <KV k="Enabled" v={router.is_enabled === false ? 'No' : 'Yes'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Network className="w-4 h-4 text-primary" />Connectivity &amp; Access</h2>
            <KV k="Host / IP" v={router.host} mono />
            {isDirect ? (
              <>
                <KV k="API Port" v={router.api_port ?? '-'} />
                <KV k="REST Port" v={router.rest_port ?? '-'} />
                <KV k="Username" v={router.username || '-'} />
                <KV k="Password" v={router.has_password ? 'Configured' : 'Missing'} />
                <KV k="Use SSL" v={router.use_ssl ? 'Yes' : 'No'} />
                <KV k="TLS Verify" v={router.tls_verify ? 'Strict CA' : 'Self-signed allowed'} />
              </>
            ) : (
              <>
                <KV k="NAS Identifier" v={router.nas_identifier || '-'} mono />
                <KV k="CoA / PoD Port" v={router.coa_port ?? 3799} />
                <KV k="RADIUS Secret" v={router.has_radius_secret ? 'Configured' : 'Missing'} />
                <KV k="FreeRADIUS NAS" v={<span className={`badge ${router.nas_synced ? 'badge-success' : 'badge-warning'}`}>{router.nas_synced ? 'Synced' : 'Unsynced'}</span>} />
              </>
            )}
            <KV k="SNMP v2c" v={router.snmp_enabled ? `Enabled (UDP ${router.snmp_port || 161})` : 'Disabled'} />
            <KV k="SNMP Community" v={router.has_snmp_community ? 'Configured' : 'Not set'} />
            <KV k="Site" v={router.site || '-'} />
            <KV k="Last Seen" v={router.last_seen_at ? new Date(router.last_seen_at).toLocaleString() : '-'} />
            <KV k="Updated" v={router.updated_at ? new Date(router.updated_at).toLocaleString() : '-'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Signal className="w-4 h-4 text-primary" />Capabilities &amp; Notes</h2>
            <div className="text-xs space-y-2 text-muted-foreground">
              {isDirect ? (
                <>
                  <div className="flex items-start gap-2"><Link2 className="w-4 h-4 mt-0.5 text-primary shrink-0" /><span>Direct RouterOS {mode} provisioning: PPP profiles/secrets, queues, telemetry, and active session polling.</span></div>
                  <div className="flex items-start gap-2"><Globe className="w-4 h-4 mt-0.5 text-primary shrink-0" /><span>Captive / walled-garden redirect rules can be pushed idempotently from this page.</span></div>
                  <div className="flex items-start gap-2"><Users className="w-4 h-4 mt-0.5 text-primary shrink-0" /><span>Use <Link href="/routers" className="text-primary underline">All routers</Link> for MikroTik PPP/Hotspot bulk import.</span></div>
                </>
              ) : (
                <>
                  <div className="flex items-start gap-2"><ShieldCheck className="w-4 h-4 mt-0.5 text-purple shrink-0" /><span>RADIUS NAS: centralized AAA/CoA across RADIUS-enabled routers. Manage all NAS rows on <Link href="/radius" className="text-primary underline">RADIUS &amp; AAA</Link>.</span></div>
                  <div className="flex items-start gap-2"><Globe className="w-4 h-4 mt-0.5 text-purple shrink-0" /><span>Captive/walled-garden firewall/NAT redirect rules must be configured on the NAS device in RADIUS-only mode.</span></div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="xl:col-span-2 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-muted-foreground">Historical Telemetry</span>
            <div className="flex items-center gap-1">
              {[6, 24, 168].map((h) => (
                <button key={h} onClick={() => setHistHours(h)} className={`btn btn-xs ${histHours === h ? 'btn-primary' : 'btn-outline'}`}>
                  {h === 168 ? '7d' : `${h}h`}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <TelemetryChart
              title="Throughput History"
              subtitle={`Last ${histHours === 168 ? '7 days' : `${histHours} hours`}`}
              labels={history.map((p: any) => new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}
              series={[
                { label: 'RX', color: 'var(--glass-teal)', values: history.map((p: any) => +(Number(p.rx_bps || 0) / 1e6).toFixed(2)) },
                { label: 'TX', color: 'var(--glass-blue)', values: history.map((p: any) => +(Number(p.tx_bps || 0) / 1e6).toFixed(2)) },
              ]}
              unit=" Mbps"
            />
            <TelemetryChart
              title="CPU & Active Sessions"
              subtitle={`Last ${histHours === 168 ? '7 days' : `${histHours} hours`}`}
              labels={history.map((p: any) => new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}
              series={[
                { label: 'CPU %', color: 'var(--warning)', values: history.map((p: any) => p.cpu_load != null ? Number(p.cpu_load) : null) },
                { label: 'Sessions', color: 'var(--success)', values: history.map((p: any) => p.active_sessions != null ? Number(p.active_sessions) : null) },
              ]}
            />
          </div>

          <div className="card overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold flex items-center gap-2"><Wifi className="w-4 h-4 text-primary" />Live Sessions ({filteredSessions.length}/{sessions.length})</div>
                <div className="text-[11px] text-muted-foreground tabular-nums">{derived.online} online • RX {fmtBps(derived.totalRx)} • TX {fmtBps(derived.totalTx)}</div>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <div className="relative">
                  <Search className="w-3 h-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                  <input className="form-control pl-6 py-1 text-xs w-[160px]" placeholder="Search user/IP..." value={sessSearch} onChange={(e) => setSessSearch(e.target.value)} />
                </div>
                {(['ALL', 'ONLINE', 'OFFLINE'] as const).map((s) => (
                  <button key={s} onClick={() => setSessStatus(s)} className={`btn btn-xs ${sessStatus === s ? 'btn-primary' : 'btn-outline'}`}>
                    {s === 'ALL' ? 'All' : s.charAt(0) + s.slice(1).toLowerCase()}
                  </button>
                ))}
                <button onClick={exportSessionsCsv} disabled={!filteredSessions.length} className="btn btn-outline btn-xs"><Download className="w-3 h-3" />CSV</button>
                <Link href="/subscribers/live" className="btn btn-outline btn-xs">Global Live</Link>
              </div>
            </div>
            <div className="table-wrap overflow-auto max-h-[520px]" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover text-[11px] mobile-card-table">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th className="px-2 py-1.5">Subscriber</th>
                    <th className="px-2 py-1.5">IP / MAC</th>
                    <th className="px-2 py-1.5">Throughput</th>
                    <th className="px-2 py-1.5">Uptime</th>
                    <th className="px-2 py-1.5">Mode</th>
                    <th className="px-2 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSessions.map((s: any, i: number) => (
                    <tr key={s.id || `${s.username}-${i}`} className="border-t border-border/70">
                      <td data-label="Subscriber" className="px-2 py-1.5">
                        {s.subscriber_id ? <Link href={`/subscribers/${s.subscriber_id}`} className="font-medium hover:text-primary">{s.full_name || s.username}</Link> : <div className="font-medium">{s.full_name || s.username}</div>}
                        <div className="text-muted-foreground font-mono">{s.username}</div>
                      </td>
                      <td data-label="IP / MAC" className="px-2 py-1.5"><div>{s.ip_address || '-'}</div><div className="text-muted-foreground font-mono">{s.mac_address || '-'}</div></td>
                      <td data-label="Throughput" className="px-2 py-1.5 tabular-nums"><div className="text-info">↓ {fmtBps(Number(s.rx_bps || 0))}</div><div className="text-indigo">↑ {fmtBps(Number(s.tx_bps || 0))}</div></td>
                      <td data-label="Uptime" className="px-2 py-1.5 tabular-nums text-muted-foreground">{s.uptime || '-'}</td>
                      <td data-label="Mode" className="px-2 py-1.5"><span className="badge badge-outline">{s.provisioning_mode || '-'}</span></td>
                      <td data-label="Status" className="px-2 py-1.5"><span className={`badge ${s.status === 'ONLINE' ? 'badge-success' : 'badge-secondary'}`}>{s.status}</span></td>
                    </tr>
                  ))}
                  {!filteredSessions.length && (
                    <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">
                      {sessions.length ? 'No sessions match your filter.' : 'No session data for this router yet.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {isDirect && (
        <div className="card overflow-hidden">
          <div className="px-3 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary" />PPPoE Audit <span className="text-xs font-normal text-muted-foreground">router /ppp/secret vs IzanDesk</span></div>
              <div className="text-[11px] text-muted-foreground">Side-by-side diff of profile, status, IP, MAC, and missing entries. Fix individually or push all fixable rows.</div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input className="form-control text-xs max-w-[200px]" placeholder="Filter username or issue…" value={auditFilter} onChange={(e) => setAuditFilter(e.target.value)} />
              {audit?.rows?.length > 0 && (
                <>
                  <button onClick={pushAllFixable} disabled={!!auditBusy} className="btn btn-outline btn-sm"><Wrench className="w-3.5 h-3.5" />{auditBusy === 'bulk-push' ? 'Pushing...' : 'Push all fixable'}</button>
                  <button onClick={exportAuditCsv} className="btn btn-outline btn-sm"><Download className="w-3.5 h-3.5" />CSV</button>
                </>
              )}
              <button onClick={runPppAudit} disabled={auditBusy === 'audit'} className="btn btn-primary btn-sm">
                <Search className={`w-3.5 h-3.5 ${auditBusy === 'audit' ? 'animate-spin' : ''}`} />{auditBusy === 'audit' ? 'Auditing...' : 'Run audit'}
              </button>
            </div>
          </div>
          {!audit ? (
            <div className="p-6 text-sm text-muted-foreground">Run the audit to compare this router&apos;s PPP secrets with subscriber records.</div>
          ) : (
            <>
              <div className="px-4 py-2 flex flex-wrap gap-2 border-b border-border/60 text-xs items-center">
                <span className="badge badge-info">{audit.router_secrets} secrets on router</span>
                <span className="badge badge-secondary">{audit.matched_subscribers} matched subscribers</span>
                <button onClick={() => setAuditIssueType('ALL')} className={`badge cursor-pointer ${auditIssueType === 'ALL' ? 'badge-primary' : audit.issues ? 'badge-warning' : 'badge-success'}`}>
                  All issues: {audit.issues}
                </button>
                {Object.entries(audit.summary || {}).map(([k, v]) => (
                  <button
                    key={k}
                    onClick={() => setAuditIssueType((cur) => cur === k ? 'ALL' : k)}
                    className={`badge cursor-pointer ${auditIssueType === k ? 'badge-primary' : 'badge-outline'}`}
                  >
                    {k.replace(/_/g, ' ')}: {String(v)}
                  </button>
                ))}
              </div>
              <div className="table-wrap overflow-auto max-h-[520px]" tabIndex={0} role="region" aria-label="Scrollable table">
                <table className="table table-hover text-[11px] mobile-card-table">
                  <thead className="sticky top-0 z-10">
                    <tr>
                      <th className="px-2 py-1.5">Username / Subscriber</th>
                      <th className="px-2 py-1.5">Issues</th>
                      <th className="px-2 py-1.5">Router state</th>
                      <th className="px-2 py-1.5">IzanDesk state</th>
                      <th className="px-2 py-1.5">Fixes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAuditRows.map((r: any) => (
                      <tr key={r.username} className="border-t border-border/70">
                        <td data-label="Username / Subscriber" className="px-2 py-1.5">
                          <div className="font-mono font-medium">{r.username}</div>
                          {r.subscriber_id ? (
                            <Link href={`/subscribers/${r.subscriber_id}`} className="text-muted-foreground hover:text-primary">{r.full_name} · {r.client_code}</Link>
                          ) : <span className="text-warning">Not in IzanDesk</span>}
                        </td>
                        <td data-label="Issues" className="px-2 py-1.5">
                          {(r.issues || []).map((i: any) => (
                            <div key={i.type} className="flex items-start gap-1">
                              <AlertTriangle className="w-3 h-3 mt-0.5 text-warning shrink-0" />
                              <span><b>{String(i.type).replace(/_/g, ' ')}</b> — {i.detail}</span>
                            </div>
                          ))}
                        </td>
                        <td data-label="Router state" className="px-2 py-1.5 font-mono">
                          {r.router ? (
                            <>
                              <div>prof: {r.router.profile || '-'}</div>
                              <div>ip: {r.router.remote_address || '(pool)'}</div>
                              <div>disabled: <b>{String(!!r.router.disabled)}</b></div>
                              <div className="text-muted-foreground">{r.router.caller_id || '-'}</div>
                            </>
                          ) : <span className="text-muted-foreground">Missing</span>}
                        </td>
                        <td data-label="IzanDesk state" className="px-2 py-1.5 font-mono">
                          {r.app ? (
                            <>
                              <div>pkg: {r.app.profile || r.app.package_name || '-'}</div>
                              <div>ip: {r.app.ip_address || '(none)'}</div>
                              <div>status: <b>{r.app.status || '-'}</b></div>
                              <div className="text-muted-foreground">{r.app.mac_address || '-'}</div>
                            </>
                          ) : <span className="text-muted-foreground">Missing</span>}
                        </td>
                        <td data-label="Fixes" className="px-2 py-1.5">
                          <div className="flex flex-wrap gap-1">
                            {r.subscriber_id && <button onClick={() => fixPpp(r, 'PUSH_TO_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-xs"><Wrench className="w-3 h-3" />Push</button>}
                            {!r.subscriber_id && <button onClick={() => importPpp(r)} disabled={!!auditBusy} className="btn btn-outline btn-xs">Import</button>}
                            {r.router?.disabled && <button onClick={() => fixPpp(r, 'ENABLE_ON_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-xs"><CheckCircle2 className="w-3 h-3" />Enable</button>}
                            {r.router && !r.router.disabled && <button onClick={() => fixPpp(r, 'DISABLE_ON_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-xs">Disable</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!filteredAuditRows.length && (
                      <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                        {audit.rows?.length ? 'No audit rows match your filter.' : 'Router and IzanDesk agree on every PPP secret.'}
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {editOpen && token && (
        <RouterFormModal
          token={token}
          initial={router}
          onClose={() => setEditOpen(false)}
          onSaved={async (saved) => {
            const warn = Array.isArray(saved?.warnings) && saved.warnings.length ? ` Warning: ${saved.warnings.join('; ')}` : '';
            setMsg(`Saved changes to ${saved?.name || router.name}.${warn}`);
            setEditOpen(false);
            await load();
          }}
        />
      )}
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a = confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
