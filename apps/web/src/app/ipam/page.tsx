'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { AlertTriangle, CheckCircle2, Globe2, Network, Plus, RefreshCw, Router, Search, Server, Trash2, UserPlus } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

type AnyObj = Record<string, any>;

const emptyPool = { name: '', cidr: '', gateway: '', dns1: '', dns2: '', vlan: '', router_id: '', description: '' };

/**
 * IPAM workbench: pools → addresses → subscribers.
 * Allocation also writes subscribers.ip_address so AAA/provisioning keeps
 * working from the same field as before.
 */
export default function IpamPage() {
  const { token } = useAuth();
  const [pools, setPools] = useState<AnyObj[]>([]);
  const [addresses, setAddresses] = useState<AnyObj[]>([]);
  const [subscribers, setSubscribers] = useState<AnyObj[]>([]);
  const [routers, setRouters] = useState<AnyObj[]>([]);
  const [conflicts, setConflicts] = useState<AnyObj | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [poolDraft, setPoolDraft] = useState<any>(emptyPool);
  const [editingPool, setEditingPool] = useState<string | null>(null);
  const [filter, setFilter] = useState({ pool_id: '', status: '', q: '' });
  const [qInput, setQInput] = useState('');
  const [alloc, setAlloc] = useState({ pool_id: '', subscriber_id: '', ip: '' });
  const [addrTotal, setAddrTotal] = useState(0);
  const [page, setPage] = useState(0);
  const pageSize = 100;
  const [selected, setSelected] = useState<string[]>([]);
  const [historyFor, setHistoryFor] = useState<any>(null);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [scan, setScan] = useState<any>(null);
  const [mtRouterId, setMtRouterId] = useState('');
  const [mtPools, setMtPools] = useState<AnyObj[]>([]);
  const [mtSelected, setMtSelected] = useState<string[]>([]);
  const [mtBusy, setMtBusy] = useState<string | null>(null);
  const [confirmDeletePool, setConfirmDeletePool] = useState<any>(null);
  const [confirmReleaseAddr, setConfirmReleaseAddr] = useState<any>(null);
  const [polling, setPolling] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  const fetchMtPools = async () => {
    if (!token || !mtRouterId) return;
    setMtBusy('fetch'); setError(null);
    try {
      const r = await apiFetch<any>(`/api/ipam/mikrotik-pools?router_id=${encodeURIComponent(mtRouterId)}`, {}, token);
      const list = r.pools || [];
      setMtPools(list);
      setMtSelected(list.filter((p: AnyObj) => !p.matched_pool).map((p: AnyObj) => p.name));
    } catch (e: any) { setError(e.message); } finally { setMtBusy(null); }
  };

  const scanMikrotik = async () => {
    if (!token || !mtRouterId) return;
    setMtBusy('scan'); setError(null);
    try {
      const r = await apiFetch<any>('/api/ipam/scan-mikrotik', { method:'POST', body: JSON.stringify({ router_id: mtRouterId }) }, token);
      setScan(r);
    } catch(e:any){ setError(e.message); } finally { setMtBusy(null); }
  };

  const syncMikrotik = async (dryRun=false) => {
    if (!token || !mtRouterId) return;
    setMtBusy(dryRun ? 'dry' : 'sync'); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/ipam/sync-mikrotik', { method: 'POST', body: JSON.stringify({ router_id: mtRouterId, dry_run: dryRun }) }, token);
      const rep = r.report || {};
      setMsg(`${dryRun ? 'Dry-run' : 'Sync'} complete: pools created ${rep.pools_created?.length||0}, existing ${rep.pools_existing?.length||0}, dynamic used marked ${rep.addresses_marked_used||0}, static marked ${rep.addresses_marked_static||0}, conflicts ${rep.conflicts?.length||0}, unmanaged static ${rep.unmanaged_static_ips?.length||0}.`);
      if (!dryRun) { await load(); await fetchMtPools(); }
    } catch (e:any) { setError(e.message); } finally { setMtBusy(null); }
  };

  const importMtPools = async () => {
    if (!token || !mtRouterId || !mtSelected.length) return;
    setMtBusy('import'); setError(null);
    try {
      const r = await apiFetch<any>('/api/ipam/mikrotik-pools/import', { method: 'POST', body: JSON.stringify({ router_id: mtRouterId, pool_names: mtSelected, generate: true }) }, token);
      setMsg(`Matched ${r.created?.length || 0} pool(s) from MikroTik (${r.generated || 0} addresses created).${r.skipped?.length ? ` Skipped: ${r.skipped.join('; ')}` : ''}`);
      await load();
      await fetchMtPools();
    } catch (e: any) { setError(e.message); } finally { setMtBusy(null); }
  };

  const qs = (o: AnyObj) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, String(v));
    return p.toString();
  };

  useEffect(() => {
    const t = setTimeout(() => { setPage(0); setFilter(f => (f.q === qInput ? f : { ...f, q: qInput })); }, 300);
    return () => clearTimeout(t);
  }, [qInput]);

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const [p, a, s, r, c] = await Promise.all([
        apiFetch<any>('/api/ipam/pools', {}, token),
        apiFetch<any>(`/api/ipam/addresses?${qs({ ...filter, limit: pageSize, offset: page * pageSize })}`, {}, token),
        apiFetch<any>('/api/subscribers?limit=200', {}, token),
        apiFetch<any>('/api/network/routers', {}, token).catch(() => ({ data: [] })),
        apiFetch<any>('/api/ipam/conflicts', {}, token).catch(() => null),
      ]);
      setPools(p.data || []);
      setAddresses(a.data || []);
      setAddrTotal(Number(a.total || (a.data||[]).length || 0));
      setSubscribers(s.data || []);
      setRouters(r.data || []);
      setConflicts(c);
      setLastUpdatedAt(new Date());
    } catch (e: any) { setError(e.message); } finally { setLoading(false); setRefreshing(false); }
  }, [token, filter, page]);

  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 30000, enabled: !!token && polling && !busy && !historyFor });

  const savePool = async () => {
    if (!token) return;
    setBusy('pool'); setError(null); setMsg(null);
    try {
      const body = { ...poolDraft, vlan: poolDraft.vlan === '' ? null : Number(poolDraft.vlan) };
      if (editingPool) await apiFetch<any>(`/api/ipam/pools/${editingPool}`, { method: 'PUT', body: JSON.stringify(body) }, token);
      else await apiFetch<any>('/api/ipam/pools', { method: 'POST', body: JSON.stringify(body) }, token);
      setMsg(editingPool ? 'Pool updated.' : 'Pool created.');
      setPoolDraft(emptyPool); setEditingPool(null);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const editPool = (p: AnyObj) => {
    setEditingPool(p.id);
    setPoolDraft({ name: p.name, cidr: p.cidr, gateway: p.gateway || '', dns1: p.dns1 || '', dns2: p.dns2 || '', vlan: p.vlan ?? '', router_id: p.router_id || '', description: p.description || '' });
    setMsg(null); setError(null);
  };

  const deletePool = async (p: AnyObj) => {
    if (!token) return;
    setBusy('del-' + p.id); setError(null); setMsg(null);
    try {
      await apiFetch<any>(`/api/ipam/pools/${p.id}`, { method: 'DELETE' }, token);
      setMsg('Pool deleted.');
      if (editingPool === p.id) { setEditingPool(null); setPoolDraft(emptyPool); }
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const generate = async (p: AnyObj) => {
    if (!token) return;
    setBusy('gen-' + p.id); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/ipam/pools/${p.id}/generate`, { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`Generated ${r.created ?? 0} address row(s) for ${p.cidr}.`);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const allocate = async () => {
    if (!token) return;
    if (!alloc.subscriber_id || (!alloc.pool_id && !alloc.ip)) { setError('Pick a subscriber and a pool (or a specific IP).'); return; }
    setBusy('alloc'); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/ipam/addresses/allocate', { method: 'POST', body: JSON.stringify({ ...alloc, ip: alloc.ip || undefined }) }, token);
      setMsg(`Allocated ${r.address?.ip} to ${r.subscriber?.full_name || r.subscriber?.client_code}.`);
      setAlloc(a => ({ ...a, ip: '' }));
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const release = async (a: AnyObj) => {
    if (!token) return;
    setBusy('rel-' + a.id); setError(null); setMsg(null);
    try {
      await apiFetch<any>(`/api/ipam/addresses/${a.id}/release`, { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`Released ${a.ip}.`);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const exportCsv = async () => {
    if (!token) return;
    const res = await fetch('/api/ipam/export.csv', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { setError('Export failed'); return; }
    const blob = await res.blob(); const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'ipam-export.csv'; a.click(); URL.revokeObjectURL(url);
  };

  const bulkAction = async (action: 'RESERVE'|'BLOCK'|'FREE') => {
    if (!token || !selected.length) return;
    setBusy('bulk'); setError(null);
    try {
      const r = await apiFetch<any>('/api/ipam/addresses/bulk', { method:'POST', body: JSON.stringify({ action, ids: selected }) }, token);
      setMsg(`Bulk ${action}: ${r.updated}/${r.requested} updated.`);
      setSelected([]); await load();
    } catch(e:any){ setError(e.message); } finally { setBusy(null); }
  };

  const openHistory = async (a: AnyObj) => {
    if (!token) return;
    setHistoryFor(a); setHistoryRows([]);
    try { const r = await apiFetch<any>(`/api/ipam/addresses/${a.id}/history?ip=${encodeURIComponent(a.ip)}`, {}, token); setHistoryRows(r.data||[]); } catch { setHistoryRows([]); }
  };

  const setAddrState = async (a: AnyObj, action: 'reserve'|'block'|'unblock') => {
    if (!token) return;
    setBusy(action + '-' + a.id); setError(null); setMsg(null);
    try {
      await apiFetch<any>(`/api/ipam/addresses/${a.id}/${action}`, { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`${action} ${a.ip}.`);
      await load();
    } catch (e:any) { setError(e.message); } finally { setBusy(null); }
  };

  const totals = pools.reduce((acc, p) => ({
    total: acc.total + Number(p.address_total || 0),
    allocated: acc.allocated + Number(p.address_allocated || 0),
    free: acc.free + Number(p.address_free || 0),
    inUse: acc.inUse + Number(p.address_in_use || 0),
    reserved: acc.reserved + Number(p.address_reserved || 0),
    blocked: acc.blocked + Number(p.address_blocked || 0),
  }), { total: 0, allocated: 0, free: 0, inUse: 0, reserved: 0, blocked: 0 });
  const conflictCount = Number(conflicts?.summary?.duplicate_subscriber_ips || 0) + Number(conflicts?.summary?.duplicate_allocations || 0) + Number(conflicts?.summary?.unmanaged_subscriber_ips || 0);

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Network · IP address management"
        icon={<Network />}
        title="IP addresses"
        subtitle="Ranges of internet addresses (pools): assign one to each customer and spot duplicates. Assigned addresses are used automatically for the customer’s login. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={() => setPolling((v) => !v)} onRefresh={() => void load(true)} refreshing={refreshing} staleAfterMs={90000} />
            <AutomationShortcut compact label="Automation" category="network" />
            <button onClick={() => void load(true)} disabled={loading || refreshing} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />Refresh</button>
          </>
        )}
      />

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Pools</span><span className="dash-stat-value">{pools.length}</span><span className="dash-stat-hint">IPv4 ranges</span></span></div>
        <div className="dash-stat dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Addresses</span><span className="dash-stat-value">{totals.total}</span><span className="dash-stat-hint">rows</span></span></div>
        <div className="dash-stat dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Static allocated</span><span className="dash-stat-value">{totals.allocated}</span><span className="dash-stat-hint">subscriber-owned</span></span></div>
        <div className="dash-stat dash-stat-warning"><span className="dash-stat-body"><span className="dash-stat-label">In use (dynamic)</span><span className="dash-stat-value">{totals.inUse}</span><span className="dash-stat-hint">seen from MikroTik</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-body"><span className="dash-stat-label">Free</span><span className="dash-stat-value">{totals.free}</span><span className="dash-stat-hint">available</span></span></div>
        <div className={`dash-stat ${conflictCount ? 'dash-stat-warning' : 'dash-stat-success'}`}><span className="dash-stat-body"><span className="dash-stat-label">Conflicts</span><span className="dash-stat-value">{conflictCount}</span><span className="dash-stat-hint">duplicate/unmanaged</span></span></div>
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><Globe2 className="w-4 h-4 text-primary" />{editingPool ? 'Edit pool' : 'New pool'}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div><label className="form-label">Name</label><input className="form-control" value={poolDraft.name} onChange={e => setPoolDraft((d: any) => ({ ...d, name: e.target.value }))} placeholder="e.g. PPPoE Residential" /></div>
          <div><label className="form-label">CIDR or range</label><input className="form-control" value={poolDraft.cidr} onChange={e => setPoolDraft((d: any) => ({ ...d, cidr: e.target.value }))} placeholder="10.10.0.0/24 or 10.10.0.2-10.10.0.254" /></div>
          <div><label className="form-label">Gateway</label><input className="form-control" value={poolDraft.gateway} onChange={e => setPoolDraft((d: any) => ({ ...d, gateway: e.target.value }))} placeholder="10.10.0.1" /></div>
          <div><label className="form-label">VLAN</label><input className="form-control" type="number" value={poolDraft.vlan} onChange={e => setPoolDraft((d: any) => ({ ...d, vlan: e.target.value }))} placeholder="100" /></div>
          <div><label className="form-label">DNS 1</label><input className="form-control" value={poolDraft.dns1} onChange={e => setPoolDraft((d: any) => ({ ...d, dns1: e.target.value }))} /></div>
          <div><label className="form-label">DNS 2</label><input className="form-control" value={poolDraft.dns2} onChange={e => setPoolDraft((d: any) => ({ ...d, dns2: e.target.value }))} /></div>
          <div>
            <label className="form-label">Router</label>
            <select className="form-control" value={poolDraft.router_id} onChange={e => setPoolDraft((d: any) => ({ ...d, router_id: e.target.value }))}>
              <option value="">Not linked</option>
              {routers.map((r: AnyObj) => <option key={r.id} value={r.id}>{r.name || r.host}</option>)}
            </select>
          </div>
          <div><label className="form-label">Description</label><input className="form-control" value={poolDraft.description} onChange={e => setPoolDraft((d: any) => ({ ...d, description: e.target.value }))} /></div>
        </div>
        <div className="flex justify-end gap-2">
          {editingPool && <button onClick={() => { setEditingPool(null); setPoolDraft(emptyPool); }} className="btn btn-outline">Cancel</button>}
          <button onClick={savePool} disabled={busy === 'pool' || !poolDraft.name || !poolDraft.cidr} className="btn btn-primary"><Plus className="w-4 h-4" />{editingPool ? 'Save pool' : 'Create address pool'}</button>
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><Network className="w-4 h-4 text-primary" />Subnet Heatmap</h2>
        <div className="space-y-2">
          {pools.map((p: AnyObj) => {
            const total = Math.max(1, Number(p.address_total || 0));
            const used = Number(p.address_in_use || 0);
            const allocd = Number(p.address_allocated || 0);
            const free = Math.max(0, Number(p.address_free || 0));
            const pct = (n:number) => `${Math.max(0, Math.min(100, (n/total)*100))}%`;
            const util = Math.round(((used+allocd)/total)*100);
            const tone = util >= 85 ? 'text-danger' : util >= 60 ? 'text-warning' : 'text-success';
            return (
              <div key={p.id} className="rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-2 text-sm mb-1.5">
                  <div className="font-medium">{p.name} <span className="font-mono text-xs text-muted-foreground">{p.cidr}</span></div>
                  <div className={`text-xs font-semibold ${tone}`}>{util}% used · {free} free</div>
                </div>
                <div className="h-3 w-full rounded-full bg-muted overflow-hidden flex" title={`Used ${used}, Static ${allocd}, Free ${free}`}>
                  <div className="h-full bg-primary/80" style={{ width: pct(allocd) }} />
                  <div className="h-full bg-warning/80" style={{ width: pct(used) }} />
                  <div className="h-full bg-success/50" style={{ width: pct(free) }} />
                </div>
                <div className="mt-1 flex flex-wrap gap-3 text-[10px] text-muted-foreground">
                  <span><span className="inline-block w-2 h-2 rounded-full bg-primary/80 mr-1" />Static {allocd}</span>
                  <span><span className="inline-block w-2 h-2 rounded-full bg-warning/80 mr-1" />Used {used}</span>
                  <span><span className="inline-block w-2 h-2 rounded-full bg-success/50 mr-1" />Free {free}</span>
                </div>
              </div>
            );
          })}
          {!pools.length && <div className="text-sm text-muted-foreground">No pools yet.</div>}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="p-4 flex items-center justify-between"><h2 className="font-bold flex items-center gap-2"><Server className="w-4 h-4 text-primary" />Pools</h2></div>
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-sm w-full min-w-[860px] mobile-card-table">
            <thead><tr><th>Pool</th><th>CIDR / range</th><th>Gateway</th><th>VLAN</th><th>Router</th><th>Used / Total</th><th>Actions</th></tr></thead>
            <tbody>
              {pools.map(p => (
                <tr key={p.id}>
                  <td data-label="Pool" className="font-medium">{p.name}<div className="text-[11px] text-muted-foreground">{p.mikrotik_pool_name ? `MikroTik: ${p.mikrotik_pool_name}` : ''}{p.pool_type && p.pool_type !== 'GENERIC' ? ` · ${p.pool_type}` : ''}{p.description ? ` · ${p.description}` : ''}</div></td>
                  <td data-label="CIDR / range" className="font-mono text-xs">{p.cidr}</td>
                  <td data-label="Gateway" className="font-mono text-xs">{p.gateway || '-'}</td>
                  <td data-label="VLAN">{p.vlan ?? '-'}</td>
                  <td data-label="Router">{p.router_name || '-'}</td>
                  <td data-label="Used / Total" className="tabular-nums">{p.address_allocated || 0} static / {p.address_in_use || 0} dynamic / {p.address_total || 0} total <span className="text-muted-foreground">({p.address_free || 0} free)</span></td>
                  <td data-label="Actions">
                    <div className="flex flex-wrap gap-1.5">
                      <button onClick={() => generate(p)} disabled={busy === 'gen-' + p.id} className="btn btn-outline btn-sm" title="Generate">Create addresses</button>
                      <button onClick={() => editPool(p)} className="btn btn-outline btn-sm">Edit</button>
                      <button onClick={() => setConfirmDeletePool(p)} disabled={busy === 'del-' + p.id} className="btn btn-outline btn-sm text-danger"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {!pools.length && <tr><td colSpan={7} className="text-center text-muted-foreground py-10">{loading ? 'Loading pools…' : 'No pools yet. Create one above, then Generate its addresses.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><Router className="w-4 h-4 text-primary" />Match pools with MikroTik</h2>
        <p className="text-xs text-muted-foreground">
          See the address pools configured on a router and import the missing ones, so IzanDesk and the
          MikroTik share one registry. Allocated addresses then stay in sync via each subscriber&apos;s record
          (RADIUS Framed-IP, or PPP secret remote-address on direct routers).
        </p>
        <div className="flex flex-wrap gap-2 items-end">
          <div className="min-w-[220px]">
            <label className="form-label">Router (direct API/REST)</label>
            <select className="form-control" value={mtRouterId} onChange={e => { setMtRouterId(e.target.value); setMtPools([]); setMtSelected([]); }}>
              <option value="">Select router…</option>
              {routers.filter((r: AnyObj) => ['API', 'REST'].includes(String(r.integration_mode || 'API').toUpperCase())).map((r: AnyObj) => <option key={r.id} value={r.id}>{r.name} ({r.integration_mode})</option>)}
            </select>
          </div>
          <button onClick={fetchMtPools} disabled={!mtRouterId || mtBusy === 'fetch'} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${mtBusy === 'fetch' ? 'animate-spin' : ''}`} />{mtBusy === 'fetch' ? 'Fetching…' : 'Fetch MikroTik pools'}</button>
          <button onClick={importMtPools} disabled={!mtPools.length || !mtSelected.length || mtBusy === 'import'} className="btn btn-primary"><Plus className="w-4 h-4" />{mtBusy === 'import' ? 'Importing…' : `Import selected (${mtSelected.length})`}</button>
          <button onClick={() => syncMikrotik(true)} disabled={!mtRouterId || !!mtBusy} className="btn btn-outline">Dry-run sync</button>
          <button onClick={() => syncMikrotik(false)} disabled={!mtRouterId || !!mtBusy} className="btn btn-primary">{mtBusy === 'sync' ? 'Syncing…' : 'Sync pools + usage'}</button>
          <button onClick={scanMikrotik} disabled={!mtRouterId || !!mtBusy} className="btn btn-outline">{mtBusy === 'scan' ? 'Scanning…' : 'Scan conflicts'}</button>
          <button onClick={async () => {
            if (!token || !mtRouterId) return;
            setMtBusy('reconcile'); setError(null);
            try {
              const r = await apiFetch<any>('/api/ipam/mikrotik-pools/reconcile', { method: 'POST', body: JSON.stringify({ router_id: mtRouterId }) }, token);
              const parts = (r.results || []).map((x: AnyObj) => `${x.pool}: ${x.matched} newly allocated, ${x.already} already tracked, ${x.conflicts?.length || 0} conflicts, ${x.unmatched?.length || 0} unmatched sessions`);
              setMsg(parts.length ? `Reconciled used addresses — ${parts.join(' · ')}` : 'No matched pools to reconcile yet — import a pool first.');
              await load();
            } catch (e: any) { setError(e.message); } finally { setMtBusy(null); }
          }} disabled={!mtRouterId || mtBusy === 'reconcile'} className="btn btn-outline" title="Map addresses currently in use on the router to IzanDesk allocations">{mtBusy === 'reconcile' ? 'Reconciling…' : 'Sync used addresses'}</button>
        </div>
        {!!mtPools.length && (
          <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover text-sm w-full min-w-[720px] mobile-card-table">
              <thead><tr><th className="w-8"></th><th>MikroTik pool</th><th>Ranges</th><th>Gateway hint</th><th>In use there</th><th>Already in IzanDesk?</th></tr></thead>
              <tbody>
                {mtPools.map((p: AnyObj) => (
                  <tr key={p.name}>
                    <td data-label="Select"><input type="checkbox" checked={mtSelected.includes(p.name)} disabled={!!p.matched_pool} onChange={e => setMtSelected(sel => e.target.checked ? [...sel, p.name] : sel.filter(x => x !== p.name))} aria-label={`Import ${p.name}`} /></td>
                    <td data-label="MikroTik pool" className="font-medium">{p.name}{p.disabled && <span className="badge badge-secondary ml-2">Disabled</span>}<div className="text-[11px] text-muted-foreground">{p.comment || ''}</div></td>
                    <td data-label="Ranges" className="font-mono text-xs">{(p.ranges || []).join(', ')}</td>
                    <td data-label="Gateway hint" className="font-mono text-xs">{p.gateway_hint || '-'}</td>
                    <td data-label="In use there" className="tabular-nums">{p.used_count} address(es)</td>
                    <td data-label="Already in IzanDesk?">{p.matched_pool ? <span className="badge badge-success">Matched: {p.matched_pool}</span> : <span className="badge badge-warning">New — will import</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><UserPlus className="w-4 h-4 text-primary" />Allocate address</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="form-label">Subscriber</label>
            <select className="form-control" value={alloc.subscriber_id} onChange={e => setAlloc(a => ({ ...a, subscriber_id: e.target.value }))}>
              <option value="">Select subscriber…</option>
              {subscribers.map((s: AnyObj) => <option key={s.id} value={s.id}>{s.client_code} · {s.full_name}{s.ip_address ? ` (${s.ip_address})` : ''}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label">Pool</label>
            <select className="form-control" value={alloc.pool_id} onChange={e => setAlloc(a => ({ ...a, pool_id: e.target.value }))}>
              <option value="">Next free address…</option>
              {pools.map((p: AnyObj) => <option key={p.id} value={p.id}>{p.name} ({p.cidr})</option>)}
            </select>
          </div>
          <div><label className="form-label">Specific IP (optional)</label><input className="form-control font-mono" value={alloc.ip} onChange={e => setAlloc(a => ({ ...a, ip: e.target.value }))} placeholder="10.10.0.25" /></div>
          <div className="flex items-end"><button onClick={allocate} disabled={busy === 'alloc'} className="btn btn-primary w-full"><Network className="w-4 h-4" />Assign address</button></div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap items-center gap-2">
          <h2 className="font-bold flex items-center gap-2 mr-2"><Network className="w-4 h-4 text-primary" />Addresses</h2>
          <button onClick={exportCsv} className="btn btn-outline btn-sm">Export CSV</button>
          {selected.length > 0 && <>
            <span className="text-xs text-muted-foreground">{selected.length} selected</span>
            <button onClick={()=>bulkAction('RESERVE')} className="btn btn-outline btn-sm">Reserve</button>
            <button onClick={()=>bulkAction('BLOCK')} className="btn btn-outline btn-sm">Block</button>
            <button onClick={()=>bulkAction('FREE')} className="btn btn-outline btn-sm">Free</button>
          </>}
          <select className="form-control max-w-[220px]" value={filter.pool_id} onChange={e => setFilter(f => ({ ...f, pool_id: e.target.value }))}>
            <option value="">All pools</option>
            {pools.map((p: AnyObj) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className="form-control max-w-[180px]" value={filter.status} onChange={e => { setPage(0); setFilter(f => ({ ...f, status: e.target.value })); }}>
            <option value="">All statuses</option><option value="FREE">Free</option><option value="ALLOCATED">Allocated</option><option value="IN_USE_DYNAMIC">In use (dynamic)</option><option value="RESERVED">Reserved</option><option value="BLOCKED">Blocked</option>
          </select>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input className="form-control !pl-8 max-w-[240px]" placeholder="IP, name, code…" value={qInput} onChange={e => setQInput(e.target.value)} />
          </div>
        </div>
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-sm w-full min-w-[980px] mobile-card-table">
            <thead><tr><th className="w-8"><input type="checkbox" checked={addresses.length>0 && selected.length===addresses.length} onChange={e=>setSelected(e.target.checked?addresses.map(a=>a.id):[])} /></th><th>IP</th><th>Pool</th><th>Status</th><th>Subscriber</th><th>Source / Last seen</th><th>Actions</th></tr></thead>
            <tbody>
              {addresses.map(a => (
                <tr key={a.id}>
                  <td data-label="Select"><input type="checkbox" checked={selected.includes(a.id)} onChange={e=>setSelected(s=>e.target.checked?[...s,a.id]:s.filter(x=>x!==a.id))} /></td>
                  <td data-label="IP" className="font-mono text-xs">{a.ip}</td>
                  <td data-label="Pool">{a.pool_name}<div className="text-[10px] text-muted-foreground">{a.mikrotik_pool_name || a.pool_type || ''}</div></td>
                  <td data-label="Status">
                    {a.status === 'ALLOCATED' ? <span className="badge badge-success">Allocated</span>
                      : a.status === 'IN_USE_DYNAMIC' ? <span className="badge badge-info">In use (dynamic)</span>
                      : a.status === 'RESERVED' ? <span className="badge badge-warning">Reserved</span>
                      : a.status === 'BLOCKED' ? <span className="badge badge-danger">Blocked</span>
                      : <span className="badge badge-secondary">Free</span>}
                  </td>
                  <td data-label="Subscriber">{a.subscriber_name ? `${a.client_code || ''} · ${a.subscriber_name}` : (a.hostname || '-')}</td>
                  <td data-label="Source / Last seen" className="text-xs text-muted-foreground">{a.source || '-'}{a.last_seen_at ? <div>{new Date(a.last_seen_at).toLocaleString()}</div> : null}</td>
                  <td data-label="Actions">
                    <div className="flex flex-wrap gap-1">
                      <button onClick={() => openHistory(a)} className="btn btn-outline btn-xs">History</button>
                      {a.status !== 'FREE' && <button onClick={() => setConfirmReleaseAddr(a)} disabled={busy === 'rel-' + a.id} className="btn btn-outline btn-xs">Free</button>}
                      {a.status === 'FREE' && <button onClick={() => setAddrState(a,'reserve')} disabled={busy === 'reserve-' + a.id} className="btn btn-outline btn-xs">Reserve</button>}
                      {a.status === 'FREE' && <button onClick={() => setAddrState(a,'block')} disabled={busy === 'block-' + a.id} className="btn btn-outline btn-xs">Block</button>}
                      {(a.status === 'BLOCKED' || a.status === 'RESERVED' || a.status === 'IN_USE_DYNAMIC') && <button onClick={() => setAddrState(a,'unblock')} disabled={busy === 'unblock-' + a.id} className="btn btn-outline btn-xs">Unblock/Free</button>}
                    </div>
                  </td>
                </tr>
              ))}
              {!addresses.length && <tr><td colSpan={7} className="text-center text-muted-foreground py-10">{loading ? 'Loading addresses…' : 'No addresses. Generate/sync a pool to populate its range.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="p-3 border-t border-border flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Showing {addresses.length} of {addrTotal} address(es)</span>
          <div className="flex items-center gap-2">
            <button className="btn btn-outline btn-xs" disabled={page===0} onClick={()=>setPage(p=>Math.max(0,p-1))}>Prev</button>
            <span>Page {page+1}</span>
            <button className="btn btn-outline btn-xs" disabled={(page+1)*pageSize >= addrTotal} onClick={()=>setPage(p=>p+1)}>Next</button>
          </div>
        </div>
      </div>

      {scan && (
        <div className="card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-bold">MikroTik conflict scan</h2>
            <button className="btn btn-ghost btn-sm" onClick={()=>setScan(null)}>Hide</button>
          </div>
          <div className="text-xs text-muted-foreground">Router: {scan.router?.name} · secrets {scan.counts?.secrets} · sessions {scan.counts?.sessions} · subscribers {scan.counts?.subscribers} · allocated {scan.counts?.allocated} · issues {scan.counts?.issues}</div>
          {scan.issues?.length ? <div className="space-y-1 max-h-72 overflow-auto">{scan.issues.map((i:any,idx:number)=>(
            <div key={idx} className="text-[11px] rounded border border-border p-2 flex flex-wrap gap-x-3 gap-y-1">
              <span className="font-semibold text-warning">{i.type}</span>
              <span>{i.client_code || ''} {i.name || ''} {i.username ? `(${i.username})` : ''}</span>
              {i.secretIp && <span>secret IP: <span className="font-mono">{i.secretIp}</span></span>}
              {i.sessionIp && <span>session IP: <span className="font-mono">{i.sessionIp}</span></span>}
              {i.subscriber_ip && <span>DB IP: <span className="font-mono">{i.subscriber_ip}</span></span>}
              {i.ip && <span>IP: <span className="font-mono">{i.ip}</span></span>}
            </div>
          ))}</div> : <div className="text-sm text-success">No issues found.</div>}
        </div>
      )}

      <div className="card p-4 space-y-3">
        <h2 className="font-bold">Subnet / VLAN hierarchy</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {Object.entries(pools.reduce((acc:any,p:any)=>{ const k = `${p.router_name||'Unassigned router'} · ${p.pool_type||'GENERIC'}`; (acc[k]=acc[k]||[]).push(p); return acc; }, {})).map(([k, list]: any) => (
            <div key={k} className="rounded-lg border border-border p-3">
              <div className="text-xs font-semibold mb-2">{k}</div>
              <div className="space-y-1">
                {list.map((p:any)=>(
                  <div key={p.id} className="text-[11px] flex justify-between gap-2">
                    <span className="font-mono">{p.cidr}</span>
                    <span className="text-muted-foreground">{p.name}{p.vlan ? ` (VLAN ${p.vlan})` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!pools.length && <div className="text-xs text-muted-foreground">No pools.</div>}
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><AlertTriangle className={`w-4 h-4 ${conflictCount ? 'text-warning' : 'text-success'}`} />Conflicts &amp; reconciliation</h2>
        {!conflicts ? <div className="text-xs text-muted-foreground">No conflict data.</div> : conflictCount === 0 ? (
          <div className="text-sm text-muted-foreground flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-success" />No duplicate or unmanaged subscriber IPs found.</div>
        ) : (
          <div className="space-y-3 text-sm">
            {!!conflicts.duplicate_subscriber_ips?.length && <div><div className="font-semibold text-warning">Duplicate IP on subscribers</div>{conflicts.duplicate_subscriber_ips.map((r: any) => <div key={r.ip_address} className="text-xs text-muted-foreground"><span className="font-mono">{r.ip_address}</span> used by {r.count}: {(r.subscribers || []).join(', ')}</div>)}</div>}
            {!!conflicts.duplicate_allocations?.length && <div><div className="font-semibold text-warning">Duplicate allocations</div>{conflicts.duplicate_allocations.map((r: any) => <div key={r.ip} className="text-xs text-muted-foreground"><span className="font-mono">{r.ip}</span> allocated {r.count}×: {(r.subscribers || []).join(', ')}</div>)}</div>}
            {!!conflicts.unmanaged_subscriber_ips?.length && <div><div className="font-semibold">Subscriber IPs not managed by IPAM</div><div className="text-xs text-muted-foreground">{(conflicts.unmanaged_subscriber_ips || []).slice(0, 25).map((r: any) => `${r.client_code || r.id}=${r.ip_address}`).join(', ')}{conflicts.unmanaged_subscriber_ips.length > 25 ? '…' : ''}</div></div>}
          </div>
        )}
      </div>

      {historyFor && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" onClick={()=>setHistoryFor(null)}>
          <div className="card w-full max-w-2xl p-4 max-h-[80vh] overflow-auto" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div><h3 className="font-semibold">IP History</h3><div className="text-xs text-muted-foreground font-mono">{historyFor.ip} · {historyFor.pool_name}</div></div>
              <button className="btn btn-ghost btn-sm" onClick={()=>setHistoryFor(null)}>Close</button>
            </div>
            {!historyRows.length ? <div className="text-sm text-muted-foreground">No history events recorded yet.</div> : (
              <div className="space-y-2">
                {historyRows.map((h:any)=>(
                  <div key={h.id} className="rounded border border-border p-2 text-xs">
                    <div className="flex justify-between gap-2"><span className="font-medium">{h.action}</span><span className="text-muted-foreground">{h.created_at ? new Date(h.created_at).toLocaleString() : ''}</span></div>
                    <div className="text-muted-foreground">{h.actor_name || 'system'} {h.details ? `· ${JSON.stringify(h.details)}` : ''}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      <ConfirmDialog open={!!confirmDeletePool} title="Delete IP pool?" message={confirmDeletePool ? `Delete pool "${confirmDeletePool.name}" and its address rows?` : ''} tone="danger" confirmLabel="Delete pool" onConfirm={() => { const p = confirmDeletePool; setConfirmDeletePool(null); if (p) void deletePool(p); }} onCancel={() => setConfirmDeletePool(null)} />
      <ConfirmDialog open={!!confirmReleaseAddr} title="Release IP address?" message={confirmReleaseAddr ? `Release ${confirmReleaseAddr.ip}? The subscriber's IP field is cleared.` : ''} tone="danger" confirmLabel="Release" onConfirm={() => { const a = confirmReleaseAddr; setConfirmReleaseAddr(null); if (a) void release(a); }} onCancel={() => setConfirmReleaseAddr(null)} />
    </div>
  );
}
