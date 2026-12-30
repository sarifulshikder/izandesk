'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, MapPin, Plus, RefreshCw, Shield, Trash2, UserCheck, UserX, Users } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { apiFetch } from '@/lib/api';

type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: 'SUPER_ADMIN' | 'NOC_ENGINEER' | 'BILLING_OPERATOR' | 'TECHNICIAN' | 'RESELLER';
  reseller_id?: string | null;
  scope_type?: 'ALL' | 'AREA' | 'ZONE' | 'RESELLER';
  scope_id?: string | null;
  is_active: boolean;
  mfa_enabled?: boolean;
  active_sessions?: number;
  last_login_at?: string | null;
  is_demo?: boolean;
};

const ROLES = [
  { value: 'SUPER_ADMIN', label: 'Super Admin' },
  { value: 'NOC_ENGINEER', label: 'NOC Engineer' },
  { value: 'BILLING_OPERATOR', label: 'Billing Operator' },
  { value: 'TECHNICIAN', label: 'Technician' },
  { value: 'RESELLER', label: 'Reseller' },
] as const;

export function StaffAdmin({ token, currentUserId }: { token: string | null; currentUserId?: string }) {
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'NOC_ENGINEER', reseller_id: '', scope_type: 'ALL', scope_id: '' });
  const [areas, setAreas] = useState<Array<{ id: string; name: string }>>([]);
  const [zones, setZones] = useState<Array<{ id: string; name: string; area_id?: string }>>([]);
  const [resellers, setResellers] = useState<Array<{ id: string; name: string; code?: string }>>([]);
  const [scopeDraft, setScopeDraft] = useState<Record<string, { scope_type: string; scope_id: string }>>({});
  const [resetTarget, setResetTarget] = useState<StaffRow | null>(null);
  const [resetPw, setResetPw] = useState('');

  const scopeOptions = (type: string) => {
    if (type === 'AREA') return areas.map(a => ({ value: a.id, label: a.name }));
    if (type === 'ZONE') return zones.map(z => ({ value: z.id, label: z.name }));
    if (type === 'RESELLER') return resellers.map(r => ({ value: r.id, label: r.name }));
    return [];
  };

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [r, a, z, rs] = await Promise.all([
        apiFetch<{ data: StaffRow[] }>('/api/staff', {}, token),
        apiFetch<any>('/api/topology/areas', {}, token).catch(() => ({ data: [] })),
        apiFetch<any>('/api/topology/zones', {}, token).catch(() => ({ data: [] })),
        apiFetch<any>('/api/resellers', {}, token).catch(() => ({ data: [] })),
      ]);
      setRows(r.data || []);
      setAreas(a.data || []);
      setZones(z.data || []);
      setResellers(rs.data || []);
      setErr(null);
    } catch (e: any) {
      setErr(e?.message || 'Failed to load staff users');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const createStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch('/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          password: form.password,
          role: form.role,
          ...(form.role === 'RESELLER' && form.reseller_id ? { reseller_id: form.reseller_id } : {}),
          ...(form.scope_type !== 'ALL' ? { scope_type: form.scope_type, scope_id: form.scope_id } : { scope_type: 'ALL' }),
        }),
      }, token);
      setForm({ name: '', email: '', password: '', role: 'NOC_ENGINEER', reseller_id: '', scope_type: 'ALL', scope_id: '' });
      setMsg('Staff operator created.');
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Failed to create staff user');
    } finally {
      setBusy(false);
    }
  };

  const patchStaff = async (row: StaffRow, patch: Record<string, any>, label: string) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/staff/${row.id}`, { method: 'PUT', body: JSON.stringify(patch) }, token);
      setMsg(`${label} (${row.email}).`);
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Update failed');
    } finally {
      setBusy(false);
    }
  };

  const submitResetPassword = async () => {
    if (!token || !resetTarget) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<{ revoked_sessions?: number }>(`/api/staff/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ password: resetPw, revoke_sessions: true }),
      }, token);
      setMsg(`Password reset for ${resetTarget.email} (revoked ${r.revoked_sessions ?? 0} session(s)).`);
      setResetTarget(null);
      setResetPw('');
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Password reset failed');
    } finally {
      setBusy(false);
    }
  };

  const saveScope = async (row: StaffRow) => {
    if (!token) return;
    const draft = scopeDraft[row.id] || { scope_type: row.scope_type || 'ALL', scope_id: row.scope_id || '' };
    if (draft.scope_type !== 'ALL' && !draft.scope_id) { setErr('Select an area, zone or reseller for the scope'); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/staff/${row.id}`, { method: 'PUT', body: JSON.stringify({ scope_type: draft.scope_type, scope_id: draft.scope_type === 'ALL' ? null : draft.scope_id }) }, token);
      setMsg(`Client scope updated for ${row.email}.`);
      setScopeDraft(prev => { const next = { ...prev }; delete next[row.id]; return next; });
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Scope update failed');
    } finally {
      setBusy(false);
    }
  };

  const deleteStaff = async (row: StaffRow) => {
    if (!token) return;
    setConfirmAction({ title:'Delete staff user?', message:`Delete staff user ${row.email}?`, onConfirm: () => { void (async () => {
      setBusy(true); setErr(null); setMsg(null);
      try {
        await apiFetch(`/api/staff/${row.id}`, { method: 'DELETE' }, token);
        setMsg(`Deleted ${row.email}.`);
        await load();
      } catch (e: any) {
        setErr(e?.message || 'Delete failed');
      } finally {
        setBusy(false);
      }
    })(); } });
  };

  return (
    <div className="space-y-4" data-testid="staff-admin">
      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <form onSubmit={createStaff} className="card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs uppercase font-bold text-muted-foreground tracking-wider flex items-center gap-2">
            <Plus className="w-4 h-4" /> Add Staff Operator
          </div>
          <button type="button" onClick={() => void load()} disabled={busy || loading} className="btn btn-outline btn-sm">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
          <input className="form-control" placeholder="Full Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <input type="email" className="form-control" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          <input type="password" className="form-control" placeholder="Initial Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          <select className="form-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          {form.role === 'RESELLER' ? (
            <input className="form-control" placeholder="Reseller ID (e.g. RES-01)" value={form.reseller_id} onChange={(e) => setForm({ ...form, reseller_id: e.target.value })} required />
          ) : (
            <button type="submit" disabled={busy} className="btn btn-primary"><Plus className="w-4 h-4" />Create Operator</button>
          )}
        </div>
        {form.role === 'RESELLER' && (
          <div><button type="submit" disabled={busy} className="btn btn-primary"><Plus className="w-4 h-4" />Create Reseller Operator</button></div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-1 border-t border-border/60">
          <label className="block">
            <span className="form-label flex items-center gap-1"><MapPin className="w-3 h-3" />Client scope</span>
            <select className="form-select" value={form.scope_type} onChange={(e) => setForm({ ...form, scope_type: e.target.value, scope_id: '' })}>
              <option value="ALL">All clients (unrestricted)</option>
              <option value="AREA">Area only</option>
              <option value="ZONE">Zone only</option>
              <option value="RESELLER">Reseller only</option>
            </select>
          </label>
          {form.scope_type !== 'ALL' && (
            <label className="block">
              <span className="form-label">{form.scope_type === 'AREA' ? 'Area' : form.scope_type === 'ZONE' ? 'Zone' : 'Reseller'}</span>
              <select className="form-select" value={form.scope_id} onChange={(e) => setForm({ ...form, scope_id: e.target.value })} required>
                <option value="">Select…</option>
                {scopeOptions(form.scope_type).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          )}
          <div className="text-[11px] text-muted-foreground self-end pb-2 lg:col-span-2">
            Scoped staff only see subscribers, dashboards and alerts in the selected area, zone or reseller account. Leave unrestricted for full access.
          </div>
        </div>
      </form>

      {resetTarget && (
        <div className="card p-4 border-primary/40 space-y-3">
          <div className="text-xs font-bold flex items-center gap-2"><KeyRound className="w-4 h-4 text-primary" />Reset Password for {resetTarget.email}</div>
          <div className="flex flex-wrap gap-2 items-center">
            <input type="password" className="form-control max-w-xs" placeholder="New password (meets security policy)" value={resetPw} onChange={(e) => setResetPw(e.target.value)} />
            <button type="button" onClick={() => void submitResetPassword()} disabled={busy || !resetPw} className="btn btn-primary btn-sm">Confirm Reset</button>
            <button type="button" onClick={() => { setResetTarget(null); setResetPw(''); }} className="btn btn-outline btn-sm">Cancel</button>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <div className="text-xs uppercase font-bold text-muted-foreground tracking-wider flex items-center gap-2">
            <Users className="w-4 h-4" /> Staff &amp; RBAC Directory ({rows.length})
          </div>
        </div>
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-xs">
            <thead>
              <tr>
                <th className="px-3 py-2.5">Operator</th>
                <th className="px-3 py-2.5">Role</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">MFA / Sessions</th>
                <th className="px-3 py-2.5">Client Scope</th>
                <th className="px-3 py-2.5">Last Login</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isSelf = r.id === currentUserId;
                return (
                  <tr key={r.id} className="border-t border-border/70">
                    <td className="px-3 py-2.5">
                      <div className="font-semibold">{r.name} {isSelf && <span className="badge badge-info ml-1">You</span>}</div>
                      <div className="text-muted-foreground font-mono text-[11px]">{r.email}</div>
                      {r.reseller_id && <div className="text-[10px] text-muted-foreground">Reseller: {r.reseller_id}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <select
                        className="form-select text-xs py-1"
                        value={r.role}
                        disabled={busy || isSelf}
                        onChange={(e) => void patchStaff(r, { role: e.target.value }, `Updated role to ${e.target.value}`)}
                      >
                        {ROLES.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`badge ${r.is_active ? 'badge-success' : 'badge-danger'}`}>{r.is_active ? 'Active' : 'Disabled'}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`badge ${r.mfa_enabled ? 'badge-success' : 'badge-secondary'} mr-1`}>
                        <Shield className="w-3 h-3 mr-0.5 inline" />{r.mfa_enabled ? 'TOTP' : 'No MFA'}
                      </span>
                      <span className="text-muted-foreground tabular-nums">{r.active_sessions ?? 0} sess</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-col gap-1 min-w-[180px]">
                        <select
                          className="form-select text-xs py-1"
                          value={scopeDraft[r.id]?.scope_type ?? r.scope_type ?? 'ALL'}
                          disabled={busy || r.role === 'RESELLER'}
                          onChange={(e) => setScopeDraft(prev => ({ ...prev, [r.id]: { scope_type: e.target.value, scope_id: '' } }))}
                        >
                          <option value="ALL">All clients</option>
                          <option value="AREA">Area</option>
                          <option value="ZONE">Zone</option>
                          <option value="RESELLER">Reseller</option>
                        </select>
                        {(scopeDraft[r.id]?.scope_type ?? r.scope_type ?? 'ALL') !== 'ALL' && (
                          <select
                            className="form-select text-xs py-1"
                            value={scopeDraft[r.id]?.scope_id ?? r.scope_id ?? ''}
                            disabled={busy || r.role === 'RESELLER'}
                            onChange={(e) => setScopeDraft(prev => ({ ...prev, [r.id]: { scope_type: prev[r.id]?.scope_type ?? r.scope_type ?? 'ALL', scope_id: e.target.value } }))}
                          >
                            <option value="">Select…</option>
                            {scopeOptions(scopeDraft[r.id]?.scope_type ?? r.scope_type ?? 'ALL').map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        )}
                        {scopeDraft[r.id] && (
                          <button type="button" onClick={() => void saveScope(r)} disabled={busy} className="btn btn-primary btn-sm">Save scope</button>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {r.last_login_at ? new Date(r.last_login_at).toLocaleString() : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right space-x-1 whitespace-nowrap">
                      <button type="button" onClick={() => { setResetTarget(r); setResetPw(''); }} disabled={busy} className="btn btn-outline btn-sm" title="Reset Password">
                        <KeyRound className="w-3.5 h-3.5" />
                      </button>
                      {!isSelf && (
                        <>
                          <button
                            type="button"
                            onClick={() => void patchStaff(r, { is_active: !r.is_active }, r.is_active ? 'Disabled operator' : 'Enabled operator')}
                            disabled={busy}
                            className="btn btn-outline btn-sm"
                            title={r.is_active ? 'Disable account' : 'Enable account'}
                          >
                            {r.is_active ? <UserX className="w-3.5 h-3.5 text-warning" /> : <UserCheck className="w-3.5 h-3.5 text-success" />}
                          </button>
                          <button type="button" onClick={() => void deleteStaff(r)} disabled={busy} className="btn btn-outline btn-sm" title="Delete operator">
                            <Trash2 className="w-3.5 h-3.5 text-danger" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!rows.length && (loading
                ? <tr><td colSpan={7} className="px-3 py-6"><div aria-hidden="true" className="space-y-2.5">{[0,1,2].map(i=>(<div key={i} className="skeleton h-9" />))}</div></td></tr>
                : <tr><td colSpan={7} className="empty-state">No staff records found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Delete" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
