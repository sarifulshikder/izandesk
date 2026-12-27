'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { ArrowLeft, RefreshCw, Play, Search, Radio, Wifi, CheckCircle2, X, Server, Activity, Signal, Network, Gauge, AlertTriangle, Layers, RadioTower } from 'lucide-react';
import { TelemetryChart } from '@/components/charts/telemetry-chart';
import { SignalMeter, OpticalBadge, OnuStatusBadge } from '@/components/olt/friendly';

function Stat({ label, value, sub, tone='primary', onClick }: { label: string; value: React.ReactNode; sub?: string; tone?: string; onClick?: () => void }) {
  const inner = (
    <span className="dash-stat-body">
      <span className="dash-stat-label">{label}</span>
      <span className="dash-stat-value text-base">{value}</span>
      {sub ? <span className="dash-stat-hint">{sub}</span> : null}
    </span>
  );
  return onClick
    ? <button type="button" onClick={onClick} className={`dash-stat dash-stat-${tone} text-left`} title={label}>{inner}</button>
    : <div className={`dash-stat dash-stat-${tone}`}>{inner}</div>;
}

function KV({ k, v, mono = false }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 border-b border-border/50 last:border-0 text-sm">
      <span className="text-muted-foreground">{k}</span>
      <span className={`font-medium text-right break-all ${mono ? 'font-mono text-xs' : ''}`}>{v ?? '-'}</span>
    </div>
  );
}

export default function OltDetailPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || '');
  const { token } = useAuth();
  const [olt, setOlt] = useState<any>(null);
  const [onus, setOnus] = useState<any[]>([]);
  const [subscribers, setSubscribers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authModal, setAuthModal] = useState<any>(null);
  const [authSub, setAuthSub] = useState('');
  const [q, setQ] = useState('');
  const searchParams = useSearchParams();
  const [chip, setChip] = useState<string>(() => {
    const sp = String(searchParams?.get('signal') || searchParams?.get('status') || '').toUpperCase();
    return ['CRITICAL', 'WARNING', 'GOOD', 'WORKING', 'OFFLINE', 'UNLINKED'].includes(sp) ? sp : '';
  });
  const [histOnu, setHistOnu] = useState<any>(null);
  const [histRows, setHistRows] = useState<any[]>([]);
  const [histLoading, setHistLoading] = useState(false);

  const openOnuHistory = async (onu: any) => {
    if (!token) return;
    setHistOnu(onu);
    setHistRows([]);
    setHistLoading(true);
    try {
      const r = await apiFetch<{ data: any[] }>(`/api/olt/onus/${onu.id}/history?hours=168`, {}, token);
      setHistRows(r.data || []);
    } catch {
      setHistRows([]);
    } finally {
      setHistLoading(false);
    }
  };

  const load = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    try {
      const [o, on, subs] = await Promise.all([
        apiFetch<any>(`/api/olt/olts/${id}`, {}, token),
        apiFetch<{ data: any[] }>(`/api/olt/onus?olt_id=${id}`, {}, token),
        apiFetch<{ data: any[] }>('/api/subscribers?limit=1000', {}, token).catch(() => ({ data: [] })),
      ]);
      setOlt(o);
      setOnus(on.data || []);
      setSubscribers(subs.data || []);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'Failed to load OLT');
    } finally {
      setLoading(false);
    }
  }, [token, id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 4000); return () => clearTimeout(t); } }, [msg]);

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

  const testOlt = () => run('OLT test complete', () => apiFetch<any>(`/api/olt/olts/${id}/test`, { method: 'POST' }, token!));
  const discover = () => run('Discovery complete', async () => {
    const r = await apiFetch<any>(`/api/olt/olts/${id}/discover`, { method: 'POST' }, token!);
    return { ...r, message: `Discovered ${r.discovered} ONU(s).` };
  });
  const refreshTelemetry = () => run('Telemetry refreshed', async () => {
    const r = await apiFetch<any>('/api/olt/onus/refresh-telemetry', { method: 'POST', body: JSON.stringify({ olt_id: id }) }, token!);
    return { ...r, message: `Refreshed telemetry for ${r.updated} ONU(s).` };
  });
  const autoLink = () => run('Auto-link complete', async () => {
    const r = await apiFetch<any>('/api/olt/auto-link', { method: 'POST', body: JSON.stringify({ allowFdb: true, limit: 500 }) }, token!);
    return { ...r, message: `Auto-link checked ${r.checked || 0} subscriber(s), linked ${r.linked?.length || 0} ONU(s).` };
  });
  const authorize = async () => {
    if (!token || !authModal) return;
    try {
      const r = await apiFetch<any>(`/api/olt/onus/${authModal.id}/authorize`, { method: 'POST', body: JSON.stringify({ subscriber_id: authSub || null, name: authModal.name || authModal.serial_number }) }, token);
      setMsg(r.message); setAuthModal(null); setAuthSub(''); await load();
    } catch (e: any) { setError(e.message); }
  };

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return onus;
    return onus.filter(o => [o.serial_number, o.name, o.pon_port, o.subscriber_name, o.subscriber_code, o.mac_address, o.status, o.optical_status].some(v => String(v || '').toLowerCase().includes(term)));
  }, [onus, q]);

  const discovered = filtered.filter(o => o.status === 'DISCOVERED');
  const activeOnus = filtered.filter(o => o.status !== 'DISCOVERED');

  const derived = useMemo(() => {
    const byPon: Record<string, { total: number; online: number; offline: number; discovered: number; critical: number; warning: number }> = {};
    let critical = 0, warning = 0, normal = 0, unknownOpt = 0, linked = 0, unlinked = 0, online = 0, offline = 0, discoveredCount = 0;
    for (const o of onus) {
      const pon = String(o.pon_port || 'Unknown');
      if (!byPon[pon]) byPon[pon] = { total: 0, online: 0, offline: 0, discovered: 0, critical: 0, warning: 0 };
      byPon[pon].total++;
      if (o.status === 'ONLINE') { online++; byPon[pon].online++; }
      if (o.status === 'OFFLINE') { offline++; byPon[pon].offline++; }
      if (o.status === 'DISCOVERED') { discoveredCount++; byPon[pon].discovered++; }
      const opt = String(o.optical_status || 'UNKNOWN');
      if (opt === 'CRITICAL') { critical++; byPon[pon].critical++; }
      else if (opt === 'WARNING') { warning++; byPon[pon].warning++; }
      else if (opt === 'NORMAL') normal++;
      else unknownOpt++;
      if (o.subscriber_id) linked++; else unlinked++;
    }
    const ponRows = Object.entries(byPon).map(([pon, v]) => ({ pon, ...v })).sort((a, b) => a.pon.localeCompare(b.pon, undefined, { numeric: true }));
    return { ponRows, ponCount: ponRows.length, critical, warning, normal, unknownOpt, linked, unlinked, online, offline, discoveredCount };
  }, [onus]);

  const chipCounts = useMemo(() => ({
    ALL: activeOnus.length,
    WORKING: activeOnus.filter(o => o.status === 'ONLINE').length,
    OFFLINE: activeOnus.filter(o => o.status === 'OFFLINE').length,
    CRITICAL: activeOnus.filter(o => String(o.optical_status || '').toUpperCase() === 'CRITICAL').length,
    WARNING: activeOnus.filter(o => String(o.optical_status || '').toUpperCase() === 'WARNING').length,
    GOOD: activeOnus.filter(o => String(o.optical_status || '').toUpperCase() === 'NORMAL').length,
    UNLINKED: activeOnus.filter(o => !o.subscriber_id).length,
  }), [activeOnus]);

  const chipFiltered = useMemo(() => !chip ? activeOnus : activeOnus.filter(o => {
    const st = String(o.status || '').toUpperCase();
    const opt = String(o.optical_status || '').toUpperCase();
    if (chip === 'WORKING') return st === 'ONLINE';
    if (chip === 'OFFLINE') return st === 'OFFLINE';
    if (chip === 'CRITICAL') return opt === 'CRITICAL';
    if (chip === 'WARNING') return opt === 'WARNING';
    if (chip === 'GOOD') return opt === 'NORMAL';
    if (chip === 'UNLINKED') return !o.subscriber_id;
    return true;
  }), [activeOnus, chip]);

  const scrollToTable = () => document.getElementById('onu-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const applyChip = (c: string) => { setChip(c); scrollToTable(); };

  if (loading && !olt) return (
    <div className="space-y-4" aria-hidden="true">
      <div className="skeleton h-10 w-64" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{[0,1,2,3].map(i=>(<div key={i} className="skeleton h-24" />))}</div>
      <div className="skeleton h-80" />
    </div>
  );
  if (!olt) return <div className="p-6 space-y-3"><div className="text-danger">{error || 'OLT not found'}</div><Link href="/olts" className="text-primary underline">Back to OLTs</Link></div>;

  const s = olt.stats || {};

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div className="space-y-1">
          <Link href="/olts" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="w-3.5 h-3.5" />Back to OLTs</Link>
          <span className="page-eyebrow">Access Network · OLT Detail</span>
          <h1 className="page-title"><span className="page-title-icon"><RadioTower /></span>{olt.name}</h1>
          <p className="page-subtitle">{olt.vendor} {olt.model || ''} · {olt.site || 'No site set'} · <span className="font-mono">{olt.host}</span>{olt.wg_peer_name && <> · via tunnel <span className="text-info font-medium">{olt.wg_peer_name}</span></>}</p>
        </div>
        <div className="page-actions">
          <button onClick={load} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          <button onClick={testOlt} className="btn btn-outline" title="Test (check the cabinet responds)"><Play className="w-4 h-4" />Check connection</button>
          <button onClick={discover} className="btn btn-outline" title="Discover new ONUs"><Search className="w-4 h-4" />Find new devices</button>
          <button onClick={refreshTelemetry} className="btn btn-outline" title="Refresh Telemetry"><Radio className="w-4 h-4" />Refresh signal data</button>
          <button onClick={autoLink} className="btn btn-outline" title="Auto-Link ONUs"><Wifi className="w-4 h-4" />Match devices to customers</button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className={`card p-4 flex items-start gap-3 ${derived.critical > 0 ? 'border-warning/50' : ''}`}>
        <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${olt.status==='ONLINE' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}><RadioTower className="w-4.5 h-4.5" /></span>
        <div className="text-sm">
          <div className="font-semibold">At a glance — {onus.length} home device{onus.length===1?'':'s'} on this cabinet</div>
          <div className="text-muted-foreground mt-0.5">
            {derived.online} working · {derived.offline} not connected{derived.critical > 0 ? <> · <span className="text-danger font-medium">{derived.critical} with signal problems</span></> : ''}{derived.warning > 0 ? <> · <span className="text-warning font-medium">{derived.warning} with weak signal</span></> : ''}{derived.discoveredCount > 0 ? <> · <span className="font-medium">{derived.discoveredCount} new device{derived.discoveredCount===1?'':'s'} waiting to be activated</span></> : ''}.
            {derived.critical > 0 ? ' Signal problems usually mean a dirty or damaged fiber connector — a technician visit may be needed.' : derived.warning > 0 ? ' Weak-signal devices are worth checking before they drop offline.' : ' No signal problems detected.'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
        <Stat label="This cabinet" value={<OnuStatusBadge status={olt.status} />} sub={olt.last_seen_at ? `Last checked ${new Date(olt.last_seen_at).toLocaleString()}` : 'Never checked yet'} tone={olt.status==='ONLINE'?'success':olt.status==='OFFLINE'?'danger':'secondary'} />
        <Stat label="Home devices" value={s.total_onus ?? onus.length} sub={`${derived.ponCount} fiber ports (PON)`} tone="info" onClick={() => applyChip('')} />
        <Stat label="Working / Offline" value={<><span className="text-success">{s.online_onus ?? derived.online}</span><span className="text-muted-foreground text-base"> / </span><span className="text-danger">{s.offline_onus ?? derived.offline}</span></>} tone="success" onClick={() => applyChip('WORKING')} />
        <Stat label="Activated" value={s.authorized_onus ?? 0} sub={`${s.discovered_onus ?? derived.discoveredCount} waiting to be activated`} tone="purple" onClick={() => document.getElementById('discovered-devices')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />
        <Stat label="Matched to customers" value={<span className="text-success">{s.linked_onus ?? derived.linked}</span>} sub={`${derived.unlinked} not matched yet`} tone="teal" onClick={() => applyChip('UNLINKED')} />
        <Stat label="Signal problems" value={<span className="text-danger">{derived.critical}</span>} sub={`${derived.warning} weak signal`} tone="danger" onClick={() => applyChip('CRITICAL')} />
        <Stat label="Good signal" value={<span className="text-success">{derived.normal}</span>} sub={`${derived.unknownOpt} no data yet`} tone="success" onClick={() => applyChip('GOOD')} />
        <Stat label="Average signal" value={s.avg_rx_power_dbm != null ? <SignalMeter rx={Number(s.avg_rx_power_dbm)} showValue={false} /> : '—'} sub={s.avg_rx_power_dbm != null ? `Received ${Number(s.avg_rx_power_dbm).toFixed(1)} dBm on average` : 'No readings yet'} tone="warning" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-1 space-y-4">
          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Activity className="w-4 h-4 text-primary" />Device information</h2>
            <KV k="Cabinet name" v={olt.name} />
            <KV k="Brand / model" v={`${olt.vendor || '-'} ${olt.model || ''}`} />
            <KV k="Network address" v={olt.host} mono />
            <KV k="Status" v={<OnuStatusBadge status={olt.status} />} />
            <KV k="Active" v={olt.is_enabled ? 'Yes' : 'No'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Server className="w-4 h-4 text-primary" />Technical details <span className="text-[10px] font-medium text-muted-foreground">(for engineers)</span></h2>
            <KV k="OLT ID" v={olt.id} mono />
            <KV k="SSH port (login)" v={olt.ssh_port ?? 23} />
            <KV k="Monitoring port (SNMP)" v={olt.snmp_port ?? 161} />
            <KV k="Username" v={olt.username || '-'} />
            <KV k="Monitoring key (SNMP community)" v={olt.snmp_community || '-'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Network className="w-4 h-4 text-primary" />Location &amp; connection</h2>
            <KV k="Site" v={olt.site || '-'} />
            <KV k="Private tunnel (WireGuard)" v={olt.wg_peer_name || 'Direct connection'} />
            <KV k="Tunnel address" v={olt.wg_peer_tunnel_ip || '-'} mono />
            <KV k="Tunnel site" v={olt.wg_peer_site || '-'} />
            <KV k="Status" v={<span className={`badge ${olt.status==='ONLINE'?'badge-success':olt.status==='OFFLINE'?'badge-danger':'badge-secondary'}`}>{olt.status}</span>} />
            <KV k="Last checked" v={olt.last_seen_at ? new Date(olt.last_seen_at).toLocaleString() : 'Never'} />
            <KV k="Created" v={olt.created_at ? new Date(olt.created_at).toLocaleString() : '-'} />
            <KV k="Updated" v={olt.updated_at ? new Date(olt.updated_at).toLocaleString() : '-'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Gauge className="w-4 h-4 text-primary" />Signal health — in plain words</h2>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <button type="button" onClick={() => applyChip('GOOD')} className="dash-stat compact dash-stat-success text-left"><span className="dash-stat-body"><span className="dash-stat-label">Good signal</span><span className="dash-stat-value tabular-nums">{derived.normal}</span></span></button>
              <button type="button" onClick={() => applyChip('WARNING')} className="dash-stat compact dash-stat-warning text-left"><span className="dash-stat-body"><span className="dash-stat-label">Weak signal</span><span className="dash-stat-value tabular-nums">{derived.warning}</span></span></button>
              <button type="button" onClick={() => applyChip('CRITICAL')} className="dash-stat compact dash-stat-danger text-left"><span className="dash-stat-body"><span className="dash-stat-label">Signal problem</span><span className="dash-stat-value tabular-nums">{derived.critical}</span></span></button>
              <button type="button" onClick={() => applyChip('')} className="dash-stat compact dash-stat-secondary text-left"><span className="dash-stat-body"><span className="dash-stat-label">No data yet</span><span className="dash-stat-value tabular-nums">{derived.unknownOpt}</span></span></button>
            </div>
            <div className="alert alert-warning mt-3 text-xs flex items-start gap-2"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 text-warning" /><span>Signal strength is measured in <b>dBm</b>. Between <b>-27 and -8 dBm</b> is normal. Weaker than -27 (more negative) or stronger than -8 needs attention — usually a dirty/damaged fiber connector or a very long fiber run.</span></div>
          </div>

          <div className="card p-3">
            <h2 className="font-bold flex items-center gap-2 mb-2"><Layers className="w-4 h-4 text-primary" />Fiber ports (PON)</h2>
            <div className="space-y-2 max-h-[260px] overflow-auto">
              {derived.ponRows.map(p => (
                <div key={p.pon} className="p-2.5 rounded-xl border border-border/70 bg-muted/20">
                  <div className="flex items-center justify-between gap-2"><span className="font-semibold text-sm">{p.pon}</span><span className="text-xs text-muted-foreground tabular-nums">{p.total} ONU(s)</span></div>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                    <span className="badge badge-success">Working {p.online}</span>
                    <span className="badge badge-danger">Offline {p.offline}</span>
                    {p.discovered > 0 && <span className="badge badge-warning">New {p.discovered}</span>}
                    {p.critical > 0 && <span className="badge badge-danger">Problems {p.critical}</span>}
                    {p.warning > 0 && <span className="badge badge-warning">Weak {p.warning}</span>}
                  </div>
                </div>
              ))}
              {!derived.ponRows.length && <div className="empty-panel"><span className="empty-panel-icon"><Layers className="w-5 h-5"/></span><div><div className="text-sm font-semibold">No devices yet</div><p className="text-[11px] text-muted-foreground mt-1">Use “Find new devices” above to discover what is connected.</p></div></div>}
            </div>
          </div>
        </div>

        <div className="xl:col-span-2 space-y-4">
          {discovered.length > 0 && (
            <div className="alert alert-warning scroll-mt-24" id="discovered-devices">
              <h2 className="font-bold flex items-center gap-2 mb-1"><Signal className="w-4 h-4 text-warning" />New devices found — ready to activate ({discovered.length})</h2>
              <p className="text-xs text-muted-foreground mb-3">These home devices are connected to this cabinet but not yet activated. Activating lets them carry internet for a customer.</p>
              <div className="space-y-2 max-h-[240px] overflow-auto">
                {discovered.map(o => (
                  <div key={o.id} className="card p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-sm">
                      <div className="font-semibold font-mono">{o.serial_number || 'N/A'} <span className="text-muted-foreground font-sans font-normal">• PON {o.pon_port}{o.onu_id ? ` • ONU ${o.onu_id}` : ''}</span></div>
                      <div className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <SignalMeter rx={o.rx_power_dbm} />
                        <span>Sent <b className="text-foreground tabular-nums">{o.tx_power_dbm ?? '-'} dBm</b></span>
                        <span>Distance <b className="text-foreground tabular-nums">{o.distance_m != null ? `${o.distance_m} m` : '-'}</b></span>
                        <span>Temp <b className="text-foreground tabular-nums">{o.temperature_c != null ? `${Number(o.temperature_c).toFixed(1)} °C` : '-'}</b></span>
                        <OpticalBadge status={o.optical_status} />
                      </div>
                    </div>
                    <button onClick={() => { setAuthModal(o); setAuthSub(''); }} className="btn btn-primary"><CheckCircle2 className="w-4 h-4" />Activate device</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="px-3 py-2 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="font-semibold">All home devices ({chipFiltered.length}{(chip || q) ? ` / ${activeOnus.length}` : ''})</div>
                <div className="text-[11px] text-muted-foreground">Signal strength, distance and device temperature — tap “Trend” for history.</div>
              </div>
              <div className="input-icon w-full sm:w-80"><Search className="w-4 h-4"/><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search by customer, device code, serial, or status…" className="form-control" /></div>
            </div>
            <div className="px-4 py-2.5 border-b border-border/60 flex flex-wrap gap-1.5 items-center" role="group" aria-label="Filter devices">
              {([['', 'All devices', chipCounts.ALL], ['WORKING', 'Working', chipCounts.WORKING], ['OFFLINE', 'Not connected', chipCounts.OFFLINE], ['CRITICAL', 'Signal problems', chipCounts.CRITICAL], ['WARNING', 'Weak signal', chipCounts.WARNING], ['GOOD', 'Good signal', chipCounts.GOOD], ['UNLINKED', 'Not matched yet', chipCounts.UNLINKED]] as const).map(([k, label, n]) => (
                <button key={k || 'all'} type="button" onClick={() => setChip(k)} className={`filter-chip ${chip === k ? 'active' : ''}`}>{label} <span className="tabular-nums opacity-70">{n}</span></button>
              ))}
            </div>
            <div id="onu-table" className="table-wrap overflow-auto max-h-[620px] scroll-mt-24">
              <table className="table table-hover text-[11px]">
                <thead className="sticky top-0 z-10"><tr>
                  <th className="px-2 py-1.5">Device</th>
                  <th className="px-2 py-1.5">Customer</th>
                  <th className="px-2 py-1.5">Signal</th>
                  <th className="px-2 py-1.5">Distance</th>
                  <th className="px-2 py-1.5">Temperature</th>
                  <th className="px-2 py-1.5">Status</th>
                </tr></thead>
                <tbody>
                  {chipFiltered.map(o => (
                    <tr key={o.id} className="border-t border-border/70">
                      <td className="px-2 py-1.5"><div className="font-semibold">{o.name || o.serial_number}</div><div className="text-muted-foreground font-mono">{o.serial_number} • PON {o.pon_port}{o.onu_id ? ` • ONU ${o.onu_id}` : ''}{o.mac_address ? ` • ${o.mac_address}` : ''}</div></td>
                      <td className="px-2 py-1.5">{o.subscriber_name ? <><div>{o.subscriber_name}</div><div className="text-muted-foreground">{o.subscriber_code || ''}</div></> : <span className="text-muted-foreground">Unlinked</span>}</td>
                      <td className="px-2 py-1.5"><SignalMeter rx={o.rx_power_dbm} /><div className="text-[10px] text-muted-foreground tabular-nums mt-0.5">Sent {o.tx_power_dbm ?? '-'} dBm</div></td>
                      <td className="px-2 py-1.5 tabular-nums">{o.distance_m != null ? `${o.distance_m} m` : <span className="text-muted-foreground">-</span>}</td>
                      <td className="px-2 py-1.5 text-muted-foreground tabular-nums">
                        <div>{o.temperature_c != null ? `${Number(o.temperature_c).toFixed(1)} °C` : '-'}</div>
                        <div className="text-[10px]">Power {o.voltage_v != null ? `${Number(o.voltage_v).toFixed(2)} V` : '-'} · Current {o.tx_bias_ma != null ? `${Number(o.tx_bias_ma).toFixed(1)} mA` : '-'}</div>
                      </td>
                      <td className="px-2 py-1.5">
                        <OnuStatusBadge status={o.status} />
                        <div className="mt-1"><OpticalBadge status={o.optical_status} /></div>
                        {o.last_seen_at && <div className="text-[10px] text-muted-foreground mt-0.5">Last checked {new Date(o.last_seen_at).toLocaleString()}</div>}
                        <button type="button" onClick={() => void openOnuHistory(o)} className="text-[10px] text-primary hover:underline mt-1 inline-flex items-center gap-1"><Activity className="w-3 h-3" />Trend</button>
                      </td>
                    </tr>
                  ))}
                  {!chipFiltered.length && <tr><td colSpan={6} className="empty-state">No devices match this filter.{(chip || q) && <div className="mt-3"><button type="button" onClick={() => { setChip(''); setQ(''); }} className="btn btn-outline btn-sm">Show all devices</button></div>}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {authModal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto"><div className="w-full max-w-lg card my-8">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border"><h2 className="font-bold">Activate this device</h2><button onClick={() => setAuthModal(null)} className="btn btn-ghost btn-icon" aria-label="Close"><X className="w-4 h-4" /></button></div>
          <div className="p-5 space-y-3 text-sm">
            <div className="p-3 rounded-xl bg-muted/40 border border-border"><div className="font-mono font-semibold">{authModal.serial_number}</div><div className="text-xs text-muted-foreground">{olt.name} • PON {authModal.pon_port}</div></div>
            <p className="text-xs text-muted-foreground">Activating allows this device to connect. You can match it to a customer below, or leave it unlinked and match it later.</p>
            <label className="block"><div className="form-label">Customer (optional)</div>
              <select className="form-select" value={authSub} onChange={e => setAuthSub(e.target.value)}>
                <option value="">No subscriber link</option>
                {subscribers.map((s: any) => (<option key={s.id} value={s.id}>{s.client_code || ''} — {s.full_name} ({s.username || 'no username'})</option>))}
              </select>
            </label>
          </div>
          <div className="px-5 py-4 border-t border-border flex justify-end gap-2"><button onClick={() => setAuthModal(null)} className="btn btn-outline">Cancel</button><button onClick={authorize} className="btn btn-primary"><CheckCircle2 className="w-4 h-4" />Activate device</button></div>
        </div></div>
      )}

      {histOnu && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto">
          <div className="w-full max-w-2xl card my-8">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold">Signal history — last 7 days</h2>
                <div className="text-xs text-muted-foreground font-mono">{histOnu.name || histOnu.serial_number} • PON {histOnu.pon_port}</div>
              </div>
              <button onClick={() => setHistOnu(null)} className="btn btn-ghost btn-icon" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-4">
              {histLoading ? (
                <div aria-hidden="true" className="space-y-3"><div className="skeleton h-44" /><div className="skeleton h-32" /></div>
              ) : (
                <>
                  <TelemetryChart
                    title="Signal strength (dBm)"
                    subtitle="Last 7 days"
                    labels={histRows.map((p: any) => new Date(p.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit' }))}
                    series={[
                      { label: 'Received signal', color: 'var(--glass-teal)', values: histRows.map((p: any) => p.rx_power_dbm != null ? Number(p.rx_power_dbm) : null) },
                      { label: 'Sent signal', color: 'var(--glass-blue)', values: histRows.map((p: any) => p.tx_power_dbm != null ? Number(p.tx_power_dbm) : null) },
                    ]}
                    unit=" dBm"
                  />
                  <TelemetryChart
                    title="ONU Temperature (°C)"
                    labels={histRows.map((p: any) => new Date(p.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit' }))}
                    series={[
                      { label: 'Temp', color: 'var(--warning)', values: histRows.map((p: any) => p.temperature_c != null ? Number(p.temperature_c) : null) },
                    ]}
                    unit=" °C"
                    height={140}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
