'use client';

import React, { useEffect, useState } from 'react';
import { CreditCard, ShieldCheck, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { getApiBaseUrl } from '@/lib/api';

type Props = {
  paymentRef: string;
  amount: string;
  gateway: string;
  returnTo: string;
};

function safeReturnTo(value: string): string {
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  return '/portal';
}

function displayAmount(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount.toFixed(2) : '—';
}

export default function SandboxCheckoutClient({ paymentRef, amount, gateway, returnTo }: Props) {
  const returnHref = safeReturnTo(returnTo);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => window.location.assign(returnHref), 1800);
    return () => window.clearTimeout(timer);
  }, [done, returnHref]);

  const confirm = async () => {
    if (!paymentRef) { setError('Missing payment reference. Please return to the portal and try again.'); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/portal/sandbox-checkout/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_ref: paymentRef }),
      });
      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.message || 'Sandbox confirmation failed');
      setDone(true);
    } catch (e: any) {
      setError(e.message || 'Sandbox confirmation failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4 sm:p-6" data-testid="sandbox-checkout">
      <div className="w-full max-w-lg card overflow-hidden">
        <div className="px-6 py-5 border-b border-border bg-card-cap/60 flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
            <CreditCard className="w-5 h-5" />
          </span>
          <div>
            <span className="page-eyebrow">IzanDesk · Sandbox payment</span>
            <h1 className="text-lg font-bold text-foreground">Sandbox checkout</h1>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <div className="alert alert-warning" role="status">
            This is a test payment only. No real money is collected. / এটি শুধু একটি পরীক্ষামূলক পেমেন্ট — কোনো বাস্তব অর্থ নেওয়া হয় না।
          </div>

          {paymentRef ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Amount</div>
                  <div className="text-xl font-bold text-foreground">৳{displayAmount(amount)}</div>
                </div>
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Gateway</div>
                  <div className="text-sm font-semibold text-foreground uppercase">{gateway || 'bKash'}</div>
                </div>
              </div>

              <div className="rounded-lg border border-border p-3 text-xs text-muted-foreground break-all">
                <span className="font-semibold text-foreground">Payment reference: </span>{paymentRef}
              </div>

              {error && <div className="alert alert-danger" role="alert">{error}</div>}

              {done ? (
                <div className="space-y-3" data-testid="sandbox-success">
                  <div className="alert alert-success flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Payment verified and your account has been updated. Returning to the portal…</span>
                  </div>
                  <a href={returnHref} className="btn btn-primary btn-sm inline-flex items-center gap-2">
                    <ArrowLeft className="w-4 h-4" /> Return to portal
                  </a>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="sandbox-confirm"
                  onClick={() => void confirm()}
                  disabled={busy}
                  className="btn btn-primary w-full"
                >
                  {busy ? 'Verifying…' : 'Confirm sandbox payment'}
                </button>
              )}
            </>
          ) : (
            <div className="alert alert-danger" role="alert">
              This checkout link is incomplete. Please return to the portal and start a new payment.
              <div className="mt-3"><a href="/portal" className="btn btn-outline btn-sm">Back to portal</a></div>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-muted-foreground border-t border-border pt-4">
            <ShieldCheck className="w-4 h-4 text-success" />
            The server verifies the amount and records the payment; this page cannot approve it by itself.
          </div>
        </div>
      </div>
    </div>
  );
}
