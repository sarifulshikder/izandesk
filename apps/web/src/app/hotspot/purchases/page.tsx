'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol, useDebouncedValue } from '@/lib/hotspot';
import { CreditCard, RefreshCw, Search } from 'lucide-react';
import { ErrorState } from '@/components/ui/state-panels';
import { useLiveRefresh } from '@/lib/use-live-refresh';

/** Online bKash voucher purchases made from the Wi-Fi sign-in page. */
export default function HotspotPurchases() {
  const { token } = useAuth();
  const [rows, setRows] = useState<any[]>([]);
  const [stat, setStat] = useState<any>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q, 300);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const currency = useCurrencySymbol();

  const load = useCallback(async (quiet = false) => {
    if (!token) return;
    if (!quiet) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (dq) params.set('q', dq);
      const r = await apiFetch<any>(`/api/hotspot/purchases?${params.toString()}`, {}, token);
      setRows(r.data || []); setStat(r.stat || null);
      setErr(null);
    } catch (e: any) { setErr(e?.message || 'Could not load purchases'); }
    finally { if (!quiet) setLoading(false); }
  }, [token, status, dq]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPage(1); }, [dq, status]);

  const hasPending = rows.some((r) => r.status === 'PENDING') || Number(stat?.pending || 0) > 0;
  useLiveRefresh(() => load(true), { intervalMs: 10000, enabled: !!token && hasPending });

  const money = (v: any) => formatMoney(v, currency);
  const badge = (s: string) => s === 'PAID' ? 'badge-success' : s === 'PENDING' ? 'badge-warning' : s === 'EXPIRED' ? 'badge-secondary' : 'badge-danger';

  const showDetail = async (id: string) => {
    setDetailLoading(id); setErr(null);
    try { setDetail((await apiFetch<any>(`/api/hotspot/purchases/${id}`, {}, token)).data); }
    catch (e: any) { setErr(e?.message || 'Could not load purchase details'); }
    finally { setDetailLoading(null); }
  };

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = rows.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <div className="space-y-2.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Online sales</span>
          <h1 className="page-title"><span className="page-title-icon"><CreditCard /></span>Online Purchases</h1>
          <p className="page-subtitle">Portal bKash checkout purchases. Paid orders mint/provision hotspot access automatically; review pending/failed attempts here.</p>
        </div>
        <div className="page-actions">
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {hasPending && <div className="text-xs text-muted-foreground">Pending purchases refresh automatically every 10 seconds.</div>}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="dash-stat compact dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Attempts</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Paid</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.paid ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-warning"><span className="dash-stat-body"><span className="dash-stat-label">Pending</span><span className="dash-stat-value">{loading && !stat ? '…' : stat?.pending ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-body"><span className="dash-stat-label">Revenue</span><span className="dash-stat-value text-sm">{loading && !stat ? '…' : money(stat?.revenue)}</span></span></div>
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Revenue today</span><span className="dash-stat-value text-sm">{loading && !stat ? '…' : money(stat?.revenue_today)}</span></span></div>
      </div>

      <div className="card p-3">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" aria-hidden="true" />
            <input className="form-control pl-9 w-72" placeholder="Search MAC / payment ref…" aria-label="Search purchases" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="form-select w-40" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="PAID">PAID</option>
            <option value="PENDING">PENDING</option>
            <option value="FAILED">FAILED</option>
            <option value="CANCELLED">CANCELLED</option>
            <option value="EXPIRED">EXPIRED</option>
          </select>
          <span className="ml-auto text-xs text-muted-foreground">{rows.length} row(s)</span>
        </div>
        <div className="table-wrap overflow-auto max-h-[620px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[10px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-2 py-1.5">When</th><th className="text-left px-2 py-1.5">MAC</th><th className="text-left px-2 py-1.5">Package</th>
                <th className="text-right px-2 py-1.5">Amount</th><th className="text-left px-2 py-1.5">Status</th>
                <th className="text-left px-2 py-1.5">Voucher</th><th className="text-left px-2 py-1.5">Trx / Payer</th><th className="text-right px-2 py-1.5"><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody>
              {loading && !rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">Loading purchases…</td></tr>}
              {pageRows.map((r) => (
                <tr key={r.id} className="border-b border-border/50">
                  <td data-label="When" className="px-2.5 py-1.5 text-muted-foreground whitespace-nowrap">{new Date(r.created_at).toLocaleString()}</td>
                  <td data-label="MAC" className="px-2.5 py-1.5 font-mono">{r.mac_address}</td>
                  <td data-label="Package" className="px-2.5 py-1.5">{r.package_name || '—'}</td>
                  <td data-label="Amount" className="px-2.5 py-1.5 text-right tabular-nums font-semibold">{money(r.amount)}</td>
                  <td data-label="Status" className="px-2.5 py-1.5"><span className={`badge ${badge(String(r.status || ''))}`}>{r.status}</span></td>
                  <td data-label="Voucher" className="px-2.5 py-1.5 font-mono">{r.voucher_code || '—'}{r.voucher_expires_at ? <div className="text-muted-foreground">exp {new Date(r.voucher_expires_at).toLocaleDateString()}</div> : null}</td>
                  <td data-label="Trx / Payer" className="px-2.5 py-1.5 text-muted-foreground">{r.trx_id || '—'}{r.payer_number ? <div>{r.payer_number}</div> : null}</td>
                  <td data-label="Details" className="px-2.5 py-1.5 text-right"><button type="button" onClick={() => void showDetail(r.id)} disabled={detailLoading === r.id} className="btn btn-outline btn-sm" aria-label={`Details for purchase ${r.payment_ref}`}>{detailLoading === r.id ? 'Loading…' : 'Details'}</button></td>
                </tr>
              ))}
              {!loading && !rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">{dq || status ? 'No purchases match these filters.' : 'No purchases yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="flex items-center justify-between gap-2 pt-3 text-xs text-muted-foreground">
            <span>Page {safePage} of {totalPages}</span>
            <div className="flex gap-1.5">
              <button type="button" className="btn btn-outline btn-sm" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="btn btn-outline btn-sm" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</button>
            </div>
          </div>
        )}
      </div>

      {detail && (
        <div className="card p-4 space-y-3 border-primary/40 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-bold">Purchase <span className="font-mono">{detail.payment_ref}</span></h2>
            <button type="button" onClick={() => setDetail(null)} className="btn btn-outline btn-sm">Close</button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <Detail label="Status" value={detail.status} />
            <Detail label="Amount" value={money(detail.amount)} />
            <Detail label="Device MAC" value={detail.mac_address} mono />
            <Detail label="Package" value={detail.package_name || '—'} />
            <Detail label="Gateway" value={detail.gateway || '—'} />
            <Detail label="Payment status" value={detail.payment_status || '—'} />
            <Detail label="Payment trx ID" value={detail.payment_trx || detail.trx_id || '—'} mono />
            <Detail label="Payer number" value={detail.payer_number || '—'} mono />
            <Detail label="Gateway mode" value={detail.gateway_mode || '—'} />
            <Detail label="Gateway payment ID" value={detail.gateway_payment_id || '—'} mono />
            <Detail label="Provisioned" value={detail.provisioned == null ? '—' : detail.provisioned ? 'yes' : 'no'} />
            <Detail label="Voucher" value={detail.voucher_code ? `${detail.voucher_code}${detail.voucher_status ? ` (${detail.voucher_status})` : ''}` : '—'} mono />
            <Detail label="Voucher plan" value={detail.voucher_plan || '—'} />
            <Detail label="Voucher package" value={detail.voucher_package || '—'} />
            <Detail label="Voucher expires" value={detail.voucher_expires_at ? new Date(detail.voucher_expires_at).toLocaleString() : '—'} />
            <Detail label="Created" value={detail.created_at ? new Date(detail.created_at).toLocaleString() : '—'} />
            <Detail label="Updated" value={detail.updated_at ? new Date(detail.updated_at).toLocaleString() : '—'} />
            <Detail label="Verified" value={detail.verified_at ? new Date(detail.verified_at).toLocaleString() : '—'} />
          </div>
        </div>
      )}
    </div>
  );
}

function Detail({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="rounded-xl border p-2.5 min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`text-xs mt-0.5 break-words ${mono ? 'font-mono' : ''}`}>{value ?? '—'}</div>
    </div>
  );
}
