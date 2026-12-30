'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { RefreshCw, Ticket, Plus, X } from 'lucide-react';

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
  const [showGen, setShowGen] = useState(false);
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
      setShowGen(false);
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
    <div className="space-y-2.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Prepaid vouchers</span>
          <h1 className="page-title"><span className="page-title-icon"><Ticket /></span>Vouchers</h1>
          <p className="page-subtitle">Generate voucher batches, sell/activate/expire them, and reconcile sold value with finance records.</p>
        </div>
        <div className="page-actions">
          {canGenerate && <button type="button" onClick={() => setShowGen(true)} className="btn btn-primary"><Plus className="w-4 h-4" /> Generate vouchers</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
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

      <div className="space-y-3">
        <div className="card p-3">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="font-bold flex items-center gap-2"><Ticket className="w-4 h-4 text-primary" /> Vouchers</h2>
            {canGenerate && <button type="button" onClick={() => setShowGen(true)} className="btn btn-primary btn-sm"><Plus className="w-4 h-4" /> Generate</button>}
          </div>
          <div className="table-wrap overflow-auto max-h-[460px]" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover text-[10px] mobile-card-table">
              <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground"><tr><th className="px-2 py-1.5">Code</th><th className="px-2 py-1.5">Plan</th><th className="px-2 py-1.5">Price</th><th className="px-2 py-1.5">Status</th><th className="px-2 py-1.5">Batch</th><th className="px-2 py-1.5">Actions</th></tr></thead>
              <tbody>
                {loading && !vouchers.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">Loading vouchers…</td></tr>}
                {vouchers.map((v) => (
                  <tr key={v.id} className="border-b border-border/50">
                    <td data-label="Code" className="px-2 py-1.5 font-mono font-semibold">{v.code}</td>
                    <td data-label="Plan" className="px-2 py-1.5">{v.plan_name || '-'}<div className="text-muted-foreground">{v.duration_hours ? `${v.duration_hours}h` : ''}{v.data_limit_mb ? ` • ${v.data_limit_mb}MB` : ''}</div></td>
                    <td data-label="Price" className="px-2 py-1.5 tabular-nums">{money(v.price)}</td>
                    <td data-label="Status" className="px-2 py-1.5"><span className={`badge ${v.status === 'AVAILABLE' ? 'badge-success' : v.status === 'SOLD' ? 'badge-warning' : v.status === 'ACTIVE' ? 'badge-info' : 'badge-secondary'}`}>{v.status}</span></td>
                    <td data-label="Batch" className="px-2 py-1.5 text-muted-foreground">{v.batch_no || '-'}</td>
                    <td data-label="Actions" className="px-2 py-1.5 space-x-1">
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
        <div className="card p-3">
          <h2 className="font-bold mb-2">Reconciliation</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Sold value (vouchers)</span><span className="dash-stat-value text-sm tabular-nums">{money(recon?.summary?.sold_value || 0)}</span></span></div>
            <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Voucher income (finance)</span><span className="dash-stat-value text-sm tabular-nums">{money(recon?.finance_voucher_income || 0)}</span></span></div>
            <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-body"><span className="dash-stat-label">Batches</span><span className="dash-stat-value">{(recon?.batches || []).length}</span></span></div>
          </div>
        </div>
      </div>

      {showGen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 modal-backdrop" aria-hidden="true" onClick={() => { if (!genBusy) setShowGen(false); }} />
          <div role="dialog" aria-modal="true" aria-label="Generate vouchers" className="relative w-full max-w-xl card p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold flex items-center gap-2"><Ticket className="w-4 h-4 text-primary" /> Generate vouchers</h2>
                <p className="text-xs text-muted-foreground mt-1">Create a batch of prepaid Wi-Fi voucher codes.</p>
              </div>
              <button type="button" onClick={() => { if (!genBusy) setShowGen(false); }} className="btn btn-outline btn-sm" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>

            {!canGenerate && <div className="text-xs text-muted-foreground">Generating vouchers requires a Super Admin or Billing Operator account.</div>}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <label className="space-y-1 md:col-span-2">
                <span className="text-xs text-muted-foreground">How many vouchers? *</span>
                <div className="flex flex-wrap gap-2 mb-2">
                  {[1,2,3,4,5,10,20,50].map((n) => (
                    <button key={n} type="button" onClick={() => setGen({ ...gen, count: n })} className={`btn btn-sm ${Number(gen.count) === n ? 'btn-primary' : 'btn-outline'}`}>{n}</button>
                  ))}
                </div>
                <input type="number" min="1" max="1000" className="form-control" placeholder="Custom quantity (e.g. 1, 2, 3…)" value={gen.count} onChange={(e) => setGen({ ...gen, count: e.target.value })} />
                <span className="text-[10px] text-muted-foreground">Enter any quantity from 1 to 1000.</span>
              </label>

              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Plan name</span>
                <input className="form-control" placeholder="e.g. 1 Day / 5 Hour" value={gen.plan_name} onChange={(e) => setGen({ ...gen, plan_name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Code prefix</span>
                <input className="form-control" placeholder="e.g. HS-" value={gen.prefix} onChange={(e) => setGen({ ...gen, prefix: e.target.value })} />
              </label>

              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Price ({currency})</span>
                <input type="number" min="0" className="form-control" placeholder="0" value={gen.price} onChange={(e) => setGen({ ...gen, price: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Validity duration (hours)</span>
                <input type="number" min="1" className="form-control" placeholder="e.g. 24" value={gen.duration_hours} onChange={(e) => setGen({ ...gen, duration_hours: e.target.value })} />
                <span className="text-[10px] text-muted-foreground">How long the voucher works after activation.</span>
              </label>

              <label className="space-y-1 md:col-span-2">
                <span className="text-xs text-muted-foreground">Data limit (MB, optional)</span>
                <input type="number" min="0" className="form-control" placeholder="Leave empty for unlimited" value={gen.data_limit_mb} onChange={(e) => setGen({ ...gen, data_limit_mb: e.target.value })} />
              </label>
            </div>

            <div className="text-xs text-muted-foreground">Selling records income in finance. Activation sets expiry and syncs RADIUS. Customers redeem codes on <span className="font-mono">/hotspot-login</span>.</div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setShowGen(false)} disabled={genBusy} className="btn btn-outline btn-sm">Cancel</button>
              <button type="button" onClick={generate} disabled={genBusy || !canGenerate} className="btn btn-primary btn-sm">{genBusy ? 'Generating…' : `Generate ${Number(gen.count) > 0 ? Number(gen.count) : ''} voucher${Number(gen.count) === 1 ? '' : 's'}`}</button>
            </div>
          </div>
        </div>
      )}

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
