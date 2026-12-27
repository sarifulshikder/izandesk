'use client';

import React, { useEffect, useState } from 'react';
import { CreditCard, ShieldCheck, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { getApiBaseUrl } from '@/lib/api';
import { useT } from '@/lib/use-translation';

type Props = {
  paymentRef: string;
  amount: string;
  gateway: string;
  returnTo: string;
};

function safeReturnTo(value: string, origin?: string): string {
  const raw = String(value || '').trim();
  if (!raw || raw.includes('\\') || /[\r\n]/.test(raw)) return '/portal';
  const base = origin || 'https://izandesk.local';
  try {
    const parsed = new URL(raw, base);
    if (parsed.origin !== base) return '/portal';
    const dest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return dest.startsWith('/') && !dest.startsWith('//') ? dest : '/portal';
  } catch { return '/portal'; }
}

const portalToken = () => (typeof window !== 'undefined' ? localStorage.getItem('portal_token') : null);

function displayAmount(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount.toFixed(2) : '—';
}

export default function SandboxCheckoutClient({ paymentRef, amount, gateway, returnTo }: Props) {
  const t = useT();
  const returnHref = safeReturnTo(returnTo, typeof window !== 'undefined' ? window.location.origin : undefined);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [amountView, setAmountView] = useState(amount);
  const [gatewayView, setGatewayView] = useState(gateway);

  // The query string is untrusted display data. Read the authoritative amount
  // and gateway from the subscriber-scoped payment status endpoint.
  useEffect(() => {
    const token = portalToken();
    if (!token || !paymentRef) return;
    fetch(`${getApiBaseUrl()}/api/portal/payments/${encodeURIComponent(paymentRef)}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: any) => {
        if (!data) return;
        if (data.amount != null) setAmountView(String(data.amount));
        if (data.gateway) setGatewayView(String(data.gateway));
      })
      .catch(() => {});
  }, [paymentRef]);

  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => window.location.assign(returnHref), 1800);
    return () => window.clearTimeout(timer);
  }, [done, returnHref]);

  const confirm = async () => {
    if (!paymentRef) { setError(t('portal.sandbox.missingRef')); return; }
    const token = portalToken();
    if (!token) { setError(t('portal.sandbox.sessionExpired')); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/portal/sandbox-checkout/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ payment_ref: paymentRef }),
      });
      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.message || t('portal.sandbox.failed'));
      setDone(true);
    } catch (e: any) {
      setError(e.message || t('portal.sandbox.failed'));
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
            <span className="page-eyebrow">{t('portal.sandbox.eyebrow')}</span>
            <h1 className="text-lg font-bold text-foreground">{t('portal.sandbox.title')}</h1>
          </div>
        </div>

        <div className="p-6 space-y-3.5">
          <div className="alert alert-warning" role="status">
            {t('portal.sandbox.warning')}
          </div>

          {paymentRef ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t('portal.sandbox.amount')}</div>
                  <div className="text-xl font-bold text-foreground">৳{displayAmount(amountView)}</div>
                </div>
                <div className="rounded-lg border border-border bg-muted/30 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t('portal.sandbox.gateway')}</div>
                  <div className="text-sm font-semibold text-foreground uppercase">{gatewayView || 'bKash'}</div>
                </div>
              </div>

              <div className="rounded-lg border border-border p-3 text-xs text-muted-foreground break-all">
                <span className="font-semibold text-foreground">{t('portal.sandbox.reference')}: </span>{paymentRef}
              </div>

              {error && <div className="alert alert-danger" role="alert">{error}</div>}

              {done ? (
                <div className="space-y-3" data-testid="sandbox-success">
                  <div className="alert alert-success flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{t('portal.sandbox.success')}</span>
                  </div>
                  <a href={returnHref} className="btn btn-primary btn-sm inline-flex items-center gap-2">
                    <ArrowLeft className="w-4 h-4" /> {t('portal.sandbox.return')}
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
                  {busy ? t('portal.sandbox.verifying') : t('portal.sandbox.confirm')}
                </button>
              )}
            </>
          ) : (
            <div className="alert alert-danger" role="alert">
              {t('portal.sandbox.incomplete')}
              <div className="mt-3"><a href="/portal" className="btn btn-outline btn-sm">{t('portal.sandbox.back')}</a></div>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-muted-foreground border-t border-border pt-4">
            <ShieldCheck className="w-4 h-4 text-success" />
            {t('portal.sandbox.footer')}
          </div>
        </div>
      </div>
    </div>
  );
}
