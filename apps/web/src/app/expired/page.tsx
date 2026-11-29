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

export default function ExpiredNoticePage() {
  const t = useT();
  const [brand, setBrand] = useState<any>(null);
  const [gateways, setGateways] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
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
    try { const r = await cfetch<any>('/api/captive/packages'); setPackages(r.data || []); } catch { /* keep empty state */ }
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

  const signIn = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      await cfetch<any>('/api/portal/login', { method: 'POST', body: JSON.stringify({ client_code: identifier, username: identifier, phone: identifier, password }) });
      const r = await cfetch<any>('/api/captive/resolve', { method: 'POST', body: JSON.stringify({ identifier }) });
      setView(r);
      if (r.brand) setBrand(r.brand);
      if (r.gateways) setGateways(r.gateways || []);
      if (r.token) { setToken(r.token); sessionStorage.setItem('captive_token', r.token); }
      setMsg(`${t('portal.captive.accountLabel')}: ${r.subscriber?.full_name || r.subscriber?.client_code || identifier}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const resolve = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await cfetch<any>('/api/captive/resolve', { method: 'POST', body: JSON.stringify({ identifier }) });
      setView(r); setBrand(r.brand); setGateways(r.gateways || []);
      if (r.token) { setToken(r.token); sessionStorage.setItem('captive_token', r.token); }
      setMsg(`${t('portal.captive.accountLabel')}: ${r.subscriber?.full_name || r.subscriber?.client_code}`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const buyPackage = async (gateway: string) => {
    if (!token) { setErr(t('portal.captive.signInTitle')); return; }
    const pkg = packages.find(p => p.id === selectedPackageId);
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

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-xl card overflow-hidden">
        <div className="px-6 py-5 border-b border-border bg-card-cap/60 flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger/10 text-danger border border-danger/20">
            <AlertTriangle className="w-5 h-5" />
          </span>
          <div className="flex-1 min-w-0">
            <span className="page-eyebrow">{t('portal.captive.signInTitle')} · {brand?.company_name || 'ISP'}</span>
            <h1 className="text-[17px] font-bold text-foreground">
              {expired ? t('portal.captive.titleExpired') : t('portal.captive.titleWalledGarden')}
            </h1>
          </div>
          <LanguageToggle />
        </div>

        <div className="p-6 space-y-4">
          <p className="text-[13px] text-muted-foreground leading-relaxed">{t('portal.captive.subtitle')}</p>

          {sub && (
            <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-2 text-[13px]" data-testid="captive-account-summary">
              <div className="flex items-center gap-2 font-semibold">
                <User className="w-4 h-4 text-info" />
                {sub.full_name || t('portal.captive.accountLabel')}
                <span className="text-xs text-muted-foreground font-normal">{sub.client_code}{sub.username ? ` · ${sub.username}` : ''}</span>
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <Package className="w-4 h-4" />
                {sub.package_name || '—'}
                {view?.package?.price != null ? ` · ${fmtMoney(view.package.price, sym)}` : (sub.monthly_bill ? ` · ${fmtMoney(sub.monthly_bill, sym)}` : '')}
                {view?.package ? ` · ${view.package.download_mbps}/${view.package.upload_mbps} Mbps` : ''}
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <Clock3 className="w-4 h-4" />
                {t('portal.captive.statusLabel')}: <b className="text-foreground">{state}</b>
                {typeof sub.days_remaining === 'number' && (
                  <span> • {sub.days_remaining > 0 ? `${sub.days_remaining}d` : t('portal.noDaysRemaining')}</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <Clock3 className="w-4 h-4" />
                {t('portal.captive.expiryLabel')}: <b className="text-foreground">{fmtDate(sub.expiry_date)}</b>
                {expired && <span className="text-danger font-semibold"> ({t('portal.captive.titleExpired')})</span>}
              </div>
              {due > 0 && (
                <div className="flex items-center gap-2 text-danger font-semibold">
                  <CreditCard className="w-4 h-4" />
                  {t('portal.captive.balanceDueLabel')}: {fmtMoney(due, sym)}
                  {view?.due_invoice?.invoice_number ? ` (${view.due_invoice.invoice_number})` : ''}
                </div>
              )}
              {!due && view?.due_invoice && Number(view.due_invoice.due_amount || 0) > 0 && (
                <div className="flex items-center gap-2 text-danger font-semibold">
                  <CreditCard className="w-4 h-4" />
                  {t('portal.captive.dueLabel')}: {fmtMoney(view.due_invoice.due_amount, sym)} ({view.due_invoice.invoice_number})
                </div>
              )}
              {advanceCredit > 0 && (
                <div className="flex items-center gap-2 text-success text-xs">
                  <CreditCard className="w-4 h-4" />
                  {t('portal.captive.advanceCreditLabel')}: {fmtMoney(advanceCredit, sym)}
                </div>
              )}
              <button
                type="button"
                className="btn btn-outline btn-sm mt-1"
                onClick={() => { setToken(null); sessionStorage.removeItem('captive_token'); setView(null); setMsg(null); setErr(null); }}
              >
                {t('portal.captive.signOut')}
              </button>
            </div>
          )}

          {!view && (
            <div className="rounded-xl border border-border p-4 space-y-3">
              <div className="text-[13px] font-medium">{t('portal.captive.signInTitle')}</div>
              <label className="block">
                <div className="form-label">{t('portal.captive.usernamePlaceholder')}</div>
                <input
                  className="form-control"
                  placeholder={t('portal.captive.usernamePlaceholder')}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void (password ? signIn() : resolve()); }}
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
                  onKeyDown={(e) => { if (e.key === 'Enter') void (password ? signIn() : resolve()); }}
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-primary flex-1"
                  onClick={() => void (password ? signIn() : resolve())}
                  disabled={busy || !identifier.trim()}
                >
                  <Search className="w-4 h-4" />
                  {busy ? t('portal.captive.checking') : t('portal.captive.checkBalance')}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground">{t('portal.captive.walledHint')}</p>
            </div>
          )}

          {err && <div className="alert alert-danger text-[12px]">{err}</div>}
          {msg && <div className="alert alert-primary text-[12px]">{msg}</div>}

          {checkoutRef && (
            <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2 text-[12px]" data-testid="captive-payment-status">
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

          {!gateways.length && (
            <div className="alert alert-warning text-[12px]" data-testid="captive-no-gateway">
              {t('portal.captive.noGateways')}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[13px] font-semibold flex items-center gap-2"><Package className="w-4 h-4 text-info" />{t('portal.captive.choosePackage')}</div>
            <p className="text-[11px] text-muted-foreground">{t('portal.invoices.confirmHint')}</p>
            {packages.length ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {packages.map((p: any) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPackageId(p.id)}
                    data-testid={`captive-package-${p.id}`}
                    className={`text-left rounded-xl border p-3 ${selectedPackageId === p.id ? 'border-primary bg-primary/5' : 'border-border bg-muted/20 hover:bg-muted/40'}`}
                  >
                    <div className="font-semibold text-[13px]">{p.name}</div>
                    <div className="text-[12px] text-foreground">{p.download_mbps}/{p.upload_mbps} Mbps • <b>{fmtMoney(p.price, sym)}</b> • {validityLabel(p)}</div>
                    {p.description && <div className="text-[10px] text-muted-foreground mt-1">{p.description}</div>}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[12px] text-muted-foreground">{t('portal.captive.noPackages')}</p>
            )}
            {packages.length > 0 && gateways.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {gateways.slice(0, 5).map((g: any) => (
                  <button
                    key={g.gateway}
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void buyPackage(g.gateway)}
                    disabled={busy || polling || !selectedPackageId}
                    data-testid={`captive-buy-package-${g.gateway}`}
                  >
                    {selectedPackageId ? t('portal.plans.buyThis') : t('portal.captive.choosePackage')} • {String(g.label || g.gateway).toUpperCase()}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-border pt-3">
            <div className="text-[13px] font-semibold flex items-center gap-2"><CreditCard className="w-4 h-4 text-success" />{t('portal.captive.orPayAdvance')}</div>
            {gateways.length ? (
              <div className="flex flex-wrap gap-2">
                {gateways.slice(0, 5).map((g: any) => (
                  <button
                    key={g.gateway}
                    type="button"
                    className="btn btn-outline btn-sm"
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
            <p className="text-[11px] text-muted-foreground">{t('portal.invoices.confirmHint')}</p>
          </div>

          <div className="space-y-2">
            <div className="text-[13px] font-semibold flex items-center gap-2"><Phone className="w-4 h-4 text-info" />{t('portal.help.title')}</div>
            <div className="flex flex-wrap gap-2 text-[12px]">
              {phone && <a className="btn btn-outline btn-sm" href={`tel:${phone}`}><Phone className="w-3.5 h-3.5" />{phone}</a>}
              {whatsapp && <a className="btn btn-outline btn-sm" href={`https://wa.me/${whatsapp}`} target="_blank" rel="noreferrer"><MessageCircle className="w-3.5 h-3.5" />WhatsApp</a>}
              {email && <a className="btn btn-outline btn-sm" href={`mailto:${email}`}><Mail className="w-3.5 h-3.5" />{email}</a>}
            </div>
            {brand?.support_hours && <p className="text-[11px] text-muted-foreground">{brand.support_hours}</p>}
          </div>

          <div className="space-y-2">
            <div className="text-[13px] font-semibold flex items-center gap-2"><LifeBuoy className="w-4 h-4 text-warning" />{t('portal.tickets.create')}</div>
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

          <div className="flex flex-wrap gap-2 pt-1 border-t border-border">
            <a href="/portal" className="btn btn-outline btn-sm"><ExternalLink className="w-3.5 h-3.5" />{t('portal.captive.openPortal')}</a>
            <a href="/portal/pay-now" className="btn btn-primary btn-sm"><CreditCard className="w-3.5 h-3.5" />{t('portal.captive.payDueNow')}</a>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => { void loadSession(); void refreshView(); }} disabled={busy}>
              <RefreshCw className="w-3.5 h-3.5" />{t('portal.captive.recheck')}
            </button>
          </div>

          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {t('portal.captive.walledHint')}
          </p>
        </div>
      </div>
    </div>
  );
}
