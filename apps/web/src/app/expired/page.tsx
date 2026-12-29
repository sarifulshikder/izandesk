'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getApiBaseUrl } from '@/lib/api';
import { AlertTriangle, CreditCard, Phone, MessageCircle, Mail, Search, CheckCircle, ExternalLink, RefreshCw, Clock3, User, Package } from 'lucide-react';
import { LanguageToggle } from '@/components/layout/language-toggle';
import { useT } from '@/lib/use-translation';
import { useAuth } from '@/lib/auth-context';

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
const fmtDate = (v: any) => { if (!v) return '—'; try { return new Date(String(v).slice(0, 10) + 'T00:00:00').toLocaleDateString(); } catch { try { return new Date(v).toLocaleDateString(); } catch { return String(v); } } };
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
  const { language, setLanguage } = useAuth();
  useEffect(() => {
    if (typeof window !== 'undefined' && !localStorage.getItem('izandesk_language')) {
      setLanguage('bn');
    }
  }, [setLanguage]);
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
  const connectionType = String(sub?.connection_type || view?.subscriber?.connection_type || '').toUpperCase();
  const isPppoe = connectionType === 'PPPOE' || (!connectionType && String(sub?.username || '').includes('@'));
  const isHotspot = connectionType === 'HOTSPOT';
  const headline = expired ? t('portal.captive.titleExpired') : t('portal.captive.titleWalledGarden');
  const statusTone = expired ? 'text-danger bg-danger/10 border-danger/25' : 'text-warning bg-warning/10 border-warning/25';
  const visiblePackages = packages.filter((p: any) => {
    const pProfile = String(p.profile_name || '').toLowerCase();
    const hs = String(hotspotProfile || 'hs888').toLowerCase();
    const isHotspotPkg = !!pProfile && (pProfile === hs || pProfile === 'hs888' || pProfile.startsWith('hs'));
    if (isPppoe) return !isHotspotPkg;
    if (isHotspot) return isHotspotPkg;
    // Unknown connection type: prefer non-hotspot packages (most common PPPoE/static cases)
    return !isHotspotPkg;
  });
  const showPackages = visiblePackages.length ? visiblePackages : packages;

  useEffect(() => {
    const currentId = view?.package?.id ? String(view.package.id) : '';
    if (currentId) {
      setSelectedPackageId((prev) => (prev === currentId ? prev : currentId));
      return;
    }
    const pname = String(sub?.package_name || '').trim().toLowerCase();
    if (pname && packages.length) {
      const match = packages.find((p: any) => String(p.name || '').trim().toLowerCase() === pname);
      if (match?.id) { setSelectedPackageId((prev) => (String(prev) === String(match.id) ? prev : String(match.id))); return; }
    }
    const list = visiblePackages.length ? visiblePackages : packages;
    if (!selectedPackageId && list.length === 1 && list[0]?.id) {
      setSelectedPackageId(String(list[0].id));
    }
  }, [view?.package?.id, sub?.package_name, packages, visiblePackages, selectedPackageId]);

  useEffect(() => {
    if (!selectedPackageId) return;
    const list = visiblePackages.length ? visiblePackages : packages;
    const ok = list.some((p: any) => String(p.id) === String(selectedPackageId));
    const isCurrent = String(view?.package?.id || '') === String(selectedPackageId);
    if (!ok && !isCurrent) setSelectedPackageId('');
  }, [selectedPackageId, visiblePackages, packages, view?.package?.id]);

  const displayPackages = visiblePackages.length ? visiblePackages : packages;

  const selectedPackage = React.useMemo(() => {
    const list = visiblePackages.length ? visiblePackages : packages;
    return list.find((p: any) => String(p.id) === String(selectedPackageId))
      || packages.find((p: any) => String(p.id) === String(selectedPackageId))
      || (view?.package && String(view.package.id) === String(selectedPackageId) ? view.package : null)
      || null;
  }, [visiblePackages, packages, selectedPackageId, view?.package]);

  const buyPackage = async (gateway: string) => {
    if (!token) { setErr(t('portal.captive.signInTitle')); return; }
    const pkg = selectedPackage || view?.package;
    if (!pkg?.id) { setErr(t('portal.captive.choosePackage')); return; }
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


  return (
    <div className="min-h-screen bg-background text-foreground p-4 sm:p-6">
      <div className="mx-auto w-full max-w-2xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/izan-logo.svg" alt={brand?.company_name || 'IzanDesk'} className="w-8 h-8 rounded-lg" />
            <div className="leading-tight">
              <div className="text-sm font-extrabold tracking-tight text-foreground">{brand?.company_name || 'ISP'}</div>
              <div className="text-[10.5px] font-mono text-muted-foreground">Customer Self-Care</div>
            </div>
          </div>
          <LanguageToggle />
        </div>

        <div className="card overflow-hidden shadow-md">
          <div className="px-5 py-4.5 bg-warning/10 border-b border-warning/20">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 h-10 w-10 rounded-xl bg-warning/15 text-warning border border-warning/25 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold leading-tight">
                  {language === 'bn' ? 'আপনার ইন্টারনেট সেবা বন্ধ আছে' : headline}
                </h1>
                <p className="text-sm text-muted-foreground mt-1">
                  {language === 'bn'
                    ? 'প্যাকেজের মেয়াদ শেষ বা পেমেন্ট বাকি থাকায় ইন্টারনেট বন্ধ আছে। নিচে পে করে আবার চালু করুন।'
                    : (isPppoe ? 'Your PPPoE internet is paused. Pay below to restore service.' : t('portal.captive.subtitle'))}
                </p>
              </div>
            </div>
          </div>

          <div className="p-5 space-y-3.5">
            {!view && (
              <div className="rounded-2xl border border-border p-4 space-y-3">
                <div className="text-sm font-semibold">{language === 'bn' ? 'আপনার অ্যাকাউন্ট খুঁজুন' : t('portal.captive.signInTitle')}</div>
                <label className="block">
                  <div className="form-label">{language === 'bn' ? 'ইউজারনেম / ক্লায়েন্ট কোড / মোবাইল' : t('portal.captive.usernamePlaceholder')}</div>
                  <input className="form-control" placeholder="013XXXXXXXXX" value={identifier} onChange={(e) => setIdentifier(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void resolve(); }} />
                </label>
                <label className="block">
                  <div className="form-label">{language === 'bn' ? 'পাসওয়ার্ড' : t('portal.captive.passwordPlaceholder')}</div>
                  <input type="password" className="form-control" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void resolve(); }} />
                </label>
                <button type="button" className="btn btn-primary w-full" onClick={() => void resolve()} disabled={busy || !identifier.trim()}>
                  <Search className="w-4 h-4" />{busy ? (language === 'bn' ? 'খোঁজা হচ্ছে...' : t('portal.captive.checking')) : (language === 'bn' ? 'অ্যাকাউন্ট দেখুন' : t('portal.captive.checkBalance'))}
                </button>
              </div>
            )}

            {sub && (
              <div className="rounded-2xl border border-border bg-muted/10 p-4 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  {[{n:'1',t: language==='bn'?'সাইন ইন':'Sign In',ok:!!token},{n:'2',t: language==='bn'?'অনলাইন পেমেন্ট':'Pay Online',ok:polling || !!checkoutRef},{n:'3',t: language==='bn'?'অটো-রিস্টোর (<2s)':'Auto-Restore (<2s)',ok:!!paymentStatus?.restored}].map((st)=>(
                    <div key={st.n} className={`rounded-xl border px-2 py-2 text-center ${st.ok?'border-success/40 bg-success/5 text-success':'border-border bg-background/60 text-muted-foreground'}`}>
                      <div className="font-bold">{st.n}</div>
                      <div className="mt-0.5 leading-tight">{st.t}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {sub && (
              <div className="rounded-2xl border border-border bg-muted/10 p-4 space-y-3" data-testid="captive-account-summary">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-lg">{sub.full_name || t('portal.captive.accountLabel')}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">{sub.client_code}{sub.username ? ` · ${sub.username}` : ''}</div>
                  </div>
                  <button type="button" className="text-xs text-muted-foreground underline" onClick={() => { setToken(null); sessionStorage.removeItem('captive_token'); setView(null); setMsg(null); setErr(null); }}>Logout</button>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-xl bg-background border border-border/60 p-3">
                    <div className="text-[11px] text-muted-foreground">{language === 'bn' ? 'প্যাকেজ' : 'Package'}</div>
                    <div className="font-medium mt-0.5">{sub.package_name || '—'}</div>
                  </div>
                  <div className="rounded-xl bg-background border border-border/60 p-3">
                    <div className="text-[11px] text-muted-foreground">{language === 'bn' ? 'মেয়াদ শেষ' : t('portal.captive.expiryLabel')}</div>
                    <div className={`font-semibold font-mono tabular-nums mt-0.5 ${expired ? 'text-danger' : ''}`}>{fmtDate(sub.expiry_date)}</div>
                  </div>
                  <div className="rounded-xl bg-background border border-border/60 p-3">
                    <div className="text-[11px] text-muted-foreground">{language === 'bn' ? 'বকেয়া' : t('portal.captive.balanceDueLabel')}</div>
                    <div className={`font-semibold font-mono tabular-nums mt-0.5 ${due > 0 ? 'text-danger' : ''}`}>{due > 0 ? fmtMoney(due, sym) : '৳0.00'}</div>
                  </div>
                  <div className="rounded-xl bg-background border border-border/60 p-3">
                    <div className="text-[11px] text-muted-foreground">{language === 'bn' ? 'প্যাকেজ মূল্য' : 'Bill'}</div>
                    <div className="font-medium mt-0.5">{sub.monthly_bill ? fmtMoney(sub.monthly_bill, sym) : '—'}</div>
                  </div>
                </div>
              </div>
            )}

            {err && <div className="alert alert-danger text-[12px]" role="alert">{err}</div>}
            {msg && <div className="alert alert-primary text-[12px]" role="status">{msg}</div>}

            {checkoutRef && (
              <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-2 text-[12px]" data-testid="captive-payment-status">
                <div className="font-semibold">{t('portal.captive.paymentTitle')} · {checkoutRef}</div>
                {paymentStatus?.payment && (
                  <div className="text-muted-foreground">
                    {paymentStatus.payment.status} • {fmtMoney(paymentStatus.payment.amount, sym)}
                    {paymentStatus.payment.trx_id ? ` • ${paymentStatus.payment.trx_id}` : ''}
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
                    <span>{language === 'bn' ? 'পেমেন্ট সফল হয়েছে। ইন্টারনেট চালু হচ্ছে।' : t('portal.captive.activated')}</span>
                  </div>
                )}
              </div>
            )}

            {!gateways.length && (
              <div className="alert alert-warning text-[12px]" data-testid="captive-no-gateway">
                {t('portal.captive.noGateways')}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <div className="text-base font-semibold">{language === 'bn' ? 'অনলাইনে পে করুন' : 'Pay online'}</div>
                <p className="text-xs text-muted-foreground mt-1">{language === 'bn' ? 'আপনার বর্তমান প্যাকেজ সিলেক্ট করা আছে। পেমেন্ট সফল হলে ইন্টারনেট আবার চালু হবে।' : 'Your current package is selected. Service will be restored after payment confirmation.'}</p>
              </div>

              {(() => {
                const currentPkg = selectedPackage || (view?.package?.id ? view.package : null);
                const list = currentPkg ? [currentPkg] : displayPackages;
                if (!list.length) return <p className="text-[12px] text-muted-foreground">{t('portal.captive.noPackages')}</p>;
                const canPick = !currentPkg && displayPackages.length > 1;
                return (
                  <div className="space-y-2">
                    {list.map((p: any) => {
                      const selected = String(selectedPackageId || '') === String(p.id) || (!!currentPkg && String(currentPkg.id) === String(p.id));
                      const Tag: any = canPick ? 'button' : 'div';
                      return (
                        <Tag
                          key={p.id}
                          type={canPick ? 'button' : undefined}
                          onClick={canPick ? () => setSelectedPackageId(String(p.id)) : undefined}
                          data-testid={`captive-package-${p.id}`}
                          className={`w-full text-left rounded-2xl border p-4 ${selected ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'border-border bg-background'} ${canPick ? 'hover:bg-muted/20 transition cursor-pointer' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <div className="text-[11px] text-muted-foreground mb-0.5">{currentPkg ? (language === 'bn' ? 'আপনার প্যাকেজ' : 'Your package') : (language === 'bn' ? 'প্যাকেজ' : 'Package')}</div>
                              <div className="font-semibold">{p.name}</div>
                              <div className="text-xs text-muted-foreground mt-0.5">{p.download_mbps}/{p.upload_mbps} Mbps • {validityLabel(p)}</div>
                            </div>
                            <div className="text-right">
                              <div className="font-bold text-primary">{fmtMoney(p.price, sym)}</div>
                              {selected && <div className="text-[10px] text-primary font-medium">{language === 'bn' ? 'নির্বাচিত' : 'Selected'}</div>}
                            </div>
                          </div>
                        </Tag>
                      );
                    })}
                  </div>
                );
              })()}

              {((selectedPackage || view?.package?.id) ? true : displayPackages.length > 0) && gateways.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {[...gateways].sort((a: any, b: any) => {
                    const ga = String(a.gateway || '').toLowerCase() === 'bkash' ? 0 : 1;
                    const gb = String(b.gateway || '').toLowerCase() === 'bkash' ? 0 : 1;
                    return ga - gb;
                  }).slice(0, 4).map((g: any) => (
                    <button
                      key={g.gateway}
                      type="button"
                      className="btn btn-primary justify-center"
                      onClick={() => void buyPackage(g.gateway)}
                      disabled={busy || polling || !(selectedPackage || view?.package?.id || selectedPackageId)}
                      data-testid={`captive-buy-package-${g.gateway}`}
                    >
                      <CreditCard className="w-4 h-4" />
                      {language === 'bn' ? `${String(g.label || g.gateway).toUpperCase()} দিয়ে পে করুন` : `Pay with ${String(g.label || g.gateway).toUpperCase()}`}
                    </button>
                  ))}
                </div>
              )}
              {!selectedPackage && !view?.package?.id && displayPackages.length > 0 && <p className="text-[11px] text-muted-foreground">{language === 'bn' ? 'প্যাকেজ লোড হচ্ছে...' : t('portal.captive.choosePackage')}</p>}
            </div>

            <div className="rounded-2xl border border-border bg-muted/10 p-4 space-y-2">
              <div className="text-sm font-semibold">{language === 'bn' ? 'সাহায্য লাগলে কল করুন' : t('portal.help.title')}</div>
              <div className="flex flex-wrap gap-2 text-[12px]">
                {phone && <a className="btn btn-outline btn-sm" href={`tel:${phone}`}><Phone className="w-3.5 h-3.5" />{phone}</a>}
                {whatsapp && <a className="btn btn-outline btn-sm" href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(`Hello, I need help with my internet account. Client Code: ${view?.client_code || view?.pppoe_username || ''}. My service is expired.`)}`} target="_blank" rel="noreferrer"><MessageCircle className="w-3.5 h-3.5" />WhatsApp</a>}
                {email && <a className="btn btn-outline btn-sm" href={`mailto:${email}`}><Mail className="w-3.5 h-3.5" />{email}</a>}
              </div>
              {brand?.support_hours && <p className="text-[11px] text-muted-foreground">{brand.support_hours}</p>}
            </div>

            <p className="text-[11px] text-muted-foreground text-center">
              {language === 'bn'
                ? (isPppoe ? 'পেমেন্টের পর ইন্টারনেট না এলে রাউটার/PPPoE কানেকশন একবার রিকানেক্ট করুন।' : 'পেমেন্টের পর ইন্টারনেট না এলে Wi-Fi রিকানেক্ট করুন।')
                : t('portal.captive.walledHint')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
