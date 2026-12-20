'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { CreditCard, RefreshCw, Search } from 'lucide-react';

/** Online bKash voucher purchases made from the Wi-Fi sign-in page. */
export default function HotspotPurchases() {
  const { token } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [stat, setStat] = useState<any>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (q) params.set('q', q);
      const r = await apiFetch<any>(`/api/hotspot/purchases?${params.toString()}`, {}, token);
      setRows(r.data || []); setStat(r.stat || null);
    } catch (e: any) { setErr(e.message); }
  }, [token, status, q]);
  useEffect(() => { void load(); }, [load]);

  const money = (v: any) => `৳${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const badge = (s: string) => s === 'PAID' ? 'badge-success' : s === 'PENDING' ? 'badge-warning' : s === 'EXPIRED' ? 'badge-secondary' : 'badge-danger';

  const showDetail = async (id: string) => {
    try { setDetail((await apiFetch<any>(`/api/hotspot/purchases/${id}`, {}, token)).data); } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><CreditCard /></span>Online Purchases</h1>
          <p className="page-subtitle">Customers who bought a pass from the Wi-Fi sign-in page (bKash tokenized checkout). Paid purchases mint a voucher and auto-provision the device.</p>
        </div>
        <div className="page-actions"><button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button></div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}

      <div className="stat-grid-7">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Attempts</span><span className="dash-stat-value">{stat?.total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Paid</span><span className="dash-stat-value">{stat?.paid ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-warning"><span className="dash-stat-body"><span className="dash-stat-label">Pending</span><span className="dash-stat-value">{stat?.pending ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-body"><span className="dash-stat-label">Revenue</span><span className="dash-stat-value text-sm">{money(stat?.revenue)}</span></span></div>
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Revenue today</span><span className="dash-stat-value text-sm">{money(stat?.revenue_today)}</span></span></div>
      </div>

      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
            <input className="form-control pl-9 w-72" placeholder="Search MAC / payment ref…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="form-select w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="PAID">PAID</option>
            <option value="PENDING">PENDING</option>
            <option value="FAILED">FAILED</option>
            <option value="EXPIRED">EXPIRED</option>
          </select>
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-3 py-2.5">When</th><th className="text-left px-3 py-2.5">MAC</th><th className="text-left px-3 py-2.5">Package</th>
                <th className="text-right px-3 py-2.5">Amount</th><th className="text-left px-3 py-2.5">Status</th>
                <th className="text-left px-3 py-2.5">Voucher</th><th className="text-left px-3 py-2.5">Trx / Payer</th><th className="text-right px-3 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-border/50">
                  <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{new Date(r.created_at).toLocaleString()}</td>
                  <td className="px-3 py-2 font-mono">{r.mac_address}</td>
                  <td className="px-3 py-2">{r.package_name || '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold">{money(r.amount)}</td>
                  <td className="px-3 py-2"><span className={`badge ${badge(r.status)}`}>{r.status}</span></td>
                  <td className="px-3 py-2 font-mono">{r.voucher_code || '—'}{r.voucher_expires_at ? <div className="text-muted-foreground">exp {new Date(r.voucher_expires_at).toLocaleDateString()}</div> : null}</td>
                  <td className="px-3 py-2 text-muted-foreground">{r.trx_id || '—'}{r.payer_number ? <div>{r.payer_number}</div> : null}</td>
                  <td className="px-3 py-2 text-right"><button onClick={() => showDetail(r.id)} className="btn btn-outline btn-sm">Details</button></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">No purchases yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="card p-4 space-y-2 border-primary/40 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-bold">Purchase {detail.payment_ref}</h2>
            <button onClick={() => setDetail(null)} className="btn btn-outline btn-sm">Close</button>
          </div>
          <pre className="text-[10px] bg-muted/40 rounded-lg p-3 overflow-auto max-h-[300px] whitespace-pre-wrap">{JSON.stringify(detail, null, 1)}</pre>
        </div>
      )}
    </div>
  );
}
