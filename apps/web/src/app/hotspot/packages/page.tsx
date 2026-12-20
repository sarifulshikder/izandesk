'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Package, RefreshCw, Plus, Pencil, Trash2 } from 'lucide-react';

/** Sellable Wi-Fi passes shown on the captive-portal "Buy" tab. These are
 *  bandwidth_packages rows whose profile matches the hotspot profile (hs888);
 *  the purchase flow mints a voucher with the package price/validity. */
export default function HotspotPackages() {
  const { token, user } = useAuth();
  const [all, setAll] = useState<any[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState<any | null>(null);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));
  const PROFILE = 'hs888';

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const r = await apiFetch<any>('/api/network/packages', {}, token);
      setAll(r.data || []);
    } catch (e: any) { setErr(e.message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const rows = (showAll ? all : all.filter((p) => String(p.profile_name || '') === PROFILE)).sort((a, b) => Number(a.price || 0) - Number(b.price || 0));

  const save = async () => {
    if (!form) return;
    setErr(null); setMsg(null);
    try {
      const body = {
        name: form.name, profile_name: form.profile_name || PROFILE,
        download_mbps: form.download_mbps, upload_mbps: form.upload_mbps,
        price: Number(form.price || 0), description: form.description || null,
        is_active: form.is_active !== false,
        validity_value: form.validity_value, validity_unit: form.validity_unit || 'DAYS',
        data_cap_gb: form.data_cap_gb ?? null,
      };
      if (form.id) await apiFetch(`/api/network/packages/${form.id}`, { method: 'PUT', body: JSON.stringify(body) }, token);
      else await apiFetch('/api/network/packages', { method: 'POST', body: JSON.stringify(body) }, token);
      setMsg(form.id ? 'Package updated' : 'Package created');
      setForm(null); await load();
    } catch (e: any) { setErr(e.message); }
  };
  const remove = async (p: any) => {
    if (!token || !confirm(`Delete package "${p.name}"?`)) return;
    try { await apiFetch(`/api/network/packages/${p.id}`, { method: 'DELETE' }, token); setMsg('Package deleted'); await load(); } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Package /></span>Packages</h1>
          <p className="page-subtitle">Wi-Fi passes customers can buy from the sign-in page with bKash. Only packages with profile <span className="font-mono">hs888</span> appear on the Buy tab.</p>
        </div>
        <div className="page-actions">
          <label className="flex items-center gap-2 text-xs text-muted-foreground mr-2"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> show all packages</label>
          {canManage && <button onClick={() => setForm({ name: '', profile_name: PROFILE, price: '', validity_value: 1, validity_unit: 'DAYS', description: '', is_active: true, download_mbps: '', upload_mbps: '', data_cap_gb: '' })} className="btn btn-primary"><Plus className="w-4 h-4" /> New Package</button>}
          <button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="card p-4">
        <div className="table-wrap overflow-auto">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-3 py-2.5">Name</th><th className="text-left px-3 py-2.5">Profile</th><th className="text-right px-3 py-2.5">Price</th>
                <th className="text-left px-3 py-2.5">Validity</th><th className="text-left px-3 py-2.5">Active</th><th className="text-left px-3 py-2.5">Description</th><th className="text-right px-3 py-2.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="border-b border-border/50">
                  <td className="px-3 py-2 font-semibold">{p.name}</td>
                  <td className="px-3 py-2 font-mono text-muted-foreground">{p.profile_name || '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">৳{Number(p.price || 0).toFixed(0)}</td>
                  <td className="px-3 py-2">{p.validity_value ? `${p.validity_value} ${p.validity_unit || 'DAYS'}` : '—'}</td>
                  <td className="px-3 py-2">{p.is_active ? <span className="badge badge-success">yes</span> : <span className="badge badge-secondary">no</span>}</td>
                  <td className="px-3 py-2 text-muted-foreground max-w-[260px] truncate" title={p.description}>{p.description || '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {canManage && <>
                      <button onClick={() => setForm({ ...p })} className="btn btn-outline btn-sm mr-1"><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => remove(p)} className="btn btn-outline btn-sm text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>
                    </>}
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground">No hotspot packages yet — create one (profile hs888).</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {form && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">{form.id ? `Edit ${form.name}` : 'New package'}</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            <input className="form-control md:col-span-2" placeholder="Name (e.g. Hotspot 1-Day)" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="form-control" placeholder="Profile (hs888)" value={form.profile_name || ''} onChange={(e) => setForm({ ...form, profile_name: e.target.value })} />
            <input className="form-control" type="number" placeholder="Price (৳)" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            <input className="form-control" type="number" placeholder="Validity value" value={form.validity_value ?? ''} onChange={(e) => setForm({ ...form, validity_value: e.target.value })} />
            <select className="form-select" value={form.validity_unit || 'DAYS'} onChange={(e) => setForm({ ...form, validity_unit: e.target.value })}>
              <option value="DAYS">DAYS</option><option value="MONTHS">MONTHS</option><option value="CALENDAR_MONTH">CALENDAR_MONTH</option>
            </select>
            <input className="form-control md:col-span-2" placeholder="Description" value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.is_active !== false} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> active (sellable)</label>
          </div>
          <div className="flex gap-2">
            <button onClick={save} className="btn btn-primary btn-sm">Save</button>
            <button onClick={() => setForm(null)} className="btn btn-outline btn-sm">Cancel</button>
          </div>
          <div className="text-xs text-muted-foreground">Validity drives the voucher expiry after a successful purchase (DAYS/MONTHS/CALENDAR_MONTH). Prices are charged in BDT via bKash.</div>
        </div>
      )}
    </div>
  );
}
