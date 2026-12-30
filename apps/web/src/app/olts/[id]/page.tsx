'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  ArrowLeft, RefreshCw, Play, Search, Radio, Wifi, CheckCircle2, X, Server,
  Activity, Signal, Network, Gauge, Layers, RadioTower,
  Pencil, RotateCcw, Ban, Package, Download, Link2,
} from 'lucide-react';
import { TelemetryChart } from '@/components/charts/telemetry-chart';
import { SignalMeter, OpticalBadge, OnuStatusBadge } from '@/components/olt/friendly';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

function csvCell(v: any) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function Stat({ label, value, sub, tone = 'primary', onClick }: { label: string; value: React.ReactNode; sub?: string; tone?: string; onClick?: () => void }) {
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
  const [vendors, setVendors] = useState<any[]>([]);
  const [wgPeers, setWgPeers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authModal, setAuthModal] = useState<any>(null);
  const [authSub, setAuthSub] = useState('');
  const [linkModal, setLinkModal] = useState<any>(null);
  const [linkSub, setLinkSub] = useState('');
  const [linkName, setLinkName] = useState('');
  const [editModal, setEditModal] = useState(false);
  const [editForm, setEditForm] = useState<any>({});
  const [q, setQ] = useState('');
  const [ponFilter, setPonFilter] = useState('');
  const searchParams = useSearchParams();
  const [chip, setChip] = useState<string>(() => {
    const sp = String(searchParams?.get('signal') || searchParams?.get('status') || '').toUpperCase();
    return ['CRITICAL', 'WARNING', 'GOOD', 'WORKING', 'OFFLINE', 'UNLINKED'].includes(sp) ? sp : '';
  });
  const [histOnu, setHistOnu] = useState<any>(null);
  const [histHours, setHistHours] = useState(168);
  const [histRows, setHistRows] = useState<any[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);
  const [polling,setPolling]=useState(true);
  const [lastUpdatedAt,setLastUpdatedAt]=useState<Date|null>(null);

  useEffect(() => {
    if (!authModal && !linkModal && !editModal && !histOnu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setAuthModal(null); setLinkModal(null); setEditModal(false); setHistOnu(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authModal, linkModal, editModal, histOnu]);

  const openOnuHistory = async (onu: any, hours = 168) => {
    if (!token) return;
    setHistOnu(onu); setHistHours(hours); setHistRows([]); setHistLoading(true);
    try {
      const r = await apiFetch<{ data: any[] }>(`/api/olt/onus/${onu.id}/history?hours=${hours}`, {}, token);
      setHistRows(r.data || []);
    } catch { setHistRows([]); } finally { setHistLoading(false); }
  };

  const load = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    try {
      const [o, on, subs, v, w] = await Promise.all([
        apiFetch<any>(`/api/olt/olts/${id}`, {}, token),
        apiFetch<{ data: any[] }>(`/api/olt/onus?olt_id=${encodeURIComponent(id)}`, {}, token),
        apiFetch<{ data: any[] }>('/api/subscribers?limit=1000', {}, token).catch(() => ({ data: [] })),
        apiFetch<{ data: any[] }>('/api/olt/vendors', {}, token).catch(() => ({ data: [] })),
        apiFetch<{ data: any[] }>('/api/wireguard/peers', {}, token).catch(() => ({ data: [] })),
      ]);
      setOlt(o); setOnus(on.data || []); setSubscribers(subs.data || []);
      setVendors(v.data || []); setWgPeers(w.data || []);
      setError(null);
      setLastUpdatedAt(new Date());
    } catch (e: any) {
      setError(e.message || 'Failed to load OLT');
    } finally {
      setLoading(false);
    }
  }, [token, id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(()=>{ if(!polling) return; const t=window.setInterval(()=>{ if(!document.hidden) void load(); },30000); return ()=>window.clearInterval(t); },[polling,load]);
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); } }, [msg]);

  const run = async (key: string, label: string, fn: () => Promise<any>) => {
    if (!token || busy) return;
    setBusy(key); setError(null); setMsg(null);
    try {
      const r = await fn();
      if (r && r.ok === false) setError(r.note || r.message || `${label} failed`);
      else setMsg(typeof r?.message === 'string' ? r.message : label);
      await load();
      return r;
    } catch (e: any) {
      setError(e.message || `${label} failed`);
    } finally {
      setBusy(null);
    }
  };

  const testOlt = () => run('test', 'OLT test complete', () => apiFetch<any>(`/api/olt/olts/${id}/test`, { method: 'POST' }, token!));
  const discover = () => run('disc', 'Discovery complete', async () => {
    const r = await apiFetch<any>(`/api/olt/olts/${id}/discover`, { method: 'POST' }, token!);
    return { ...r, message: `Discovered ${r.discovered} ONU(s)${r.auto_linked ? `, auto-linked ${r.auto_linked}` : ''}. ${r.note || ''}`.trim() };
  });
  const refreshTelemetry = () => run('tel', 'Telemetry refreshed', async () => {
    const r = await apiFetch<any>('/api/olt/onus/refresh-telemetry', { method: 'POST', body: JSON.stringify({ olt_id: id }) }, token!);
    if (r.simulated) return { ok: false, note: r.note || 'SNMP telemetry unavailable; existing readings were kept.' };
    return { ...r, message: `Refreshed optical telemetry for ${r.updated} ONU(s) via SNMP.` };
  });
  const autoLink = () => run('link', 'Auto-link complete', async () => {
    const r = await apiFetch<any>('/api/olt/auto-link', { method: 'POST', body: JSON.stringify({ allowFdb: true, limit: 500 }) }, token!);
    return { ...r, message: `Auto-link checked ${r.checked || 0} subscriber(s), linked ${r.linked?.length || 0} ONU(s).` };
  });
  const syncAllInventory = () => run('syncinv', 'Inventory sync complete', async () => {
    const r = await apiFetch<any>('/api/olt/sync-inventory', { method: 'POST', body: JSON.stringify({ limit: 500 }) }, token!);
    return { ...r, message: `Synced ${r.synced ?? r.updated ?? 0} linked ONU(s) to Inventory.` };
  });

  const authorize = async () => {
    if (!token || !authModal || busy) return;
    setBusy('auth'); setError(null);
    try {
      const r = await apiFetch<any>(`/api/olt/onus/${authModal.id}/authorize`, {
        method: 'POST',
        body: JSON.stringify({ subscriber_id: authSub || null, name: authModal.name || authModal.serial_number }),
      }, token);
      setMsg(r.message); setAuthModal(null); setAuthSub(''); await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const saveOnuLink = async () => {
    if (!token || !linkModal || busy) return;
    setBusy('savelink'); setError(null);
    try {
      await apiFetch(`/api/olt/onus/${linkModal.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: linkName.trim() || linkModal.serial_number, subscriber_id: linkSub || null }),
      }, token);
      setMsg('ONU updated.'); setLinkModal(null); await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const rebootOnu = async (onu: any) => {
    await run(`reb-${onu.id}`, 'Reboot requested', async () => {
      const r = await apiFetch<any>(`/api/olt/onus/${onu.id}/reboot`, { method: 'POST', body: JSON.stringify({}) }, token!);
      const dry = r?.provisioning && !r.provisioning.applied ? ' (DRY_RUN — no SSH command executed)' : '';
      return { ...r, message: `${r.message}${dry}` };
    });
  };

  const deauthOnu = async (onu: any) => {
    await run(`deauth-${onu.id}`, 'ONU deauthorized', async () => {
      const r = await apiFetch<any>(`/api/olt/onus/${onu.id}/deauthorize`, { method: 'POST', body: JSON.stringify({}) }, token!);
      const dry = r?.provisioning && !r.provisioning.applied ? ' (DRY_RUN on OLT)' : '';
      return { ...r, message: `${r.message}${dry}` };
    });
  };

  const syncSingleInventory = async (onu: any) => {
    await run(`inv-${onu.id}`, 'ONU synced to inventory', () =>
      apiFetch<any>(`/api/olt/onus/${onu.id}/sync-inventory`, { method: 'POST' }, token!));
  };

  const openEditOlt = () => {
    setEditForm({
      ...olt,
      ssh_port: String(olt.ssh_port ?? 23),
      snmp_port: String(olt.snmp_port ?? 161),
      password: '', enable_password: '', snmp_community: '',
      wg_peer_id: olt.wg_peer_id || '',
    });
    setEditModal(true);
  };

  const saveEditOlt = async () => {
    if (!token || busy) return;
    setBusy('editolt'); setError(null);
    try {
      const payload: any = {
        ...editForm,
        name: String(editForm.name || '').trim(),
        host: String(editForm.host || '').trim(),
        ssh_port: Number(editForm.ssh_port) || 23,
        snmp_port: Number(editForm.snmp_port) || 161,
        is_enabled: editForm.is_enabled !== false,
      };
      if (!payload.password) delete payload.password;
      if (!payload.enable_password) delete payload.enable_password;
      if (!payload.snmp_community) delete payload.snmp_community;
      await apiFetch(`/api/olt/olts/${id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      setMsg('Fiber cabinet updated.'); setEditModal(false); await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return onus.filter(o => {
      if (ponFilter && String(o.pon_port || '') !== ponFilter) return false;
      if (!term) return true;
      return [o.serial_number, o.name, o.pon_port, o.subscriber_name, o.subscriber_code, o.mac_address, o.status, o.optical_status]
        .some(v => String(v || '').toLowerCase().includes(term));
    });
  }, [onus, q, ponFilter]);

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

  const exportCsv = () => {
    const header = ['OLT', 'PON Port', 'ONU ID', 'Name', 'Serial', 'MAC', 'Status', 'Optical Status', 'Rx dBm', 'Tx dBm', 'Distance m', 'Temp C', 'Voltage V', 'Bias mA', 'Subscriber', 'Client Code'];
    const lines = [header.map(csvCell).join(',')];
    for (const o of chipFiltered) {
      lines.push([olt?.name, o.pon_port, o.onu_id, o.name, o.serial_number, o.mac_address, o.status, o.optical_status, o.rx_power_dbm, o.tx_power_dbm, o.distance_m, o.temperature_c, o.voltage_v, o.tx_bias_ma, o.subscriber_name, o.subscriber_code].map(csvCell).join(','));
    }
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `olt-${String(olt?.name || id).replace(/[^A-Za-z0-9_-]/g, '_')}-onus.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`Exported ${chipFiltered.length} ONU row(s).`);
  };

  const scrollToTable = () => document.getElementById('onu-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const applyChip = (c: string) => { setChip(c); scrollToTable(); };
  const vendorProfile = useMemo(() => {
    if (!olt) return null;
    const hay = `${olt.vendor || ''} ${olt.model || ''}`.toUpperCase();
    return vendors.find(v => (v.match || []).some((m: string) => hay.includes(m))) || vendors.find(v => v.key === olt.vendor) || null;
  }, [olt, vendors]);

  if (loading && !olt) return (
    <div className="space-y-4" aria-hidden="true">
      <div className="skeleton h-10 w-64" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{[0, 1, 2, 3].map(i => (<div key={i} className="skeleton h-24" />))}</div>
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
          <p className="page-subtitle">
            {olt.vendor} {olt.model || ''} · {olt.site || 'No site set'} · <span className="font-mono">{olt.host}</span>
            {olt.wg_peer_name && <> · via tunnel <span className="text-info font-medium">{olt.wg_peer_name}</span></>}
          </p>
        </div>
        <div className="page-actions flex-wrap">
          <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={()=>setPolling(p=>!p)} onRefresh={()=>void load()} />
          <AutomationShortcut compact category="network" label="Automation" />
          <button onClick={() => void load()} disabled={loading} className="btn btn-outline btn-sm md:h-9"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          <button onClick={openEditOlt} className="btn btn-outline btn-sm md:h-9"><Pencil className="w-3.5 h-3.5" />Edit</button>
          <button onClick={() => void testOlt()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Play className="w-3.5 h-3.5" />{busy === 'test' ? 'Testing…' : 'Test'}</button>
          <button onClick={() => void discover()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Search className="w-3.5 h-3.5" />{busy === 'disc' ? 'Scanning…' : 'Discover'}</button>
          <button onClick={() => void refreshTelemetry()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Radio className="w-3.5 h-3.5" />{busy === 'tel' ? 'Polling…' : 'Refresh signal'}</button>
          <button onClick={() => void autoLink()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Wifi className="w-3.5 h-3.5" />{busy === 'link' ? 'Matching…' : 'Match'}</button>
          <button onClick={() => void syncAllInventory()} disabled={!!busy} className="btn btn-outline btn-sm md:h-9"><Package className="w-3.5 h-3.5" />{busy === 'syncinv' ? 'Syncing…' : 'Sync inventory'}</button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{msg}</div>}

      <div className={`card p-3.5 flex items-start gap-3 ${derived.critical > 0 ? 'border-warning/50' : ''}`}>
        <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${olt.status === 'ONLINE' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}><RadioTower className="w-4 h-4" /></span>
        <div className="text-sm">
          <div className="font-semibold">At a glance — {onus.length} home device{onus.length === 1 ? '' : 's'} on this cabinet</div>
          <div className="text-muted-foreground mt-0.5 text-xs">
            {derived.online} working · {derived.offline} offline
            {derived.critical > 0 ? <> · <span className="text-danger font-medium">{derived.critical} signal problems</span></> : ''}
            {derived.warning > 0 ? <> · <span className="text-warning font-medium">{derived.warning} weak signal</span></> : ''}
            {derived.discoveredCount > 0 ? <> · <span className="font-medium">{derived.discoveredCount} new waiting</span></> : ''}.
            {vendorProfile ? <> <span className="text-foreground/80">[{vendorProfile.enrichment}]</span> {vendorProfile.note}</> : null}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2.5">
        <Stat label="Status" value={<OnuStatusBadge status={olt.status} />} sub={olt.last_seen_at ? new Date(olt.last_seen_at).toLocaleString() : 'Never checked'} tone={olt.status === 'ONLINE' ? 'success' : olt.status === 'OFFLINE' ? 'danger' : 'secondary'} />
        <Stat label="Home devices" value={s.total_onus ?? onus.length} sub={`${derived.ponCount} PON ports`} tone="info" onClick={() => applyChip('')} />
        <Stat label="Working / Offline" value={<><span className="text-success">{s.online_onus ?? derived.online}</span><span className="text-muted-foreground text-base"> / </span><span className="text-danger">{s.offline_onus ?? derived.offline}</span></>} tone="success" onClick={() => applyChip('WORKING')} />
        <Stat label="Activated" value={s.authorized_onus ?? 0} sub={`${s.discovered_onus ?? derived.discoveredCount} waiting`} tone="purple" onClick={() => document.getElementById('discovered-devices')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />
        <Stat label="Matched" value={<span className="text-success">{s.linked_onus ?? derived.linked}</span>} sub={`${derived.unlinked} unmatched`} tone="teal" onClick={() => applyChip('UNLINKED')} />
        <Stat label="Problems" value={<span className="text-danger">{derived.critical}</span>} sub={`${derived.warning} weak`} tone="danger" onClick={() => applyChip('CRITICAL')} />
        <Stat label="Good signal" value={<span className="text-success">{derived.normal}</span>} sub={`${derived.unknownOpt} no data`} tone="success" onClick={() => applyChip('GOOD')} />
        <Stat label="Average signal" value={s.avg_rx_power_dbm != null ? <SignalMeter rx={Number(s.avg_rx_power_dbm)} showValue={false} /> : '—'} sub={s.avg_rx_power_dbm != null ? `${Number(s.avg_rx_power_dbm).toFixed(1)} dBm avg` : 'No readings'} tone="warning" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="xl:col-span-1 space-y-3">
          <div className="card p-3">
            <h2 className="font-bold text-sm flex items-center gap-2 mb-2"><Activity className="w-4 h-4 text-primary" />Device information</h2>
            <KV k="Cabinet name" v={olt.name} />
            <KV k="Brand / model" v={`${olt.vendor || '-'} ${olt.model || ''}`} />
            <KV k="Network address" v={olt.host} mono />
            <KV k="Status" v={<OnuStatusBadge status={olt.status} />} />
            <KV k="Polling enabled" v={olt.is_enabled === false ? 'No' : 'Yes'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold text-sm flex items-center gap-2 mb-2"><Server className="w-4 h-4 text-primary" />Technical details</h2>
            <KV k="OLT ID" v={olt.id} mono />
            <KV k="SSH/Telnet port" v={olt.ssh_port ?? 23} />
            <KV k="SNMP port" v={olt.snmp_port ?? 161} />
            <KV k="Username" v={olt.username || '-'} />
            <KV k="Password" v={olt.has_password ? 'Configured (hidden)' : 'Not set'} />
            <KV k="Enable password" v={olt.has_enable_password ? 'Configured (hidden)' : 'Not set'} />
            <KV k="SNMP community" v={olt.has_snmp_community ? 'Configured (hidden)' : 'Not set'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold text-sm flex items-center gap-2 mb-2"><Network className="w-4 h-4 text-primary" />Location &amp; connection</h2>
            <KV k="Site" v={olt.site || '-'} />
            <KV k="Private tunnel (WireGuard)" v={olt.wg_peer_name || 'Direct connection'} />
            <KV k="Tunnel address" v={olt.wg_peer_tunnel_ip || '-'} mono />
            <KV k="Last checked" v={olt.last_seen_at ? new Date(olt.last_seen_at).toLocaleString() : 'Never'} />
            <KV k="Updated" v={olt.updated_at ? new Date(olt.updated_at).toLocaleString() : '-'} />
          </div>

          <div className="card p-3">
            <h2 className="font-bold text-sm flex items-center gap-2 mb-2"><Gauge className="w-4 h-4 text-primary" />Signal health</h2>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <button type="button" onClick={() => applyChip('GOOD')} className="dash-stat compact dash-stat-success text-left"><span className="dash-stat-body"><span className="dash-stat-label">Good (&gt; -25)</span><span className="dash-stat-value tabular-nums">{derived.normal}</span></span></button>
              <button type="button" onClick={() => applyChip('WARNING')} className="dash-stat compact dash-stat-warning text-left"><span className="dash-stat-body"><span className="dash-stat-label">Weak (-27..-25)</span><span className="dash-stat-value tabular-nums">{derived.warning}</span></span></button>
              <button type="button" onClick={() => applyChip('CRITICAL')} className="dash-stat compact dash-stat-danger text-left"><span className="dash-stat-body"><span className="dash-stat-label">Problem</span><span className="dash-stat-value tabular-nums">{derived.critical}</span></span></button>
              <button type="button" onClick={() => applyChip('')} className="dash-stat compact dash-stat-secondary text-left"><span className="dash-stat-body"><span className="dash-stat-label">No data</span><span className="dash-stat-value tabular-nums">{derived.unknownOpt}</span></span></button>
            </div>
          </div>

          <div className="card p-3">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-bold text-sm flex items-center gap-2"><Layers className="w-4 h-4 text-primary" />Fiber ports (PON)</h2>
              {ponFilter && <button onClick={() => setPonFilter('')} className="text-[11px] text-primary hover:underline">Show all</button>}
            </div>
            <div className="space-y-2 max-h-[280px] overflow-auto">
              {derived.ponRows.map(p => (
                <button
                  key={p.pon}
                  type="button"
                  onClick={() => { setPonFilter(ponFilter === p.pon ? '' : p.pon); scrollToTable(); }}
                  className={`w-full text-left p-2.5 rounded-xl border transition-colors ${ponFilter === p.pon ? 'border-primary bg-primary/10' : 'border-border/70 bg-muted/20 hover:bg-muted/35'}`}
                >
                  <div className="flex items-center justify-between gap-2"><span className="font-semibold text-xs font-mono">{p.pon}</span><span className="text-[11px] text-muted-foreground tabular-nums">{p.total} ONU(s)</span></div>
                  <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
                    <span className="badge badge-success">On {p.online}</span>
                    <span className="badge badge-danger">Off {p.offline}</span>
                    {p.discovered > 0 && <span className="badge badge-warning">New {p.discovered}</span>}
                    {p.critical > 0 && <span className="badge badge-danger">Prob {p.critical}</span>}
                    {p.warning > 0 && <span className="badge badge-warning">Weak {p.warning}</span>}
                  </div>
                </button>
              ))}
              {!derived.ponRows.length && <div className="empty-panel"><span className="empty-panel-icon"><Layers className="w-5 h-5" /></span><div><div className="text-sm font-semibold">No devices yet</div><p className="text-[11px] text-muted-foreground mt-1">Click Discover above to scan this cabinet.</p></div></div>}
            </div>
          </div>
        </div>

        <div className="xl:col-span-2 space-y-3">
          {discovered.length > 0 && (
            <div className="alert alert-warning scroll-mt-24" id="discovered-devices">
              <h2 className="font-bold flex items-center gap-2 mb-1"><Signal className="w-4 h-4 text-warning" />New devices found — ready to activate ({discovered.length})</h2>
              <p className="text-xs text-muted-foreground mb-3">Activate to allow traffic and optionally link to a customer.</p>
              <div className="space-y-2 max-h-[240px] overflow-auto">
                {discovered.map(o => (
                  <div key={o.id} className="card p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-sm">
                      <div className="font-semibold font-mono">{o.serial_number || 'N/A'} <span className="text-muted-foreground font-sans font-normal">• PON {o.pon_port}{o.onu_id ? ` • ONU ${o.onu_id}` : ''}</span></div>
                      <div className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <SignalMeter rx={o.rx_power_dbm} />
                        <span>Sent <b className="text-foreground tabular-nums">{o.tx_power_dbm ?? '-'} dBm</b></span>
                        <span>Dist <b className="text-foreground tabular-nums">{o.distance_m != null ? `${o.distance_m} m` : '-'}</b></span>
                        <OpticalBadge status={o.optical_status} />
                      </div>
                    </div>
                    <button onClick={() => { setAuthModal(o); setAuthSub(''); }} disabled={!!busy} className="btn btn-primary btn-sm"><CheckCircle2 className="w-3.5 h-3.5" />Activate</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="px-3 py-2.5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-sm flex items-center gap-2 flex-wrap">
                  All home devices ({chipFiltered.length}{(chip || q || ponFilter) ? ` / ${activeOnus.length}` : ''})
                  {ponFilter && <button onClick={() => setPonFilter('')} className="badge badge-info hover:opacity-80">PON {ponFilter} ×</button>}
                </div>
                <div className="text-[11px] text-muted-foreground">Link customers, check trends, reboot, deauthorize, or export CSV.</div>
              </div>
              <div className="flex items-center gap-2">
                <div className="input-icon w-full sm:w-64"><Search className="w-4 h-4" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search serial, MAC, customer…" className="form-control !h-8 text-xs" /></div>
                <button onClick={exportCsv} disabled={!chipFiltered.length} className="btn btn-outline btn-sm shrink-0" aria-label="Export CSV"><Download className="w-3.5 h-3.5" />CSV</button>
              </div>
            </div>
            <div className="px-3 py-2 border-b border-border/60 flex flex-wrap gap-1.5 items-center" role="group" aria-label="Filter devices">
              {([['', 'All', chipCounts.ALL], ['WORKING', 'Working', chipCounts.WORKING], ['OFFLINE', 'Offline', chipCounts.OFFLINE], ['CRITICAL', 'Problems', chipCounts.CRITICAL], ['WARNING', 'Weak', chipCounts.WARNING], ['GOOD', 'Good', chipCounts.GOOD], ['UNLINKED', 'Unmatched', chipCounts.UNLINKED]] as const).map(([k, label, n]) => (
                <button key={k || 'all'} type="button" onClick={() => setChip(k)} className={`filter-chip ${chip === k ? 'active' : ''}`}>{label} <span className="tabular-nums opacity-70">{n}</span></button>
              ))}
            </div>
            <div id="onu-table" className="table-wrap overflow-auto max-h-[620px] scroll-mt-24">
              <table className="table table-hover text-[11px] min-w-[780px] mobile-card-table">
                <thead className="sticky top-0 z-10"><tr>
                  <th className="px-2 py-1.5 text-left">Device</th>
                  <th className="px-2 py-1.5 text-left">Customer</th>
                  <th className="px-2 py-1.5 text-left">Signal</th>
                  <th className="px-2 py-1.5 text-left">Distance / DDM</th>
                  <th className="px-2 py-1.5 text-left">Status</th>
                  <th className="px-2 py-1.5 text-right">Actions</th>
                </tr></thead>
                <tbody>
                  {chipFiltered.map(o => (
                    <tr key={o.id} className="border-t border-border/70">
                      <td data-label="Device" className="px-2 py-1.5">
                        <div className="font-semibold">{o.name || o.serial_number}</div>
                        <div className="text-[10px] text-muted-foreground font-mono">{o.serial_number} • PON {o.pon_port}{o.onu_id ? ` • #${o.onu_id}` : ''}{o.mac_address ? ` • ${o.mac_address}` : ''}</div>
                      </td>
                      <td data-label="Customer" className="px-2 py-1.5">
                        {o.subscriber_id ? (
                          <Link href={`/subscribers/${encodeURIComponent(o.subscriber_id)}`} className="hover:underline text-primary font-medium block">
                            <div>{o.subscriber_name || o.subscriber_code || 'Customer'}</div>
                            {o.subscriber_code && <div className="text-[10px] text-muted-foreground font-mono">{o.subscriber_code}</div>}
                          </Link>
                        ) : (
                          <button type="button" onClick={() => { setLinkModal(o); setLinkSub(''); setLinkName(o.name || o.serial_number || ''); }} className="text-primary hover:underline text-[11px] inline-flex items-center gap-1">
                            <Link2 className="w-3 h-3" />Link customer
                          </button>
                        )}
                      </td>
                      <td data-label="Signal" className="px-2 py-1.5">
                        <SignalMeter rx={o.rx_power_dbm} />
                        <div className="text-[10px] text-muted-foreground tabular-nums mt-0.5">Tx {o.tx_power_dbm ?? '-'} dBm</div>
                      </td>
                      <td data-label="Distance / DDM" className="px-2 py-1.5 text-muted-foreground tabular-nums text-[10px]">
                        <div>{o.distance_m != null ? `${o.distance_m} m` : '-'} · {o.temperature_c != null ? `${Number(o.temperature_c).toFixed(1)} °C` : '-'}</div>
                        <div>{o.voltage_v != null ? `${Number(o.voltage_v).toFixed(2)} V` : '-'} · {o.tx_bias_ma != null ? `${Number(o.tx_bias_ma).toFixed(1)} mA` : '-'}</div>
                      </td>
                      <td data-label="Status" className="px-2 py-1.5">
                        <OnuStatusBadge status={o.status} />
                        <div className="mt-1"><OpticalBadge status={o.optical_status} /></div>
                      </td>
                      <td data-label="Actions" className="px-2 py-1.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button type="button" onClick={() => void openOnuHistory(o)} className="p-1.5 rounded hover:bg-muted" title="Signal trend" aria-label={`Signal trend for ${o.name || o.serial_number}`}><Activity className="w-3.5 h-3.5 text-primary" /></button>
                          <button type="button" onClick={() => { setLinkModal(o); setLinkSub(o.subscriber_id || ''); setLinkName(o.name || o.serial_number || ''); }} className="p-1.5 rounded hover:bg-muted" title="Edit / link customer" aria-label={`Edit ${o.name || o.serial_number}`}><Link2 className="w-3.5 h-3.5" /></button>
                          {o.subscriber_id && <button type="button" onClick={() => void syncSingleInventory(o)} disabled={!!busy} className="p-1.5 rounded hover:bg-muted" title="Sync to inventory" aria-label={`Sync ${o.name || o.serial_number} to inventory`}><Package className="w-3.5 h-3.5" /></button>}
                          <button type="button" onClick={() => setConfirmAction({title:'Reboot ONU?',message:`Send reboot request for ONU "${o.name || o.serial_number}"?`, onConfirm: () => void rebootOnu(o)})} disabled={!!busy} className="p-1.5 rounded hover:bg-muted text-warning" title="Reboot ONU" aria-label={`Reboot ${o.name || o.serial_number}`}><RotateCcw className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => setConfirmAction({title:'Deauthorize ONU?',message:`Mark ONU "${o.name || o.serial_number}" as DEAUTHORIZED?`, onConfirm: () => void deauthOnu(o)})} disabled={!!busy} className="p-1.5 rounded hover:bg-danger/10 text-danger" title="Deauthorize ONU" aria-label={`Deauthorize ${o.name || o.serial_number}`}><Ban className="w-3.5 h-3.5" /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!chipFiltered.length && <tr><td colSpan={6} className="empty-state">No devices match this filter.{(chip || q || ponFilter) && <div className="mt-3"><button type="button" onClick={() => { setChip(''); setQ(''); setPonFilter(''); }} className="btn btn-outline btn-sm">Show all devices</button></div>}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {authModal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto" onClick={() => setAuthModal(null)}>
          <div className="w-full max-w-lg card my-8" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-border"><h2 className="font-bold">Activate this device</h2><button onClick={() => setAuthModal(null)} className="btn btn-ghost btn-icon" aria-label="Close"><X className="w-4 h-4" /></button></div>
            <div className="p-5 space-y-3 text-sm">
              <div className="p-3 rounded-xl bg-muted/40 border border-border"><div className="font-mono font-semibold">{authModal.serial_number}</div><div className="text-xs text-muted-foreground">{olt.name} • PON {authModal.pon_port}</div></div>
              <label className="block"><div className="form-label">Customer (optional)</div>
                <select className="form-select" value={authSub} onChange={e => setAuthSub(e.target.value)}>
                  <option value="">No subscriber link</option>
                  {subscribers.map((s: any) => (<option key={s.id} value={s.id}>{s.client_code || ''} — {s.full_name} ({s.username || 'no username'})</option>))}
                </select>
              </label>
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
              <button onClick={() => setAuthModal(null)} className="btn btn-outline">Cancel</button>
              <button onClick={() => void authorize()} disabled={busy === 'auth'} className="btn btn-primary"><CheckCircle2 className="w-4 h-4" />{busy === 'auth' ? 'Activating…' : 'Activate device'}</button>
            </div>
          </div>
        </div>
      )}

      {linkModal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto" onClick={() => setLinkModal(null)}>
          <div className="w-full max-w-lg card my-8" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-border"><h2 className="font-bold">Edit / link ONU</h2><button onClick={() => setLinkModal(null)} className="btn btn-ghost btn-icon" aria-label="Close"><X className="w-4 h-4" /></button></div>
            <div className="p-5 space-y-3 text-sm">
              <div className="p-3 rounded-xl bg-muted/40 border border-border"><div className="font-mono font-semibold">{linkModal.serial_number}</div><div className="text-xs text-muted-foreground">PON {linkModal.pon_port}{linkModal.mac_address ? ` • ${linkModal.mac_address}` : ''}</div></div>
              <label className="block"><div className="form-label">Display name</div><input className="form-control" value={linkName} onChange={e => setLinkName(e.target.value)} /></label>
              <label className="block"><div className="form-label">Linked customer</div>
                <select className="form-select" value={linkSub} onChange={e => setLinkSub(e.target.value)}>
                  <option value="">Unlinked</option>
                  {subscribers.map((s: any) => (<option key={s.id} value={s.id}>{s.client_code || ''} — {s.full_name} ({s.username || 'no username'})</option>))}
                </select>
              </label>
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
              <button onClick={() => setLinkModal(null)} className="btn btn-outline">Cancel</button>
              <button onClick={() => void saveOnuLink()} disabled={busy === 'savelink'} className="btn btn-primary">{busy === 'savelink' ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {editModal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto" onClick={() => setEditModal(false)}>
          <div className="w-full max-w-2xl card my-8" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-border"><h2 className="font-bold">Edit fiber cabinet</h2><button onClick={() => setEditModal(false)} className="btn btn-ghost btn-icon" aria-label="Close"><X className="w-4 h-4" /></button></div>
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <label className="block"><div className="form-label">Name</div><input className="form-control" value={editForm.name || ''} onChange={e => setEditForm({ ...editForm, name: e.target.value })} /></label>
              <label className="block"><div className="form-label">Vendor</div>
                <select className="form-select" value={editForm.vendor || 'VSOL'} onChange={e => setEditForm({ ...editForm, vendor: e.target.value })}>
                  {['HUAWEI', 'BDCOM', 'ZTE', 'VSOL', 'CDATA', 'HSGQ', 'FIBERHOME', 'RAISCOM', 'OTHER'].map(v => <option key={v}>{v}</option>)}
                </select>
              </label>
              <label className="block"><div className="form-label">Model</div><input className="form-control" value={editForm.model || ''} onChange={e => setEditForm({ ...editForm, model: e.target.value })} /></label>
              <label className="block"><div className="form-label">Network address (IP)</div><input className="form-control" value={editForm.host || ''} onChange={e => setEditForm({ ...editForm, host: e.target.value })} /></label>
              <label className="block"><div className="form-label">SSH/Telnet port</div><input className="form-control" type="number" value={editForm.ssh_port ?? ''} onChange={e => setEditForm({ ...editForm, ssh_port: e.target.value })} /></label>
              <label className="block"><div className="form-label">SNMP port</div><input className="form-control" type="number" value={editForm.snmp_port ?? ''} onChange={e => setEditForm({ ...editForm, snmp_port: e.target.value })} /></label>
              <label className="block"><div className="form-label">Username</div><input className="form-control" value={editForm.username || ''} onChange={e => setEditForm({ ...editForm, username: e.target.value })} /></label>
              <label className="block"><div className="form-label">Password</div><input className="form-control" type="password" value={editForm.password || ''} onChange={e => setEditForm({ ...editForm, password: e.target.value })} placeholder={olt.has_password ? 'Saved — leave blank to keep' : ''} autoComplete="new-password" /></label>
              <label className="block"><div className="form-label">Enable password</div><input className="form-control" type="password" value={editForm.enable_password || ''} onChange={e => setEditForm({ ...editForm, enable_password: e.target.value })} placeholder={olt.has_enable_password ? 'Saved — leave blank to keep' : 'Optional'} autoComplete="new-password" /></label>
              <label className="block"><div className="form-label">SNMP community</div><input className="form-control" value={editForm.snmp_community || ''} onChange={e => setEditForm({ ...editForm, snmp_community: e.target.value })} placeholder={olt.has_snmp_community ? 'Saved — leave blank to keep' : 'public'} /></label>
              <label className="block"><div className="form-label">Site</div><input className="form-control" value={editForm.site || ''} onChange={e => setEditForm({ ...editForm, site: e.target.value })} /></label>
              <label className="block"><div className="form-label">Private tunnel (WireGuard)</div>
                <select className="form-select" value={editForm.wg_peer_id || ''} onChange={e => setEditForm({ ...editForm, wg_peer_id: e.target.value || '' })}>
                  <option value="">None (direct/host-routed)</option>
                  {wgPeers.map((p: any) => (<option key={p.id} value={p.id}>{p.name} {p.site_name ? `— ${p.site_name}` : ''} ({p.tunnel_ip || '-'})</option>))}
                </select>
              </label>
              <label className="md:col-span-2 flex items-center gap-2 text-xs">
                <input type="checkbox" checked={editForm.is_enabled !== false} onChange={e => setEditForm({ ...editForm, is_enabled: e.target.checked })} className="accent-primary" />
                Enabled for polling and discovery
              </label>
            </div>
            <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
              <button onClick={() => setEditModal(false)} className="btn btn-outline">Cancel</button>
              <button onClick={() => void saveEditOlt()} disabled={busy === 'editolt'} className="btn btn-primary">{busy === 'editolt' ? 'Saving…' : 'Save changes'}</button>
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
                  <button key={h} onClick={() => void openOnuHistory(histOnu, h)} className={`filter-chip ${histHours === h ? 'active' : ''}`}>{label}</button>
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
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a = confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}