'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Database, RefreshCw, CloudDownload, Search, Pencil } from 'lucide-react';

/**
 * Legacy phpNuxBill subscriptions — the ISP's existing Wi-Fi customers with
 * their expiry dates, synced from the legacy panel. "Sync from legacy" re-runs
 * the read-only scrape; rows flagged "on router" already exist as hotspot users.
 */
export default function HotspotSubscriptions() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [stat, setStat] = useState<any>(null);
  const [q, setQ] = useState('');
  const [expiry, setExpiry] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (expiry) params.set('expiry', expiry);
      const r = await apiFetch<any>(`/api/hotspot/subscriptions?${params.toString()}`, {}, token);
      setRows(r.data || []); setStat(r.stat || null);
    } catch (e: any) { setErr(e.message); }
  }, [token, q, expiry]);
  useEffect(() => { void load(); }, [load]);

  const sync = async () => {
    if (!token || syncing) return;
    setSyncing(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/subscriptions/sync', { method: 'POST', body: JSON.stringify({}) }, token);
      if (r.ok) setMsg(`Synced from legacy panel: ${r.hotspot_customers} hotspot customers (${r.imported} new, ${r.updated} updated), ${r.future_expiry} still valid. Took ${Math.round((r.duration_ms || 0) / 1000)}s.`);
      else setMsg(`Sync failed: ${r.message || 'unknown error'}`);
      await load();
    } catch (e: any) { setErr(e.message); } finally { setSyncing(false); }
  };

  const save = async () => {
    if (!editing) return;
    setErr(null);
    try {
      await apiFetch(`/api/hotspot/subscriptions/${editing.id}`, { method: 'PUT', body: JSON.stringify({ expires_at: editing.expires_at, full_name: editing.full_name, plan_name: editing.plan_name, account_status: editing.account_status, notes: editing.notes }) }, token);
      setMsg('Subscription updated'); setEditing(null); await load();
    } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Database /></span>Subscriptions (Legacy)</h1>
          <p className="page-subtitle">Expiry dates of existing Wi-Fi customers imported from the legacy phpNuxBill panel. IzanDesk re-syncs automatically every 6 hours.</p>
        </div>
        <div className="page-actions">
          {canManage && <button onClick={sync} disabled={syncing} className="btn btn-primary">{syncing ? <><RefreshCw className="w-4 h-4 animate-spin" /> Syncing…</> : <><CloudDownload className="w-4 h-4" /> Sync from legacy</>}</button>}
          <button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="stat-grid-7">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Total imported</span><span className="dash-stat-value">{stat?.total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Still valid</span><span className="dash-stat-value">{stat?.active ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-danger"><span className="dash-stat-body"><span className="dash-stat-label">Expired</span><span className="dash-stat-value">{stat?.expired ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Last sync</span><span className="dash-stat-value text-sm">{stat?.last_sync ? new Date(stat.last_sync).toLocaleString() : 'never'}</span></span></div>
      </div>

      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
            <input className="form-control pl-9 w-64" placeholder="Search username / name…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="form-select w-44" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            <option value="">All expiries</option>
            <option value="active">Still valid</option>
            <option value="expired">Expired</option>
          </select>
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-3 py-2.5">Username</th><th className="text-left px-3 py-2.5">Name</th><th className="text-left px-3 py-2.5">Plan</th>
                <th className="text-right px-3 py-2.5">Price</th><th className="text-left px-3 py-2.5">Expires</th><th className="text-left px-3 py-2.5">Status</th>
                <th className="text-left px-3 py-2.5">On router</th><th className="text-right px-3 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const expired = r.expires_at && new Date(r.expires_at).getTime() <= Date.now();
                return (
                  <tr key={r.id} className="border-b border-border/50">
                    <td className="px-3 py-2 font-mono font-semibold">{r.username}</td>
                    <td className="px-3 py-2">{r.full_name || '—'}</td>
                    <td className="px-3 py-2">{r.plan_name || '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.price != null ? `৳${Number(r.price).toFixed(0)}` : '—'}</td>
                    <td className={`px-3 py-2 ${expired ? 'text-red-500' : ''}`}>{r.expires_at ? new Date(r.expires_at).toLocaleDateString() : '—'}{r.expires_at ? <span className="text-muted-foreground"> {new Date(r.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> : null}</td>
                    <td className="px-3 py-2"><span className={`badge ${r.account_status === 'Active' ? 'badge-success' : 'badge-secondary'}`}>{r.account_status || '?'}</span></td>
                    <td className="px-3 py-2">{r.on_router ? <span className="badge badge-info">yes</span> : <span className="text-muted-foreground">no</span>}</td>
                    <td className="px-3 py-2 text-right">{canManage && <button onClick={() => setEditing({ ...r })} className="btn btn-outline btn-sm"><Pencil className="w-3.5 h-3.5" /></button>}</td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">No subscriptions imported yet — press “Sync from legacy”.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">Edit subscription — {editing.username}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm">
            <input className="form-control" placeholder="Full name" value={editing.full_name || ''} onChange={(e) => setEditing({ ...editing, full_name: e.target.value })} />
            <input className="form-control" placeholder="Plan" value={editing.plan_name || ''} onChange={(e) => setEditing({ ...editing, plan_name: e.target.value })} />
            <input className="form-control" type="datetime-local" value={editing.expires_at ? String(editing.expires_at).slice(0, 16) : ''} onChange={(e) => setEditing({ ...editing, expires_at: e.target.value ? new Date(e.target.value).toISOString() : null })} />
          </div>
          <div className="flex gap-2">
            <button onClick={save} className="btn btn-primary btn-sm">Save</button>
            <button onClick={() => setEditing(null)} className="btn btn-outline btn-sm">Cancel</button>
          </div>
          <div className="text-xs text-muted-foreground">Manual edits are overwritten by the next legacy sync for fields the panel owns (name/plan/expiry). Use them for corrections between syncs.</div>
        </div>
      )}
    </div>
  );
}
