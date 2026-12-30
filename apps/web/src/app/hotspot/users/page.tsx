'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { useDebouncedValue } from '@/lib/hotspot';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { Users, RefreshCw, Plus, Unplug, Trash2, Pencil, Ban, CheckCircle2, Search, KeyRound, X } from 'lucide-react';

/** Router hotspot users with the izandesk expiry overlay (legacy subscriptions
 *  + izandesk sessions), CRUD, disconnect and bulk actions. */
export default function HotspotUsers() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q, 300);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<any | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [packageProfile, setPackageProfile] = useState('hs888');
  const [profiles, setProfiles] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [createdPassword, setCreatedPassword] = useState<{ name: string; password: string } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; message: string; confirmLabel: string; run: () => Promise<void> } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const canManage = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    setLoading(true);
    try {
      const r = await apiFetch<any>(`/api/hotspot/router-users${dq ? `?q=${encodeURIComponent(dq)}` : ''}`, {}, token);
      const list = r.data || [];
      setRows(list);
      setTotal(Number(r.total ?? list.length));
      if (r.package_profile) setPackageProfile(String(r.package_profile));
      setSelected((prev) => {
        const names = new Set(list.map((u: any) => String(u.name)));
        const next = new Set([...prev].filter((n) => names.has(n)));
        return next.size === prev.size ? prev : next;
      });
    } catch (e: any) { setErr(e?.message || 'Could not load router users'); }
    finally { setLoading(false); }
  }, [token, dq]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!token) return;
    apiFetch<any>('/api/hotspot/servers', {}, token).then((r) => {
      setProfiles(Array.isArray(r?.profiles) ? r.profiles : []);
      setServers(Array.isArray(r?.data) ? r.data : []);
    }).catch(() => {});
  }, [token]);

  const act = async (key: string, fn: () => Promise<any>, okMsg: string): Promise<boolean> => {
    setErr(null); setMsg(null); setBusy(key);
    try {
      await fn();
      setMsg(okMsg);
      await load();
      return true;
    } catch (e: any) {
      setErr(e?.message || 'Action failed');
      return false;
    } finally { setBusy(null); }
  };
  const disconnect = (u: any) => act(`disconnect:${u.name}`, () => apiFetch('/api/hotspot/live/disconnect', { method: 'POST', body: JSON.stringify({ mac: u.mac_address || undefined, username: u.name }) }, token), `Disconnected ${u.name}`);
  const remove = (u: any) => setConfirm({
    title: `Delete router user ${u.name}?`,
    message: 'This removes the user from the MikroTik router and cannot be undone.',
    confirmLabel: 'Delete user',
    run: async () => {
      const ok = await act(`remove:${u.name}`, () => apiFetch(`/api/hotspot/router-users/${encodeURIComponent(u.name)}`, { method: 'DELETE' }, token), `Deleted ${u.name}`);
      if (!ok) return;
      setSelected((s) => { const n = new Set(s); n.delete(u.name); return n; });
    },
  });
  const toggleDisable = (u: any) => act(`toggle:${u.name}`, () => apiFetch(`/api/hotspot/router-users/${encodeURIComponent(u.name)}`, { method: 'PUT', body: JSON.stringify({ disabled: !u.disabled }) }, token), u.disabled ? `Enabled ${u.name}` : `Disabled ${u.name}`);
  const doBulk = (action: string) => {
    const names = [...selected];
    if (!names.length) return;
    const run = async () => {
      const ok = await act(`bulk:${action}`, () => apiFetch('/api/hotspot/router-users/bulk', { method: 'POST', body: JSON.stringify({ names, action }) }, token), `Bulk ${action} requested for ${names.length} user(s)`);
      if (ok) setSelected(new Set());
    };
    if (action === 'remove') {
      setConfirm({
        title: `Remove ${names.length} router user(s)?`,
        message: 'They will be permanently deleted from the MikroTik router.',
        confirmLabel: `Remove ${names.length}`,
        run,
      });
    } else {
      void run();
    }
  };

  const emptyForm = () => ({ name: '', password: '', profile: packageProfile, comment: '', mac_address: '', server: 'all', limit_uptime: '', limit_bytes_total: '', email: '', address: '' });
  const openCreate = () => {
    setCreating(true);
    setEditing(emptyForm());
  };
  const save = async () => {
    if (!editing || saving) return;
    const body: any = {
      profile: String(editing.profile || '').trim(),
      comment: editing.comment || '',
      mac_address: String(editing.mac_address || '').trim() || undefined,
      server: String(editing.server || '').trim() || undefined,
      limit_uptime: String(editing.limit_uptime || '').trim() || undefined,
      limit_bytes_total: String(editing.limit_bytes_total || '').trim() || undefined,
      email: String(editing.email || '').trim() || undefined,
      address: String(editing.address || '').trim() || undefined,
    };
    if (editing.password) body.password = editing.password;
    if (creating) body.name = String(editing.name || '').trim();
    if (creating && !body.name) { setErr('Username is required.'); return; }
    if (!body.profile) { setErr('Profile is required.'); return; }
    if (body.mac_address && !/^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/.test(body.mac_address)) { setErr('MAC address is invalid.'); return; }
    setErr(null); setMsg(null); setSaving(true);
    try {
      if (creating) {
        const res = await apiFetch<any>('/api/hotspot/router-users', { method: 'POST', body: JSON.stringify(body) }, token);
        if (res?.generated_password) {
          setCreatedPassword({ name: body.name, password: String(res.generated_password) });
          setMsg(`Created ${body.name} with a generated password.`);
        } else {
          setMsg(`Created ${body.name}`);
        }
      } else {
        await apiFetch(`/api/hotspot/router-users/${encodeURIComponent(editing.origName || editing.name)}`, { method: 'PUT', body: JSON.stringify(body) }, token);
        setMsg(`Updated ${editing.name}`);
      }
      setEditing(null); setCreating(false);
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Could not save router user');
    } finally { setSaving(false); }
  };

  const online = rows.filter((r) => r.online).length;
  const expired = rows.filter((r) => r.expired === true).length;

  return (
    <div className="space-y-2.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Router users</span>
          <h1 className="page-title"><span className="page-title-icon"><Users /></span>Router Hotspot Users</h1>
          <p className="page-subtitle">MikroTik hotspot users with IzanDesk expiry overlay (legacy expiry, online state, traffic, tracked sessions). Manage users directly on the router from here.</p>
        </div>
        <div className="page-actions">
          {canManage && <button type="button" onClick={openCreate} className="btn btn-primary"><Plus className="w-4 h-4" /> New User</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}
      {createdPassword && (
        <div className="alert alert-success flex items-start justify-between gap-3 text-sm" role="status">
          <div className="flex items-start gap-2 min-w-0">
            <KeyRound className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold">Generated password for <span className="font-mono">{createdPassword.name}</span></div>
              <div className="text-xs mt-0.5">Copy it now — the router stores only the password itself and this value will not be shown again.</div>
              <code className="inline-block mt-1 rounded bg-muted px-2 py-1 font-mono text-sm select-all">{createdPassword.password}</code>
            </div>
          </div>
          <button type="button" onClick={() => setCreatedPassword(null)} className="btn btn-outline btn-sm shrink-0" aria-label="Dismiss generated password"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Router users</span><span className="dash-stat-value">{loading && !rows.length ? '…' : (dq ? `${rows.length} of ${total}` : total)}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Online now</span><span className="dash-stat-value">{loading && !rows.length ? '…' : online}</span></span></div>
        <div className="dash-stat compact dash-stat-danger"><span className="dash-stat-body"><span className="dash-stat-label">Expired (legacy)</span><span className="dash-stat-value">{loading && !rows.length ? '…' : expired}</span></span></div>
      </div>

      <div className="card p-3">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" aria-hidden="true" />
            <input className="form-control pl-9 w-64" placeholder="Search name / MAC…" aria-label="Search router users" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {canManage && selected.size > 0 && (
            <div className="flex flex-wrap gap-2 ml-auto">
              <span className="text-xs text-muted-foreground self-center">{selected.size} selected</span>
              <button type="button" disabled={!!busy} onClick={() => doBulk('disable')} className="btn btn-outline btn-sm"><Ban className="w-3.5 h-3.5" /> Disable</button>
              <button type="button" disabled={!!busy} onClick={() => doBulk('enable')} className="btn btn-outline btn-sm"><CheckCircle2 className="w-3.5 h-3.5" /> Enable</button>
              <button type="button" disabled={!!busy} onClick={() => doBulk('disconnect')} className="btn btn-outline btn-sm"><Unplug className="w-3.5 h-3.5" /> Disconnect</button>
              <button type="button" disabled={!!busy} onClick={() => doBulk('remove')} className="btn btn-danger btn-sm"><Trash2 className="w-3.5 h-3.5" /> Remove</button>
            </div>
          )}
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[10px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="px-2 py-2.5"><span className="sr-only">Select</span></th>
                <th className="text-left px-2 py-1.5">User</th><th className="text-left px-2 py-1.5">Name (legacy)</th><th className="text-left px-2 py-1.5">Profile</th>
                <th className="text-left px-2 py-1.5">MAC</th><th className="text-left px-2 py-1.5">Status</th>
                <th className="text-left px-2 py-1.5">Expires</th><th className="text-left px-2 py-1.5">Online</th>
                <th className="text-right px-2 py-1.5">Traffic</th><th className="text-right px-2 py-1.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && !rows.length && (
                <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">Loading router users…</td></tr>
              )}
              {rows.map((u) => (
                <tr key={u.name} className={`border-b border-border/50 ${u.disabled ? 'opacity-60' : ''}`}>
                  <td data-label="Select" className="px-2 py-2">
                    {canManage && (
                      <input type="checkbox" aria-label={`Select ${u.name}`} checked={selected.has(u.name)} onChange={(e) => {
                        setSelected((prev) => { const s = new Set(prev); if (e.target.checked) s.add(u.name); else s.delete(u.name); return s; });
                      }} />
                    )}
                  </td>
                  <td data-label="User" className="px-2.5 py-1.5 font-mono font-semibold">{u.name}</td>
                  <td data-label="Name (legacy)" className="px-2.5 py-1.5">{u.legacy_name || <span className="text-muted-foreground">—</span>}</td>
                  <td data-label="Profile" className="px-2.5 py-1.5">{u.profile}</td>
                  <td data-label="MAC" className="px-2.5 py-1.5 font-mono text-muted-foreground">{u.mac_address || '—'}</td>
                  <td data-label="Status" className="px-2.5 py-1.5">{u.disabled ? <span className="badge badge-danger">disabled</span> : <span className="badge badge-success">active</span>}
                    {u.izan_session ? <span className="badge badge-info ml-1">izan:{u.izan_session.status === 'ASSIGNED' ? 'paid' : 'sess'}</span> : null}</td>
                  <td data-label="Expires" className="px-2.5 py-1.5">
                    {u.expires_at ? (
                      <span className={u.expired ? 'text-danger font-semibold' : ''}>
                        {new Date(u.expires_at).toLocaleDateString()}
                        <span className="text-muted-foreground"> ({u.days_left}d)</span>
                      </span>
                    ) : <span className="text-muted-foreground">no expiry</span>}
                  </td>
                  <td data-label="Online" className="px-2.5 py-1.5">{u.online ? <span className="badge badge-success">online</span> : <span className="text-muted-foreground">—</span>}
                    {u.live ? <div className="text-muted-foreground">{u.live.uptime} · {u.live.ip}</div> : null}</td>
                  <td data-label="Traffic" className="px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">{u.live ? `${(u.live.bytes_in / 1048576).toFixed(1)}↓ / ${(u.live.bytes_out / 1048576).toFixed(1)}↑ MB` : '—'}</td>
                  <td data-label="Actions" className="px-2.5 py-1.5 text-right whitespace-nowrap">
                    {canManage && <>
                      {u.online && <button type="button" disabled={!!busy} onClick={() => disconnect(u)} className="btn btn-outline btn-sm mr-1" aria-label={`Disconnect ${u.name}`} title="Disconnect"><Unplug className="w-3.5 h-3.5" /></button>}
                      <button type="button" disabled={!!busy} onClick={() => toggleDisable(u)} className="btn btn-outline btn-sm mr-1" aria-label={u.disabled ? `Enable ${u.name}` : `Disable ${u.name}`} title={u.disabled ? 'Enable' : 'Disable'}>{u.disabled ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}</button>
                      <button type="button" disabled={!!busy} onClick={() => { setCreating(false); setEditing({ ...u, origName: u.name, password: '' }); }} className="btn btn-outline btn-sm mr-1" aria-label={`Edit ${u.name}`} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                      <button type="button" disabled={!!busy} onClick={() => remove(u)} className="btn btn-outline btn-sm text-danger" aria-label={`Delete ${u.name}`} title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                    </>}
                  </td>
                </tr>
              ))}
              {!loading && !rows.length && <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">{dq ? 'No router users match this search.' : 'No router users found.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 modal-backdrop" aria-hidden="true" onClick={() => { if (!saving) { setEditing(null); setCreating(false); } }} />
          <div role="dialog" aria-modal="true" aria-label={creating ? 'New router user' : 'Edit router user'} className="relative w-full max-w-2xl card p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{creating ? 'New Hotspot User' : `Edit ${editing.origName || editing.name}`}</h2>
                <p className="text-xs text-muted-foreground mt-1">MikroTik hotspot user. Common fields: username, password, profile, MAC binding, limits.</p>
              </div>
              <button type="button" onClick={() => { if (!saving) { setEditing(null); setCreating(false); } }} className="btn btn-outline btn-sm" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Username *</span>
                <input className="form-control" placeholder="Username / phone / voucher code" value={editing.name} disabled={!creating} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Password {creating ? '(blank = auto-generate)' : '(blank = keep current)'}</span>
                <input className="form-control" type="password" autoComplete="new-password" placeholder={creating ? 'Leave blank to generate' : 'New password'} value={editing.password || ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Profile / Package *</span>
                {profiles.length > 0 ? (
                  <select className="form-control" value={editing.profile || ''} onChange={(e) => setEditing({ ...editing, profile: e.target.value })}>
                    <option value="">Select profile…</option>
                    {profiles.map((p: any) => <option key={p.name} value={p.name}>{p.name}{p.rate_limit ? ` (${p.rate_limit})` : ''}</option>)}
                    {editing.profile && !profiles.some((p:any)=>p.name===editing.profile) && <option value={editing.profile}>{editing.profile} (current)</option>}
                  </select>
                ) : (
                  <input className="form-control" placeholder={`e.g. ${packageProfile}`} value={editing.profile || ''} onChange={(e) => setEditing({ ...editing, profile: e.target.value })} />
                )}
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Server</span>
                <select className="form-control" value={editing.server || 'all'} onChange={(e) => setEditing({ ...editing, server: e.target.value })}>
                  <option value="all">all (default)</option>
                  {servers.map((sv: any) => <option key={sv.name || sv['.id'] || String(sv)} value={sv.name || ''}>{sv.name}{sv.interface ? ` (${sv.interface})` : ''}</option>)}
                  {editing.server && editing.server !== 'all' && !servers.some((sv:any)=>sv.name===editing.server) && <option value={editing.server}>{editing.server} (current)</option>}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">MAC address (bind device)</span>
                <input className="form-control font-mono" placeholder="00:11:22:33:44:55 (optional)" value={editing.mac_address || ''} onChange={(e) => setEditing({ ...editing, mac_address: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Static IP (one-to-one NAT)</span>
                <input className="form-control font-mono" placeholder="Optional" value={editing.address || ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Limit uptime</span>
                <input className="form-control" placeholder="e.g. 1d / 2h / 30m (0 = unlimited)" value={editing.limit_uptime || ''} onChange={(e) => setEditing({ ...editing, limit_uptime: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Limit bytes total</span>
                <input className="form-control" placeholder="Bytes, e.g. 1073741824 (0 = unlimited)" value={editing.limit_bytes_total || ''} onChange={(e) => setEditing({ ...editing, limit_bytes_total: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Email</span>
                <input className="form-control" placeholder="Optional" value={editing.email || ''} onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
              </label>
              <label className="space-y-1 md:col-span-2">
                <span className="text-xs text-muted-foreground">Comment</span>
                <input className="form-control" placeholder="Note / customer name / room / purpose" value={editing.comment || ''} onChange={(e) => setEditing({ ...editing, comment: e.target.value })} />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="text-xs text-muted-foreground">{creating ? 'Tip: leave password blank to generate a secure random password (shown once).' : 'Leave password blank to keep the current password.'}</div>
              <div className="flex gap-2">
                <button type="button" onClick={() => { setEditing(null); setCreating(false); }} disabled={saving} className="btn btn-outline btn-sm">Cancel</button>
                <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : (creating ? 'Create user' : 'Save changes')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title || ''}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        busy={confirmBusy}
        onCancel={() => { if (!confirmBusy) setConfirm(null); }}
        onConfirm={async () => {
          if (!confirm) return;
          setConfirmBusy(true);
          try { await confirm.run(); } finally { setConfirmBusy(false); setConfirm(null); }
        }}
      />
    </div>
  );
}
