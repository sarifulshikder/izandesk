'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { fromLocalDateTimeInput, toLocalDateTimeInput, useDebouncedValue } from '@/lib/hotspot';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { Smartphone, RefreshCw, Plus, Trash2, Pencil, KeyRound, Search, X, RotateCw } from 'lucide-react';

/** Hotspot portal registry: staff-issued mobile number + static PIN accounts
 *  that sign in on the Wi-Fi captive portal. PINs are bcrypt-hashed, never shown. */
export default function HotspotPortalUsers() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q, 300);
  const [statusFilter, setStatusFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<any | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [packProfile, setPackProfile] = useState('hs888');
  const [profiles, setProfiles] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [form, setForm] = useState<any | null>(null); // null = closed, {id?} = new/edit
  const [renewing, setRenewing] = useState<any | null>(null);
  const [renewBusy, setRenewBusy] = useState(false);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));
  const canEdit = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role));

  const hotspotPackages = React.useMemo(() => {
    const hp = String(packProfile || '').toLowerCase();
    const filtered = packages.filter((p:any) => {
      const pn = String(p.profile_name || '').toLowerCase();
      if (!pn) return false;
      if (hp && pn === hp) return true;
      // fallback: include packages that match known hotspot router profiles
      if (profiles.some((rp:any) => String(rp.name||'').toLowerCase() === pn)) return true;
      return false;
    });
    return filtered.length ? filtered : packages.filter((p:any) => String(p.profile_name || '').toLowerCase() === hp);
  }, [packages, packProfile, profiles]);

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null); setLoading(true);
    try {
      const params = new URLSearchParams();
      if (dq) params.set('q', dq);
      if (statusFilter) params.set('status', statusFilter);
      const r = await apiFetch<any>(`/api/hotspot/users${params.toString() ? `?${params.toString()}` : ''}`, {}, token);
      setRows(r.data || []);
      if (r.package_profile) setPackProfile(String(r.package_profile));
    } catch (e: any) { setErr(e?.message || 'Could not load portal users'); }
    finally { setLoading(false); }
  }, [token, dq, statusFilter]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!token) return;
    apiFetch<any>('/api/hotspot/servers', {}, token).then((r) => {
      setProfiles(Array.isArray(r?.profiles) ? r.profiles : []);
    }).catch(() => {});
    apiFetch<any>('/api/network/packages', {}, token).then((r) => {
      const list = Array.isArray(r?.data) ? r.data : [];
      setPackages(list);
    }).catch(() => {});
  }, [token]);

  const addPackageValidity = (pkg: any, from?: Date) => {
    const baseNow = new Date();
    const cur = from && from.getTime() > baseNow.getTime() ? from : baseNow;
    const v = Math.max(1, Number(pkg?.validity_value || 1));
    const unit = String(pkg?.validity_unit || 'DAYS').toUpperCase();
    const dt = new Date(cur);
    if (unit === 'HOURS') dt.setHours(dt.getHours() + v);
    else if (unit === 'MONTHS') dt.setMonth(dt.getMonth() + v);
    else dt.setDate(dt.getDate() + v); // DAYS / default
    const pad = (n:number)=>String(n).padStart(2,'0');
    return `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  };

  const openCreate = () => setForm({ phone: '', name: '', pin: '', profile: packProfile, plan_name: '', status: 'ACTIVE', notes: '', valid_until: '', _validLocal: '', package_id: '' });
  const openEdit = (u: any) => setForm({ ...u, pin: '', valid_until: u.valid_until || '', _validLocal: toLocalDateTimeInput(u.valid_until) });

  const save = async () => {
    if (!form || saving) return;
    setErr(null); setMsg(null);
    const phone = String(form.phone || '').replace(/[\s-]/g, '');
    if (!/^\+?\d{10,15}$/.test(phone)) { setErr('Phone must be a valid mobile number (10-15 digits).'); return; }
    const pin = String(form.pin || '');
    if (!form.id && !pin) { setErr('PIN is required for a new portal user.'); return; }
    if (pin && (pin.length < 6 || pin.length > 32)) { setErr('PIN must be 6-32 characters.'); return; }
    const profile = String(form.profile || packProfile).trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(profile)) { setErr('Profile must be 1-64 characters (letters, numbers, _ . -).'); return; }
    if (!form.id && !form.package_id && packages.length > 0) { setErr('Please select a package.'); return; }
    const validUntil = form._validLocal ? fromLocalDateTimeInput(form._validLocal) : null;
    if (form._validLocal && !validUntil) { setErr('Valid until is not a valid date/time.'); return; }
    setSaving(true);
    try {
      if (form.id) {
        const body: any = { phone, name: form.name || null, profile, plan_name: form.plan_name || null, status: form.status || 'ACTIVE', valid_until: validUntil, notes: form.notes || null };
        if (pin) body.pin = pin;
        await apiFetch(`/api/hotspot/users/${form.id}`, { method: 'PUT', body: JSON.stringify(body) }, token);
        setMsg('Portal user updated');
      } else {
        await apiFetch('/api/hotspot/users', { method: 'POST', body: JSON.stringify({ phone, pin, name: form.name || null, profile, plan_name: form.plan_name || null, status: form.status || 'ACTIVE', valid_until: validUntil, notes: form.notes || null }) }, token);
        setMsg(`Portal user ${phone} added`);
      }
      setForm(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not save portal user'); }
    finally { setSaving(false); }
  };
  const remove = async () => {
    if (!token || !removing) return;
    setRemoveBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/hotspot/users/${removing.id}`, { method: 'DELETE' }, token);
      setMsg('Portal user deleted'); setRemoving(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not delete portal user'); }
    finally { setRemoveBusy(false); }
  };

  const openRenew = (u: any) => {
    const current = u.valid_until ? new Date(u.valid_until) : null;
    const base = current && !Number.isNaN(current.getTime()) && current.getTime() > Date.now() ? current : new Date();
    const match = packages.find((p:any) => String(p.profile_name || p.name || '') === String(u.profile || '') || String(p.name || '') === String(u.plan_name || ''));
    const pkg = match || null;
    setRenewing({
      user: u,
      package_id: pkg?.id || '',
      profile: String(pkg?.profile_name || pkg?.name || u.profile || packProfile),
      plan_name: String(pkg?.name || u.plan_name || ''),
      _validLocal: pkg ? addPackageValidity(pkg, base) : (u.valid_until ? toLocalDateTimeInput(u.valid_until) : ''),
    });
  };

  const saveRenew = async () => {
    if (!token || !renewing || renewBusy) return;
    const u = renewing.user;
    const validUntil = renewing._validLocal ? fromLocalDateTimeInput(renewing._validLocal) : null;
    if (!validUntil) { setErr('Select a package or set a valid-until date/time.'); return; }
    setRenewBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/hotspot/users/${u.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          phone: u.phone,
          name: u.name || null,
          profile: String(renewing.profile || u.profile || packProfile),
          plan_name: renewing.plan_name || u.plan_name || null,
          status: 'ACTIVE',
          valid_until: validUntil,
          notes: u.notes || null,
        }),
      }, token);
      setMsg(`Renewed ${u.phone} until ${new Date(validUntil).toLocaleString()}`);
      setRenewing(null);
      await load();
    } catch (e: any) { setErr(e?.message || 'Could not renew portal user'); }
    finally { setRenewBusy(false); }
  };

  return (
    <div className="space-y-2.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Portal accounts</span>
          <h1 className="page-title"><span className="page-title-icon"><Smartphone /></span>Portal Accounts</h1>
          <p className="page-subtitle">Mobile number + PIN accounts for captive-portal sign-in (staff/regulars/resold access). PINs are stored as secure hashes.</p>
        </div>
        <div className="page-actions">
          {canManage && <button type="button" onClick={openCreate} className="btn btn-primary"><Plus className="w-4 h-4" /> Add User</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="card p-3">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" aria-hidden="true" />
            <input className="form-control pl-9 w-64" placeholder="Search phone / name…" aria-label="Search portal users" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="form-select w-40" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
          </select>
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[10px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-2 py-1.5">Phone</th><th className="text-left px-2 py-1.5">Name</th><th className="text-left px-2 py-1.5">Profile</th>
                <th className="text-left px-2 py-1.5">Plan</th><th className="text-left px-2 py-1.5">Status</th><th className="text-left px-2 py-1.5">Valid until</th>
                <th className="text-left px-2 py-1.5">Last login</th><th className="text-right px-2 py-1.5">Sessions</th><th className="text-right px-2 py-1.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && !rows.length && <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">Loading portal users…</td></tr>}
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-border/50">
                  <td data-label="Phone" className="px-2.5 py-1.5 font-mono font-semibold">{u.phone}</td>
                  <td data-label="Name" className="px-2.5 py-1.5">{u.name || '—'}</td>
                  <td data-label="Profile" className="px-2.5 py-1.5">{u.profile}</td>
                  <td data-label="Plan" className="px-2.5 py-1.5">{u.plan_name || '—'}</td>
                  <td data-label="Status" className="px-2.5 py-1.5"><span className={`badge ${String(u.status).toUpperCase() === 'ACTIVE' ? 'badge-success' : 'badge-secondary'}`}>{u.status}</span></td>
                  <td data-label="Valid until" className="px-2.5 py-1.5 text-muted-foreground">{u.valid_until ? new Date(u.valid_until).toLocaleString() : '—'}</td>
                  <td data-label="Last login" className="px-2.5 py-1.5 text-muted-foreground">{u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'never'}</td>
                  <td data-label="Sessions" className="px-2.5 py-1.5 text-right tabular-nums">{u.active_sessions || 0}</td>
                  <td data-label="Actions" className="px-2.5 py-1.5 text-right whitespace-nowrap">
                    {canEdit && <button type="button" onClick={() => openRenew(u)} className="btn btn-outline btn-sm mr-1" aria-label={`Renew portal user ${u.phone}`} title="Renew"><RotateCw className="w-3.5 h-3.5" /></button>}
                    {canEdit && <button type="button" onClick={() => openEdit(u)} className="btn btn-outline btn-sm mr-1" aria-label={`Edit portal user ${u.phone}`} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}
                    {canManage && <button type="button" onClick={() => setRemoving(u)} className="btn btn-outline btn-sm text-danger" aria-label={`Delete portal user ${u.phone}`} title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>
                </tr>
              ))}
              {!loading && !rows.length && <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">{dq || statusFilter ? 'No portal users match these filters.' : 'No portal users yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {form && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 modal-backdrop" aria-hidden="true" onClick={() => { if (!saving) setForm(null); }} />
          <div role="dialog" aria-modal="true" aria-label={form.id ? 'Edit portal user' : 'New portal user'} className="relative w-full max-w-2xl card p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2"><KeyRound className="w-4 h-4 text-primary" /> {form.id ? `Edit ${form.phone}` : 'New portal user'}</h2>
                <p className="text-xs text-muted-foreground mt-1">Captive-portal account (mobile + PIN). PIN is stored as a bcrypt hash.</p>
              </div>
              <button type="button" onClick={() => { if (!saving) setForm(null); }} className="btn btn-outline btn-sm" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Mobile number *</span>
                <input className="form-control" placeholder="01XXXXXXXXX" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Name</span>
                <input className="form-control" placeholder="Customer name (optional)" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">PIN {form.id ? '(blank = keep)' : '*'}</span>
                <input className="form-control" type="password" autoComplete="new-password" placeholder={form.id ? 'New PIN (optional)' : '6-32 characters'} value={form.pin || ''} onChange={(e) => setForm({ ...form, pin: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Package *</span>
                <select className="form-control" value={form.package_id || ''} onChange={(e) => {
                  const id = e.target.value;
                  const pkg = packages.find((x:any)=>String(x.id)===String(id));
                  if (!pkg) { setForm({ ...form, package_id: '' }); return; }
                  setForm({
                    ...form,
                    package_id: id,
                    profile: String(pkg.profile_name || pkg.name || form.profile || packProfile),
                    plan_name: String(pkg.name || form.plan_name || ''),
                    _validLocal: addPackageValidity(pkg),
                  });
                }}>
                  <option value="">Select package…</option>
                  {hotspotPackages.map((p:any) => <option key={p.id} value={p.id}>{p.name} ({p.validity_value} {String(p.validity_unit||'').toLowerCase()})</option>)}
                  {form.package_id && !packages.some((p:any)=>String(p.id)===String(form.package_id)) && <option value={form.package_id}>Current package</option>}
                </select>
                <span className="text-[10px] text-muted-foreground">Auto-sets router profile, plan, and expiry from package validity.</span>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Router profile (auto)</span>
                <input className="form-control" value={form.profile || packProfile} readOnly disabled />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Plan name</span>
                <input className="form-control" placeholder="Display plan name (optional)" value={form.plan_name || ''} onChange={(e) => setForm({ ...form, plan_name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Status</span>
                <select className="form-select" value={form.status || 'ACTIVE'} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="SUSPENDED">SUSPENDED</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Valid until (optional)</span>
                <input className="form-control" type="datetime-local" value={form._validLocal || ''} onChange={(e) => setForm({ ...form, _validLocal: e.target.value })} />
                <span className="text-[10px] text-muted-foreground">Local time; stored as exact timestamp.</span>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Notes</span>
                <input className="form-control" placeholder="Optional notes" value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="text-xs text-muted-foreground">User signs in on captive portal with phone + PIN.</div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setForm(null)} disabled={saving} className="btn btn-outline btn-sm">Cancel</button>
                <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : (form.id ? 'Save changes' : 'Create user')}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {renewing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 modal-backdrop" aria-hidden="true" onClick={() => { if (!renewBusy) setRenewing(null); }} />
          <div role="dialog" aria-modal="true" aria-label="Renew portal user" className="relative w-full max-w-lg card p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2"><RotateCw className="w-4 h-4 text-primary" /> Renew {renewing.user?.phone}</h2>
                <p className="text-xs text-muted-foreground mt-1">Pick a package to extend validity. If current validity is still active, renewal extends from it.</p>
              </div>
              <button type="button" onClick={() => { if (!renewBusy) setRenewing(null); }} className="btn btn-outline btn-sm" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-1 gap-3 text-sm">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Package</span>
                <select className="form-control" value={renewing.package_id || ''} onChange={(e) => {
                  const id = e.target.value;
                  const pkg = packages.find((x:any)=>String(x.id)===String(id));
                  if (!pkg) { setRenewing({ ...renewing, package_id: '' }); return; }
                  const current = renewing.user?.valid_until ? new Date(renewing.user.valid_until) : null;
                  const base = current && !Number.isNaN(current.getTime()) && current.getTime() > Date.now() ? current : new Date();
                  setRenewing({
                    ...renewing,
                    package_id: id,
                    profile: String(pkg.profile_name || pkg.name || renewing.profile),
                    plan_name: String(pkg.name || renewing.plan_name || ''),
                    _validLocal: addPackageValidity(pkg, base),
                  });
                }}>
                  <option value="">Select package…</option>
                  {hotspotPackages.map((p:any) => <option key={p.id} value={p.id}>{p.name} ({p.validity_value} {String(p.validity_unit||'').toLowerCase()})</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">New valid until</span>
                <input className="form-control" type="datetime-local" value={renewing._validLocal || ''} onChange={(e) => setRenewing({ ...renewing, _validLocal: e.target.value })} />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenewing(null)} disabled={renewBusy} className="btn btn-outline btn-sm">Cancel</button>
              <button type="button" onClick={() => void saveRenew()} disabled={renewBusy} className="btn btn-primary btn-sm">{renewBusy ? 'Renewing…' : 'Renew user'}</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title={removing ? `Delete portal user ${removing.phone}?` : ''}
        message="Their active sessions keep working until expiry, but they will not be able to sign in again."
        confirmLabel="Delete portal user"
        busy={removeBusy}
        onCancel={() => { if (!removeBusy) setRemoving(null); }}
        onConfirm={remove}
      />
    </div>
  );
}
