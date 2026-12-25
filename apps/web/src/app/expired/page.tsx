'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getApiBaseUrl } from '@/lib/api';
import { AlertTriangle, CreditCard, Phone, MessageCircle, Mail, LifeBuoy, Search, CheckCircle, ExternalLink, RefreshCw, Clock3, User, Package } from 'lucide-react';
import { LanguageToggle } from '@/components/layout/language-toggle';
import { useT } from '@/lib/use-translation';

async function cfetch<T>(path: string, opts: any = {}, token?: string | null): Promise<T> {
  const base = getApiBaseUrl();
  const res = await fetch(`${base}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) },
    cache: 'no-store',
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `Request failed (${res.status})`);
  return data as T;
}

const fmtMoney = (v: any, sym = '৳') => `${sym}${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (v: any) => { if (!v) return '—'; try { return new Date(v).toLocaleDateString('bn-BD', { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return String(v); } };
const validityLabel = (p: any) => {
  const unit = String(p?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  const value = Math.max(1, Number(p?.validity_value || 1));
  if (unit === 'DAYS') return `${value} day${value === 1 ? '' : 's'}`;
  if (unit === 'MONTHS') return `${value} month${value === 1 ? '' : 's'}`;
  return '1 calendar month';
};

function WifiIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.55a11 11 0 0 1 14.08 0" />
      <path d="M1.42 9a16 16 0 0 1 21.16 0" />
      <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
      <path d="M12 20h.01" />
    </svg>
  );
}

function InfoRow({ icon, label, value, valueClass = '' }: { icon: React.ReactNode; label: string; value: React.ReactNode; valueClass?: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-background/60 px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mb-0.5">{icon}<span>{label}</span></div>
      <div className={`text-[13px] font-medium break-words ${valueClass}`}>{value}</div>
    </div>
  );
}

export default function ExpiredNoticePage() {
  const t = useT();
  const [brand, setBrand] = useState<any>(null);
  const [gateways, setGateways] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [hotspotProfile, setHotspotProfile] = useState('hs888');
  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [view, setView] = useState<any>(null);
  const [token, setToken] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ticket, setTicket] = useState({ subject: '', description: '', phone: '' });
  const [ticketDone, setTicketDone] = useState<string | null>(null);
  const [checkoutRef, setCheckoutRef] = useState<string | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<any>(null);
  const [polling, setPolling] = useState(false);

  const loadPackages = useCallback(async () => {
    try {
      const r = await cfetch<any>('/api/captive/packages');
      setPackages(r.data || []);
      if (r.hotspot_profile) setHotspotProfile(String(r.hotspot_profile));
    } catch { /* keep empty state */ }
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const r = await cfetch<any>('/api/captive/session');
      setBrand(r.brand); setGateways(r.gateways || []);
      if (r.found) {
        setView(r);
        const tkn = r.token;
        if (tkn) { setToken(tkn); sessionStorage.setItem('captive_token', tkn); }
      }
    } catch { /* leave lookup form */ }
  }, []);

  const refreshView = useCallback(async (tkn = token) => {
    if (!tkn) return;
    try { const r = await cfetch<any>('/api/captive/me', {}, tkn); setView(r); } catch { /* keep current view */ }
  }, [token]);

  useEffect(() => {
    const saved = sessionStorage.getItem('captive_token');
    if (saved) setToken(saved);
    loadSession();
    loadPackages();
  }, [loadSession, loadPackages]);

  // A gateway may redirect back here with a reference. The reference is only a
  // lookup key — the authenticated captive API decides whether money arrived.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ref = q.get('payment_ref') || q.get('paymentRef') || q.get('ref');
    if (!ref) return;
    setCheckoutRef(ref);
    const callbackStatus = String(q.get('status') || q.get('bkash') || '');
    const callbackMsg = q.get('message');
    if (/fail|cancel|declined|error/i.test(callbackStatus)) {
      setErr(callbackMsg || t('portal.payment.callbackFailed', { status: callbackStatus }));
    }
    const clean = new URL(window.location.href);
    ['payment_ref', 'paymentRef', 'ref', 'status', 'trx_id', 'bkash', 'message', 'trxID'].forEach(k => clean.searchParams.delete(k));
    window.history.replaceState({}, '', `${clean.pathname}${clean.search}${clean.hash}`);
  }, [t]);

  useEffect(() => {
    const ref = checkoutRef;
    if (!token || !ref) return;
    let done = false;
    let attempts = 0;
    let timer: any = null;
    const finish = () => { done = true; setPolling(false); if (timer) clearInterval(timer); };
    setPolling(true);
    setPaymentStatus(null);
    const poll = async () => {
      if (done) return;
      attempts += 1;
      try {
        const r = await cfetch<any>(`/api/captive/payments/${encodeURIComponent(ref)}`, {}, token);
        if (done) return;
        setPaymentStatus(r);
        setErr(null);
        const st = String(r?.payment?.status || '').toUpperCase();
        const ns = String(r?.subscriber?.normalized_state || '').toUpperCase();
        if (st === 'COMPLETED' || st === 'FAILED') {
          finish();
          await refreshView(token);
          if (st === 'COMPLETED') {
            if (ns === 'ACTIVE') setMsg(t('portal.captive.activated'));
            else setMsg(t('portal.captive.completedPending', { status: ns || r?.subscriber?.status || '' }));
          } else {
            setErr(t('portal.payment.failed', { status: st.toLowerCase(), trx: r?.payment?.trx_id ? ` (${r.payment.trx_id})` : '' }));
          }
          return;
        }
      } catch (e: any) {
        if (!done) setErr(t('portal.payment.checkError', { message: e.message }));
      }
      if (attempts >= 30) {
        finish();
        setErr(t('portal.payment.stillPending', { ref }));
      }
    };
    void poll();
    timer = setInterval(poll, 4000);
    const onFocus = () => { void poll(); };
    window.addEventListener('focus', onFocus);
    return () => { done = true; if (timer) clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [checkoutRef, token, refreshView, t]);

  // Identifier lookup now requires the portal password (or the PPPoE secret).
  // Without it, anyone who knew a phone number could read name/address/dues
  // and mint a payment token.
  const resolve = async () => {
    if (!identifier.trim() || !password) {
      setErr(password ? t('portal.captive.identifierRequired') : t('portal.captive.passwordRequired'));
      return;
    }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await cfetch<any>('/api/captive/resolve', { method: 'POST', body: JSON.stringify({ identifier, password }) });
      setView(r); setBrand(r.brand); setGateways(r.gateways || []);
      if (r.token) { setToken(r.token); sessionStorage.setItem('captive_token', r.token); }
      setMsg(`${t('portal.captive.accountLabel')}: ${r.subscriber?.full_name || r.subscriber?.client_code}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const buyPackage = async (gateway: string) => {
    if (!token) { setErr(t('portal.captive.signInTitle')); return; }
    const pkg = visiblePackages.find(p => p.id === selectedPackageId) || packages.find(p => p.id === selectedPackageId);
    if (!pkg) { setErr(t('portal.captive.choosePackage')); return; }
    if (!(Number(pkg.price) > 0)) { setErr(t('portal.plans.noGateway')); return; }
    setBusy(true); setErr(null); setMsg(null); setPaymentStatus(null); setCheckoutRef(null); setCheckoutUrl(null);
    try {
      const r = await cfetch<any>(`/api/captive/packages/${encodeURIComponent(pkg.id)}/checkout`, {
        method: 'POST',
        body: JSON.stringify({ gateway, method: 'captive', metadata: { source: 'CAPTIVE_EXPIRY_PAGE' }, return_url: `${window.location.origin}/expired` }),
      }, token);
      const ref = r.payment_ref || r.payment?.payment_ref;
      if (!ref) throw new Error(t('portal.payment.noReference'));
      const url = r.paymentUrl || r.url || r.checkout?.paymentUrl || r.checkout?.url || r.checkout_url || r.payment?.checkout_url || null;
      if (url) {
        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (!win) setMsg(t('portal.captive.pendingPrompt'));
        setCheckoutUrl(url);
      }
      setCheckoutRef(ref);
      setMsg(r.simulated
        ? t('portal.payment.sandbox', { label: pkg.name, ref })
        : t('portal.payment.opened', { label: pkg.name, ref }));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const payInvoiceOrAdvance = async (gateway: string) => {
    if (!token) { setErr(t('portal.captive.signInTitle')); return; }
    setBusy(true); setErr(null); setMsg(null); setPaymentStatus(null); setCheckoutRef(null); setCheckoutUrl(null);
    try {
      const body: any = { gateway, method: 'captive', metadata: { source: 'CAPTIVE_EXPIRY_PAGE' }, return_url: `${window.location.origin}/expired` };
      if (view?.due_invoice?.id) body.invoice_id = view.due_invoice.id;
      else if (Number(view?.subscriber?.monthly_bill || 0) > 0) body.amount = Number(view.subscriber.monthly_bill);
      else throw new Error(t('portal.captive.noPackages'));
      const r = await cfetch<any>('/api/captive/checkout', { method: 'POST', body: JSON.stringify(body) }, token);
      const ref = r.payment_ref || r.payment?.payment_ref;
      if (!ref) throw new Error(t('portal.payment.noReference'));
      const url = r.paymentUrl || r.url || r.checkout?.paymentUrl || r.checkout?.url || r.checkout_url || r.payment?.checkout_url || null;
      if (url) {
        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (!win) setMsg(t('portal.captive.pendingPrompt'));
        setCheckoutUrl(url);
      }
      setCheckoutRef(ref);
      setMsg(r.simulated
        ? t('portal.payment.sandbox', { label: 'invoice/advance', ref })
        : t('portal.payment.opened', { label: 'invoice/advance', ref }));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const submitTicket = async () => {
    setBusy(true); setErr(null); setMsg(null); setTicketDone(null);
    try {
      const body: any = { subject: ticket.subject, description: ticket.description, phone: ticket.phone, priority: 'HIGH', category: 'BILLING' };
      if (!token) body.identifier = identifier;
      const r = await cfetch<any>('/api/captive/ticket', { method: 'POST', body: JSON.stringify(body) }, token);
      setTicketDone(r.data?.ticket_no || 'submitted');
      setTicket({ subject: '', description: '', phone: '' });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const sub = view?.subscriber;
  const state = String(view?.normalized_state || sub?.normalized_state || sub?.status || 'PENDING').toUpperCase();
  const expired = !!view?.expired || ['EXPIRED', 'GRACE', 'SUSPENDED'].includes(state);
  const due = Number(sub?.current_due || 0);
  const sym = brand?.currency_symbol || '৳';
  const whatsapp = String(brand?.support_whatsapp || '').replace(/[^0-9]/g, '');
  const phone = String(brand?.company_phone || '');
  const email = String(brand?.company_email || '');
  const paymentState = String(paymentStatus?.payment?.status || '').toUpperCase();
  const paymentNs = String(paymentStatus?.subscriber?.normalized_state || '').toUpperCase();
  const advanceCredit = Number(view?.advance_credit || sub?.advance_credit || 0);
  const isPppoe = String(sub?.connection_type || view?.subscriber?.connection_type || '').toUpperCase() === 'PPPOE';
  const headline = expired ? t('portal.captive.titleExpired') : t('portal.captive.titleWalledGarden');
  const statusTone = expired ? 'text-red-600 bg-red-50 border-red-200 dark:bg-red-950/30 dark:border-red-900/40 dark:text-red-300' : 'text-amber-700 bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-900/40 dark:text-amber-300';
  const visiblePackages = packages.filter((p: any) => {
    const pProfile = String(p.profile_name || '').toLowerCase();
    const hs = String(hotspotProfile || 'hs888').toLowerCase();
    const isHotspotPkg = !!pProfile && (pProfile === hs || pProfile === 'hs888' || pProfile.startsWith('hs'));
    if (isPppoe) return !isHotspotPkg;
    const isHotspotUser = String(sub?.connection_type || view?.subscriber?.connection_type || '').toUpperCase() === 'HOTSPOT';
    if (isHotspotUser) return isHotspotPkg;
    return true;
  });

  useEffect(() => {
    if (!selectedPackageId) return;
    const ok = visiblePackages.some((p: any) => p.id === selectedPackageId);
    if (!ok) setSelectedPackageId('');
  }, [selectedPackageId, visiblePackages]);

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-background to-background dark:from-slate-950 dark:via-background text-foreground p-4 sm:p-6">
      <div className="mx-auto w-full max-w-5xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-2xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
              <WifiIcon />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold tracking-wide uppercase text-muted-foreground">{brand?.company_name || 'ISP'}</div>
              <div className="text-sm text-muted-foreground truncate">{t('portal.captive.signInTitle')}</div>
            </div>
          </div>
          <LanguageToggle />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <div className="lg:col-span-2 space-y-4">
            <div className="card overflow-hidden">
              <div className={`px-5 py-4 border-b ${expired ? 'bg-red-50/70 dark:bg-red-950/20 border-red-200/60 dark:border-red-900/30' : 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200/60 dark:border-amber-900/30'}`}>
                <div className="flex items-start gap-3">
                  <span className={`mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl border ${statusTone}`}>
                    <AlertTriangle className="w-5 h-5" />
                  </span>
                  <div>
                    <div className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold mb-2 ${statusTone}`}>
                      {expired ? (isPppoe ? 'PPPoE Service Expired' : 'Service Expired') : 'Service Restricted'}
                    </div>
                    <h1 className="text-xl font-bold leading-tight">{headline}</h1>
                    <p className="text-[13px] text-muted-foreground mt-1 leading-relaxed">
                      {isPppoe
                        ? 'Your PPPoE internet access is paused because the validity/payment is not active. Pay or renew below to restore service.'
                        : t('portal.captive.subtitle')}
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-5 space-y-4">
                {sub ? (
                  <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-3 text-[13px]" data-testid="captive-account-summary">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-base">{sub.full_name || t('portal.captive.accountLabel')}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{sub.client_code}{sub.username ? ` · ${sub.username}` : ''}</div>
                      </div>
                      <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusTone}`}>{state}</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <InfoRow icon={<Package className="w-4 h-4" />} label="Package" value={`${sub.package_name || '—'}${view?.package ? ` (${view.package.download_mbps}/${view.package.upload_mbps} Mbps)` : ''}`} />
                      <InfoRow icon={<Clock3 className="w-4 h-4" />} label={t('portal.captive.expiryLabel')} value={fmtDate(sub.expiry_date)} valueClass={expired ? 'text-red-600 dark:text-red-400 font-semibold' : ''} />
                      <InfoRow icon={<CreditCard className="w-4 h-4" />} label={due > 0 ? t('portal.captive.balanceDueLabel') : 'Monthly bill'} value={due > 0 ? fmtMoney(due, sym) : (sub.monthly_bill ? fmtMoney(sub.monthly_bill, sym) : '—')} valueClass={due > 0 ? 'text-red-600 dark:text-red-400 font-semibold' : ''} />
                      <InfoRow icon={<User className="w-4 h-4" />} label="Connection" value={isPppoe ? 'PPPoE' : (String(sub?.connection_type || 'Internet').toUpperCase() || 'Internet')} />
                    </div>
                    {view?.due_invoice?.invoice_number && (
                      <div className="text-xs text-muted-foreground">Invoice: <span className="font-medium text-foreground">{view.due_invoice.invoice_number}</span> · Due {fmtMoney(view.due_invoice.due_amount, sym)}</div>
                    )}
                    {advanceCredit > 0 && (
                      <div className="text-xs text-emerald-700 dark:text-emerald-400">{t('portal.captive.advanceCreditLabel')}: {fmtMoney(advanceCredit, sym)}</div>
                    )}
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => { setToken(null); sessionStorage.removeItem('captive_token'); setView(null); setMsg(null); setErr(null); }}
                    >
                      {t('portal.captive.signOut')}
                    </button>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-border p-4 space-y-3">
                    <div>
                      <div className="text-[14px] font-semibold">{t('portal.captive.signInTitle')}</div>
                      <p className="text-[12px] text-muted-foreground mt-1">Sign in with your PPPoE/client ID and password to see your account and pay.</p>
                    </div>
                    <label className="block">
                      <div className="form-label">{t('portal.captive.usernamePlaceholder')}</div>
                      <input
                        className="form-control"
                        placeholder={t('portal.captive.usernamePlaceholder')}
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void resolve(); }}
                      />
                    </label>
                    <label className="block">
                      <div className="form-label">{t('portal.captive.passwordPlaceholder')}</div>
                      <input
                        type="password"
                        className="form-control"
                        placeholder={t('portal.captive.passwordPlaceholder')}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void resolve(); }}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-primary w-full"
                      onClick={() => void resolve()}
                      disabled={busy || !identifier.trim()}
                    >
                      <Search className="w-4 h-4" />
                      {busy ? t('portal.captive.checking') : t('portal.captive.checkBalance')}
                    </button>
                    <p className="text-[11px] text-muted-foreground">{t('portal.captive.walledHint')}</p>
                  </div>
                )}

                {err && <div className="alert alert-danger text-[12px]">{err}</div>}
                {msg && <div className="alert alert-primary text-[12px]">{msg}</div>}

                {checkoutRef && (
                  <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-2 text-[12px]" data-testid="captive-payment-status">
                    <div className="font-semibold">{t('portal.captive.paymentTitle')} · {checkoutRef}</div>
                    {paymentStatus?.payment && (
                      <div className="text-muted-foreground">
                        {paymentStatus.payment.status} • {fmtMoney(paymentStatus.payment.amount, sym)} • {String(paymentStatus.payment.purpose || '').replaceAll('_', ' ')}
                        {paymentStatus.payment.trx_id ? ` • ${paymentStatus.payment.trx_id}` : ''}
                      </div>
                    )}
                    {paymentStatus?.subscriber && (
                      <div className="text-muted-foreground">
                        {t('portal.captive.statusLabel')}: {paymentStatus.subscriber.normalized_state} • {t('portal.captive.expiryLabel')}: {fmtDate(paymentStatus.subscriber.expiry_date)}
                      </div>
                    )}
                    {polling && <div className="text-muted-foreground">{t('portal.captive.verifyRedirect')}</div>}
                    {checkoutUrl && paymentState !== 'COMPLETED' && (
                      <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm inline-flex items-center gap-1.5">
                        <ExternalLink className="w-3.5 h-3.5" />{t('portal.captive.openCheckout')}
                      </a>
                    )}
                    {!polling && (
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => void refreshView(token)} disabled={busy}>
                        <RefreshCw className="w-3.5 h-3.5" />{t('portal.captive.recheck')}
                      </button>
                    )}
                    {paymentState === 'COMPLETED' && paymentNs === 'ACTIVE' && (
                      <div className="alert alert-success !py-2 mt-2 flex items-start gap-2">
                        <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
                        <span>{t('portal.captive.activated')} {t('portal.captive.expiryLabel')}: <b>{fmtDate(paymentStatus?.subscriber?.expiry_date)}</b></span>
                      </div>
                    )}
                    {paymentState === 'COMPLETED' && paymentNs !== 'ACTIVE' && (
                      <div className="alert alert-warning !py-2 mt-2">
                        {t('portal.captive.completedPending', { status: paymentNs || paymentStatus?.subscriber?.status || '' })}
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-4 text-[12px] text-muted-foreground space-y-1">
                  <div className="font-medium text-foreground">After payment</div>
                  <div>1. Complete the payment in the gateway window.</div>
                  <div>2. Wait for confirmation here (it checks automatically).</div>
                  <div>3. {isPppoe ? 'If internet does not return automatically, reconnect your PPPoE/router (power off/on or reconnect).' : 'Reconnect your device/Wi-Fi if needed.'}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-3 space-y-4">
            {!gateways.length && (
              <div className="alert alert-warning text-[12px]" data-testid="captive-no-gateway">
                {t('portal.captive.noGateways')}
              </div>
            )}

            <div className="card p-5 space-y-4">
              <div>
                <div className="text-base font-semibold flex items-center gap-2"><Package className="w-4 h-4 text-primary" />Renew package / pay online</div>
                <p className="text-[12px] text-muted-foreground mt-1">Choose a package and pay to reactivate your service.</p>
              </div>

              {visiblePackages.length ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {visiblePackages.map((p: any) => {
                    const selected = selectedPackageId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedPackageId(p.id)}
                        data-testid={`captive-package-${p.id}`}
                        className={`text-left rounded-2xl border p-4 transition ${selected ? 'border-primary bg-primary/5 shadow-sm ring-1 ring-primary/30' : 'border-border bg-card hover:bg-muted/30'}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-[14px]">{p.name}</div>
                          {selected && <span className="text-[10px] font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded-full">Selected</span>}
                        </div>
                        <div className="mt-2 text-[13px]"><span className="font-bold">{fmtMoney(p.price, sym)}</span> <span className="text-muted-foreground">• {validityLabel(p)}</span></div>
                        <div className="text-[12px] text-muted-foreground mt-1">{p.download_mbps}/{p.upload_mbps} Mbps</div>
                        {p.description && <div className="text-[11px] text-muted-foreground mt-2">{p.description}</div>}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[12px] text-muted-foreground">{t('portal.captive.noPackages')}</p>
              )}

              {visiblePackages.length > 0 && gateways.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {gateways.slice(0, 5).map((g: any) => (
                    <button
                      key={g.gateway}
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void buyPackage(g.gateway)}
                      disabled={busy || polling || !selectedPackageId}
                      data-testid={`captive-buy-package-${g.gateway}`}
                    >
                      <CreditCard className="w-4 h-4" />
                      {selectedPackageId ? `Pay with ${String(g.label || g.gateway).toUpperCase()}` : t('portal.captive.choosePackage')}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">{t('portal.invoices.confirmHint')}</p>
            </div>

            <div className="card p-5 space-y-3">
              <div className="text-base font-semibold flex items-center gap-2"><CreditCard className="w-4 h-4 text-success" />{t('portal.captive.orPayAdvance')}</div>
              <p className="text-[12px] text-muted-foreground">Pay your due invoice or an advance amount for this account.</p>
              {gateways.length ? (
                <div className="flex flex-wrap gap-2">
                  {gateways.slice(0, 5).map((g: any) => (
                    <button
                      key={g.gateway}
                      type="button"
                      className="btn btn-outline"
                      onClick={() => void payInvoiceOrAdvance(g.gateway)}
                      disabled={busy || polling}
                    >
                      {String(g.label || g.gateway).toUpperCase()}{view?.due_invoice ? ` • ${fmtMoney(view.due_invoice.due_amount, sym)}` : ''}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[12px] text-muted-foreground">{t('portal.captive.noGateways')}</p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="card p-5 space-y-3">
                <div className="text-[14px] font-semibold flex items-center gap-2"><Phone className="w-4 h-4 text-info" />{t('portal.help.title')}</div>
                <div className="flex flex-wrap gap-2 text-[12px]">
                  {phone && <a className="btn btn-outline btn-sm" href={`tel:${phone}`}><Phone className="w-3.5 h-3.5" />{phone}</a>}
                  {whatsapp && <a className="btn btn-outline btn-sm" href={`https://wa.me/${whatsapp}`} target="_blank" rel="noreferrer"><MessageCircle className="w-3.5 h-3.5" />WhatsApp</a>}
                  {email && <a className="btn btn-outline btn-sm" href={`mailto:${email}`}><Mail className="w-3.5 h-3.5" />{email}</a>}
                  {!phone && !whatsapp && !email && <span className="text-muted-foreground">Contact your ISP for support.</span>}
                </div>
                {brand?.support_hours && <p className="text-[11px] text-muted-foreground">{brand.support_hours}</p>}
              </div>

              <div className="card p-5 space-y-3">
                <div className="text-[14px] font-semibold flex items-center gap-2"><LifeBuoy className="w-4 h-4 text-warning" />{t('portal.tickets.create')}</div>
                {ticketDone ? (
                  <div className="alert alert-success text-[12px] flex items-center gap-2">
                    <CheckCircle className="w-4 h-4" />{t('portal.tickets.submitted')} · {ticketDone}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <input className="form-control" placeholder={t('portal.tickets.subject')} value={ticket.subject} onChange={(e) => setTicket({ ...ticket, subject: e.target.value })} />
                    <textarea className="form-control" rows={2} placeholder={t('portal.tickets.description')} value={ticket.description} onChange={(e) => setTicket({ ...ticket, description: e.target.value })} />
                    <div className="flex gap-2">
                      <input className="form-control flex-1" placeholder={t('portal.profile.phone')} value={ticket.phone} onChange={(e) => setTicket({ ...ticket, phone: e.target.value })} />
                      <button type="button" className="btn btn-outline" onClick={() => void submitTicket()} disabled={busy || !ticket.subject.trim()}>{t('portal.tickets.submit')}</button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <a href="/portal" className="btn btn-outline btn-sm"><ExternalLink className="w-3.5 h-3.5" />{t('portal.captive.openPortal')}</a>
              <a href="/portal/pay-now" className="btn btn-primary btn-sm"><CreditCard className="w-3.5 h-3.5" />{t('portal.captive.payDueNow')}</a>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => { void loadSession(); void refreshView(); }} disabled={busy}>
                <RefreshCw className="w-3.5 h-3.5" />{t('portal.captive.recheck')}
              </button>
            </div>
          </div>
        </div>

        <p className="text-[11px] text-muted-foreground text-center px-4">
          {t('portal.captive.walledHint')}
        </p>
      </div>
    </div>
  );
}
