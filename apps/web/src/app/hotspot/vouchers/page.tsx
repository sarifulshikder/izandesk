'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { RefreshCw, Ticket, Plus } from 'lucide-react';

function VoucherStat({ label, value, tone = 'primary' }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className={`dash-stat compact dash-stat-${tone}`}><span className="dash-stat-body"><span className="dash-stat-label">{label}</span><span className="dash-stat-value">{value}</span></span></div>
  );
}

/** Prepaid Wi-Fi vouchers: generate batches, sell, activate, expire, reconcile. */
export default function HotspotVouchers() {
  const { token, user } = useAuth();
  const [vouchers, setVouchers] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [recon, setRecon] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [genBusy, setGenBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; message: string; confirmLabel: string; run: () => Promise<void> } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const role = String(user?.role || '');
  const canGenerate = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(role);
  const canSell = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'RESELLER'].includes(role);
  const canActivate = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'RESELLER'].includes(role);
  const canExpire = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(role);
  const currency = useCurrencySymbol();
  const [gen, setGen] = useState<any>({ count: 10, plan_name: '1 Day', price: 30, duration_hours: 24, data_limit_mb: '', prefix: 'HS-' });

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null); setLoading(true);
    try {
      const [v, s, r] = await Promise.all([
        apiFetch<any>('/api/hotspot/vouchers', {}, token),
        apiFetch<any>('/api/hotspot/summary', {}, token),
        apiFetch<any>('/api/hotspot/reconciliation', {}, token),
      ]);
      setVouchers(v.data || []); setSummary(s.data || null); setRecon(r.data || null);
    } catch (e: any) { setErr(e?.message || 'Could not load vouchers'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const money = (v: any) => formatMoney(v, currency);

  const generate = async () => {
    if (!token || genBusy) return;
    setErr(null); setMsg(null);
    const count = Number(gen.count);
    if (!Number.isInteger(count) || count < 1 || count > 1000) { setErr('Count must be a whole number between 1 and 1000.'); return; }
    const price = Number(gen.price || 0);
    if (!Number.isFinite(price) || price < 0) { setErr('Price must be a non-negative number.'); return; }
    setGenBusy(true);
    try {
      const r = await apiFetch<any>('/api/hotspot/vouchers/generate', { method: 'POST', body: JSON.stringify({ ...gen, count, price, duration_hours: gen.duration_hours ? Number(gen.duration_hours) : null, data_limit_mb: gen.data_limit_mb ? Number(gen.data_limit_mb) : null }) }, token);
      setMsg(`Generated ${r.count} vouchers (batch ${r.batch_no})`);
      await load();
    } catch (e: any) { setErr(e?.message || 'Could not generate vouchers'); }
    finally { setGenBusy(false); }
  };
  const runAction = async (id: string, fn: () => Promise<void>) => {
    setErr(null); setMsg(null); setBusyId(id);
    try { await fn(); await load(); } catch (e: any) { setErr(e?.message || 'Action failed'); }
    finally { setBusyId(null); }
  };
  const sell = (v: any) => setConfirm({
    title: `Mark voucher ${v.code} as sold?`,
    message: Number(v.price || 0) > 0
      ? `This records ${money(v.price)} of voucher income in finance and cannot be undone.`
      : 'The voucher will be marked SOLD and can then be activated.',
    confirmLabel: 'Mark sold',
    run: () => runAction(v.id, async () => {
      await apiFetch(`/api/hotspot/vouchers/${v.id}/sell`, { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg('Voucher marked SOLD (income recorded)');
    }),
  });
  const activate = (v: any) => runAction(v.id, async () => {
    const r = await apiFetch<any>(`/api/hotspot/vouchers/${v.id}/activate`, { method: 'POST', body: JSON.stringify({}) }, token);
    setMsg(r.sync?.note || 'Voucher activated');
  });
  const expire = (v: any) => setConfirm({
    title: `Expire voucher ${v.code}?`,
    message: 'The voucher becomes unusable immediately and its RADIUS access is revoked.',
    confirmLabel: 'Expire voucher',
    run: () => runAction(v.id, async () => {
      const r = await apiFetch<any>(`/api/hotspot/vouchers/${v.id}/expire`, { method: 'POST' }, token);
      setMsg(r.sync?.note || 'Voucher expired');
    }),
  });

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Ticket /></span>Vouchers</h1>
          <p className="page-subtitle">Prepaid Wi-Fi vouchers: create batches, sell them, and track which are used or expired.</p>
        </div>
        <div className="page-actions">
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>
      {err && <div className="alert alert-danger" role="alert">{err}</div>}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3">
        <VoucherStat label="Total" value={loading && !summary ? '…' : summary?.total || 0} tone="primary" />
        <VoucherStat label="Available" value={loading && !summary ? '…' : summary?.available || 0} tone="success" />
        <VoucherStat label="Sold" value={loading && !summary ? '…' : summary?.sold || 0} tone="warning" />
        <VoucherStat label="Active" value={loading && !summary ? '…' : summary?.active || 0} tone="info" />
        <VoucherStat label="Used" value={loading && !summary ? '…' : summary?.used || 0} tone="teal" />
        <VoucherStat label="Expired" value={loading && !summary ? '…' : summary?.expired || 0} tone="danger" />
        <VoucherStat label="Revenue" value={loading && !summary ? '…' : money(summary?.revenue || 0)} tone="purple" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 space-y-5">
          <div className="card p-4">
            <h2 className="font-bold mb-3 flex items-center gap-2"><Ticket className="w-4 h-4 text-primary" /> Vouchers</h2>
            <div className="table-wrap overflow-auto max-h-[460px]">
              <table className="table table-hover text-[11px]">
                <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground"><tr><th className="px-3 py-2.5">Code</th><th className="px-3 py-2.5">Plan</th><th className="px-3 py-2.5">Price</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5">Batch</th><th className="px-3 py-2.5">Actions</th></tr></thead>
                <tbody>
                  {loading && !vouchers.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">Loading vouchers…</td></tr>}
                  {vouchers.map((v) => (
                    <tr key={v.id} className="border-b border-border/50">
                      <td className="px-3 py-2.5 font-mono font-semibold">{v.code}</td>
                      <td className="px-3 py-2.5">{v.plan_name || '-'}<div className="text-muted-foreground">{v.duration_hours ? `${v.duration_hours}h` : ''}{v.data_limit_mb ? ` • ${v.data_limit_mb}MB` : ''}</div></td>
                      <td className="px-3 py-2.5 tabular-nums">{money(v.price)}</td>
                      <td className="px-3 py-2.5"><span className={`badge ${v.status === 'AVAILABLE' ? 'badge-success' : v.status === 'SOLD' ? 'badge-warning' : v.status === 'ACTIVE' ? 'badge-info' : 'badge-secondary'}`}>{v.status}</span></td>
                      <td className="px-3 py-2.5 text-muted-foreground">{v.batch_no || '-'}</td>
                      <td className="px-3 py-2.5 space-x-1">
                        {canSell && v.status === 'AVAILABLE' && <button type="button" disabled={busyId === v.id} onClick={() => sell(v)} className="btn btn-outline btn-sm">Sell</button>}
                        {canActivate && ['AVAILABLE', 'SOLD'].includes(v.status) && <button type="button" disabled={busyId === v.id} onClick={() => activate(v)} className="btn btn-primary btn-sm">{busyId === v.id ? 'Working…' : 'Activate'}</button>}
                        {canExpire && v.status === 'ACTIVE' && <button type="button" disabled={busyId === v.id} onClick={() => expire(v)} className="btn btn-outline btn-sm">Expire</button>}
                      </td>
                    </tr>
                  ))}
                  {!loading && !vouchers.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No vouchers yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card p-4">
            <h2 className="font-bold mb-2">Reconciliation</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Sold value (vouchers)</span><span className="dash-stat-value text-sm tabular-nums">{money(recon?.summary?.sold_value || 0)}</span></span></div>
              <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Voucher income (finance)</span><span className="dash-stat-value text-sm tabular-nums">{money(recon?.finance_voucher_income || 0)}</span></span></div>
              <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-body"><span className="dash-stat-label">Batches</span><span className="dash-stat-value">{(recon?.batches || []).length}</span></span></div>
            </div>
          </div>
        </div>
        <div className="card p-4 space-y-3">
          <h2 className="font-bold flex items-center gap-2"><Plus className="w-4 h-4 text-primary" /> Generate Vouchers</h2>
          {!canGenerate && <div className="text-xs text-muted-foreground">Generating vouchers requires a Super Admin or Billing Operator account.</div>}
          <div className="space-y-2 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <input type="number" aria-label="Voucher count" placeholder="Count" className="form-control" value={gen.count} onChange={(e) => setGen({ ...gen, count: e.target.value })} />
              <input aria-label="Voucher code prefix" placeholder="Prefix" className="form-control" value={gen.prefix} onChange={(e) => setGen({ ...gen, prefix: e.target.value })} />
            </div>
            <input aria-label="Plan name" placeholder="Plan name" className="form-control w-full" value={gen.plan_name} onChange={(e) => setGen({ ...gen, plan_name: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <input type="number" aria-label="Price" min="0" placeholder={`Price (${currency})`} className="form-control" value={gen.price} onChange={(e) => setGen({ ...gen, price: e.target.value })} />
              <input type="number" aria-label="Duration in hours" min="1" placeholder="Duration (hours)" className="form-control" value={gen.duration_hours} onChange={(e) => setGen({ ...gen, duration_hours: e.target.value })} />
            </div>
            <input type="number" aria-label="Data limit in MB" min="0" placeholder="Data limit MB (optional)" className="form-control w-full" value={gen.data_limit_mb} onChange={(e) => setGen({ ...gen, data_limit_mb: e.target.value })} />
          </div>
          <button type="button" onClick={generate} disabled={genBusy || !canGenerate} className="btn btn-primary w-full">{genBusy ? 'Generating…' : 'Generate Batch'}</button>
          <div className="text-xs text-muted-foreground">Selling records income in finance; activation sets expiry and syncs RADIUS. Vouchers are redeemed on the Wi-Fi sign-in page (<span className="font-mono">/hotspot-login</span>), which provisions access on the router automatically.</div>
        </div>
      </div>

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
