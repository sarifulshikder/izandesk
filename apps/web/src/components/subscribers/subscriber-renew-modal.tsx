'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, CreditCard, X } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { displayDate, displayDateTime } from '@/lib/timezone';
import { computeRenewPreview, isCreatedExpiredSubscriber } from '@/lib/renew-preview';

type Props = {
  subscriber: any;
  token: string | null;
  onClose: () => void;
  onRenewed: (result: any, summary: string) => void | Promise<void>;
};

const PAYMENT_METHODS = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'ROCKET', 'CARD', 'ADJUSTMENT', 'OTHER'];

/** Modal dialog for renewing/recharging any subscriber with live exact-expiry preview. */
export function SubscriberRenewModal({ subscriber, token, onClose, onRenewed }: Props) {
  const pkgPrice = Number(subscriber?.package_info?.price || 0);
  // Server activateCreatedExpired records exactly the package price (falling
  // back to monthly_bill) and ignores any client-supplied amount/extend_days.
  const isCreatedExpired = isCreatedExpiredSubscriber(subscriber);
  const fixedCreatedExpiredPrice = pkgPrice > 0 ? pkgPrice : Number(subscriber?.monthly_bill || 0);
  const effPrice = isCreatedExpired
    ? fixedCreatedExpiredPrice
    : Number(subscriber?.price_override ?? subscriber?.monthly_bill ?? pkgPrice ?? 0);
  const isExpiredOrCreation =
    String(subscriber?.status || '').toUpperCase() === 'EXPIRED'
    || isCreatedExpired;

  const [amount, setAmount] = useState(effPrice > 0 ? String(effPrice) : '');
  const [method, setMethod] = useState('CASH');
  const [extendDays, setExtendDays] = useState('');
  const [note, setNote] = useState('');
  const [noCharge, setNoCharge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const preview = useMemo(
    () => computeRenewPreview(subscriber, { extendDays, createdExpired: isCreatedExpired }),
    [subscriber, extendDays, isCreatedExpired],
  );
  const effectiveAmount = isCreatedExpired ? fixedCreatedExpiredPrice : Number(amount || 0);
  const displayTotal = noCharge && !isExpiredOrCreation ? 0 : effectiveAmount;

  const submit = async () => {
    if (!token || !subscriber?.id) return;
    setBusy(true);
    setErr(null);
    try {
      const chargeAmount = noCharge && !isExpiredOrCreation ? 0 : effectiveAmount;
      if (chargeAmount === 0 && isExpiredOrCreation) {
        throw new Error('A payment amount greater than 0 is required to reactivate an expired subscriber');
      }
      if (!noCharge && !(chargeAmount > 0)) {
        throw new Error('Enter a charge amount, or tick "extend without charging"');
      }
      const r = await apiFetch<any>(
        `/api/subscribers/${subscriber.id}/renew`,
        {
          method: 'POST',
          body: JSON.stringify({
            amount: chargeAmount,
            method,
            extend_days: !isCreatedExpired && extendDays ? Number(extendDays) : undefined,
            note: note.trim() || undefined,
          }),
        },
        token,
      );

      let routerBits = '';
      try {
        const rs = await apiFetch<any>(`/api/subscribers/${subscriber.id}/router-state`, {}, token);
        const st = rs?.state || {};
        const prof = String(st?.secret?.profile || st?.active?.profile || '-');
        const q = st?.queue?.['max-limit'] || st?.queue?.max_limit || '-';
        const active = st?.active?.name ? `online (${st?.active?.address || '-'})` : 'offline';
        if (rs?.ok) routerBits = ` Router: profile ${prof}, queue ${q}, session ${active}.`;
      } catch { /* best-effort verification */ }

      const summary = `Renewed ${subscriber.full_name || subscriber.client_code}: charged ৳${Number(r.amount || 0).toLocaleString()} via ${r.method}, expiry ${displayDateTime(r.old_expiry_at || r.old_expiry_date)} → ${displayDateTime(r.expiry_at || r.expiry_date)} (${r.extend}). Due now ৳${Number(r.due || 0).toLocaleString()}.${routerBits}`;
      await onRenewed(r, summary);
    } catch (e: any) {
      setErr(e?.message || 'Renew failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="w-full max-w-lg card shadow-xl" role="dialog" aria-modal="true" aria-labelledby="renew-modal-title">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 id="renew-modal-title" className="font-bold text-lg flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-success" />
              Renew / Recharge Subscriber
            </h2>
            <p className="text-xs text-muted-foreground">Record payment &amp; extend exact date-time validity</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-2 rounded-lg hover:bg-muted" aria-label="Close renew modal">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {err && <div className="alert alert-danger text-xs" role="alert">{err}</div>}

          <div className="grid grid-cols-2 gap-2.5 text-xs p-3 rounded-xl bg-muted/30 border border-border">
            <div><div className="text-muted-foreground">Name</div><div className="font-medium break-words">{subscriber.full_name || '-'}</div></div>
            <div><div className="text-muted-foreground">Client Code</div><div className="font-mono font-medium">{subscriber.client_code || '-'}</div></div>
            <div><div className="text-muted-foreground">Package</div><div className="font-medium">{subscriber.package_name || '-'}</div></div>
            <div><div className="text-muted-foreground">Current Due</div><div className={`font-medium ${Number(subscriber.current_due || 0) > 0 ? 'text-warning' : ''}`}>৳{Number(subscriber.current_due || 0).toLocaleString()}</div></div>
            <div><div className="text-muted-foreground">Current Expiry</div><div className="font-medium">{subscriber.expiry_at ? displayDateTime(subscriber.expiry_at) : displayDate(subscriber.expiry_date)}</div></div>
            <div>
              <div className="text-muted-foreground">New Expiry</div>
              <div className="text-success font-semibold flex items-center gap-1">
                <CalendarPlus className="w-3.5 h-3.5 shrink-0" />
                <span>{preview.newExpiry}</span>
              </div>
              <div className="text-[10px] text-muted-foreground">{preview.label}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <div className="text-xs font-semibold text-muted-foreground mb-1">
                {isCreatedExpired ? 'Package Price (৳) — fixed' : 'Charge Amount (৳)'}
              </div>
              <input
                type="number"
                min="0"
                step="0.01"
                value={isCreatedExpired ? (fixedCreatedExpiredPrice > 0 ? String(fixedCreatedExpiredPrice) : '') : amount}
                disabled={busy || noCharge || isCreatedExpired}
                onChange={(e) => setAmount(e.target.value)}
                className="form-control w-full disabled:opacity-50"
                placeholder="0"
                title={isCreatedExpired ? 'Created-expired activation always records the package price' : undefined}
              />
            </label>
            <label className="block">
              <div className="text-xs font-semibold text-muted-foreground mb-1">Payment Via</div>
              <select className="form-control w-full" value={method} disabled={busy} onChange={(e) => setMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <div className="text-xs font-semibold text-muted-foreground mb-1">Extend days (optional)</div>
              <input
                type="number"
                min="1"
                value={isCreatedExpired ? '' : extendDays}
                disabled={busy || isCreatedExpired}
                onChange={(e) => setExtendDays(e.target.value)}
                className="form-control w-full disabled:opacity-50"
                placeholder={isCreatedExpired ? 'Package validity (fixed)' : 'Default: package validity'}
                title={isCreatedExpired ? 'Created-expired activation always uses the package validity' : undefined}
              />
            </label>
            <label className="block">
              <div className="text-xs font-semibold text-muted-foreground mb-1">Note (optional)</div>
              <input
                type="text"
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                className="form-control w-full"
                placeholder="e.g. Paid in cash at office"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={noCharge && !isExpiredOrCreation}
              disabled={busy || isExpiredOrCreation}
              onChange={(e) => setNoCharge(e.target.checked)}
              className="w-4 h-4 disabled:opacity-50"
            />
            {isExpiredOrCreation
              ? 'Payment required to reactivate an expired subscriber'
              : 'Extend validity without charging (no payment recorded)'}
          </label>

          <div className="flex items-center justify-between p-3 rounded-xl border border-border bg-muted/20 text-sm">
            <span className="text-muted-foreground">Total to collect</span>
            <span className="font-bold text-lg tabular-nums">
              {`৳${displayTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={busy} className="btn btn-outline">Cancel</button>
            <button type="button" onClick={() => void submit()} disabled={busy} className="btn btn-success">
              {busy ? 'Renewing…' : <><CreditCard className="w-4 h-4" />Renew</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
