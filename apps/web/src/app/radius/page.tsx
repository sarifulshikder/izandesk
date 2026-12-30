'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, ShieldCheck, Unplug, Zap, Send, UserCheck, KeyRound, Server, Trash2, Play, Search, AlertTriangle } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { RouterStatusBadge } from '@/components/routers/friendly';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

function nasStateBadge(state: string) {
  if (state === 'SYNCED') return { label: 'Synced', cls: 'badge badge-success' };
  if (state === 'OUT_OF_SYNC') return { label: 'Out of sync', cls: 'badge badge-warning' };
  if (state === 'ORPHAN') return { label: 'Orphan', cls: 'badge badge-danger' };
  return { label: 'Manual', cls: 'badge badge-secondary' };
}

function userStatusBadge(status: string) {
  const s = String(status || '').toUpperCase();
  if (s === 'SYNCED') return { label: 'Synced', cls: 'badge badge-success' };
  if (s === 'DISABLED') return { label: 'Blocked', cls: 'badge badge-warning' };
  if (s === 'ERROR') return { label: 'Error', cls: 'badge badge-danger' };
  return { label: s || 'Unknown', cls: 'badge badge-secondary' };
}

function coaStatusBadge(status: string) {
  const s = String(status || '').toUpperCase();
  if (s === 'EXECUTED') return 'badge badge-success';
  if (s === 'FAILED') return 'badge badge-danger';
  if (s === 'QUEUED') return 'badge badge-warning';
  return 'badge badge-secondary';
}

export default function RadiusPage() {
  const { token } = useAuth();
  const [users, setUsers] = useState<any[]>([]);
  const [userSummary, setUserSummary] = useState<any>({ total: 0, synced: 0, disabled: 0, errors: 0 });
  const [coa, setCoa] = useState<any[]>([]);
  const [nasRows, setNasRows] = useState<any[]>([]);
  const [missingNas, setMissingNas] = useState<any[]>([]);
  const [nasSummary, setNasSummary] = useState<any>({ total: 0, synced: 0, out_of_sync: 0, orphans: 0, missing: 0 });
  const [subscribers, setSubscribers] = useState<any[]>([]);
  const [routers, setRouters] = useState<any[]>([]);

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);

  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState('ALL');
  const [coaSearch, setCoaSearch] = useState('');

  const [form, setForm] = useState({
    username: '',
    action: 'DISCONNECT',
    router_id: '',
    attributes: '{"Mikrotik-Rate-Limit":"50M/50M"}',
  });

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const [u, c, n, s, r] = await Promise.all([
        apiFetch<{ data: any[]; summary?: any }>('/api/radius/users', {}, token),
        apiFetch<{ data: any[] }>('/api/radius/coa', {}, token),
        apiFetch<{ data: any[]; missing_routers?: any[]; summary?: any }>('/api/radius/nas', {}, token).catch(() => ({ data: [], missing_routers: [], summary: null })),
        apiFetch<{ data: any[] }>('/api/subscribers?limit=500', {}, token).catch(() => ({ data: [] })),
        apiFetch<{ data: any[] }>('/api/network/routers?nopoll=1', {}, token),
      ]);
      setUsers(u.data || []);
      if (u.summary) setUserSummary(u.summary);
      setCoa(c.data || []);
      setNasRows(n.data || []);
      setMissingNas(n.missing_routers || []);
      if (n.summary) setNasSummary(n.summary);
      setSubscribers(s.data || []);
      setRouters(r.data || []);
      setUpdatedAt(new Date());
    } catch (e: any) {
      setError(e?.message || 'Failed to load RADIUS data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 30000, enabled: !!token && !livePaused && !busyKey });
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); }, [msg]);

  const syncUsers = async () => {
    if (!token || busyKey) return;
    setBusyKey('sync-users'); setMsg(null); setError(null);
    try {
      const r = await apiFetch<any>('/api/radius/sync', { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`Synced ${r.synced || 0} subscribers to FreeRADIUS (radcheck/radreply/radusergroup).`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Sync failed');
    } finally {
      setBusyKey(null);
    }
  };

  const syncNas = async () => {
    if (!token || busyKey) return;
    setBusyKey('sync-nas'); setMsg(null); setError(null);
    try {
      const r = await apiFetch<any>('/api/network/routers/sync-radius-nas', { method: 'POST' }, token);
      const errNote = Array.isArray(r.errors) && r.errors.length ? ` (${r.errors.length} error(s))` : '';
      setMsg(`NAS synced: ${r.synced || 0} active, ${r.removed || 0} removed${errNote}.`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'NAS sync failed');
    } finally {
      setBusyKey(null);
    }
  };

  const probeNas = async (n: any) => {
    if (!token || busyKey) return;
    setBusyKey(`probe-${n.id}`); setMsg(null); setError(null);
    try {
      const r = await apiFetch<any>(`/api/radius/nas/${n.id}/probe`, { method: 'POST' }, token);
      setMsg(r.message || `NAS ${n.nasname} is reachable.`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'NAS probe failed');
    } finally {
      setBusyKey(null);
    }
  };

  const deleteNas = (n: any) => {
    if (!token || busyKey) return;
    setConfirmAction({ title:'Delete RADIUS NAS?', message:`Delete NAS entry "${n.nasname}" from FreeRADIUS nas table?`, onConfirm: () => { void (async () => {
      setBusyKey(`del-nas-${n.id}`); setMsg(null); setError(null);
      try {
        await apiFetch(`/api/radius/nas/${n.id}`, { method: 'DELETE' }, token);
        setMsg(`Deleted NAS entry ${n.nasname}.`);
        await load();
      } catch (e: any) {
        setError(e?.message || 'Failed to delete NAS entry');
      } finally {
        setBusyKey(null);
      }
    })(); } });
  };

  const sendCoa = async () => {
    if (!token || busyKey) return;
    const username = form.username.trim();
    if (!username) { setError('Enter or select a subscriber username.'); return; }
    let attrs: any = {};
    if (form.action === 'CHANGE_SPEED' && form.attributes.trim()) {
      try {
        attrs = JSON.parse(form.attributes);
        if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) {
          setError('Speed attributes must be a valid JSON object.');
          return;
        }
      } catch {
        setError('Speed attributes contain invalid JSON. Example: {"Mikrotik-Rate-Limit":"50M/50M"}');
        return;
      }
    }
    setBusyKey('coa'); setMsg(null); setError(null);
    try {
      const sub = subscribers.find((s: any) => s.username === username);
      const r = await apiFetch<any>('/api/radius/coa', {
        method: 'POST',
        body: JSON.stringify({
          username,
          action: form.action,
          router_id: form.router_id || null,
          subscriber_id: sub?.id || null,
          attributes: attrs,
        }),
      }, token);
      if (r.ok) setMsg(r.message || 'CoA/PoD request acknowledged.');
      else setError(r.message || 'CoA/PoD request failed.');
      await load();
    } catch (e: any) {
      setError(e?.message || 'CoA/PoD failed');
    } finally {
      setBusyKey(null);
    }
  };

  const radiusRouters = useMemo(
    () => routers.filter((r) => String(r.integration_mode || '').toUpperCase() === 'RADIUS'),
    [routers],
  );

  const usernameSuggestions = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) if (u.username) map.set(String(u.username), u.full_name || '');
    for (const s of subscribers) if (s.username && !map.has(String(s.username))) map.set(String(s.username), s.full_name || '');
    return Array.from(map.entries()).slice(0, 600);
  }, [users, subscribers]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u: any) => {
      if (userStatusFilter !== 'ALL' && String(u.status || '').toUpperCase() !== userStatusFilter) return false;
      if (q && !`${u.username || ''} ${u.full_name || ''} ${u.client_code || ''} ${u.profile || ''} ${u.last_error || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [users, userSearch, userStatusFilter]);

  const filteredCoa = useMemo(() => {
    const q = coaSearch.trim().toLowerCase();
    if (!q) return coa;
    return coa.filter((c: any) => `${c.username || ''} ${c.full_name || ''} ${c.router_name || ''} ${c.action || ''} ${c.status || ''} ${c.response_message || ''}`.toLowerCase().includes(q));
  }, [coa, coaSearch]);

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Network · AAA"
        icon={<KeyRound />}
        title="RADIUS &amp; NAS"
        subtitle="FreeRADIUS clients (nas), synced subscriber logins (radcheck/radreply), and RFC 3576 CoA/PoD actions. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={updatedAt} polling={!livePaused} onToggle={() => setLivePaused((v) => !v)} onRefresh={() => void load(true)} refreshing={refreshing} staleAfterMs={90000} />
            <AutomationShortcut compact label="Automation" category="network" />
            <Link href="/routers" className="btn btn-outline"><Server className="w-4 h-4" />Routers</Link>
            <button onClick={() => void load(true)} disabled={loading || refreshing} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />Refresh</button>
            <button onClick={syncNas} disabled={!!busyKey} className="btn btn-outline"><ShieldCheck className="w-4 h-4" />{busyKey === 'sync-nas' ? 'Syncing NAS...' : 'Sync all NAS'}</button>
            <button onClick={syncUsers} disabled={!!busyKey} className="btn btn-primary"><UserCheck className="w-4 h-4" />{busyKey === 'sync-users' ? 'Syncing...' : 'Sync subscriber logins'}</button>
          </>
        )}
      />

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success flex items-center justify-between gap-2" role="status"><span>{msg}</span><button onClick={() => setMsg(null)} className="text-xs underline">Dismiss</button></div>}

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
        <Kpi label="NAS clients" value={nasSummary.total || 0} tone="purple" />
        <Kpi label="NAS synced" value={nasSummary.synced || 0} tone="success" />
        <Kpi label="NAS issues" value={(nasSummary.out_of_sync || 0) + (nasSummary.orphans || 0) + (nasSummary.missing || 0)} tone={(nasSummary.out_of_sync || 0) + (nasSummary.orphans || 0) + (nasSummary.missing || 0) > 0 ? 'warning' : 'success'} />
        <Kpi label="Logins synced" value={userSummary.synced || 0} tone="info" />
        <Kpi label="Logins blocked" value={userSummary.disabled || 0} tone="warning" />
        <Kpi label="Sync errors" value={userSummary.errors || 0} tone={userSummary.errors > 0 ? 'danger' : 'secondary'} />
      </div>

      {/* FreeRADIUS NAS clients */}
      <div className="card overflow-hidden">
        <div className="card-header flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title flex items-center gap-2"><Server className="w-4 h-4 text-primary" />FreeRADIUS NAS clients <span className="text-[10.5px] font-mono font-normal text-muted-foreground">nas</span></h2>
          <span className="text-[11px] text-muted-foreground">Secrets are never exposed in responses.</span>
        </div>
        {missingNas.length > 0 && (
          <div className="px-4 py-2 bg-warning/10 border-b border-warning/25 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-warning">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span><b>{missingNas.length}</b> enabled RADIUS router(s) missing from <span className="font-mono">nas</span>: {missingNas.map((m) => m.name).join(', ')}</span>
            </div>
            <button onClick={syncNas} disabled={!!busyKey} className="btn btn-outline btn-xs">Sync now</button>
          </div>
        )}
        <div className="table-wrap overflow-auto max-h-[320px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-xs mobile-card-table">
            <thead>
              <tr>
                <th>NAS Host</th>
                <th>Shortname / Router</th>
                <th>CoA Port</th>
                <th>Secret</th>
                <th>Sync State</th>
                <th>Reachability</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {nasRows.map((n: any) => {
                const st = nasStateBadge(n.state);
                return (
                  <tr key={n.id}>
                    <td data-label="NAS host" className="font-mono font-medium">{n.nasname}</td>
                    <td data-label="Router">
                      {n.router_id ? <Link href={`/routers/${n.router_id}`} className="font-medium hover:text-primary">{n.router_name || n.shortname || '-'}</Link> : <span>{n.shortname || '-'}</span>}
                      {n.description ? <div className="text-[10.5px] text-muted-foreground">{n.description}</div> : null}
                    </td>
                    <td data-label="CoA port" className="tabular-nums">{n.ports || 3799}</td>
                    <td data-label="Secret"><span className={`badge ${n.has_secret ? 'badge-success' : 'badge-danger'}`}>{n.has_secret ? 'Set' : 'Missing'}</span></td>
                    <td data-label="Sync state"><span className={st.cls}>{st.label}</span></td>
                    <td data-label="Reachability">
                      {n.router_id ? <RouterStatusBadge status={n.router_enabled === false ? 'DISABLED' : n.router_status} title={n.last_error || ''} /> : <span className="text-muted-foreground">—</span>}
                      {n.last_error && n.router_status === 'OFFLINE' && <div className="text-[10px] text-danger max-w-[200px] truncate" title={n.last_error}>{n.last_error}</div>}
                    </td>
                    <td data-label="Actions" className="text-right">
                      <div className="inline-flex gap-1">
                        {n.router_id && (
                          <button onClick={() => probeNas(n)} disabled={!!busyKey} className="btn btn-outline btn-xs" title="Probe CoA reachability">
                            <Play className="w-3 h-3" />{busyKey === `probe-${n.id}` ? '...' : 'Probe'}
                          </button>
                        )}
                        <button onClick={() => deleteNas(n)} disabled={!!busyKey} className="btn btn-outline btn-xs text-danger border-danger/30 hover:bg-danger/10" title="Remove NAS entry">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!nasRows.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">No NAS rows in FreeRADIUS yet. Add a RADIUS router or click &ldquo;Sync all NAS&rdquo;.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-2 card overflow-hidden">
          <div className="card-header flex flex-wrap items-center justify-between gap-2">
            <h2 className="card-title flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-primary" />Subscriber logins
              <span className="text-[10.5px] font-mono font-normal text-muted-foreground">radcheck / radreply</span>
            </h2>
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="relative">
                <Search className="w-3 h-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                <input className="form-control pl-6 py-1 text-xs w-[170px]" placeholder="Search user/profile..." value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
              </div>
              {['ALL', 'SYNCED', 'DISABLED', 'ERROR'].map((s) => (
                <button key={s} onClick={() => setUserStatusFilter(s)} className={`btn btn-xs ${userStatusFilter === s ? 'btn-primary' : 'btn-outline'}`}>
                  {s === 'ALL' ? 'All' : s.charAt(0) + s.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
          </div>
          <div className="table-wrap overflow-auto max-h-[520px]" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover mobile-card-table">
              <thead><tr><th>User</th><th>Profile / IP</th><th>Status</th><th>Synced</th></tr></thead>
              <tbody>
                {filteredUsers.map((u: any) => {
                  const st = userStatusBadge(u.status);
                  return (
                    <tr key={u.id}>
                      <td data-label="User">
                        {u.subscriber_id ? <Link href={`/subscribers/${u.subscriber_id}`} className="font-semibold hover:text-primary">{u.full_name || u.username}</Link> : <div className="font-semibold">{u.full_name || u.username}</div>}
                        <div className="text-[11px] text-muted-foreground font-mono">{u.username} {u.client_code ? `• ${u.client_code}` : ''}</div>
                        {u.last_error && <div className="text-[10.5px] text-danger mt-0.5 break-all">{u.last_error}</div>}
                      </td>
                      <td data-label="Profile / IP" className="text-[11.5px]"><div>{u.profile || '-'}</div><div className="text-muted-foreground font-mono text-[10.5px]">{u.framed_ip_address || 'dynamic'}</div></td>
                      <td data-label="Status"><span className={st.cls} title={u.status}>{st.label}</span></td>
                      <td data-label="Synced" className="text-[11px] text-muted-foreground font-mono tabular-nums">{u.last_synced_at ? new Date(u.last_synced_at).toLocaleString() : '-'}</td>
                    </tr>
                  );
                })}
                {!filteredUsers.length && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted-foreground">{users.length ? 'No logins match your filter.' : 'No logins synced yet. Click “Sync subscriber logins”.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card overflow-hidden">
            <div className="card-header"><h2 className="card-title flex items-center gap-2"><Zap className="w-4 h-4 text-primary" />Live session action <span className="text-[10.5px] font-mono font-normal text-muted-foreground">CoA / PoD</span></h2></div>
            <div className="card-body space-y-3">
              <label className="block">
                <div className="form-label">Subscriber / Username</div>
                <input
                  className="form-control font-mono text-xs"
                  list="radius-usernames"
                  placeholder="Type or pick username..."
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                />
                <datalist id="radius-usernames">
                  {usernameSuggestions.map(([uname, fullName]) => (
                    <option key={uname} value={uname}>{fullName ? `${uname} — ${fullName}` : uname}</option>
                  ))}
                </datalist>
              </label>
              <label className="block">
                <div className="form-label">Action</div>
                <select className="form-select" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                  <option value="DISCONNECT">Disconnect customer now (PoD)</option>
                  <option value="CHANGE_SPEED">Change speed (CoA)</option>
                  <option value="RECONNECT">Reconnect / refresh</option>
                </select>
              </label>
              <label className="block">
                <div className="form-label">Target RADIUS NAS (optional)</div>
                <select className="form-select" value={form.router_id} onChange={(e) => setForm({ ...form, router_id: e.target.value })}>
                  <option value="">Auto (subscriber&apos;s NAS or first RADIUS router)</option>
                  {radiusRouters.map((r: any) => (<option key={r.id} value={r.id}>{r.name} ({r.host})</option>))}
                </select>
                {!radiusRouters.length && <div className="text-[10.5px] text-warning mt-1">No RADIUS-mode routers configured yet.</div>}
              </label>
              {form.action === 'CHANGE_SPEED' && (
                <label className="block">
                  <div className="form-label">CoA Attributes (JSON object)</div>
                  <textarea className="form-control font-mono text-xs" rows={3} value={form.attributes} onChange={(e) => setForm({ ...form, attributes: e.target.value })} />
                </label>
              )}
              <button onClick={sendCoa} disabled={!form.username.trim() || !!busyKey} className="btn btn-primary w-full">
                <Send className="w-4 h-4" />{busyKey === 'coa' ? 'Sending...' : 'Apply to live session'}
              </button>
              <p className="text-[11px] text-muted-foreground">Sent over UDP (RFC 3576 CoA/PoD) using the target NAS&apos;s shared secret.</p>
            </div>
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="card-header flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title flex items-center gap-2"><Unplug className="w-4 h-4 text-primary" />Live-session actions history ({filteredCoa.length})</h2>
          <div className="relative">
            <Search className="w-3 h-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
            <input className="form-control pl-6 py-1 text-xs w-[180px]" placeholder="Filter history..." value={coaSearch} onChange={(e) => setCoaSearch(e.target.value)} />
          </div>
        </div>
        <div className="table-wrap overflow-auto max-h-[360px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover mobile-card-table">
            <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Router</th><th>Status / Response</th></tr></thead>
            <tbody>
              {filteredCoa.map((c: any) => (
                <tr key={c.id}>
                  <td data-label="Time" className="text-muted-foreground font-mono text-[11px] tabular-nums">{c.created_at ? new Date(c.created_at).toLocaleString() : '-'}</td>
                  <td data-label="User"><div className="font-medium font-mono">{c.username}</div><div className="text-[11px] text-muted-foreground">{c.full_name || c.client_code || ''}</div></td>
                  <td data-label="Action" className="font-semibold text-[11.5px]">{c.action}</td>
                  <td data-label="Router">{c.router_name || '-'}</td>
                  <td data-label="Status / Response"><span className={coaStatusBadge(c.status)}>{c.status}</span> <span className="text-[11px] text-muted-foreground">{c.response_message || ''}</span></td>
                </tr>
              ))}
              {!filteredCoa.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">{coa.length ? 'No history rows match your filter.' : 'No CoA/PoD requests yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}

function Kpi({ label, value, tone = 'primary' }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className={`dash-stat dash-stat-${tone}`}>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value tabular-nums">{value}</span>
      </span>
    </div>
  );
}
