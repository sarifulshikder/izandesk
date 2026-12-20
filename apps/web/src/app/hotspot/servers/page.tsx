'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Server, RefreshCw, Pencil, Shield, CreditCard } from 'lucide-react';

/** Hotspot servers, rate-limit profiles and the payment pass-through state. */
export default function HotspotServers() {
  const { token, user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try { setData(await apiFetch<any>('/api/hotspot/servers', {}, token)); } catch (e: any) { setErr(e.message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const saveProfile = async () => {
    if (!editing) return;
    setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/hotspot/servers/profiles/${encodeURIComponent(editing.name)}`, { method: 'PUT', body: JSON.stringify(editing) }, token);
      setMsg(`Profile ${editing.name} updated`); setEditing(null); await load();
    } catch (e: any) { setErr(e.message); }
  };

  const servers: any[] = data?.servers || [];
  const profiles: any[] = data?.profiles || [];
  const wg: any[] = data?.walled_garden || [];
  const pay = data?.payment_passthrough || {};

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Server /></span>Servers &amp; Profiles</h1>
          <p className="page-subtitle">Hotspot servers, rate-limit user profiles, walled garden and the payment pass-through allow-list on the router.</p>
        </div>
        <div className="page-actions"><button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button></div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <div className="card p-4">
          <h2 className="font-bold mb-3 flex items-center gap-2"><Server className="w-4 h-4 text-primary" /> Hotspot servers</h2>
          {servers.length ? (
            <div className="table-wrap overflow-auto">
              <table className="table text-[11px]">
                <thead className="bg-muted/40 uppercase text-muted-foreground"><tr><th className="text-left px-3 py-2">Name</th><th className="text-left px-3 py-2">DNS</th><th className="text-left px-3 py-2">Profile</th><th className="text-left px-3 py-2">HTML dir</th><th className="text-left px-3 py-2">Login by</th></tr></thead>
                <tbody>{servers.map((s) => (
                  <tr key={s.name} className="border-b border-border/50">
                    <td className="px-3 py-2 font-mono font-semibold">{s.name}</td><td className="px-3 py-2">{s.dns_name || '—'}</td>
                    <td className="px-3 py-2">{s.profile || '—'}</td><td className="px-3 py-2 font-mono text-muted-foreground">{s.html_directory || '—'}</td>
                    <td className="px-3 py-2 text-muted-foreground">{s.login_by || '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <div className="text-sm text-muted-foreground">Server details are not readable with the current router API user policy (profiles below still work).</div>}
        </div>

        <div className="card p-4 space-y-3">
          <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-primary" /> Payment pass-through</h2>
          <div className="text-xs text-muted-foreground">Unauthenticated phones may only reach these IPs on tcp/443 (bKash checkout + validation + portal callback). Managed automatically by izandesk.</div>
          <div className="font-mono text-xs">list: <span className="font-semibold">{pay.list || '—'}</span></div>
          <div className="flex flex-wrap gap-1.5">
            {(pay.ips || []).map((ip: string) => <span key={ip} className="badge badge-info font-mono">{ip}</span>)}
            {!(pay.ips || []).length && <span className="text-xs text-muted-foreground">no entries yet</span>}
          </div>
          <h2 className="font-bold flex items-center gap-2 pt-2"><Shield className="w-4 h-4 text-primary" /> Walled garden</h2>
          <div className="flex flex-wrap gap-1.5">
            {wg.map((w: any) => <span key={w.id} className="badge badge-secondary font-mono" title={w.comment}>{w.dst}</span>)}
            {!wg.length && <span className="text-xs text-muted-foreground">none</span>}
          </div>
        </div>
      </div>

      <div className="card p-4">
        <h2 className="font-bold mb-3">User profiles (rate limits)</h2>
        <div className="table-wrap overflow-auto max-h-[420px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr><th className="text-left px-3 py-2.5">Profile</th><th className="text-left px-3 py-2.5">Rate limit</th><th className="text-left px-3 py-2.5">↓ Mbps</th><th className="text-left px-3 py-2.5">Session timeout</th><th className="text-left px-3 py-2.5">Idle timeout</th><th className="text-left px-3 py-2.5">Address pool</th><th className="text-right px-3 py-2.5"></th></tr>
            </thead>
            <tbody>
              {profiles.map((p) => (
                <tr key={p.name} className="border-b border-border/50">
                  <td className="px-3 py-2 font-mono font-semibold">{p.name}</td>
                  <td className="px-3 py-2 font-mono">{p.rate_limit || '—'}</td>
                  <td className="px-3 py-2 tabular-nums">{p.download_mbps || '—'}</td>
                  <td className="px-3 py-2">{p.session_timeout || '—'}</td>
                  <td className="px-3 py-2">{p.idle_timeout || '—'}</td>
                  <td className="px-3 py-2 text-muted-foreground">{p.address_pool || '—'}</td>
                  <td className="px-3 py-2 text-right">{canManage && <button onClick={() => setEditing({ ...p })} className="btn btn-outline btn-sm"><Pencil className="w-3.5 h-3.5" /></button>}</td>
                </tr>
              ))}
              {!profiles.length && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No profiles readable.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">Edit profile — {editing.name}</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            <input className="form-control" placeholder="Rate limit (e.g. 10M/10M)" value={editing.rate_limit || ''} onChange={(e) => setEditing({ ...editing, rate_limit: e.target.value })} />
            <input className="form-control" placeholder="Session timeout" value={editing.session_timeout || ''} onChange={(e) => setEditing({ ...editing, session_timeout: e.target.value })} />
            <input className="form-control" placeholder="Idle timeout" value={editing.idle_timeout || ''} onChange={(e) => setEditing({ ...editing, idle_timeout: e.target.value })} />
            <input className="form-control" placeholder="Shared users" value={editing.shared_users || ''} onChange={(e) => setEditing({ ...editing, shared_users: e.target.value })} />
            <input className="form-control md:col-span-2" placeholder="Address pool" value={editing.address_pool || ''} onChange={(e) => setEditing({ ...editing, address_pool: e.target.value })} />
            <input className="form-control md:col-span-2" placeholder="Comment" value={editing.comment || ''} onChange={(e) => setEditing({ ...editing, comment: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button onClick={saveProfile} className="btn btn-primary btn-sm">Save</button>
            <button onClick={() => setEditing(null)} className="btn btn-outline btn-sm">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
