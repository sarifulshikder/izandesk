'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  Plus, RefreshCw, Pencil, Trash2, Play, Search, Radio, X, Wifi, ExternalLink,
  Server, Activity, AlertTriangle, RadioTower, Download, CheckCircle2, Network,
} from 'lucide-react';
import { TelemetryChart } from '@/components/charts/telemetry-chart';
import { SignalMeter, OpticalBadge, OnuStatusBadge } from '@/components/olt/friendly';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

function csvCell(v: any) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

type PaneTab = 'PROBLEMS' | 'DISCOVERED' | 'UNLINKED' | 'LINKED' | 'ALL';

function Stat({
  label, value, sub, tone = 'primary', icon: Icon = Radio, active = false, onClick,
}: {
  label: string; value: React.ReactNode; sub?: string; tone?: string; icon?: any; active?: boolean; onClick?: () => void;
}) {
  const body = (
    <>
      <span className="dash-stat-icon"><Icon /></span>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value">{value}</span>
        {sub ? <span className="dash-stat-hint">{sub}</span> : null}
      </span>
    </>
  );
  return onClick
    ? <button type="button" onClick={onClick} className={`dash-stat dash-stat-${tone} text-left ${active ? 'ring-2 ring-primary/40' : ''}`} title={label}>{body}</button>
    : <div className={`dash-stat dash-stat-${tone}`}>{body}</div>;
}

export default function OltsPage() {
  const { token } = useAuth();
  const searchParams = useSearchParams();
  const [olts, setOlts] = useState<any[]>([]);
  const [onus, setOnus] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [wgPeers, setWgPeers] = useState<any[]>([]);
  const [selectedOlt, setSelectedOlt] = useState<string>('');
  const [paneTab, setPaneTab] = useState<PaneTab>('PROBLEMS');
  const [onuQ, setOnuQ] = useState('');
  const [ponFilter, setPonFilter] = useState('');
  const [oltStatusFilter, setOltStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [modal, setModal] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [histOnu, setHistOnu] = useState<any>(null);
  const [histHours, setHistHours] = useState(168);
  const [histRows, setHistRows] = useState<any[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [confirmDeleteOlt, setConfirmDeleteOlt] = useState<any>(null);
  const [polling, setPolling] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  const openNewOlt = useCallback(() => {
    setForm({
      name: '', vendor: 'VSOL', model: '', host: '', ssh_port: '23', snmp_port: '161',
      username: 'admin', password: '', enable_password: '', snmp_community: 'public',
      site: '', wg_peer_id: '', is_enabled: true,
    });
    setModal('new');
  }, []);

  useEffect(() => {
    if (searchParams?.get('new') === '1') {
      openNewOlt();
      try { window.history.replaceState(null, '', '/olts'); } catch {}
    }
  }, [searchParams, openNewOlt]);

  useEffect(() => {
    const onuStatus = String(searchParams?.get('onu_status') || '').toUpperCase();
    const oltStatus = String(searchParams?.get('olt_status') || '').toUpperCase();
    setOltStatusFilter(oltStatus);
    if (onuStatus === 'DISCOVERED') setPaneTab('DISCOVERED');
    else if (onuStatus === 'CRITICAL_LOS' || onuStatus === 'CRITICAL' || onuStatus === 'WARNING' || onuStatus === 'LOS') setPaneTab('PROBLEMS');
    else if (searchParams?.get('linked') === '1') setPaneTab('LINKED');
    else if (searchParams?.get('unlinked') === '1') setPaneTab('UNLINKED');
    else if (searchParams?.get('all') === '1') setPaneTab('ALL');
  }, [searchParams]);

  // Escape closes modals
  useEffect(() => {
    if (!modal && !histOnu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setModal(null); setHistOnu(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, histOnu]);

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const [o, n, w, v] = await Promise.all([
        apiFetch<{ data: any[] }>('/api/olt/olts', {}, token),
        apiFetch<{ data: any[] }>('/api/olt/onus', {}, token),
        apiFetch<any>('/api/wireguard/peers', {}, token).catch(() => ({ data: [] })),
        apiFetch<{ data: any[] }>('/api/olt/vendors', {}, token).catch(() => ({ data: [] })),
      ]);
      setOlts(o.data || []); setOnus(n.data || []); setWgPeers(w.data || []); setVendors(v.data || []);
      setLastUpdatedAt(new Date());
    } catch (e: any) { setError(e.message); } finally { setLoading(false); setRefreshing(false); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 30000, enabled: !!token && polling && !busy && !modal && !histOnu });
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); } }, [msg]);

  const saveOlt = async () => {
    if (!token || busy) return;
    if (!String(form.name || '').trim() || !String(form.host || '').trim()) {
      setError('Cabinet name and IP/host are required.');
      return;
    }
    setBusy('save'); setError(null);
    try {
      const payload: any = {
        ...form,
        name: String(form.name).trim(),
        host: String(form.host).trim(),
        ssh_port: Number(form.ssh_port) || 23,
        snmp_port: Number(form.snmp_port) || 161,
        is_enabled: form.is_enabled !== false,
      };
      if (modal !== 'new') {
        if (!payload.password) delete payload.password;
        if (!payload.enable_password) delete payload.enable_password;
        if (!payload.snmp_community) delete payload.snmp_community;
      }
      if (modal === 'new') await apiFetch('/api/olt/olts', { method: 'POST', body: JSON.stringify(payload) }, token);
      else await apiFetch(`/api/olt/olts/${modal.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      setMsg(modal === 'new' ? 'Fiber cabinet added.' : 'Fiber cabinet updated.');
      setModal(null); await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const delOlt = async (olt: any) => {
    if (!token || busy) return;
    setBusy('del-' + olt.id); setError(null);
    try {
      await apiFetch(`/api/olt/olts/${olt.id}`, { method: 'DELETE' }, token);
      if (selectedOlt === olt.id) setSelectedOlt('');
      setMsg(`Deleted ${olt.name}.`);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const testOlt = async (id: string) => {
    if (!token || busy) return;
    setBusy('test-' + id); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/olt/olts/${id}/test`, { method: 'POST' }, token);
      if (r.ok) setMsg(r.message);
      else setError(r.message || 'SNMP test failed.');
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const discover = async (id: string) => {
    if (!token || busy) return;
    setBusy('disc-' + id); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/olt/olts/${id}/discover`, { method: 'POST' }, token);
      if (!r.ok) setError(r.note || 'SNMP discovery unavailable — no devices were saved.');
      else setMsg(`Discovered ${r.discovered} ONU(s)${r.auto_linked ? `, auto-linked ${r.auto_linked}` : ''}. ${r.note || ''}`.trim());
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const refreshTelemetry = async () => {
    if (!token || busy) return;
    setBusy('tel'); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/olt/onus/refresh-telemetry', { method: 'POST', body: JSON.stringify({ olt_id: selectedOlt || undefined }) }, token);
      if (r.simulated) setError(r.note || 'SNMP telemetry unavailable; existing readings were kept.');
      else setMsg(`Refreshed optical telemetry for ${r.updated} ONU(s) via SNMP.`);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const autoLink = async () => {
    if (!token || busy) return;
    setBusy('link'); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/olt/auto-link', { method: 'POST', body: JSON.stringify({ allowFdb: true, limit: 500 }) }, token);
      setMsg(`Auto-link checked ${r.checked || 0} subscriber(s), linked ${r.linked?.length || 0} ONU(s).`);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const loadHistory = useCallback(async (onu: any, hours: number) => {
    if (!token) return;
    setHistOnu(onu); setHistHours(hours); setHistRows([]); setHistLoading(true);
    try {
      const r = await apiFetch<{ data: any[] }>(`/api/olt/onus/${onu.id}/history?hours=${hours}`, {}, token);
      setHistRows(r.data || []);
    } catch { setHistRows([]); } finally { setHistLoading(false); }
  }, [token]);

  const scopedOnus = useMemo(() => selectedOlt ? onus.filter(n => n.olt_id === selectedOlt) : onus, [onus, selectedOlt]);
  const ponOptions = useMemo(() => {
    const set = new Set<string>();
    for (const o of scopedOnus) if (o.pon_port) set.add(String(o.pon_port));
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [scopedOnus]);

  const stats = useMemo(() => {
    const onlineOlts = olts.filter(o => o.status === 'ONLINE').length;
    const discovered = scopedOnus.filter(o => o.status === 'DISCOVERED').length;
    const critical = scopedOnus.filter(o => o.optical_status === 'CRITICAL' || String(o.status || '').toUpperCase() === 'LOS').length;
    const warning = scopedOnus.filter(o => o.optical_status === 'WARNING').length;
    const linked = scopedOnus.filter(o => o.subscriber_id).length;
    const unlinked = scopedOnus.length - linked;
    return { olts: olts.length, onlineOlts, onus: scopedOnus.length, discovered, critical, warning, linked, unlinked };
  }, [olts, scopedOnus]);

  const filteredOlts = useMemo(() => {
    if (!oltStatusFilter) return olts;
    if (oltStatusFilter === 'OFFLINE') return olts.filter(o => String(o.status || '').toUpperCase() !== 'ONLINE');
    return olts.filter(o => String(o.status || '').toUpperCase() === oltStatusFilter);
  }, [olts, oltStatusFilter]);

  const paneRows = useMemo(() => {
    const q = onuQ.trim().toLowerCase();
    return scopedOnus.filter(o => {
      if (ponFilter && String(o.pon_port || '') !== ponFilter) return false;
      const st = String(o.status || '').toUpperCase();
      const opt = String(o.optical_status || '').toUpperCase();
      if (paneTab === 'PROBLEMS' && !(opt === 'CRITICAL' || opt === 'WARNING' || st === 'LOS')) return false;
      if (paneTab === 'DISCOVERED' && st !== 'DISCOVERED') return false;
      if (paneTab === 'UNLINKED' && o.subscriber_id) return false;
      if (paneTab === 'LINKED' && !o.subscriber_id) return false;
      if (!q) return true;
      return [o.name, o.serial_number, o.pon_port, o.olt_name, o.subscriber_name, o.subscriber_code, o.mac_address]
        .some(v => String(v || '').toLowerCase().includes(q));
    }).sort((a, b) => {
      const rank = (x: any) => {
        const opt = String(x.optical_status || '').toUpperCase();
        const st = String(x.status || '').toUpperCase();
        if (opt === 'CRITICAL' || st === 'LOS') return 0;
        if (opt === 'WARNING') return 1;
        if (st === 'OFFLINE') return 2;
        if (st === 'DISCOVERED') return 3;
        return 4;
      };
      const dr = rank(a) - rank(b);
      if (dr !== 0) return dr;
      return (Number(a.rx_power_dbm ?? 0)) - (Number(b.rx_power_dbm ?? 0));
    });
  }, [scopedOnus, paneTab, ponFilter, onuQ]);

  const exportCsv = () => {
    const header = ['OLT', 'PON Port', 'ONU ID', 'Name', 'Serial', 'MAC', 'Status', 'Optical Status', 'Rx dBm', 'Tx dBm', 'Distance m', 'Temp C', 'Subscriber', 'Client Code'];
    const lines = [header.map(csvCell).join(',')];
    for (const o of paneRows) {
      lines.push([o.olt_name, o.pon_port, o.onu_id, o.name, o.serial_number, o.mac_address, o.status, o.optical_status, o.rx_power_dbm, o.tx_power_dbm, o.distance_m, o.temperature_c, o.subscriber_name, o.subscriber_code].map(csvCell).join(','));
    }
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `olts-${paneTab.toLowerCase()}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`Exported ${paneRows.length} ONU row(s).`);
  };

  const selected = selectedOlt ? olts.find(o => o.id === selectedOlt) : null;
  const vendorHint = useMemo(() => vendors.find(v => String(v.key || '').toUpperCase() === String(form.vendor || '').toUpperCase()), [vendors, form.vendor]);

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Optical operations · Access network"
        icon={<RadioTower />}
        title="Fiber cabinets (OLTs) &amp; ONUs"
        subtitle="Monitor signal health, discover home devices, match them to subscribers, and inspect cabinet status in one workspace. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={()=>setPolling(p=>!p)} onRefresh={()=>void load(true)} refreshing={refreshing} staleAfterMs={90000} />
            <AutomationShortcut compact label="Signal alerts" category="network" />
            <button onClick={() => void load()} disabled={loading} className="btn btn-outline btn-sm md:h-9"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
            <button onClick={() => void refreshTelemetry()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Radio className={`w-3.5 h-3.5 ${busy === 'tel' ? 'animate-pulse' : ''}`} />{busy === 'tel' ? 'Polling…' : 'Refresh signal'}</button>
            <button onClick={() => void autoLink()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Wifi className="w-3.5 h-3.5" />{busy === 'link' ? 'Matching…' : 'Match customers'}</button>
            <button onClick={openNewOlt} className="btn btn-primary btn-sm md:h-9"><Plus className="w-3.5 h-3.5" />Add cabinet</button>
          </>
        )}
      />

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success flex items-center gap-2" role="status"><CheckCircle2 className="w-4 h-4 shrink-0" />{msg}</div>}

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
        <Stat label="Cabinets online" value={`${stats.onlineOlts}/${stats.olts}`} sub={oltStatusFilter ? `filter: ${oltStatusFilter}` : 'total OLTs'} tone="primary" icon={Server} active={!!oltStatusFilter} onClick={() => setOltStatusFilter(f => f ? '' : 'OFFLINE')} />
        <Stat label="Home devices (ONU)" value={stats.onus} sub={selected ? selected.name : 'all cabinets'} tone="teal" icon={Radio} active={paneTab === 'ALL'} onClick={() => setPaneTab('ALL')} />
        <Stat label="New devices" value={stats.discovered} sub="ready to activate" tone="warning" icon={Search} active={paneTab === 'DISCOVERED'} onClick={() => setPaneTab('DISCOVERED')} />
        <Stat label="Matched" value={stats.linked} sub={`${stats.unlinked} unmatched`} tone="success" icon={Wifi} active={paneTab === 'LINKED'} onClick={() => setPaneTab('LINKED')} />
        <Stat label="Weak signal" value={stats.warning} sub="-27 to -25 dBm" tone="orange" icon={Activity} active={paneTab === 'PROBLEMS'} onClick={() => setPaneTab('PROBLEMS')} />
        <Stat label="Signal problems" value={stats.critical} sub="≤ -27 or ≥ -8 dBm / LOS" tone="danger" icon={AlertTriangle} active={paneTab === 'PROBLEMS'} onClick={() => setPaneTab('PROBLEMS')} />
      </div>

      <div className="card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold text-sm flex items-center gap-2"><Activity className="w-4 h-4 text-primary" />Optical dBm Distribution</h2>
          <div className="text-xs text-muted-foreground">Click a bucket to filter problem view</div>
        </div>
        {(() => {
          const good = onus.filter((o:any)=>o.rx_power_dbm != null && Number(o.rx_power_dbm) > -25 && Number(o.rx_power_dbm) < -8).length;
          const warn = onus.filter((o:any)=>o.rx_power_dbm != null && Number(o.rx_power_dbm) <= -25 && Number(o.rx_power_dbm) > -28).length;
          const crit = onus.filter((o:any)=>o.rx_power_dbm != null && (Number(o.rx_power_dbm) <= -28 || Number(o.rx_power_dbm) >= -8)).length;
          const offline = onus.filter((o:any)=>['OFFLINE','LOS','DOWN'].includes(String(o.status||'').toUpperCase())).length;
          const total = Math.max(1, good+warn+crit+offline);
          const bars = [
            { label: 'Good', count: good, cls: 'bg-success', onClick: () => setPaneTab('ALL') },
            { label: 'Warning (-25..-28)', count: warn, cls: 'bg-warning', onClick: () => setPaneTab('PROBLEMS') },
            { label: 'Critical / LOS', count: crit, cls: 'bg-danger', onClick: () => setPaneTab('PROBLEMS') },
            { label: 'Offline', count: offline, cls: 'bg-muted-foreground/50', onClick: () => setPaneTab('PROBLEMS') },
          ];
          return (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {bars.map((b) => (
                <button key={b.label} type="button" onClick={b.onClick} className="text-left">
                  <div className="text-[11px] text-muted-foreground mb-1">{b.label}</div>
                  <div className="font-semibold text-sm tabular-nums">{b.count}</div>
                  <div className="h-2 rounded-full bg-muted mt-1 overflow-hidden"><div className={`h-full ${b.cls}`} style={{width:`${(b.count/total)*100}%`}} /></div>
                </button>
              ))}
            </div>
          );
        })()}
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold text-sm flex items-center gap-2"><Network className="w-4 h-4 text-primary" />PON Port Health Matrix</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
          {(() => {
            const byPon: Record<string, any[]> = {};
            for (const o of onus) { const k = `${o.olt_name || o.olt_id || 'OLT'} / ${o.pon_port || 'PON?'}`; (byPon[k] ||= []).push(o); }
            const entries = Object.entries(byPon).slice(0, 24);
            if (!entries.length) return <div className="text-sm text-muted-foreground col-span-full">No ONU data yet.</div>;
            return entries.map(([k, list]) => {
              const crit = list.filter((x:any)=>['LOS','DOWN','OFFLINE'].includes(String(x.status||'').toUpperCase()) || (x.rx_power_dbm != null && Number(x.rx_power_dbm) <= -28)).length;
              const warn = list.filter((x:any)=>x.rx_power_dbm != null && Number(x.rx_power_dbm) <= -25 && Number(x.rx_power_dbm) > -28).length;
              const cls = crit > 0 ? 'border-danger/40 bg-danger/5' : warn > 0 ? 'border-warning/40 bg-warning/5' : 'border-success/30 bg-success/5';
              const dot = crit > 0 ? 'bg-danger' : warn > 0 ? 'bg-warning' : 'bg-success';
              return <button key={k} type="button" onClick={()=>{ const pon = k.split(' / ').slice(1).join(' / '); setPonFilter(pon); setPaneTab('ALL'); }} className={`rounded-lg border p-2 text-left ${cls}`} title={k}>
                <div className="flex items-center gap-1.5"><span className={`w-2 h-2 rounded-full ${dot}`} /><span className="text-[10px] font-mono truncate">{k}</span></div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">{list.length} ONU · {crit} crit · {warn} warn</div>
              </button>;
            });
          })()}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="card p-3">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="font-bold text-sm flex items-center gap-2"><Server className="w-4 h-4 text-primary" />OLTs ({filteredOlts.length})</h2>
            <div className="flex items-center gap-2">
              {oltStatusFilter && <button onClick={() => setOltStatusFilter('')} className="text-[11px] text-primary hover:underline">All status</button>}
              {selectedOlt && <button onClick={() => { setSelectedOlt(''); setPonFilter(''); }} className="text-[11px] text-primary hover:underline">All OLTs</button>}
            </div>
          </div>
          <div className="space-y-2.5 max-h-[680px] overflow-auto">
            {filteredOlts.map(o => {
              const total = Number(o.total_onus ?? 0);
              const online = Number(o.online_onus ?? 0);
              const offline = Number(o.offline_onus ?? 0);
              const disc = Number(o.discovered_onus ?? 0);
              const crit = Number(o.critical_onus ?? 0);
              const warn = Number(o.warning_onus ?? 0);
              const pct = total > 0 ? Math.round((online / total) * 100) : 0;
              return (
                <div
                  key={o.id}
                  onClick={() => { setSelectedOlt(selectedOlt === o.id ? '' : o.id); setPonFilter(''); }}
                  className={`p-3 rounded-xl border transition-colors cursor-pointer ${selectedOlt === o.id ? 'border-primary bg-primary/5' : 'border-border bg-muted/20 hover:bg-muted/35'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link href={`/olts/${o.id}`} className="font-semibold text-sm hover:text-primary inline-flex items-center gap-1" onClick={e => e.stopPropagation()}>
                          {o.name} <ExternalLink className="w-3 h-3 opacity-60" />
                        </Link>
                        <OnuStatusBadge status={o.status} />
                        {o.is_enabled === false && <span className="badge badge-secondary">Disabled</span>}
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5 truncate">{o.vendor} {o.model || ''} • <span className="font-mono">{o.host}</span></div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {o.site || 'No site'}{o.wg_peer_name ? <span className="text-teal"> • WG: {o.wg_peer_name}</span> : ''}
                        {o.last_seen_at ? ` • ${new Date(o.last_seen_at).toLocaleDateString()}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0" onClick={e => e.stopPropagation()}>
                      <button onClick={() => void testOlt(o.id)} disabled={!!busy} className="p-1.5 rounded-lg hover:bg-muted" title="Check connection" aria-label={`Test ${o.name}`}><Play className={`w-3.5 h-3.5 ${busy === 'test-' + o.id ? 'animate-pulse text-primary' : ''}`} /></button>
                      <button onClick={() => { setForm({ ...o, ssh_port: String(o.ssh_port ?? 23), snmp_port: String(o.snmp_port ?? 161), password: '', enable_password: '', snmp_community: '', wg_peer_id: o.wg_peer_id || '' }); setModal(o); }} className="p-1.5 rounded-lg hover:bg-muted" title="Edit" aria-label={`Edit ${o.name}`}><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => setConfirmDeleteOlt(o)} disabled={!!busy} className="p-1.5 rounded-lg hover:bg-danger/10 text-danger" title="Delete" aria-label={`Delete ${o.name}`}><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {total > 0 && (
                      <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden" title={`${online} online / ${offline} offline`}>
                        <div className="h-full bg-success transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      <span className="px-1.5 py-0.5 rounded bg-muted border border-border tabular-nums">{total} ONUs</span>
                      {online > 0 && <span className="px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/20 tabular-nums">{online} online</span>}
                      {crit > 0 && <span className="px-1.5 py-0.5 rounded bg-danger/10 text-danger border border-danger/20 tabular-nums">{crit} problem</span>}
                      {warn > 0 && <span className="px-1.5 py-0.5 rounded bg-warning/10 text-warning border border-warning/20 tabular-nums">{warn} weak</span>}
                      {disc > 0 && <span className="px-1.5 py-0.5 rounded bg-warning/10 text-warning border border-warning/20 tabular-nums">{disc} new</span>}
                      {o.avg_rx_power_dbm != null && <span className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono tabular-nums">avg {Number(o.avg_rx_power_dbm).toFixed(1)} dBm</span>}
                    </div>
                  </div>
                  <div className="flex gap-2 mt-2.5" onClick={e => e.stopPropagation()}>
                    <button onClick={() => void discover(o.id)} disabled={!!busy} className="btn btn-outline btn-sm flex-1">
                      <Search className="w-3.5 h-3.5" />{busy === 'disc-' + o.id ? 'Scanning…' : 'Find new devices'}
                    </button>
                    <Link href={`/olts/${o.id}`} className="btn btn-outline btn-sm"><ExternalLink className="w-3.5 h-3.5" />Open</Link>
                  </div>
                </div>
              );
            })}
            {!filteredOlts.length && (
              <div className="empty-state">No fiber cabinets match.<div className="mt-3"><button onClick={openNewOlt} className="btn btn-primary btn-sm">Add fiber cabinet</button></div></div>
            )}
          </div>
        </div>

        <div className="xl:col-span-2 card overflow-hidden flex flex-col">
          <div className="p-3 border-b border-border space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary" />
                  ONU health &amp; triage {selected ? <span className="badge badge-info">{selected.name}</span> : null}
                </h2>
                <p className="text-[11px] text-muted-foreground">Sorted worst signal first so technicians see urgent drops immediately.</p>
              </div>
              <button onClick={exportCsv} disabled={!paneRows.length} className="btn btn-outline btn-sm">
                <Download className="w-3.5 h-3.5" />Export CSV
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ['PROBLEMS', 'Problems & weak', stats.critical + stats.warning],
                ['DISCOVERED', 'New devices', stats.discovered],
                ['UNLINKED', 'Unmatched', stats.unlinked],
                ['LINKED', 'Matched', stats.linked],
                ['ALL', 'All ONUs', stats.onus],
              ] as const).map(([k, label, n]) => (
                <button key={k} type="button" onClick={() => setPaneTab(k)} className={`filter-chip ${paneTab === k ? 'active' : ''}`}>
                  {label} <span className="tabular-nums opacity-70">{n}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input className="form-control !h-8 !pl-8 w-full text-xs" placeholder="Search serial, MAC, name, customer…" value={onuQ} onChange={e => setOnuQ(e.target.value)} />
              </div>
              {ponOptions.length > 0 && (
                <select className="form-select !h-8 !w-auto text-xs" value={ponFilter} onChange={e => setPonFilter(e.target.value)} aria-label="Filter by PON port">
                  <option value="">All PON ports</option>
                  {ponOptions.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              )}
            </div>
          </div>

          <div className="table-wrap overflow-auto max-h-[580px] flex-1" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover text-[11px] w-full min-w-[740px] mobile-card-table">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="px-2.5 py-2 text-left">Device</th>
                  <th className="px-2.5 py-2 text-left">Cabinet / Port</th>
                  <th className="px-2.5 py-2 text-left">Signal</th>
                  <th className="px-2.5 py-2 text-left">Status</th>
                  <th className="px-2.5 py-2 text-left">Customer</th>
                  <th className="px-2.5 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {paneRows.slice(0, 200).map((o: any) => (
                  <tr key={o.id} className="border-t border-border/70">
                    <td data-label="Device" className="px-2.5 py-1.5">
                      <div className="font-semibold truncate max-w-[180px]">{o.name || o.serial_number || '-'}</div>
                      <div className="text-[10px] font-mono text-muted-foreground">{o.serial_number || ''}{o.mac_address ? ` · ${o.mac_address}` : ''}</div>
                    </td>
                    <td data-label="Cabinet / Port" className="px-2.5 py-1.5 whitespace-nowrap">
                      <div>{o.olt_name || '-'}</div>
                      <div className="text-[10px] font-mono text-muted-foreground">PON {o.pon_port || '-'}{o.onu_id ? ` · #${o.onu_id}` : ''}</div>
                    </td>
                    <td data-label="Signal" className="px-2.5 py-1.5">
                      <SignalMeter rx={o.rx_power_dbm} />
                      <div className="mt-0.5"><OpticalBadge status={o.optical_status} /></div>
                    </td>
                    <td data-label="Status" className="px-2.5 py-1.5">
                      <OnuStatusBadge status={o.status} />
                      {o.distance_m != null && <div className="text-[10px] text-muted-foreground mt-0.5 tabular-nums">{o.distance_m} m</div>}
                    </td>
                    <td data-label="Customer" className="px-2.5 py-1.5">
                      {o.subscriber_id ? (
                        <Link href={`/subscribers/${encodeURIComponent(o.subscriber_id)}`} className="hover:underline text-primary font-medium block truncate max-w-[150px]">
                          {o.subscriber_name || o.subscriber_code || 'Customer'}
                        </Link>
                      ) : <span className="text-muted-foreground">Unmatched</span>}
                    </td>
                    <td data-label="Actions" className="px-2.5 py-1.5 text-right whitespace-nowrap">
                      <button type="button" onClick={() => void loadHistory(o, 168)} className="btn btn-ghost btn-sm">Trend</button>
                      {o.olt_id && <Link href={`/olts/${o.olt_id}`} className="btn btn-ghost btn-sm inline-flex items-center gap-1">Open <ExternalLink className="w-3 h-3" /></Link>}
                    </td>
                  </tr>
                ))}
                {!paneRows.length && (
                  <tr>
                    <td colSpan={6} className="px-3 py-10 text-center text-muted-foreground">
                      {loading ? 'Loading devices…' : paneTab === 'PROBLEMS' ? 'No weak or critical optical signals right now.' : 'No devices match the current filters.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {paneRows.length > 200 && (
              <div className="p-2 text-center text-[11px] text-muted-foreground border-t border-border">
                Showing top 200 of {paneRows.length} devices — narrow with search/PON filter or export CSV.
              </div>
            )}
          </div>
        </div>
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto" onClick={() => setModal(null)}>
          <div className="w-full max-w-2xl card my-8" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="font-bold">{modal === 'new' ? 'Add fiber cabinet (OLT)' : 'Edit fiber cabinet'}</h2>
              <button onClick={() => setModal(null)} className="p-2 rounded-lg hover:bg-muted" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <F label="Name"><input className="form-control" value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></F>
              <F label="Vendor">
                <select className="form-select" value={form.vendor || 'VSOL'} onChange={e => setForm({ ...form, vendor: e.target.value })}>
                  {['HUAWEI', 'BDCOM', 'ZTE', 'VSOL', 'CDATA', 'HSGQ', 'FIBERHOME', 'RAISCOM', 'OTHER'].map(v => <option key={v}>{v}</option>)}
                </select>
                {vendorHint?.note && <div className="text-[10px] text-muted-foreground mt-1">{vendorHint.ponType} · {vendorHint.note}</div>}
              </F>
              <F label="Model"><input className="form-control" value={form.model || ''} onChange={e => setForm({ ...form, model: e.target.value })} /></F>
              <F label="Network address (IP)"><input className="form-control" value={form.host || ''} onChange={e => setForm({ ...form, host: e.target.value })} /></F>
              <F label="SSH/Telnet port"><input className="form-control" type="number" value={form.ssh_port ?? ''} onChange={e => setForm({ ...form, ssh_port: e.target.value })} /></F>
              <F label="SNMP port"><input className="form-control" type="number" value={form.snmp_port ?? ''} onChange={e => setForm({ ...form, snmp_port: e.target.value })} /></F>
              <F label="Username"><input className="form-control" value={form.username || ''} onChange={e => setForm({ ...form, username: e.target.value })} /></F>
              <F label="Password"><input className="form-control" type="password" value={form.password || ''} onChange={e => setForm({ ...form, password: e.target.value })} placeholder={modal !== 'new' && form.has_password ? 'Saved — leave blank to keep current' : ''} autoComplete="new-password" /></F>
              <F label="Enable password (optional)"><input className="form-control" type="password" value={form.enable_password || ''} onChange={e => setForm({ ...form, enable_password: e.target.value })} placeholder={modal !== 'new' && form.has_enable_password ? 'Saved — leave blank to keep current' : 'For privileged CLI mode'} autoComplete="new-password" /></F>
              <F label="SNMP community"><input className="form-control" value={form.snmp_community || ''} onChange={e => setForm({ ...form, snmp_community: e.target.value })} placeholder={modal !== 'new' && form.has_snmp_community ? 'Saved — leave blank to keep current' : 'public'} /></F>
              <F label="Site"><input className="form-control" value={form.site || ''} onChange={e => setForm({ ...form, site: e.target.value })} /></F>
              <F label="Private tunnel (WireGuard)">
                <select className="form-select" value={form.wg_peer_id || ''} onChange={e => setForm({ ...form, wg_peer_id: e.target.value || '' })}>
                  <option value="">None (direct/host-routed)</option>
                  {wgPeers.map((p: any) => (<option key={p.id} value={p.id}>{p.name} {p.site_name ? `— ${p.site_name}` : ''} ({p.tunnel_ip || '-'})</option>))}
                </select>
              </F>
              <label className="md:col-span-2 flex items-center gap-2 text-xs">
                <input type="checkbox" checked={form.is_enabled !== false} onChange={e => setForm({ ...form, is_enabled: e.target.checked })} className="accent-primary" />
                Enabled for polling and discovery
              </label>
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
              <button onClick={() => setModal(null)} className="btn btn-outline">Cancel</button>
              <button onClick={() => void saveOlt()} disabled={busy === 'save'} className="btn btn-primary">{busy === 'save' ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {histOnu && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto" onClick={() => setHistOnu(null)}>
          <div className="w-full max-w-2xl card my-8" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-border flex-wrap">
              <div>
                <h2 className="font-bold">Signal history</h2>
                <div className="text-xs text-muted-foreground font-mono">{histOnu.name || histOnu.serial_number} • PON {histOnu.pon_port}</div>
              </div>
              <div className="flex items-center gap-1.5">
                {([[24, '24h'], [168, '7d'], [720, '30d'], [2160, '90d']] as const).map(([h, label]) => (
                  <button key={h} onClick={() => void loadHistory(histOnu, h)} className={`filter-chip ${histHours === h ? 'active' : ''}`}>{label}</button>
                ))}
                <button onClick={() => setHistOnu(null)} className="btn btn-ghost btn-icon ml-1" aria-label="Close"><X className="w-4 h-4" /></button>
              </div>
            </div>
            <div className="p-5 space-y-4">
              {histLoading ? (
                <div aria-hidden="true" className="space-y-3"><div className="skeleton h-44" /><div className="skeleton h-32" /></div>
              ) : !histRows.length ? (
                <div className="text-center text-sm text-muted-foreground py-8">No historical optical samples recorded for this window yet.</div>
              ) : (
                <>
                  <TelemetryChart
                    title="Signal strength (dBm)"
                    subtitle={`Last ${histHours >= 48 ? `${Math.round(histHours / 24)} days` : `${histHours} hours`}`}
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
      <ConfirmDialog open={!!confirmDeleteOlt} title="Delete fiber cabinet?" message={confirmDeleteOlt ? `Delete fiber cabinet "${confirmDeleteOlt.name}" and its ONU records?` : ''} tone="danger" confirmLabel="Delete" onConfirm={() => { const o = confirmDeleteOlt; setConfirmDeleteOlt(null); if (o) void delOlt(o); }} onCancel={() => setConfirmDeleteOlt(null)} />
    </div>
  );
}

function F({ label, children }: any) { return <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div>{children}</label>; }
