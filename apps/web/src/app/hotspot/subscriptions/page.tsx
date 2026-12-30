'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, fromLocalDateTimeInput, toLocalDateTimeInput, useCurrencySymbol, useDebouncedValue } from '@/lib/hotspot';
import { Database, RefreshCw, CloudDownload, Search, Pencil } from 'lucide-react';
import { ErrorState } from '@/components/ui/state-panels';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Legacy phpNuxBill subscriptions — the ISP's existing Wi-Fi customers with
 * their expiry dates, synced from the legacy panel. "Sync from legacy" starts
 * the read-only scrape in the background; this page polls its progress.
 */
export default function HotspotSubscriptions() {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [stat, setStat] = useState<any>(null);
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q, 300);
  const [expiry, setExpiry] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const canManage = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));
  const currency = useCurrencySymbol();

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (dq) params.set('q', dq);
      if (expiry) params.set('expiry', expiry);
      const r = await apiFetch<any>(`/api/hotspot/subscriptions?${params.toString()}`, {}, token);
      setRows(r.data || []); setStat(r.stat || null);
    } catch (e: any) { setErr(e?.message || 'Could not load subscriptions'); }
    finally { setLoading(false); }
  }, [token, dq, expiry]);
  useEffect(() => { void load(); }, [load]);

  const sync = async () => {
    if (!token || syncingRef.current) return;
    syncingRef.current = true; setSyncing(true); setErr(null); setMsg(null);
    try {
      const start = await apiFetch<any>('/api/hotspot/subscriptions/sync', { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(start.running === false
        ? (start.last_result?.ok ? 'Last sync finished.' : 'Last sync failed.')
        : (start.started ? 'Legacy sync started — fetching customers from the legacy panel…' : 'A legacy sync is already running — waiting for it to finish…'));
      if (start.running !== false) {
        let finished = false;
        for (let i = 0; i < 450; i++) {
          await sleep(2000);
          const st = await apiFetch<any>('/api/hotspot/subscriptions/sync/status', {}, token);
          if (st.running) {
            const progress = st.total ? ` (${st.processed}/${st.total})` : st.processed ? ` (${st.processed})` : '';
            setMsg(`Syncing from legacy panel… ${String(st.phase || '').replace(/-/g, ' ')}${progress}`);
            continue;
          }
          const r = st.last_result || {};
          if (r.ok) {
            const parts = [
              `${r.hotspot_customers ?? 0} hotspot customers`,
              `${r.imported ?? 0} new`,
              `${r.updated ?? 0} updated`,
              `${r.future_expiry ?? 0} still valid`,
              `took ${Math.round(Number(r.duration_ms || 0) / 1000)}s`,
            ];
            setMsg(`Synced from legacy panel: ${parts.join(', ')}.`);
          } else {
            setErr(`Sync failed: ${r.message || 'unknown error'}`);
            setMsg(null);
          }
          finished = true;
          break;
        }
        if (!finished) setErr('Sync is still running in the background. Refresh this page later to see the result.');
      }
      await load();
    } catch (e: any) { setErr(e?.message || 'Could not start legacy sync'); }
    finally { syncingRef.current = false; setSyncing(false); }
  };

  const openEdit = (r: any) => setEditing({ ...r, _expiresLocal: toLocalDateTimeInput(r.expires_at) });
  const save = async () => {
    if (!editing || saving) return;
    setErr(null); setMsg(null);
    const expiresIso = editing._expiresLocal ? fromLocalDateTimeInput(editing._expiresLocal) : null;
    if (editing._expiresLocal && !expiresIso) { setErr('Expiry must be a valid date/time.'); return; }
    setSaving(true);
    try {
      await apiFetch(`/api/hotspot/subscriptions/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({ expires_at: expiresIso, full_name: editing.full_name || null, plan_name: editing.plan_name || null, account_status: editing.account_status || null, notes: editing.notes || null }),
      }, token);
      setMsg('Subscription updated'); setEditing(null); await load();
    } catch (e: any) { setErr(e?.message || 'Could not update subscription'); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Legacy source</span>
          <h1 className="page-title"><span className="page-title-icon"><Database /></span>Legacy Subscriptions (phpNuxBill)</h1>
          <p className="page-subtitle">Imported expiry records from the legacy phpNuxBill panel. Use for reference/migration; Router Users / Vouchers / Purchases are the active IzanDesk hotspot flows. Auto-sync runs every 6 hours.</p>
        </div>
        <div className="page-actions">
          {canManage && <button type="button" onClick={() => void sync()} disabled={syncing} className="btn btn-primary">{syncing ? <><RefreshCw className="w-4 h-4 animate-spin" /> Syncing…</> : <><CloudDownload className="w-4 h-4" /> Sync from legacy</>}</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}
      {!canManage && <div className="text-xs text-muted-foreground">Legacy sync and subscription edits require a Super Admin or Network Engineer account.</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Total imported</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Still valid</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.active ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-danger"><span className="dash-stat-body"><span className="dash-stat-label">Expired</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.expired ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Last sync</span><span className="dash-stat-value text-sm">{loading && !stat ? '…' : stat?.last_sync ? new Date(stat.last_sync).toLocaleString() : 'never'}</span></span></div>
      </div>

      <div className="card p-3">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" aria-hidden="true" />
            <input className="form-control pl-9 w-64" placeholder="Search username / name…" aria-label="Search subscriptions" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="form-select w-44" aria-label="Filter by expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            <option value="">All expiries</option>
            <option value="active">Still valid</option>
            <option value="expired">Expired</option>
          </select>
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[11px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-2 py-1.5">Username</th><th className="text-left px-2 py-1.5">Name</th><th className="text-left px-2 py-1.5">Plan</th>
                <th className="text-right px-2 py-1.5">Price</th><th className="text-left px-2 py-1.5">Expires</th><th className="text-left px-2 py-1.5">Status</th>
                <th className="text-left px-2 py-1.5">On router</th><th className="text-right px-2 py-1.5"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {loading && !rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">Loading subscriptions…</td></tr>}
              {rows.map((r) => {
                const expired = r.expires_at && new Date(r.expires_at).getTime() <= Date.now();
                return (
                  <tr key={r.id} className="border-b border-border/50">
                    <td data-label="Username" className="px-3 py-2 font-mono font-semibold">{r.username}</td>
                    <td data-label="Name" className="px-3 py-2">{r.full_name || '—'}</td>
                    <td data-label="Plan" className="px-3 py-2">{r.plan_name || '—'}</td>
                    <td data-label="Price" className="px-3 py-2 text-right tabular-nums">{r.price != null ? formatMoney(r.price, currency) : '—'}</td>
                    <td data-label="Expires" className={`px-3 py-2 ${expired ? 'text-danger' : ''}`}>{r.expires_at ? new Date(r.expires_at).toLocaleDateString() : '—'}{r.expires_at ? <span className="text-muted-foreground"> {new Date(r.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> : null}</td>
                    <td data-label="Status" className="px-3 py-2"><span className={`badge ${r.account_status === 'Active' ? 'badge-success' : 'badge-secondary'}`}>{r.account_status || '?'}</span></td>
                    <td data-label="On router" className="px-3 py-2">{r.on_router ? <span className="badge badge-info">yes</span> : <span className="text-muted-foreground">no</span>}</td>
                    <td data-label="Actions" className="px-3 py-2 text-right">{canManage && <button type="button" onClick={() => openEdit(r)} className="btn btn-outline btn-sm" aria-label={`Edit ${r.username}`} title="Edit"><Pencil className="w-3.5 h-3.5" /></button>}</td>
                  </tr>
                );
              })}
              {!loading && !rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">{dq || expiry ? 'No subscriptions match these filters.' : 'No subscriptions imported yet — press “Sync from legacy”.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="card p-4 space-y-3 border-primary/40">
          <h2 className="font-bold">Edit subscription — {editing.username}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm">
            <input className="form-control" aria-label="Full name" placeholder="Full name" value={editing.full_name || ''} onChange={(e) => setEditing({ ...editing, full_name: e.target.value })} />
            <input className="form-control" aria-label="Plan" placeholder="Plan" value={editing.plan_name || ''} onChange={(e) => setEditing({ ...editing, plan_name: e.target.value })} />
            <label className="block">
              <span className="text-[11px] text-muted-foreground">Expires at (Asia/Dhaka)</span>
              <input className="form-control mt-0.5" aria-label="Expires at" type="datetime-local" value={editing._expiresLocal || ''} onChange={(e) => setEditing({ ...editing, _expiresLocal: e.target.value })} />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={save} disabled={saving} className="btn btn-primary btn-sm">{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" onClick={() => setEditing(null)} disabled={saving} className="btn btn-outline btn-sm">Cancel</button>
          </div>
          <div className="text-xs text-muted-foreground">Manual edits are overwritten by the next legacy sync for fields the panel owns (name/plan/expiry). Use them for corrections between syncs.</div>
        </div>
      )}
    </div>
  );
}
