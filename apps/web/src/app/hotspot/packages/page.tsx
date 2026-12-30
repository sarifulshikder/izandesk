'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { Package, RefreshCw, Plus, Pencil, Trash2 } from 'lucide-react';

/** Sellable Wi-Fi passes shown on the captive-portal "Buy" tab. These are
 *  bandwidth_packages rows whose profile matches the hotspot profile; the
 *  purchase flow mints a voucher with the package price/validity. */
export default function HotspotPackages() {
  const { token, user } = useAuth();
  const [all, setAll] = useState<any[]>([]);
  const [profile, setProfile] = useState('hs888');
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<any | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const canManage = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));
  const currency = useCurrencySymbol();

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null); setLoading(true);
    try {
      const [r, info] = await Promise.all([
        apiFetch<any>('/api/network/packages', {}, token),
        apiFetch<any>('/api/hotspot/portal-info', {}, token).catch(() => null),
      ]);
      setAll(r.data || []);
      if (info?.portal?.package_profile) setProfile(String(info.portal.package_profile));
    } catch (e: any) { setErr(e?.message || 'Could not load packages'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const rows = (showAll ? all : all.filter((p) => String(p.profile_name || '') === profile)).sort((a, b) => Number(a.price || 0) - Number(b.price || 0));

  const save = async () => {
    if (!form || saving) return;
    setErr(null); setMsg(null);
    const name = String(form.name || '').trim();
    const profileName = String(form.profile_name || profile).trim();
    if (!name) { setErr('Package name is required.'); return; }
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(profileName)) { setErr('Profile must be 1-64 characters (letters, numbers, _ . -).'); return; }
    const price = Number(form.price);
    if (!Number.isFinite(price) || price < 0) { setErr('Price must be a non-negative number.'); return; }
    const validityValue = Number(form.validity_value);
    if (!Number.isInteger(validityValue) || validityValue < 1) { setErr('Validity must be a positive whole number.'); return; }
    const optNum = (v: any, label: string, minExclusive = false): number | null => {
      if (v === '' || v === null || v === undefined) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || (minExclusive ? n <= 0 : n < 0)) throw new Error(`${label} must be a ${minExclusive ? 'positive' : 'non-negative'} number.`);
      return n;
    };
    try {
      const body = {
        name, profile_name: profileName,
        download_mbps: optNum(form.download_mbps, 'Download speed', true),
        upload_mbps: optNum(form.upload_mbps, 'Upload speed', true),
        price,
        description: String(form.description || '').trim() || null,
        is_active: form.is_active !== false,
        validity_value: validityValue, validity_unit: String(form.validity_unit || 'DAYS').toUpperCase(),
        data_cap_gb: optNum(form.data_cap_gb, 'Data cap', true),
      };
      setSaving(true);
      if (form.id) await apiFetch(`/api/network/packages/${form.id}`, { method: 'PUT', body: JSON.stringify(body) }, token);
      else await apiFetch('/api/network/packages', { method: 'POST', body: JSON.stringify(body) }, token);
      setMsg(form.id ? 'Package updated' : 'Package created');
      setForm(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not save package'); }
    finally { setSaving(false); }
  };
  const remove = async () => {
    if (!token || !removing) return;
    setRemoveBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/network/packages/${removing.id}`, { method: 'DELETE' }, token);
      setMsg('Package deleted'); setRemoving(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not delete package'); }
    finally { setRemoveBusy(false); }
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Package /></span>Packages</h1>
          <p className="page-subtitle">Wi-Fi passes customers can buy from the sign-in page with bKash. Only packages with profile <span className="font-mono">{profile}</span> appear on the Buy tab.</p>
        </div>
        <div className="page-actions">
          <label className="flex items-center gap-2 text-xs text-muted-foreground mr-2"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> show all packages</label>
          {canManage && <button type="button" onClick={() => setForm({ name: '', profile_name: profile, price: '', validity_value: 1, validity_unit: 'DAYS', description: '', is_active: true, download_mbps: '', upload_mbps: '', data_cap_gb: '' })} className="btn btn-primary"><Plus className="w-4 h-4" /> New Package</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}
      {!canManage && <div className="text-xs text-muted-foreground">Package changes require a Super Admin or Network Engineer account.</div>}

      <div className="card p-3">
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[11px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-2 py-1.5">Name</th><th className="text-left px-2 py-1.5">Profile</th>
                <th className="text-left px-2 py-1.5">Speed ↓/↑</th><th className="text-left px-2 py-1.5">Data cap</th>
                <th className="text-right px-2 py-1.5">Price</th>
                <th className="text-left px-2 py-1.5">Validity</th><th className="text-left px-2 py-1.5">Active</th><th className="text-left px-2 py-1.5">Description</th><th className="text-right px-2 py-1.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && !all.length && <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">Loading packages…</td></tr>}
              {rows.map((p) => (
                <tr key={p.id} className="border-b border-border/50">
                  <td data-label="Name" className="px-3 py-2 font-semibold">{p.name}</td>
                  <td data-label="Profile" className="px-3 py-2 font-mono text-muted-foreground">{p.profile_name || '—'}</td>
                  <td data-label="Speed ↓/↑" className="px-3 py-2 tabular-nums">{p.download_mbps || p.upload_mbps ? `${p.download_mbps ?? '—'}/${p.upload_mbps ?? '—'} Mbps` : '—'}</td>
                  <td data-label="Data cap" className="px-3 py-2 tabular-nums">{p.data_cap_gb != null ? `${p.data_cap_gb} GB` : '—'}</td>
                  <td data-label="Price" className="px-3 py-2 text-right tabular-nums font-semibold">{formatMoney(p.price, currency)}</td>
                  <td data-label="Validity" className="px-3 py-2">{p.validity_value ? `${p.validity_value} ${p.validity_unit || 'DAYS'}` : '—'}</td>
                  <td data-label="Active" className="px-3 py-2">{p.is_active ? <span className="badge badge-success">yes</span> : <span className="badge badge-secondary">no</span>}</td>
                  <td data-label="Description" className="px-3 py-2 text-muted-foreground max-w-[260px] truncate" title={p.description}>{p.description || '—'}</td>
                  <td data-label="Actions" className="px-3 py-2 text-right whitespace-nowrap">
                    {canManage && <>
                      <button type="button" onClick={() => setForm({ ...p })} className="btn btn-outline btn-sm mr-1" aria-label={`Edit ${p.name}`} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                      <button type="button" onClick={() => setRemoving(p)} className="btn btn-outline btn-sm text-danger" aria-label={`Delete ${p.name}`} title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                    </>}
                  </td>
                </tr>
              ))}
              {!loading && !rows.length && <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">No hotspot packages yet — create one with profile <span className="font-mono">{profile}</span>.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {form && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">{form.id ? `Edit ${form.name}` : 'New package'}</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            <input className="form-control md:col-span-2" aria-label="Package name" placeholder={`Name (e.g. Hotspot ${profile} 1-Day)`} value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="form-control" aria-label="Profile" placeholder={`Profile (${profile})`} value={form.profile_name || ''} onChange={(e) => setForm({ ...form, profile_name: e.target.value })} />
            <input className="form-control" aria-label="Price" type="number" min="0" step="0.01" placeholder={`Price (${currency})`} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            <input className="form-control" aria-label="Validity value" type="number" min="1" step="1" placeholder="Validity value" value={form.validity_value ?? ''} onChange={(e) => setForm({ ...form, validity_value: e.target.value })} />
            <select className="form-select" aria-label="Validity unit" value={form.validity_unit || 'DAYS'} onChange={(e) => setForm({ ...form, validity_unit: e.target.value })}>
              <option value="HOURS">HOURS</option><option value="DAYS">DAYS</option><option value="MONTHS">MONTHS</option><option value="CALENDAR_MONTH">CALENDAR_MONTH</option>
            </select>
            <input className="form-control" aria-label="Download speed" type="number" min="0" step="0.1" placeholder="Download Mbps (optional)" value={form.download_mbps ?? ''} onChange={(e) => setForm({ ...form, download_mbps: e.target.value })} />
            <input className="form-control" aria-label="Upload speed" type="number" min="0" step="0.1" placeholder="Upload Mbps (optional)" value={form.upload_mbps ?? ''} onChange={(e) => setForm({ ...form, upload_mbps: e.target.value })} />
            <input className="form-control" aria-label="Data cap in GB" type="number" min="0" step="0.1" placeholder="Data cap GB (optional)" value={form.data_cap_gb ?? ''} onChange={(e) => setForm({ ...form, data_cap_gb: e.target.value })} />
            <input className="form-control md:col-span-3" aria-label="Description" placeholder="Description" value={form.description || ''} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.is_active !== false} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> active (sellable)</label>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" onClick={() => setForm(null)} disabled={saving} className="btn btn-outline btn-sm">Cancel</button>
          </div>
          <div className="text-xs text-muted-foreground">Validity drives the voucher expiry after a successful purchase (HOURS/DAYS/MONTHS/CALENDAR_MONTH). Prices are charged via the active payment gateway (currency follows system settings).</div>
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title={removing ? `Delete package "${removing.name}"?` : ''}
        message="Subscribers cannot buy this package after deletion. Existing vouchers are not affected."
        confirmLabel="Delete package"
        busy={removeBusy}
        onCancel={() => { if (!removeBusy) setRemoving(null); }}
        onConfirm={remove}
      />
    </div>
  );
}
