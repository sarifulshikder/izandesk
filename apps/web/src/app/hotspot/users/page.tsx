'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Users, RefreshCw, Plus, Unplug, Trash2, Pencil, Ban, CheckCircle2, Search } from 'lucide-react';

/** Router hotspot users with the izandesk expiry overlay (legacy subscriptions
 *  + izandesk sessions), CRUD, disconnect and bulk actions. */
export default function HotspotUsers() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<any | null>(null);
  const [creating, setCreating] = useState(false);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const r = await apiFetch<any>(`/api/hotspot/router-users${q ? `?q=${encodeURIComponent(q)}` : ''}`, {}, token);
      setRows(r.data || []);
    } catch (e: any) { setErr(e.message); }
  }, [token, q]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<any>, okMsg: string) => {
    setErr(null); setMsg(null);
    try { await fn(); setMsg(okMsg); await load(); } catch (e: any) { setErr(e.message); }
  };
  const disconnect = (u: any) => act(() => apiFetch('/api/hotspot/live/disconnect', { method: 'POST', body: JSON.stringify({ mac: u.mac_address || undefined, username: u.name }) }, token), `Disconnected ${u.name}`);
  const remove = (u: any) => { if (!confirm(`Delete router user ${u.name}? This cannot be undone.`)) return; act(() => apiFetch(`/api/hotspot/router-users/${encodeURIComponent(u.name)}`, { method: 'DELETE' }, token), `Deleted ${u.name}`); };
  const toggleDisable = (u: any) => act(() => apiFetch(`/api/hotspot/router-users/${encodeURIComponent(u.name)}`, { method: 'PUT', body: JSON.stringify({ disabled: !u.disabled }) }, token), u.disabled ? `Enabled ${u.name}` : `Disabled ${u.name}`);
  const bulk = (action: string) => {
    const names = [...selected];
    if (!names.length) return;
    if (action === 'remove' && !confirm(`${action.toUpperCase()} ${names.length} users?`)) return;
    act(() => apiFetch('/api/hotspot/router-users/bulk', { method: 'POST', body: JSON.stringify({ names, action }) }, token), `Bulk ${action} done (${names.length})`);
    setSelected(new Set());
  };
  const save = async () => {
    if (!editing) return;
    if (creating) {
      await act(() => apiFetch('/api/hotspot/router-users', { method: 'POST', body: JSON.stringify(editing) }, token), `Created ${editing.name}`);
    } else {
      await act(() => apiFetch(`/api/hotspot/router-users/${encodeURIComponent(editing.origName || editing.name)}`, { method: 'PUT', body: JSON.stringify(editing) }, token), `Updated ${editing.name}`);
    }
    setEditing(null); setCreating(false);
  };

  const online = rows.filter((r) => r.online).length;
  const expired = rows.filter((r) => r.expired === true).length;

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Users /></span>Hotspot Users</h1>
          <p className="page-subtitle">Router hotspot users with izandesk expiry overlay: legacy subscription expiry, online state, live traffic and izandesk sessions.</p>
        </div>
        <div className="page-actions">
          {canManage && <button onClick={() => { setCreating(true); setEditing({ name: '', password: '', profile: 'hs888', comment: '', mac_address: '' }); }} className="btn btn-primary"><Plus className="w-4 h-4" /> New User</button>}
          <button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="stat-grid-7">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Router users</span><span className="dash-stat-value">{rows.length}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Online now</span><span className="dash-stat-value">{online}</span></span></div>
        <div className="dash-stat compact dash-stat-danger"><span className="dash-stat-body"><span className="dash-stat-label">Expired (legacy)</span><span className="dash-stat-value">{expired}</span></span></div>
      </div>

      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
            <input className="form-control pl-9 w-64" placeholder="Search name / MAC…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {canManage && selected.size > 0 && (
            <div className="flex gap-2 ml-auto">
              <span className="text-xs text-muted-foreground self-center">{selected.size} selected</span>
              <button onClick={() => bulk('disable')} className="btn btn-outline btn-sm"><Ban className="w-3.5 h-3.5" /> Disable</button>
              <button onClick={() => bulk('enable')} className="btn btn-outline btn-sm"><CheckCircle2 className="w-3.5 h-3.5" /> Enable</button>
              <button onClick={() => bulk('disconnect')} className="btn btn-outline btn-sm"><Unplug className="w-3.5 h-3.5" /> Disconnect</button>
              <button onClick={() => bulk('remove')} className="btn btn-danger btn-sm"><Trash2 className="w-3.5 h-3.5" /> Remove</button>
            </div>
          )}
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-2 py-2.5"></th>
                <th className="text-left px-3 py-2.5">User</th><th className="text-left px-3 py-2.5">Name (legacy)</th><th className="text-left px-3 py-2.5">Profile</th>
                <th className="text-left px-3 py-2.5">MAC</th><th className="text-left px-3 py-2.5">Status</th>
                <th className="text-left px-3 py-2.5">Expires</th><th className="text-left px-3 py-2.5">Online</th>
                <th className="text-right px-3 py-2.5">Traffic</th><th className="text-right px-3 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.name} className={`border-b border-border/50 ${u.disabled ? 'opacity-60' : ''}`}>
                  <td className="px-2 py-2"><input type="checkbox" checked={selected.has(u.name)} onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(u.name); else s.delete(u.name); setSelected(s); }} /></td>
                  <td className="px-3 py-2 font-mono font-semibold">{u.name}</td>
                  <td className="px-3 py-2">{u.legacy_name || <span className="text-muted-foreground">—</span>}</td>
                  <td className="px-3 py-2">{u.profile}</td>
                  <td className="px-3 py-2 font-mono text-muted-foreground">{u.mac_address || '—'}</td>
                  <td className="px-3 py-2">{u.disabled ? <span className="badge badge-danger">disabled</span> : <span className="badge badge-success">active</span>}
                    {u.izan_session ? <span className="badge badge-info ml-1">izan:{u.izan_session.status === 'ASSIGNED' ? 'paid' : 'sess'}</span> : null}</td>
                  <td className="px-3 py-2">
                    {u.expires_at ? (
                      <span className={u.expired ? 'text-red-500 font-semibold' : ''}>
                        {new Date(u.expires_at).toLocaleDateString()}
                        <span className="text-muted-foreground"> ({u.days_left}d)</span>
                      </span>
                    ) : <span className="text-muted-foreground">no expiry</span>}
                  </td>
                  <td className="px-3 py-2">{u.online ? <span className="badge badge-success">online</span> : <span className="text-muted-foreground">—</span>}
                    {u.live ? <div className="text-muted-foreground">{u.live.uptime} · {u.live.ip}</div> : null}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{u.live ? `${(u.live.bytes_in / 1048576).toFixed(1)}↓ / ${(u.live.bytes_out / 1048576).toFixed(1)}↑ MB` : '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {canManage && <>
                      {u.online && <button onClick={() => disconnect(u)} className="btn btn-outline btn-sm mr-1" title="Disconnect"><Unplug className="w-3.5 h-3.5" /></button>}
                      <button onClick={() => toggleDisable(u)} className="btn btn-outline btn-sm mr-1" title={u.disabled ? 'Enable' : 'Disable'}>{u.disabled ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}</button>
                      <button onClick={() => { setCreating(false); setEditing({ ...u, origName: u.name }); }} className="btn btn-outline btn-sm mr-1" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => remove(u)} className="btn btn-outline btn-sm text-red-500" title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                    </>}
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">No router users found.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">{creating ? 'New router user' : `Edit ${editing.origName || editing.name}`}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm">
            <input className="form-control" placeholder="Username" value={editing.name} disabled={!creating} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            <input className="form-control" placeholder={creating ? 'Password (blank = random)' : 'New password (blank = keep)'} value={editing.password || ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
            <input className="form-control" placeholder="Profile" value={editing.profile || ''} onChange={(e) => setEditing({ ...editing, profile: e.target.value })} />
            <input className="form-control" placeholder="MAC address (optional)" value={editing.mac_address || ''} onChange={(e) => setEditing({ ...editing, mac_address: e.target.value })} />
            <input className="form-control md:col-span-2" placeholder="Comment" value={editing.comment || ''} onChange={(e) => setEditing({ ...editing, comment: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button onClick={save} className="btn btn-primary btn-sm">Save</button>
            <button onClick={() => { setEditing(null); setCreating(false); }} className="btn btn-outline btn-sm">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
