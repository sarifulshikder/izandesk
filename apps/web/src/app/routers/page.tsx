'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Plus, Pencil, Trash2, Server, Wifi, Cpu, HardDrive, ArrowDown, ArrowUp, Play, X, ShieldCheck, Link2, Globe, Download, ExternalLink, Network, Radio, Gauge, Router } from 'lucide-react';
import { OnuStatusBadge } from '@/components/olt/friendly';

const modeBadge = (m: string) => m === 'RADIUS' ? 'badge badge-purple' : m === 'REST' ? 'badge badge-teal' : 'badge badge-info';
const statusBadge = (s: string) => String(s || '').toUpperCase() === 'ONLINE' ? 'badge badge-success' : String(s || '').toUpperCase() === 'OFFLINE' ? 'badge badge-danger' : 'badge badge-secondary';

export default function RoutersPage() {
  const { token } = useAuth();
  const searchParams = useSearchParams();
  const [routers, setRouters] = useState<any[]>([]);
  const [, setSessions] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({ online: 0, total: 0, aggRxBps: 0, aggTxBps: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<any>(null);
  const [form, setForm] = useState<any>({});

  // MikroTik import
  const [importRouter, setImportRouter] = useState<any>(null);
  const [importType, setImportType] = useState<string>('ppp-secrets');
  const [provLogs, setProvLogs] = useState<any[]>([]);
  const [provLogsBusy, setProvLogsBusy] = useState(false);
  const [sysNotifs, setSysNotifs] = useState<any[]>([]);
  const [driftRows, setDriftRows] = useState<any[]>([]);
  const [driftBusy, setDriftBusy] = useState(false);
  const [importItems, setImportItems] = useState<any[]>([]);
  const [importSelected, setImportSelected] = useState<Record<string, boolean>>({});
  const [importLoading, setImportLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);

  const openNew = useCallback(() => {
    setForm({name:'',host:'',integration_mode:'API',api_port:8728,rest_port:443,username:'admin',password:'',router_type:'MIKROTIK',ros_version:'v7',use_ssl:false,site:'',is_enabled:true,radius_secret:'',coa_port:3799,nas_identifier:'',snmp_enabled:false,snmp_community:'public',snmp_port:161});
    setModal('new');
  }, []);

  // Quick-create shortcut from the header / command palette.
  useEffect(() => {
    if (searchParams?.get('new') === '1') {
      openNew();
      try { window.history.replaceState(null, '', '/routers'); } catch {}
    }
  }, [searchParams, openNew]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setError(null);
    try {
      const [r, s] = await Promise.all([
        apiFetch<{data:any[]}>('/api/network/routers?nopoll=1', {}, token),
        apiFetch<{data:any[], summary:any}>('/api/network/sessions?nopoll=1', {}, token),
      ]);
      setRouters(r.data || []); setSessions(s.data || []); setSummary(s.summary || {});
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [load]);

  const save = async () => {
    if (!token) return;
    try {
      const payload = { ...form };
      // Secrets are never returned by the API (only has_* flags). On edit, an
      // empty secret means "keep the saved one" — omit it entirely instead of
      // relying only on the server's preserve-on-empty handling.
      if (modal !== 'new') {
        if (!payload.password) delete payload.password;
        if (!payload.radius_secret) delete payload.radius_secret;
        if (!payload.snmp_community) delete payload.snmp_community;
      }
      if (payload.integration_mode === 'RADIUS') { payload.api_port = null; payload.rest_port = null; }
      if (modal === 'new') await apiFetch('/api/network/routers', { method: 'POST', body: JSON.stringify(payload) }, token);
      else await apiFetch(`/api/network/routers/${modal.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      setModal(null); await load();
    } catch (e: any) { setError(e.message); }
  };
  const del = async (id: string) => { if (!token || !confirm('Delete router?')) return; try { await apiFetch(`/api/network/routers/${id}`, { method: 'DELETE' }, token); load(); } catch (e: any) { setError(e.message); } };
  const testConn = async (id: string) => { if (!token) return; try { const r = await apiFetch<any>(`/api/network/routers/${id}/test`, { method: 'POST' }, token); setError(null); alert(r.message); load(); } catch(e:any){ setError(e.message); } };
  const testSnmp = async (rtr: any) => {
    if (!token) return;
    try {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}/snmp-test`, { method: 'POST' }, token);
      setError(null); alert(r.message || 'SNMP OK');
    } catch (e: any) { setError(e.message); }
  };
  const syncPlanSpeeds = async (rtr: any) => {
    if (!token) return;
    try {
      const r = await apiFetch<any>(`/api/network/routers/${rtr.id}/sync-plan-speeds`, { method: 'POST' }, token);
      setError(null);
      alert(`Profile rate-limits found: ${r.found || 0}. Packages updated: ${r.updated || 0}.`);
    } catch (e: any) { setError(e.message); }
  };
  const provisionWalledGarden = async (rtr: any) => {
    if (!token) return;
    try {
      const r = await apiFetch<any>('/api/billing/walled-garden/provision-router', { method: 'POST', body: JSON.stringify({ router_id: rtr.id }) }, token);
      alert(r.ok ? `Walled-garden redirect rules provisioned on ${rtr.name}. ${r.result?.steps?.redirect?.ok ? 'HTTP redirect ready.' : 'Check steps for details.'}` : (r.message || 'Provisioning completed with notes'));
    } catch(e:any){ setError(e.message || 'Failed to provision walled-garden rules'); }
  };

  const provisionAllWalledGarden = async () => {
    if (!token) return;
    if (!confirm('Provision walled-garden + expired redirect rules on all enabled API/REST routers?')) return;
    try {
      const r = await apiFetch<any>('/api/billing/walled-garden/provision-all', { method: 'POST', body: JSON.stringify({}) }, token);
      alert(`Provisioned ${r.count || 0} router(s).`);
      void loadProvLogs();
    } catch (e:any) { setError(e.message || 'Failed to provision routers'); }
  };

  const loadDrift = async () => {
    if (!token) return;
    setDriftBusy(true);
    try {
      const r = await apiFetch<any>('/api/reports/pppoe-drift', {}, token);
      setDriftRows(Array.isArray(r?.data) ? r.data : []);
    } catch (e:any) { setError(e?.message || 'Failed to load drift report'); }
    finally { setDriftBusy(false); }
  };

  const loadProvLogs = async () => {
    if (!token) return;
    setProvLogsBusy(true);
    try {
      const [r, n] = await Promise.all([
        apiFetch<any>('/api/billing/provision-logs?limit=12', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/notifications?limit=10', {}, token).catch(()=>({data:[]})),
      ]);
      setProvLogs(Array.isArray(r?.data) ? r.data : []);
      setSysNotifs(Array.isArray(n?.data) ? n.data : []);
    } catch { /* ignore */ }
    finally { setProvLogsBusy(false); }
  };

  const openImport = (rtr: any) => {
    setImportRouter(rtr);
    setImportType('ppp-secrets');
    setImportItems([]);
    setImportSelected({});
    setImportMsg(null);
    setError(null);
  };
  const fetchImportPreview = async () => {
    if (!token || !importRouter) return;
    setImportLoading(true); setImportMsg(null); setError(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${importRouter.id}/mikrotik/import-preview?type=${encodeURIComponent(importType)}`, {}, token);
      const items = r.items || [];
      setImportItems(items);
      const sel: Record<string, boolean> = {};
      for (const it of items) { if (!it.exists) sel[it.name] = true; }
      setImportSelected(sel);
      setImportMsg(`Fetched ${items.length} item(s) from ${importRouter.name}. ${items.filter((x:any)=>x.exists).length} already exist in IzanDesk (unchecked by default).`);
    } catch (e: any) { setError(e.message); }
    finally { setImportLoading(false); }
  };
  const toggleImportItem = (name: string) => setImportSelected(s => ({ ...s, [name]: !s[name] }));
  const selectAllImport = (checked: boolean) => {
    const sel: Record<string, boolean> = {};
    for (const it of importItems) sel[it.name] = checked;
    setImportSelected(sel);
  };
  const runImport = async () => {
    if (!token || !importRouter) return;
    const selected = importItems.map(i => i.name).filter(n => importSelected[n]);
    if (!selected.length) { setError('Select at least one item to import'); return; }
    if (!confirm(`Import ${selected.length} selected item(s) as ${importType}?`)) return;
    setImporting(true); setError(null); setImportMsg(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${importRouter.id}/mikrotik/import`, { method: 'POST', body: JSON.stringify({ type: importType, selected, options: { skip_existing: true } }) }, token);
      setImportMsg(`Import complete: ${r.imported || 0} imported, ${r.skipped || 0} skipped, ${r.failed || 0} failed.${r.note ? ' ' + r.note : ''}`);
      await fetchImportPreview();
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setImporting(false); }
  };

  const fmtBps = (bps: number) => bps > 1e9 ? `${(bps/1e9).toFixed(2)} Gbps` : bps > 1e6 ? `${(bps/1e6).toFixed(2)} Mbps` : `${(bps/1e3).toFixed(1)} Kbps`;
  const mode = String(form.integration_mode || 'API').toUpperCase();

  const stats = useMemo(() => ({
    online: routers.filter(r=>r.status==='ONLINE').length,
    total: routers.length,
    apiRest: routers.filter(r=>['API','REST'].includes(String(r.integration_mode||'').toUpperCase())).length,
    radius: routers.filter(r=>String(r.integration_mode||'').toUpperCase()==='RADIUS').length,
  }), [routers]);

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Network operations · Access layer</span>
          <h1 className="page-title"><span className="page-title-icon"><Router /></span>Routers &amp; network gateways</h1>
          <p className="page-subtitle">The routers that connect subscribers to the internet — check which are working, how many customers are online, and total traffic.</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={load} className="btn btn-outline inline-flex items-center gap-2"><RefreshCw className={`w-4 h-4 ${loading?'animate-spin':''}`} />Refresh</button>
          <button onClick={openNew} className="btn btn-primary"><Plus className="w-4 h-4"/>Add router</button>
        </div>
      </div>
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
        <Stat label="Routers working" value={`${stats.online}/${stats.total}`} icon={Server} accent="text-success" />
        <Stat label="Managed directly" value={stats.apiRest} icon={Link2} accent="text-info" />
        <Stat label="Central-login routers" value={stats.radius} icon={ShieldCheck} accent="text-purple" />
        <Stat label="Customers online now" value={summary.online || 0} icon={Wifi} accent="text-teal" href="/subscribers/live" />
        <Stat label="Download (all customers)" value={fmtBps(summary.aggRxBps||0)} icon={ArrowDown} accent="text-info" href="/bandwidth" />
        <Stat label="Upload (all customers)" value={fmtBps(summary.aggTxBps||0)} icon={ArrowUp} accent="text-indigo" href="/bandwidth" />
      </div>

      <div className="card p-3">
        <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
          <h2 className="font-bold flex items-center gap-2"><Server className="w-4 h-4 text-primary"/>All routers <span className="text-xs font-normal text-muted-foreground">({routers.length})</span></h2>
          <div className="flex items-center gap-2">
            <button onClick={loadDrift} className="btn btn-outline btn-sm">{driftBusy ? 'Loading...' : 'PPPoE Drift Audit'}</button>
            <button onClick={loadProvLogs} className="btn btn-outline btn-sm">{provLogsBusy ? 'Loading...' : 'Provision Logs'}</button>
            <button onClick={provisionAllWalledGarden} className="btn btn-outline btn-sm"><ShieldCheck className="w-3.5 h-3.5"/>Provision Walled/Expired (All)</button>
          </div>
        </div>
        {driftRows.length > 0 && (
          <div className="mb-3 rounded-lg border border-border bg-muted/10 p-2">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="text-xs font-semibold">PPPoE drift audit ({driftRows.length})</div>
              <button className="btn btn-ghost btn-xs" onClick={()=>setDriftRows([])}>Hide</button>
            </div>
            <div className="space-y-1 max-h-52 overflow-auto">
              {driftRows.map((r:any) => (
                <div key={r.id} className="text-[10px] flex items-center justify-between gap-2 border-b border-border/40 py-1 last:border-0">
                  <div className="min-w-0">
                    <span className={`font-semibold mr-2 ${r.drift_state==='EXPIRED_ONLINE_UNRESTRICTED'?'text-danger':r.drift_state==='ACTIVE_ONLINE_WALLED'?'text-warning':'text-muted-foreground'}`}>{r.drift_state}</span>
                    <span className="text-foreground">{r.full_name}</span> <span className="text-muted-foreground font-mono">{r.username}</span>
                    <span className="text-muted-foreground"> · {r.router_name || '-'} · {r.session_ip || '-'} · {r.suspension_stage || r.status}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <a className="btn btn-outline btn-xs" href={`/subscribers/${r.id}`}>Open</a>
                    <button className="btn btn-outline btn-xs" onClick={async()=>{ try { await apiFetch(`/api/subscribers/${r.id}/fix-drift`, {method:'POST', body: JSON.stringify({})}, token!); await loadDrift(); } catch(e:any){ setError(String(e?.message||e)); } }}>Fix</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        {(provLogs.length > 0 || sysNotifs.length > 0) && (
          <div className="mb-3 grid grid-cols-1 xl:grid-cols-2 gap-2">
            {provLogs.length > 0 && <div className="rounded-lg border border-border bg-muted/10 p-2">
              <div className="text-xs font-semibold mb-1">Recent provisioning/enforcement logs</div>
              <div className="space-y-1 max-h-40 overflow-auto">
                {provLogs.map((l:any) => (
                  <div key={l.id} className="text-[10px] text-muted-foreground flex gap-2">
                    <span className="whitespace-nowrap">{new Date(l.created_at).toLocaleString()}</span>
                    <span className="font-medium text-foreground">{l.action}</span>
                    <span className="truncate">{l.reason || ''}</span>
                  </div>
                ))}
              </div>
            </div>}
            {sysNotifs.length > 0 && <div className="rounded-lg border border-border bg-muted/10 p-2">
              <div className="text-xs font-semibold mb-1">System notifications (drift/leak)</div>
              <div className="space-y-1 max-h-40 overflow-auto">
                {sysNotifs.map((n:any) => (
                  <div key={n.id} className="text-[10px] text-muted-foreground flex gap-2">
                    <span className="whitespace-nowrap">{new Date(n.created_at).toLocaleString()}</span>
                    <span className={`font-medium ${String(n.severity)==='warning'?'text-warning':'text-foreground'}`}>{n.type}</span>
                    <span className="truncate">{n.title || n.message || ''}</span>
                  </div>
                ))}
              </div>
            </div>}
          </div>
        )}
        <div className="space-y-3 max-h-[760px] overflow-auto">
          {routers.map(r => {
            const m = String(r.integration_mode||'API').toUpperCase();
            return (
              <div key={r.id} className="p-4 rounded-xl border border-border bg-muted/20 hover:bg-muted/30 transition-colors">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link href={`/routers/${r.id}`} className="font-semibold hover:text-primary inline-flex items-center gap-1.5 group">
                        {r.name} <ExternalLink className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100" />
                      </Link>
                      <span className={modeBadge(m)}>{m}</span>
                      <OnuStatusBadge status={r.status} />
                      {r.snmp_enabled && <span className="badge badge-teal" title={`SNMP v2c • UDP ${r.snmp_port||161}`}>SNMP</span>}
                      <span className="text-[10px] text-muted-foreground">{r.router_type} {r.ros_version}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      <span className="font-mono">{r.host}</span>
                      {m !== 'RADIUS' ? <>:{r.api_port}{r.rest_port ? ` • REST ${r.rest_port}` : ''}</> : <> • CoA {r.coa_port||3799}{r.nas_identifier ? ` • NAS ${r.nas_identifier}` : ''}</>}
                      {r.site ? ` • ${r.site}` : ''}
                    </div>
                  </div>
                  <div className="flex gap-1 shrink-0 flex-wrap justify-end">
                    <Link href={`/routers/${r.id}`} className="p-2 rounded-lg hover:bg-muted" title="Open details"><ExternalLink className="w-4 h-4"/></Link>
                    <button onClick={()=>testConn(r.id)} className="p-2 rounded-lg hover:bg-muted" title="Test connection"><Play className="w-4 h-4"/></button>
                    <button onClick={()=>testSnmp(r)} className="p-2 rounded-lg hover:bg-teal/10 text-teal" title="Test SNMP"><Radio className="w-4 h-4"/></button>
                    <button onClick={()=>syncPlanSpeeds(r)} className="p-2 rounded-lg hover:bg-info/10 text-info" title="Sync plan speeds from router"><Gauge className="w-4 h-4"/></button>
                    {m !== 'RADIUS' && <button onClick={()=>openImport(r)} className="p-2 rounded-lg hover:bg-teal/10 text-teal" title="Import from MikroTik"><Download className="w-4 h-4"/></button>}
                    {m !== 'RADIUS' && <button onClick={()=>provisionWalledGarden(r)} className="p-2 rounded-lg hover:bg-warning/10 text-warning" title="Provision walled-garden"><Globe className="w-4 h-4"/></button>}
                    <button onClick={()=>{setForm({...r, integration_mode: m, password: '', radius_secret: '', coa_port: r.coa_port||3799, nas_identifier: r.nas_identifier||'', snmp_community: '', snmp_port: r.snmp_port||161}); setModal(r);}} className="p-2 rounded-lg hover:bg-muted" title="Edit"><Pencil className="w-4 h-4"/></button>
                    <button onClick={()=>del(r.id)} className="p-2 rounded-lg hover:bg-danger/10 text-danger" title="Delete"><Trash2 className="w-4 h-4"/></button>
                  </div>
                </div>
                {m !== 'RADIUS' ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-xs">
                    <Meter icon={Cpu} label="Processor load" value={`${Number(r.cpu_load||0).toFixed(1)}%`} />
                    <Meter icon={HardDrive} label="Memory used" value={`${Number(r.memory_used_mb||0).toFixed(0)}/${Number(r.memory_total_mb||0).toFixed(0)} MB`} />
                    <Meter icon={ArrowDown} label="Download" value={fmtBps(Number(r.rx_bps||0))} />
                    <Meter icon={ArrowUp} label="Upload" value={fmtBps(Number(r.tx_bps||0))} />
                  </div>
                ) : (
                  <div className="mt-3 text-xs p-2 rounded-lg bg-purple/5 border border-purple/20 text-purple inline-flex items-center gap-2"><ShieldCheck className="w-4 h-4"/>Uses the central login system (RADIUS). Open details for sessions and sync.</div>
                )}
                <div className="flex items-center justify-between gap-2 mt-2 text-[11px] text-muted-foreground">
                  <span>Uptime: {formatUptime(Number(r.uptime_seconds||0))} • Last seen: {r.last_seen_at ? new Date(r.last_seen_at).toLocaleTimeString() : '-'}</span>
                  <Link href={`/routers/${r.id}`} className="text-primary hover:underline inline-flex items-center gap-1">Open details <ExternalLink className="w-3 h-3" /></Link>
                </div>
              </div>
            );
          })}
          {!routers.length && <div className="text-sm text-muted-foreground py-8 text-center">No routers yet. Click “Add router” to get started.</div>}
        </div>
      </div>

      {importRouter && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto"><div className="w-full max-w-4xl card my-8">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <div>
              <h2 className="font-bold">Import from MikroTik</h2>
              <div className="text-xs text-muted-foreground mt-0.5">{importRouter.name} ({importRouter.host}) — PPP/Hotspot users & profiles/packages</div>
            </div>
            <button onClick={()=>setImportRouter(null)} className="p-2 rounded-lg hover:bg-muted" aria-label="Close"><X className="w-4 h-4"/></button>
          </div>
          <div className="p-5 space-y-4">
            <div className="flex flex-col md:flex-row gap-3 md:items-end">
              <label className="block flex-1"><div className="text-xs font-semibold text-muted-foreground mb-1">Import Type</div>
                <select className="form-select" value={importType} onChange={e=>{setImportType(e.target.value); setImportItems([]); setImportSelected({}); setImportMsg(null);}}>
                  <option value="ppp-secrets">PPPoE Users (PPP Secrets → Subscribers)</option>
                  <option value="ppp-profiles">PPPoE Packages (PPP Profiles → Bandwidth Packages)</option>
                  <option value="hotspot-users">Hotspot Users (→ Subscribers, HOTSPOT)</option>
                  <option value="hotspot-profiles">Hotspot Profiles (→ Bandwidth Packages)</option>
                </select>
              </label>
              <div className="flex gap-2">
                <button onClick={fetchImportPreview} disabled={importLoading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${importLoading?'animate-spin':''}`}/>{importLoading?'Fetching...':'Fetch from Router'}</button>
                <button onClick={runImport} disabled={importing || !importItems.length} className="btn btn-primary"><Download className="w-4 h-4"/>{importing?'Importing...':'Import Selected'}</button>
              </div>
            </div>
            {importMsg && <div className="alert alert-success">{importMsg}</div>}
            <div className="text-xs text-muted-foreground">Fetch items from the router, choose what to import, then import. Existing IzanDesk records are detected and unchecked by default.</div>

            <div className="rounded-xl border border-border overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 bg-muted/30 border-b border-border text-xs">
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-2"><input type="checkbox" checked={importItems.length>0 && importItems.every(i=>importSelected[i.name])} onChange={e=>selectAllImport(e.target.checked)} /> Select all</label>
                  <span className="text-muted-foreground">{Object.values(importSelected).filter(Boolean).length} selected / {importItems.length} fetched</span>
                </div>
              </div>
              <div className="max-h-[420px] overflow-auto">
                <table className="table table-hover text-xs">
                  <thead className="sticky top-0 bg-card text-muted-foreground uppercase border-b border-border"><tr>
                    <th className="text-left py-2 px-3 w-10"></th>
                    <th className="text-left py-2 px-3">Name / Username</th>
                    <th className="text-left py-2 px-3">Profile / Service</th>
                    <th className="text-left py-2 px-3">Details</th>
                    <th className="text-left py-2 px-3">State</th>
                  </tr></thead>
                  <tbody>
                    {importItems.map((it:any)=> (
                      <tr key={it.name} className="border-b border-border/50 hover:bg-muted/20">
                        <td className="py-2 px-3"><input type="checkbox" checked={!!importSelected[it.name]} onChange={()=>toggleImportItem(it.name)} /></td>
                        <td className="py-2 px-3"><div className="font-mono font-medium text-foreground">{it.name}</div>{it.comment ? <div className="text-muted-foreground truncate max-w-[220px]">{it.comment}</div> : null}</td>
                        <td className="py-2 px-3">{it.profile || '-'} {it.service ? <span className="text-muted-foreground">({it.service})</span> : null}{it.rate_limit ? <div className="text-teal">{it.rate_limit}</div> : null}</td>
                        <td className="py-2 px-3 text-muted-foreground">
                          {it.remote_address ? <div>remote: {it.remote_address}</div> : null}
                          {it.caller_id || it.mac_address ? <div>mac/caller: {it.caller_id || it.mac_address}</div> : null}
                          {it.address_pool ? <div>pool: {it.address_pool}</div> : null}
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex flex-wrap gap-1">
                            {it.disabled ? <span className="badge badge-warning">disabled</span> : <span className="badge badge-success">enabled</span>}
                            {it.exists ? <span className="badge badge-info">exists</span> : <span className="badge badge-secondary">new</span>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!importItems.length && <tr><td colSpan={5} className="py-10 text-center text-muted-foreground">{importLoading ? 'Fetching from MikroTik...' : 'No items loaded. Choose a type and click "Fetch from Router".'}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <div className="px-5 py-4 border-t border-border flex justify-end gap-2"><button onClick={()=>setImportRouter(null)} className="px-4 py-2 rounded-xl border border-border">Close</button></div>
        </div></div>
      )}

      {modal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center p-4 overflow-auto"><div className="w-full max-w-2xl card my-8">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border"><h2 className="font-bold">{modal==='new'?'Add Router / NAS':'Edit Router / NAS'}</h2><button onClick={()=>setModal(null)} className="p-2 rounded-lg hover:bg-muted"><X className="w-4 h-4"/></button></div>
          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
            <F label="Integration Method"><select className="form-select" value={mode} onChange={e=>{const m=e.target.value; setForm({...form,integration_mode:m, api_port: m==='RADIUS'?null:(form.api_port||8728), rest_port: m==='REST'? (form.rest_port||443): (m==='API'? (form.rest_port??null): null)});}}>
              <option value="API">API (RouterOS API - direct per router)</option>
              <option value="REST">REST (RouterOS v7 REST - direct per router)</option>
              <option value="RADIUS">RADIUS (NAS for centralized AAA/CoA pool)</option>
            </select></F>
            <F label="Name"><input className="form-control" value={form.name||''} onChange={e=>setForm({...form,name:e.target.value})}/></F>
            <F label={mode==='RADIUS' ? 'NAS IP / Host' : 'Host / IP'}><input className="form-control" value={form.host||''} onChange={e=>setForm({...form,host:e.target.value})}/></F>
            <F label="Site"><input className="form-control" value={form.site||''} onChange={e=>setForm({...form,site:e.target.value})}/></F>
            {mode !== 'RADIUS' && <>
              <F label="API Port"><input className="form-control" type="number" value={form.api_port ?? (mode==='REST'?'':8728)} onChange={e=>setForm({...form,api_port:e.target.value===''?null:Number(e.target.value)})}/></F>
              <F label="REST Port"><input className="form-control" type="number" value={form.rest_port ?? (mode==='REST'?443:'')} onChange={e=>setForm({...form,rest_port:e.target.value===''?null:Number(e.target.value)})}/></F>
              <F label="Username"><input className="form-control" value={form.username||''} onChange={e=>setForm({...form,username:e.target.value})}/></F>
              <F label="Password"><input className="form-control" type="password" value={form.password||''} onChange={e=>setForm({...form,password:e.target.value})} placeholder={modal!=='new' && (form as any).has_password ? 'Saved — leave blank to keep current' : ''} autoComplete="new-password"/></F>
              <F label="RouterOS Version"><select className="form-select" value={form.ros_version||'v7'} onChange={e=>setForm({...form,ros_version:e.target.value})}><option value="v7">v7</option><option value="v6">v6</option></select></F>
              <F label="Use SSL"><select className="form-select" value={form.use_ssl?'yes':'no'} onChange={e=>setForm({...form,use_ssl:e.target.value==='yes'})}><option value="no">No</option><option value="yes">Yes</option></select></F>
              {form.use_ssl && <>
                <F label="Verify TLS Certificate"><select className="form-select" value={form.tls_verify?'yes':'no'} onChange={e=>setForm({...form,tls_verify:e.target.value==='yes'})}><option value="no">Allow self-signed</option><option value="yes">Strict CA verification</option></select></F>
                {form.tls_verify && <div className="md:col-span-2"><F label="Custom CA Certificate (PEM, optional)"><textarea className="form-control font-mono text-xs" rows={3} placeholder="-----BEGIN CERTIFICATE-----&#10;..." value={form.tls_ca_cert||''} onChange={e=>setForm({...form,tls_ca_cert:e.target.value})}/></F></div>}
              </>}
              <div className="md:col-span-2 text-xs text-muted-foreground p-3 rounded-xl bg-muted/30 border border-border flex items-start gap-2"><Link2 className="w-4 h-4 mt-0.5 text-primary"/>Direct provisioning for subscribers assigned to this router (API/REST).</div>
            </>}
            {mode === 'RADIUS' && <>
              <F label="RADIUS Shared Secret"><input className="form-control" type="password" value={form.radius_secret||''} onChange={e=>setForm({...form,radius_secret:e.target.value})} placeholder={modal!=='new' && (form as any).has_radius_secret ? 'Saved — leave blank to keep current' : 'Per-NAS secret'} autoComplete="new-password"/></F>
              <F label="CoA / PoD Port"><input className="form-control" type="number" value={form.coa_port ?? 3799} onChange={e=>setForm({...form,coa_port:Number(e.target.value||3799)})}/></F>
              <F label="NAS Identifier"><input className="form-control" value={form.nas_identifier||''} onChange={e=>setForm({...form,nas_identifier:e.target.value})} placeholder="e.g. nas-mirpur-01"/></F>
              <F label="Router Type"><input className="form-control" value={form.router_type||'MIKROTIK'} onChange={e=>setForm({...form,router_type:e.target.value})}/></F>
              <div className="md:col-span-2 text-xs text-muted-foreground p-3 rounded-xl bg-purple/5 border border-purple/20 flex items-start gap-2"><ShieldCheck className="w-4 h-4 mt-0.5 text-purple"/>RADIUS NAS for centralized AAA/CoA pool. Sync NAS config and reload FreeRADIUS as needed.</div>
            </>}
            <div className="md:col-span-2 border-t border-border pt-3 mt-1">
              <div className="text-xs font-bold text-muted-foreground mb-2 flex items-center gap-1"><Radio className="w-3.5 h-3.5 text-teal"/>SNMP v2c traffic polling (subscriber live rates)</div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <F label="Enable SNMP"><select className="form-select" value={form.snmp_enabled?'yes':'no'} onChange={e=>setForm({...form,snmp_enabled:e.target.value==='yes'})}><option value="no">Disabled</option><option value="yes">Enabled</option></select></F>
                <F label="SNMP Community"><input className="form-control" type="password" autoComplete="new-password" placeholder={modal!=='new' && modal?.has_snmp_community ? 'Saved — leave blank to keep' : 'public'} value={form.snmp_community||''} onChange={e=>setForm({...form,snmp_community:e.target.value})}/></F>
                <F label="SNMP UDP Port"><input className="form-control" type="number" value={form.snmp_port??161} onChange={e=>setForm({...form,snmp_port:e.target.value===''?161:Number(e.target.value)})}/></F>
              </div>
              <div className="text-[11px] text-muted-foreground mt-2">Enable SNMP on the router/NAS (read-only community). IzanDesk walks PPPoE interfaces to measure per-subscriber download/upload rates for the customer portal.</div>
            </div>
          </div>
          <div className="px-5 py-4 border-t border-border flex justify-end gap-2"><button onClick={()=>setModal(null)} className="px-4 py-2 rounded-xl border border-border">Cancel</button><button onClick={save} className="btn btn-primary">Save</button></div>
        </div></div>
      )}
    </div>
  );
}

function Stat({label,value,icon:Icon,accent='',href}:any){
  const tone = String(accent).includes('emerald') ? 'success' : String(accent).includes('blue') ? 'info' : String(accent).includes('violet') ? 'purple' : String(accent).includes('cyan') ? 'teal' : String(accent).includes('indigo') ? 'indigo' : 'primary';
  const inner = <><span className="dash-stat-icon"><Icon /></span><span className="dash-stat-body"><span className="dash-stat-label">{label}</span><span className="dash-stat-value">{value}</span></span></>;
  return href ? <Link href={href} className={`dash-stat dash-stat-${tone}`} title={label}>{inner}</Link> : <div className={`dash-stat dash-stat-${tone}`}>{inner}</div>;
}
function Meter({icon:Icon,label,value}:any){ return <div className="px-2.5 py-2 rounded-lg bg-muted/35 border border-border/60"><div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-[0.1em] text-muted-foreground"><Icon className="w-3 h-3"/>{label}</div><div className="font-semibold text-foreground text-[11px] tabular-nums mt-1">{value}</div></div>; }
function F({label,children}:any){ return <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div>{children}</label>; }
function formatUptime(sec:number){ if(!sec) return '-'; const d=Math.floor(sec/86400),h=Math.floor((sec%86400)/3600),m=Math.floor((sec%3600)/60); return `${d}d ${h}h ${m}m`; }
