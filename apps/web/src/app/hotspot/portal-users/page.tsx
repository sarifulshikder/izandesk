'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Smartphone, RefreshCw, Plus, Trash2, Pencil, KeyRound } from 'lucide-react';

/** Hotspot portal registry: staff-issued mobile number + static PIN accounts
 *  that sign in on the Wi-Fi captive portal. PINs are bcrypt-hashed, never shown. */
export default function HotspotPortalUsers() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null); // null = closed, {id?} = new/edit
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));
  const canEdit = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/users', {}, token);
      setRows(r.data || []);
    } catch (e: any) { setErr(e.message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!form) return;
    setErr(null); setMsg(null);
    try {
      if (form.id) {
        const body: any = { phone: form.phone, name: form.name, profile: form.profile, plan_name: form.plan_name, status: form.status, valid_until: form.valid_until || null, notes: form.notes };
        if (form.pin) body.pin = form.pin;
        await apiFetch(`/api/hotspot/users/${form.id}`, { method: 'PUT', body: JSON.stringify(body) }, token);
        setMsg('Portal user updated');
      } else {
        await apiFetch('/api/hotspot/users', { method: 'POST', body: JSON.stringify({ phone: form.phone, pin: form.pin, name: form.name, profile: form.profile, plan_name: form.plan_name }) }, token);
        setMsg(`Portal user ${form.phone} added`);
      }
      setForm(null); await load();
    } catch (e: any) { setErr(e.message); }
  };
  const remove = async (r: any) => {
    if (!token || !confirm(`Delete portal user ${r.phone}? Their active sessions keep working until expiry.`)) return;
    try { await apiFetch(`/api/hotspot/users/${r.id}`, { method: 'DELETE' }, token); setMsg('Deleted'); await load(); } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Smartphone /></span>Portal Users</h1>
          <p className="page-subtitle">Mobile number + PIN accounts for the Wi-Fi captive portal (staff, regulars, resold access). PINs are stored only as bcrypt hashes.</p>
        </div>
        <div className="page-actions">
          {canManage && <button onClick={() => setForm({ phone: '', name: '', pin: '', profile: 'hs888', plan_name: '', status: 'ACTIVE', valid_until: '', notes: '' })} className="btn btn-primary"><Plus className="w-4 h-4" /> Add User</button>}
          <button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="card p-4">
        <div className="table-wrap overflow-auto max-h-[620px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-3 py-2.5">Phone</th><th className="text-left px-3 py-2.5">Name</th><th className="text-left px-3 py-2.5">Profile</th>
                <th className="text-left px-3 py-2.5">Plan</th><th className="text-left px-3 py-2.5">Status</th><th className="text-left px-3 py-2.5">Valid until</th>
                <th className="text-left px-3 py-2.5">Last login</th><th className="text-right px-3 py-2.5">Sessions</th><th className="text-right px-3 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-border/50">
                  <td className="px-3 py-2 font-mono font-semibold">{u.phone}</td>
                  <td className="px-3 py-2">{u.name || '—'}</td>
                  <td className="px-3 py-2">{u.profile}</td>
                  <td className="px-3 py-2">{u.plan_name || '—'}</td>
                  <td className="px-3 py-2"><span className={`badge ${String(u.status).toUpperCase() === 'ACTIVE' ? 'badge-success' : 'badge-secondary'}`}>{u.status}</span></td>
                  <td className="px-3 py-2 text-muted-foreground">{u.valid_until ? new Date(u.valid_until).toLocaleDateString() : '—'}</td>
                  <td className="px-3 py-2 text-muted-foreground">{u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'never'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{u.active_sessions || 0}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {canEdit && <button onClick={() => setForm({ ...u, pin: '' })} className="btn btn-outline btn-sm mr-1" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}
                    {canManage && <button onClick={() => remove(u)} className="btn btn-outline btn-sm text-red-500" title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>}
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">No portal users yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {form && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold flex items-center gap-2"><KeyRound className="w-4 h-4 text-primary" /> {form.id ? `Edit ${form.phone}` : 'New portal user'}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm">
            <input className="form-control" placeholder="Mobile number (01XXXXXXXXX)" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <input className="form-control" placeholder="Name (optional)" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="form-control" placeholder={form.id ? 'New PIN (blank = keep)' : 'PIN (4-32 characters)'} value={form.pin || ''} onChange={(e) => setForm({ ...form, pin: e.target.value })} />
            <input className="form-control" placeholder="Router profile" value={form.profile || 'hs888'} onChange={(e) => setForm({ ...form, profile: e.target.value })} />
            <input className="form-control" placeholder="Plan name" value={form.plan_name || ''} onChange={(e) => setForm({ ...form, plan_name: e.target.value })} />
            <select className="form-select" value={form.status || 'ACTIVE'} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="ACTIVE">ACTIVE</option><option value="SUSPENDED">SUSPENDED</option>
            </select>
            <input className="form-control md:col-span-2" type="datetime-local" value={form.valid_until ? String(form.valid_until).slice(0, 16) : ''} onChange={(e) => setForm({ ...form, valid_until: e.target.value ? new Date(e.target.value).toISOString() : '' })} />
            <input className="form-control" placeholder="Notes" value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button onClick={save} className="btn btn-primary btn-sm">Save</button>
            <button onClick={() => setForm(null)} className="btn btn-outline btn-sm">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
