'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { ArrowLeft, RefreshCw, Play, Server, Activity, Wifi, ShieldCheck, Link2, Globe, Cpu, HardDrive, ArrowDown, ArrowUp, Network, Users, Signal, Search, Wrench, AlertTriangle, CheckCircle2, Router } from 'lucide-react';
import { OnuStatusBadge } from '@/components/olt/friendly';
import { TelemetryChart } from '@/components/charts/telemetry-chart';

function modeBadge(m: string) {
  const v = String(m || '').toUpperCase();
  if (v === 'RADIUS') return 'badge badge-purple';
  if (v === 'REST') return 'badge badge-info';
  return 'badge badge-primary';
}

function Stat({ label, value, sub, tone='primary' }: { label: string; value: React.ReactNode; sub?: string; tone?: string }) {
  return (
    <div className={`dash-stat dash-stat-${tone}`}>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value text-base">{value}</span>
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

function fmtBps(bps: number) {
  const n = Number(bps || 0);
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n > 1e6) return `${(n / 1e6).toFixed(2)} Mbps`;
  return `${(n / 1e3).toFixed(1)} Kbps`;
}
function fmtUptime(sec: number) {
  const s = Number(sec || 0);
  if (!s) return '-';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

export default function RouterDetailPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || '');
  const { token } = useAuth();
  const [router, setRouter] = useState<any>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [, setSummary] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [histHours, setHistHours] = useState(24);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<any | null>(null);
  const [auditBusy, setAuditBusy] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState('');

  const load = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    try {
      const [r, s, h] = await Promise.all([
        apiFetch<any>(`/api/network/routers/${id}`, {}, token),
        apiFetch<{ data: any[]; summary?: any }>('/api/network/sessions?nopoll=1', {}, token).catch(() => ({ data: [], summary: null })),
        apiFetch<{ data: any[] }>(`/api/network/routers/${id}/history?hours=${histHours}`, {}, token).catch(() => ({ data: [] })),
      ]);
      setRouter(r);
      const all = s.data || [];
      setSessions(all.filter((x: any) => x.router_id === id || String(x.router_name || '') === String(r.name || '')));
      setSummary(s.summary || null);
      setHistory(h.data || []);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'Failed to load router');
    } finally {
      setLoading(false);
    }
  }, [token, id, histHours]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 4500); return () => clearTimeout(t); } }, [msg]);

  const run = async (label: string, fn: () => Promise<any>) => {
    if (!token) return;
    setError(null);
    try {
      const r = await fn();
      setMsg(typeof r?.message === 'string' ? r.message : label);
      await load();
      return r;
    } catch (e: any) {
      setError(e.message || `${label} failed`);
    }
  };

  const testConn = () => run('Test complete', () => apiFetch<any>(`/api/network/routers/${id}/test`, { method: 'POST' }, token!));
  const provisionWalledGarden = () => run('Walled-garden provisioned', async () => {
    const r = await apiFetch<any>('/api/billing/walled-garden/provision-router', { method: 'POST', body: JSON.stringify({ router_id: id }) }, token!);
    return { ...r, message: r.ok ? `Walled-garden redirect rules provisioned.` : (r.message || 'Provisioning completed with notes') };
  });
  const syncRadiusNas = () => run('RADIUS NAS sync complete', () => apiFetch<any>('/api/network/routers/sync-radius-nas', { method: 'POST' }, token!));

  const runPppAudit = async () => {
    if (!token) return;
    setAuditBusy('audit'); setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(r);
    } catch (e: any) { setError(e.message || 'PPPoE audit failed'); }
    finally { setAuditBusy(null); }
  };

  const fixPpp = async (row: any, action: string) => {
    if (!token) return;
    setAuditBusy(`${action}-${row.username}`); setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit/fix`, { method: 'POST', body: JSON.stringify({ action, username: row.username }) }, token);
      setMsg(`${action.replace(/_/g, ' ').toLowerCase()}: ${row.username} → ${JSON.stringify(r.result || {})}`);
      const fresh = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(fresh);
    } catch (e: any) { setError(e.message || 'Fix failed'); }
    finally { setAuditBusy(null); }
  };

  const importPpp = async (row: any) => {
    if (!token) return;
    setAuditBusy(`import-${row.username}`); setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${id}/mikrotik/import`, { method: 'POST', body: JSON.stringify({ type: 'ppp-secrets', selected: [row.username], options: { skip_existing: true } }) }, token);
      setMsg(`Import ${row.username}: ${r.imported || 0} imported, ${r.skipped || 0} skipped, ${r.failed || 0} failed.`);
      const fresh = await apiFetch<any>(`/api/network/routers/${id}/ppp-audit`, {}, token);
      setAudit(fresh);
    } catch (e: any) { setError(e.message || 'Import failed'); }
    finally { setAuditBusy(null); }
  };

  const derived = useMemo(() => {
    const online = sessions.filter(s => s.status === 'ONLINE').length;
    const totalRx = sessions.reduce((a, s) => a + Number(s.rx_bps || 0), 0);
    const totalTx = sessions.reduce((a, s) => a + Number(s.tx_bps || 0), 0);
    return { online, offline: Math.max(0, sessions.length - online), totalRx, totalTx };
  }, [sessions]);

  if (loading && !router) return <div className="p-6 text-sm text-muted-foreground">Loading router...</div>;
  if (!router) return <div className="p-6 space-y-3"><div className="text-danger">{error || 'Router not found'}</div><Link href="/routers" className="text-primary underline">Back to Routers</Link></div>;

  const mode = String(router.integration_mode || 'API').toUpperCase();
  const isDirect = mode === 'API' || mode === 'REST';
  const st = router.stats || {};

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div className="space-y-1">
          <Link href="/routers" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" />Back to Routers</Link>
          <span className="page-eyebrow">Network · Router Detail</span>
          <h1 className="page-title"><span className="page-title-icon"><Router /></span>{router.name}</h1>
          <div className="page-subtitle flex flex-wrap gap-x-3 gap-y-1 items-center">
            <span className={modeBadge(mode)}>{mode}</span>
            <span>{router.router_type || 'Router'} {router.ros_version || ''}</span>
            <span>• Address: <span className="font-mono text-foreground">{router.host}</span></span>
            <span>• Site: {router.site || '—'}</span>
          </div>
        </div>
        <div className="page-actions">
          <button onClick={load} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          <button onClick={testConn} className="btn btn-outline" title="Test connection"><Play className="w-4 h-4" />Check connection</button>
          {isDirect && <button onClick={provisionWalledGarden} className="btn btn-outline" title="Provision Walled Garden"><Globe className="w-4 h-4" />Set up payment-required page</button>}
          {mode === 'RADIUS' && <button onClick={syncRadiusNas} className="btn btn-outline" title="Sync RADIUS NAS"><ShieldCheck className="w-4 h-4" />Sync to central login</button>}
          <Link href="/routers" className="btn btn-outline"><Network className="w-4 h-4" />All routers &amp; import</Link>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
        <Stat label="This router" value={<OnuStatusBadge status={router.status} />} sub={router.last_seen_at ? `Last checked ${new Date(router.last_seen_at).toLocaleString()}` : 'Never checked yet'} tone={router.status==='ONLINE'?'success':router.status==='OFFLINE'?'danger':'secondary'} />
        <Stat label="Running for" value={fmtUptime(Number(router.uptime_seconds || 0))} sub={router.identity || '-'} tone="info" />
        <Stat label="Processor load" value={router.cpu_load != null ? `${Number(router.cpu_load).toFixed(1)}%` : (isDirect ? '—' : 'N/A')} sub={isDirect ? 'Router processor' : 'Central login system'} tone="warning" />
        <Stat label="Memory used" value={router.memory_total_mb ? `${Number(router.memory_used_mb||0).toFixed(0)}/${Number(router.memory_total_mb||0).toFixed(0)} MB` : (isDirect ? '—' : 'N/A')} tone="purple" />
        <Stat label="Download now" value={fmtBps(Number(router.rx_bps || derived.totalRx || 0))} sub="All customers combined" tone="teal" />
        <Stat label="Upload now" value={fmtBps(Number(router.tx_bps || derived.totalTx || 0))} sub="All customers combined" tone="indigo" />
        <Stat label="Customers online" value={st.online_sessions ?? derived.online} sub={`${st.total_sessions ?? sessions.length} tracked in total`} tone="success" />
        <Stat label="Customers assigned" value={st.assigned_subscribers ?? 0} sub="Set up on this router" tone="primary" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-1 space-y-4">
          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Activity className="w-4 h-4 text-primary" />Identity &amp; Integration</h2>
            <KV k="Router ID" v={router.id} mono />
            <KV k="Name" v={router.name} />
            <KV k="Integration" v={<span className={modeBadge(mode)}>{mode}</span>} />
            <KV k="Type / Version" v={`${router.router_type || '-'} ${router.ros_version || ''}`} />
            <KV k="Identity" v={router.identity || '-'} />
            <KV k="Board" v={router.board_name || '-'} />
            <KV k="Enabled" v={router.is_enabled ? 'Yes' : 'No'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Network className="w-4 h-4 text-primary" />Connectivity &amp; Access</h2>
            <KV k="Host / IP" v={router.host} mono />
            {isDirect ? <>
              <KV k="API Port" v={router.api_port ?? '-'} />
              <KV k="REST Port" v={router.rest_port ?? '-'} />
              <KV k="Username" v={router.username || '-'} />
              <KV k="Use SSL" v={router.use_ssl ? 'Yes' : 'No'} />
              <KV k="TLS Verify" v={router.tls_verify ? 'Strict CA' : 'Self-signed allowed'} />
            </> : <>
              <KV k="NAS Identifier" v={router.nas_identifier || '-'} />
              <KV k="CoA / PoD Port" v={router.coa_port ?? 3799} />
              <KV k="RADIUS Secret" v={(router as any).has_radius_secret || router.radius_secret ? 'Configured' : 'Missing'} />
            </>}
            <KV k="Site" v={router.site || '-'} />
            <KV k="Last Seen" v={router.last_seen_at ? new Date(router.last_seen_at).toLocaleString() : '-'} />
            <KV k="Created" v={router.created_at ? new Date(router.created_at).toLocaleString() : '-'} />
            <KV k="Updated" v={router.updated_at ? new Date(router.updated_at).toLocaleString() : '-'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Signal className="w-4 h-4 text-primary" />Capabilities &amp; Notes</h2>
            <div className="text-sm space-y-2 text-muted-foreground">
              {isDirect ? (
                <>
                  <div className="flex items-start gap-2"><Link2 className="w-4 h-4 mt-0.5 text-primary" /><span>Direct RouterOS {mode} provisioning: PPP profiles/secrets, queues, telemetry, and active session polling (where supported).</span></div>
                  <div className="flex items-start gap-2"><Globe className="w-4 h-4 mt-0.5 text-primary" /><span>Walled-garden redirect rules can be provisioned to this router via API/REST.</span></div>
                  <div className="flex items-start gap-2"><Users className="w-4 h-4 mt-0.5 text-primary" /><span>Use “Overview &amp; Import” for MikroTik PPP/Hotspot user &amp; profile import.</span></div>
                </>
              ) : (
                <>
                  <div className="flex items-start gap-2"><ShieldCheck className="w-4 h-4 mt-0.5 text-purple" /><span>RADIUS NAS: centralized AAA/CoA across RADIUS-enabled routers. Ensure FreeRADIUS NAS/client config is synced and reloaded if required.</span></div>
                  <div className="flex items-start gap-2"><Globe className="w-4 h-4 mt-0.5 text-purple" /><span>Captive/walled-garden firewall/NAT redirect rules must be configured on the NAS device (not pushed via RADIUS-only mode).</span></div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="xl:col-span-2 space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="dash-stat compact dash-stat-warning"><span className="dash-stat-icon"><Cpu className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">CPU</span><span className="dash-stat-value text-sm tabular-nums">{router.cpu_load != null ? `${Number(router.cpu_load).toFixed(1)}%` : '—'}</span></span></div>
            <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-icon"><HardDrive className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Memory</span><span className="dash-stat-value text-sm tabular-nums">{router.memory_total_mb ? `${Number(router.memory_used_mb||0).toFixed(0)}/${Number(router.memory_total_mb||0).toFixed(0)} MB` : '—'}</span></span></div>
            <div className="dash-stat compact dash-stat-teal"><span className="dash-stat-icon"><ArrowDown className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">RX (agg)</span><span className="dash-stat-value text-sm tabular-nums">{fmtBps(Number(router.rx_bps || derived.totalRx || 0))}</span></span></div>
            <div className="dash-stat compact dash-stat-indigo"><span className="dash-stat-icon"><ArrowUp className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">TX (agg)</span><span className="dash-stat-value text-sm tabular-nums">{fmtBps(Number(router.tx_bps || derived.totalTx || 0))}</span></span></div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-muted-foreground">Historical Telemetry</span>
            <div className="flex items-center gap-1">
              {[6, 24, 168].map((h) => (
                <button key={h} onClick={() => setHistHours(h)} className={`btn btn-sm ${histHours === h ? 'btn-primary' : 'btn-outline'}`}>
                  {h === 168 ? '7d' : `${h}h`}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
            <div className="px-3 py-2 border-b border-border flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold flex items-center gap-2"><Wifi className="w-4 h-4 text-primary" />Live Sessions on this Router ({sessions.length})</div>
                <div className="text-[11px] text-muted-foreground tabular-nums">{derived.online} online • RX {fmtBps(derived.totalRx)} • TX {fmtBps(derived.totalTx)}</div>
              </div>
              <Link href="/subscribers/live" className="btn btn-outline btn-sm">Global Live View</Link>
            </div>
            <div className="table-wrap overflow-auto max-h-[560px]">
              <table className="table table-hover text-[11px]">
                <thead className="sticky top-0 z-10"><tr>
                  <th className="px-2 py-1.5">Subscriber</th>
                  <th className="px-2 py-1.5">IP / MAC</th>
                  <th className="px-2 py-1.5">Throughput</th>
                  <th className="px-2 py-1.5">Mode</th>
                  <th className="px-2 py-1.5">Status</th>
                </tr></thead>
                <tbody>
                  {sessions.map((s: any, i: number) => (
                    <tr key={s.id || `${s.username}-${i}`} className="border-t border-border/70">
                      <td className="px-2 py-1.5"><div className="font-medium">{s.full_name || s.username}</div><div className="text-muted-foreground font-mono">{s.username}</div><div className="text-[10px] text-muted-foreground">{s.client_code || ''}</div></td>
                      <td className="px-2 py-1.5"><div>{s.ip_address || '-'}</div><div className="text-muted-foreground font-mono">{s.mac_address || '-'}</div></td>
                      <td className="px-2 py-1.5 tabular-nums"><div className="text-info">↓ {fmtBps(Number(s.rx_bps || 0))}</div><div className="text-indigo">↑ {fmtBps(Number(s.tx_bps || 0))}</div></td>
                      <td className="px-2 py-1.5"><span className="badge badge-outline">{s.provisioning_mode || '-'}</span></td>
                      <td className="px-2 py-1.5"><span className={`badge ${s.status==='ONLINE'?'badge-success':'badge-secondary'}`}>{s.status}</span></td>
                    </tr>
                  ))}
                  {!sessions.length && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">No session data for this router yet.</td></tr>}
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
              <div className="text-[11px] text-muted-foreground">Detects secrets missing in the app, subscribers missing on the router, and profile / status / MAC / password mismatches. Fix either side in place.</div>
            </div>
            <div className="flex items-center gap-2">
              <input className="form-control max-w-[220px]" placeholder="Filter username or issue…" value={auditFilter} onChange={e => setAuditFilter(e.target.value)} />
              <button onClick={runPppAudit} disabled={auditBusy === 'audit'} className="btn btn-primary btn-sm"><Search className={`w-3.5 h-3.5 ${auditBusy === 'audit' ? 'animate-spin' : ''}`} />Run audit</button>
            </div>
          </div>
          {!audit ? (
            <div className="p-6 text-sm text-muted-foreground">Run the audit to compare this router&apos;s PPP secrets with subscriber records.</div>
          ) : (
            <>
              <div className="px-4 py-2 flex flex-wrap gap-2 border-b border-border/60 text-xs">
                <span className="badge badge-info">{audit.router_secrets} secrets on router</span>
                <span className="badge badge-secondary">{audit.matched_subscribers} matched subscribers</span>
                <span className={`badge ${audit.issues ? 'badge-warning' : 'badge-success'}`}>{audit.issues} issue row(s)</span>
                {Object.entries(audit.summary || {}).map(([k, v]) => <span key={k} className="badge badge-outline">{k.replace(/_/g, ' ')}: {String(v)}</span>)}
              </div>
              <div className="table-wrap overflow-auto max-h-[520px]">
                <table className="table table-hover text-[11px]">
                  <thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Username</th><th className="px-2 py-1.5">Subscriber</th><th className="px-2 py-1.5">Issues</th><th className="px-2 py-1.5">Router state</th><th className="px-2 py-1.5">Fixes</th></tr></thead>
                  <tbody>
                    {(audit.rows || []).filter((r: any) => !auditFilter || `${r.username} ${r.full_name || ''} ${(r.issues || []).map((i: any) => i.type).join(' ')}`.toLowerCase().includes(auditFilter.toLowerCase())).map((r: any) => (
                      <tr key={r.username} className="border-t border-border/70">
                        <td className="px-2 py-1.5 font-mono">{r.username}</td>
                        <td className="px-2 py-1.5">{r.subscriber_id ? <><div className="font-medium">{r.full_name}</div><div className="text-muted-foreground">{r.client_code} · {r.status}</div></> : <span className="text-warning">Not in IzanDesk</span>}</td>
                        <td className="px-2 py-1.5">{(r.issues || []).map((i: any) => <div key={i.type} className="flex items-start gap-1"><AlertTriangle className="w-3 h-3 mt-0.5 text-warning shrink-0" /><span><b>{String(i.type).replace(/_/g, ' ')}</b> — {i.detail}</span></div>)}</td>
                        <td className="px-2 py-1.5">{r.router ? <><div>profile: <span className="font-mono">{r.router.profile}</span></div><div>disabled: <b>{String(!!r.router.disabled)}</b></div><div className="text-muted-foreground font-mono">{r.router.caller_id || '-'}</div></> : '-'}</td>
                        <td className="px-2 py-1.5">
                          <div className="flex flex-wrap gap-1.5">
                            {r.subscriber_id && <button onClick={() => fixPpp(r, 'PUSH_TO_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-sm"><Wrench className="w-3 h-3" />Push</button>}
                            {!r.subscriber_id && <button onClick={() => importPpp(r)} disabled={!!auditBusy} className="btn btn-outline btn-sm">Import</button>}
                            {r.router?.disabled && <button onClick={() => fixPpp(r, 'ENABLE_ON_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-sm"><CheckCircle2 className="w-3 h-3" />Enable</button>}
                            {r.router && !r.router.disabled && <button onClick={() => fixPpp(r, 'DISABLE_ON_ROUTER')} disabled={!!auditBusy} className="btn btn-outline btn-sm">Disable</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!(audit.rows || []).length && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">Router and IzanDesk agree on every PPP secret.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
