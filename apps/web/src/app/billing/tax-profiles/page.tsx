'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Percent, Plus, RefreshCw, Save, Trash2, Star } from 'lucide-react';

type TaxProfile = {
  id: string; name: string; rate: number; description?: string | null;
  is_default?: boolean; is_active?: boolean; subscriber_count?: number;
};

const emptyDraft = { name: '', rate: '', description: '', is_default: false, is_active: true };

/**
 * Reusable VAT/tax profiles. A subscriber assigned to a profile is taxed at
 * the profile rate on every generated invoice (overriding tax_percent).
 */
export default function TaxProfilesPage() {
  const { token } = useAuth();
  const [rows, setRows] = useState<TaxProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [draft, setDraft] = useState<any>(emptyDraft);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setError(null);
    try {
      const r = await apiFetch<any>('/api/billing/tax-profiles', {}, token);
      setRows(r.data || []);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!token) return;
    const name = String(draft.name || '').trim();
    const rate = Number(draft.rate);
    if (!name) { setError('Profile name is required.'); return; }
    if (draft.rate === '' || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      setError('Tax rate must be between 0 and 100.');
      return;
    }
    setBusy('save'); setError(null); setMsg(null);
    try {
      const body = { ...draft, name, rate };
      if (editing) await apiFetch<any>(`/api/billing/tax-profiles/${editing}`, { method: 'PUT', body: JSON.stringify(body) }, token);
      else await apiFetch<any>('/api/billing/tax-profiles', { method: 'POST', body: JSON.stringify(body) }, token);
      setMsg(editing ? 'Tax profile updated.' : 'Tax profile created.');
      setDraft(emptyDraft); setEditing(null);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const edit = (row: TaxProfile) => {
    setEditing(row.id);
    setDraft({ name: row.name, rate: String(row.rate ?? ''), description: row.description || '', is_default: !!row.is_default, is_active: row.is_active !== false });
    setMsg(null); setError(null);
  };

  const remove = async (row: TaxProfile) => {
    if (!token) return;
    if (!window.confirm(`Delete tax profile "${row.name}"? Subscribers using it fall back to their tax percentage.`)) return;
    setBusy('del-' + row.id); setError(null); setMsg(null);
    try {
      await apiFetch<any>(`/api/billing/tax-profiles/${row.id}`, { method: 'DELETE' }, token);
      setMsg('Tax profile deleted.');
      if (editing === row.id) { setEditing(null); setDraft(emptyDraft); }
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Billing · Tax configuration</span>
          <h1 className="page-title"><span className="page-title-icon"><Percent /></span>Tax &amp; VAT Profiles</h1>
          <p className="page-subtitle">Reusable tax rates assigned per subscriber. A profile rate overrides the subscriber&apos;s own tax percentage on future invoices.</p>
        </div>
        <div className="page-actions">
          <Link href="/billing" className="btn btn-outline">Billing overview</Link>
          <button onClick={load} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="card p-4 space-y-3">
        <h2 className="font-bold flex items-center gap-2"><Percent className="w-4 h-4 text-primary" />{editing ? 'Edit tax profile' : 'New tax profile'}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="form-label">Name</label>
            <input className="form-control" value={draft.name} onChange={e => setDraft((d: any) => ({ ...d, name: e.target.value }))} placeholder="e.g. Standard VAT" />
          </div>
          <div>
            <label className="form-label">Rate (%)</label>
            <input className="form-control" type="number" min={0} max={100} step="0.01" value={draft.rate} onChange={e => setDraft((d: any) => ({ ...d, rate: e.target.value }))} placeholder="15" />
          </div>
          <div className="sm:col-span-2">
            <label className="form-label">Description</label>
            <input className="form-control" value={draft.description} onChange={e => setDraft((d: any) => ({ ...d, description: e.target.value }))} placeholder="Optional note shown to operators" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!draft.is_default} onChange={e => setDraft((d: any) => ({ ...d, is_default: e.target.checked }))} />Default profile</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={draft.is_active !== false} onChange={e => setDraft((d: any) => ({ ...d, is_active: e.target.checked }))} />Active</label>
          <div className="ml-auto flex gap-2">
            {editing && <button onClick={() => { setEditing(null); setDraft(emptyDraft); }} className="btn btn-outline">Cancel</button>}
            <button onClick={save} disabled={busy === 'save' || !String(draft.name || '').trim() || draft.rate === '' || !Number.isFinite(Number(draft.rate)) || Number(draft.rate) < 0 || Number(draft.rate) > 100} className="btn btn-primary">
              {editing ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}{busy === 'save' ? 'Saving…' : editing ? 'Save changes' : 'Create profile'}
            </button>
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="table-wrap overflow-auto">
          <table className="table table-hover text-sm w-full min-w-[720px]">
            <thead><tr><th>Name</th><th>Rate</th><th>Description</th><th>Subscribers</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td className="font-medium">
                    {row.name} {row.is_default && <span className="badge badge-info ml-1"><Star className="w-3 h-3 inline" /> default</span>}
                  </td>
                  <td className="tabular-nums">{Number(row.rate).toFixed(2)}%</td>
                  <td className="text-muted-foreground">{row.description || '-'}</td>
                  <td className="tabular-nums">{row.subscriber_count ?? 0}</td>
                  <td>{row.is_active === false ? <span className="badge badge-secondary">Inactive</span> : <span className="badge badge-success">Active</span>}</td>
                  <td>
                    <div className="flex gap-2">
                      <button onClick={() => edit(row)} className="btn btn-outline btn-sm">Edit</button>
                      <button onClick={() => remove(row)} disabled={busy === 'del-' + row.id} className="btn btn-outline btn-sm text-danger" aria-label={`Delete ${row.name}`} title="Delete tax profile"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={6} className="text-center text-muted-foreground py-10">{loading ? 'Loading tax profiles…' : 'No tax profiles yet. Create one above.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
