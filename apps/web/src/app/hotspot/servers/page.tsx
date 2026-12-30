'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Server, RefreshCw, Pencil, Shield, CreditCard } from 'lucide-react';
import { ErrorState } from '@/components/ui/state-panels';

/** Hotspot servers, rate-limit profiles and the payment pass-through state. */
export default function HotspotServers() {
  const { token, user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const canManage = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null); setLoading(true);
    try { setData(await apiFetch<any>('/api/hotspot/servers', {}, token)); }
    catch (e: any) { setErr(e?.message || 'Could not load hotspot servers'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const saveProfile = async () => {
    if (!editing || saving) return;
    setErr(null); setMsg(null);
    const rate = String(editing.rate_limit || '').trim();
    if (rate && !/^[0-9A-Za-z.,/: -]+$/.test(rate)) { setErr('Rate limit may only contain numbers, letters and . , / : - characters.'); return; }
    for (const [label, val] of [['Session timeout', editing.session_timeout], ['Idle timeout', editing.idle_timeout]] as const) {
      const s = String(val || '').trim();
      if (s && !/^[0-9A-Za-z: ]+$/.test(s)) { setErr(`${label} may only contain digits, letters, spaces and colons.`); return; }
    }
    if (editing.shared_users !== undefined && editing.shared_users !== null && String(editing.shared_users).trim() !== '') {
      const n = Number(editing.shared_users);
      if (!Number.isInteger(n) || n < 1 || n > 1000) { setErr('Shared users must be a whole number between 1 and 1000.'); return; }
    }
    const pool = String(editing.address_pool || '').trim();
    if (pool && !/^[A-Za-z0-9_. -]+$/.test(pool)) { setErr('Address pool may only contain letters, numbers, spaces, _ . - characters.'); return; }
    setSaving(true);
    try {
      await apiFetch(`/api/hotspot/servers/profiles/${encodeURIComponent(editing.name)}`, {
        method: 'PUT',
        body: JSON.stringify({
          rate_limit: editing.rate_limit || '',
          session_timeout: editing.session_timeout || '',
          idle_timeout: editing.idle_timeout || '',
          shared_users: editing.shared_users === '' || editing.shared_users == null ? undefined : Number(editing.shared_users),
          address_pool: editing.address_pool || '',
          comment: editing.comment || '',
        }),
      }, token);
      setMsg(`Profile ${editing.name} updated`); setEditing(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not update profile'); }
    finally { setSaving(false); }
  };

  const servers: any[] = data?.servers || [];
  const profiles: any[] = data?.profiles || [];
  const wg: any[] = data?.walled_garden || [];
  const pay = data?.payment_passthrough || {};
  const payHosts: string[] = Array.isArray(pay.hosts) ? pay.hosts : [];
  const payIps: any[] = Array.isArray(pay.ip_entries) ? pay.ip_entries : [];
  const legacyIps: string[] = Array.isArray(pay.ips) ? pay.ips : [];

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Router setup</span>
          <h1 className="page-title"><span className="page-title-icon"><Server /></span>Servers &amp; Profiles</h1>
          <p className="page-subtitle">Router-side hotspot servers, rate-limit profiles, walled garden, and payment pass-through allow-list configuration.</p>
        </div>
        <div className="page-actions">
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}
      {!canManage && <div className="text-xs text-muted-foreground">Profile edits require a Super Admin or Network Engineer account.</div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
        <div className="card p-3">
          <h2 className="font-bold mb-3 flex items-center gap-2"><Server className="w-4 h-4 text-primary" /> Hotspot servers</h2>
          {loading && !data ? (
            <div className="text-sm text-muted-foreground py-4">Loading servers…</div>
          ) : servers.length ? (
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table text-[11px] mobile-card-table">
                <thead className="bg-muted/40 uppercase text-muted-foreground"><tr><th className="text-left px-3 py-2">Name</th><th className="text-left px-3 py-2">DNS</th><th className="text-left px-3 py-2">Profile</th><th className="text-left px-3 py-2">HTML dir</th><th className="text-left px-3 py-2">Login by</th></tr></thead>
                <tbody>{servers.map((s) => (
                  <tr key={s.name} className="border-b border-border/50">
                    <td data-label="Name" className="px-3 py-2 font-mono font-semibold">{s.name}</td><td data-label="DNS" className="px-3 py-2">{s.dns_name || '—'}</td>
                    <td data-label="Profile" className="px-3 py-2">{s.profile || '—'}</td><td data-label="HTML dir" className="px-3 py-2 font-mono text-muted-foreground">{s.html_directory || '—'}</td>
                    <td data-label="Login by" className="px-3 py-2 text-muted-foreground">{s.login_by || '—'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">
              {data?.servers_error
                ? `Server details could not be read from the router: ${data.servers_error}`
                : 'No hotspot servers configured on the router (profiles below still work).'}
            </div>
          )}
        </div>

        <div className="card p-4 space-y-3">
          <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-primary" /> Payment pass-through</h2>
          <div className="text-xs text-muted-foreground">
            Unauthenticated phones may only reach these destinations before paying. Managed automatically by IzanDesk in the router&rsquo;s native walled garden (tagged <span className="font-mono">{pay.tag || 'izandesk-pay'}</span>).
          </div>
          <div>
            <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">Allowed hosts</div>
            <div className="flex flex-wrap gap-1.5">
              {payHosts.map((h) => <span key={h} className="badge badge-info font-mono">{h}</span>)}
              {!payHosts.length && <span className="text-xs text-muted-foreground">No payment hosts allowed yet.</span>}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">Allowed IP / port entries</div>
            <div className="flex flex-wrap gap-1.5">
              {payIps.map((e: any, i: number) => (
                <span key={`${e.dst_address}-${e.dst_port}-${i}`} className="badge badge-secondary font-mono">
                  {e.dst_address}{e.dst_port ? `:${e.dst_port}` : ''}{e.protocol ? `/${e.protocol}` : ''}
                </span>
              ))}
              {!payIps.length && <span className="text-xs text-muted-foreground">No IP entries yet.</span>}
            </div>
          </div>
          {legacyIps.length > 0 && (
            <div className="text-[11px] text-muted-foreground border-t pt-2">
              Legacy address-list <span className="font-mono">{pay.list}</span> still has {legacyIps.length} cleanup-only entries: <span className="font-mono">{legacyIps.join(', ')}</span>. The native walled garden above is what actually controls payment access.
            </div>
          )}
          <h2 className="font-bold flex items-center gap-2 pt-2"><Shield className="w-4 h-4 text-primary" /> Walled garden</h2>
          <div className="flex flex-wrap gap-1.5">
            {wg.map((w: any) => <span key={w.id || w.dst} className="badge badge-secondary font-mono" title={w.comment}>{w.dst}</span>)}
            {!wg.length && <span className="text-xs text-muted-foreground">No walled-garden entries.</span>}
          </div>
        </div>
      </div>

      <div className="card p-3">
        <h2 className="font-bold mb-3">User profiles (rate limits)</h2>
        <div className="table-wrap overflow-auto max-h-[420px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[11px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr><th className="text-left px-2 py-1.5">Profile</th><th className="text-left px-2 py-1.5">Rate limit</th><th className="text-left px-2 py-1.5">↓ Mbps</th><th className="text-left px-2 py-1.5">Session timeout</th><th className="text-left px-2 py-1.5">Idle timeout</th><th className="text-left px-2 py-1.5">Address pool</th><th className="text-right px-2 py-1.5"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {loading && !data && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">Loading profiles…</td></tr>}
              {profiles.map((p) => (
                <tr key={p.name} className="border-b border-border/50">
                  <td data-label="Profile" className="px-3 py-2 font-mono font-semibold">{p.name}</td>
                  <td data-label="Rate limit" className="px-3 py-2 font-mono">{p.rate_limit || '—'}</td>
                  <td data-label="Download Mbps" className="px-3 py-2 tabular-nums">{p.download_mbps || '—'}</td>
                  <td data-label="Session timeout" className="px-3 py-2">{p.session_timeout || '—'}</td>
                  <td data-label="Idle timeout" className="px-3 py-2">{p.idle_timeout || '—'}</td>
                  <td data-label="Address pool" className="px-3 py-2 text-muted-foreground">{p.address_pool || '—'}</td>
                  <td data-label="Actions" className="px-3 py-2 text-right">{canManage && <button type="button" onClick={() => setEditing({ ...p })} className="btn btn-outline btn-sm" aria-label={`Edit profile ${p.name}`} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}</td>
                </tr>
              ))}
              {!loading && !profiles.length && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">{data?.profiles_error ? `Could not read profiles: ${data.profiles_error}` : 'No hotspot profiles readable.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">Edit profile — {editing.name}</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            <input className="form-control" aria-label="Rate limit" placeholder="Rate limit (e.g. 10M/10M)" value={editing.rate_limit || ''} onChange={(e) => setEditing({ ...editing, rate_limit: e.target.value })} />
            <input className="form-control" aria-label="Session timeout" placeholder="Session timeout" value={editing.session_timeout || ''} onChange={(e) => setEditing({ ...editing, session_timeout: e.target.value })} />
            <input className="form-control" aria-label="Idle timeout" placeholder="Idle timeout" value={editing.idle_timeout || ''} onChange={(e) => setEditing({ ...editing, idle_timeout: e.target.value })} />
            <input className="form-control" aria-label="Shared users" type="number" min="1" max="1000" placeholder="Shared users" value={editing.shared_users || ''} onChange={(e) => setEditing({ ...editing, shared_users: e.target.value })} />
            <input className="form-control md:col-span-2" aria-label="Address pool" placeholder="Address pool" value={editing.address_pool || ''} onChange={(e) => setEditing({ ...editing, address_pool: e.target.value })} />
            <input className="form-control md:col-span-2" aria-label="Comment" placeholder="Comment" value={editing.comment || ''} onChange={(e) => setEditing({ ...editing, comment: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={saveProfile} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" onClick={() => setEditing(null)} disabled={saving} className="btn btn-outline btn-sm">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
