'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { getApiBaseUrl } from '@/lib/api';
import { portalHref, portalTabFromPathname, type PortalTab } from '@/lib/portal-navigation';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { LanguageToggle } from '@/components/layout/language-toggle';
import styles from './portal.module.css';
import Link from 'next/link';
import {
  Wifi, Receipt, CreditCard, Gauge, LogOut, RefreshCw, Download, User, LifeBuoy,
  BarChart3, Bell, KeyRound, Send, Package, FileText, Upload, Menu, X,
  ShieldCheck, AlertTriangle, CheckCircle2, ArrowRight, MonitorSmartphone, Eye, EyeOff, Activity,
  BookOpen, Megaphone, Clapperboard,
} from 'lucide-react';

const fmtMoney = (v: any, symbol = '৳') => `${symbol}${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtBytes = (n: any) => {
  const x = Number(n || 0);
  if (x > 1e9) return `${(x / 1e9).toFixed(2)} GB`;
  if (x > 1e6) return `${(x / 1e6).toFixed(2)} MB`;
  if (x > 1e3) return `${(x / 1e3).toFixed(1)} KB`;
  return `${x} B`;
};
const fmtBps = (v: any) => {
  const n = Number(v || 0);
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n > 1e6) return `${(n / 1e6).toFixed(2)} Mbps`;
  if (n > 1e3) return `${(n / 1e3).toFixed(1)} Kbps`;
  return `${n.toFixed(0)} bps`;
};
const fmtDate = (v: any, language: string) => {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return String(v); }
};
const fmtDateTime = (v: any, language: string) => {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleString(language === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  } catch { return String(v); }
};
type Translator = (key: string, vars?: Record<string, string | number>) => string;

const ENUM_KEYS: Record<string, string> = {
  LOW: 'portal.enum.low', MEDIUM: 'portal.enum.medium', HIGH: 'portal.enum.high', CRITICAL: 'portal.enum.critical',
  SUPPORT: 'portal.enum.support', BILLING: 'portal.enum.billing', NETWORK: 'portal.enum.network',
  INSTALLATION: 'portal.enum.installation', OTHER: 'portal.enum.other',
  PAID: 'portal.enum.paid', DUE: 'portal.enum.due', PENDING: 'portal.enum.pending',
  COMPLETED: 'portal.enum.completed', FAILED: 'portal.enum.failed', OPEN: 'portal.enum.open', CLOSED: 'portal.enum.closed',
  ACTIVE: 'portal.enum.active', EXPIRED: 'portal.enum.expired', SUSPENDED: 'portal.enum.suspended',
  APPROVED: 'portal.enum.approved', REJECTED: 'portal.enum.rejected',
};
const enumLabel = (value: any, t: Translator) => {
  const key = ENUM_KEYS[String(value || '').toUpperCase().replace(/[^A-Z0-9_]+/g, '_')];
  return key ? t(key) : String(value || '-').replaceAll('_', ' ');
};

const sessionStatusLabel = (value: any, t: Translator) => {
  const status = String(value || '').toUpperCase();
  if (!status || status === 'UNKNOWN') return t('portal.status.unknown');
  if (status === 'ONLINE') return t('portal.online');
  if (status === 'OFFLINE') return t('portal.offline');
  return status;
};

const quotaPeriodLabel = (value: any, t: Translator) => {
  const raw = String(value || '');
  const period = raw.toUpperCase();
  if (period.includes('30')) return t('portal.usage.period.rolling30');
  if (period.includes('MONTH')) return t('portal.usage.period.month');
  if (period.includes('WEEK')) return t('portal.usage.period.week');
  if (period.includes('DAY')) return t('portal.usage.period.day');
  return raw.replaceAll('_', ' ').trim() || t('portal.usage.period.unknown');
};

const validityLabel = (p: any, t: (key: string, vars?: Record<string, string | number>) => string) => {
  const unit = String(p?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
  const value = Math.max(1, Number(p?.validity_value || 1));
  if (unit === 'DAYS') return t('portal.plan.days', { value });
  if (unit === 'MONTHS') return t('portal.plan.months', { value });
  return t('portal.plan.calendarMonth');
};

const SECTION_COPY: Record<PortalTab, string> = {
  overview: 'portal.hero.subtitle',
  invoices: 'portal.section.invoices',
  payments: 'portal.section.payments',
  usage: 'portal.section.usage',
  tickets: 'portal.section.tickets',
  plans: 'portal.section.plans',
  documents: 'portal.section.documents',
  notifications: 'portal.section.notifications',
  speedtest: 'portal.section.speedtest',
  wifi: 'portal.section.wifi',
  ledger: 'portal.section.ledger',
  notices: 'portal.section.notices',
  movies: 'portal.section.movies',
  profile: 'portal.section.profile',
};

async function pfetch(path: string, opts: any = {}, token?: string) {
  const base = getApiBaseUrl();
  const res = await fetch(`${base}${path}`, {
    ...opts,
    cache: 'no-store',
    signal: (opts?.signal as AbortSignal) || (AbortSignal.timeout ? AbortSignal.timeout(15_000) : undefined),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error: any = new Error(data?.message || `Request failed (${res.status})`);
    error.status = res.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

function decodeJti(token: string | null) {
  if (!token) return '';
  try {
    const raw = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(raw.padEnd(Math.ceil(raw.length / 4) * 4, '='))).jti || '';
  } catch { return ''; }
}

export default function CustomerPortalPage() {
  const t = useT();
  const { language } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  const [token, setToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [login, setLogin] = useState({ id: '', password: '' });
  const [showLoginPw, setShowLoginPw] = useState(false);
  const [me, setMe] = useState<any>(null);
  const [brand, setBrand] = useState<any>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [invoiceDetails, setInvoiceDetails] = useState<Record<string, any>>({});
  const [expandedInvoice, setExpandedInvoice] = useState<string | null>(null);
  const [payments, setPayments] = useState<any[]>([]);
  const [gateways, setGateways] = useState<any[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [usage, setUsage] = useState<any>(null);
  const [ann, setAnn] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [planGateway, setPlanGateway] = useState('');
  const [documents, setDocuments] = useState<any[]>([]);
  const [reuploadFor, setReuploadFor] = useState<string | null>(null);
  const [docMeta, setDocMeta] = useState({ document_number: '', issuer: '', expires_at: '' });
  const [notifications, setNotifications] = useState<any>({ announcements: [], messages: [], marquee: [] });
  const [ledgerData, setLedgerData] = useState<any>(null);
  const [movieServers, setMovieServers] = useState<any[]>([]);
  const tab = portalTabFromPathname(pathname);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState<any>(null);
  const [wifi, setWifi] = useState({ device_id: '', ssid: '', password: '' });
  const [acs, setAcs] = useState<any>(null);
  const [profile, setProfile] = useState<any>({ phone: '', email: '', address: '' });
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm_password: '' });
  const [showPwFields, setShowPwFields] = useState(false);
  const [newTicket, setNewTicket] = useState({ subject: '', description: '', priority: 'MEDIUM', category: 'SUPPORT' });
  const [ticketDetail, setTicketDetail] = useState<any>(null);
  const [comment, setComment] = useState('');
  const [docType, setDocType] = useState('NID');
  const [liveData, setLiveData] = useState<any>(null);
  const [prefs, setPrefs] = useState<any>({ auto_pay_enabled: false, preferred_gateway: '' });
  const [liveHistory, setLiveHistory] = useState<any[]>([]);
  const [focusOpen, setFocusOpen] = useState(false);
  const [focusSamples, setFocusSamples] = useState<any[]>([]);
  const [focusWindow, setFocusWindow] = useState(60);
  const [focusPaused, setFocusPaused] = useState(false);
  const [focusError, setFocusError] = useState<string | null>(null);
  const focusInFlight = useRef(false);
  const [savedMethods, setSavedMethods] = useState<any[]>([]);
  const [newMethod, setNewMethod] = useState<any>({ gateway: '', label: '', masked_identifier: '', is_default: false });
  const [menuOpen, setMenuOpen] = useState(false);
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [checkout, setCheckout] = useState<any>(null);
  const [paymentStatus, setPaymentStatus] = useState<any>(null);
  const [polling, setPolling] = useState(false);
  const [sessions, setSessions] = useState<any[]>([]);
  const [dismissedAlerts, setDismissedAlerts] = useState<string[]>(() => {
    try { return typeof window !== 'undefined' ? JSON.parse(localStorage.getItem('portal_dismissed_alerts') || '[]') : []; }
    catch { return []; }
  });

  const currencySymbol = brand?.currency_symbol || '৳';
  const money = useCallback((v: any) => fmtMoney(v, currencySymbol), [currencySymbol]);

  useEffect(() => {
    const saved = localStorage.getItem('portal_token');
    if (saved) setToken(saved);
    const flash = sessionStorage.getItem('portal_flash_msg');
    if (flash) {
      sessionStorage.removeItem('portal_flash_msg');
      setMsg(flash);
    }
    setAuthReady(true);
    fetch(`${getApiBaseUrl()}/api/portal/brand`).then(r => r.json()).then(d => {
      const b = d?.brand || d;
      if (b?.company_name) setBrand(b);
    }).catch(() => {});
  }, []);

  const load = useCallback(async (tkn = token) => {
    if (!tkn) return;
    try {
      // /me is the only critical request: render as soon as it lands and let
      // optional panels fail independently instead of blocking the whole portal.
      const m = await pfetch('/api/portal/me', {}, tkn);
      setMe(m);
      if (m?.brand?.company_name) setBrand(m.brand);
      const s = m.subscriber || {};
      setProfile({ phone: s.phone || '', email: s.email || '', address: s.address || '' });
      const [inv, pay, gw, acsStatus, tix, usg, an, pkgs, docs, notifs, prefRes, liveRes, pmRes, sessRes, ledRes, movRes] = await Promise.all([
        pfetch('/api/portal/invoices', {}, tkn).catch(() => ({ data: [] })),
        pfetch('/api/portal/payments', {}, tkn).catch(() => ({ data: [] })),
        fetch(`${getApiBaseUrl()}/api/portal/gateways`).then(r => r.json()).catch(() => ({ data: [] })),
        pfetch('/api/portal/acs/status', {}, tkn).catch(() => ({ configured: false, reachable: false, devices: [] })),
        pfetch('/api/portal/tickets', {}, tkn).catch(() => ({ data: [] })),
        pfetch('/api/portal/usage', {}, tkn).catch(() => ({ sessions: [], daily: [], error: 'usage_unavailable' })),
        fetch(`${getApiBaseUrl()}/api/portal/announcements`).then(r => r.json()).catch(() => ({ data: [] })),
        pfetch('/api/portal/packages', {}, tkn).catch(() => ({ data: [] })),
        pfetch('/api/portal/documents', {}, tkn).catch(() => ({ data: [] })),
        pfetch('/api/portal/notifications', {}, tkn).catch(() => ({ announcements: [], messages: [] })),
        pfetch('/api/portal/preferences', {}, tkn).catch(() => ({ preferences: { auto_pay_enabled: false, preferred_gateway: '' } })),
        pfetch('/api/portal/live', {}, tkn).catch(() => ({ session: null, rate_available: false, error: 'live_unavailable' })),
        pfetch('/api/portal/payment-methods', {}, tkn).catch(() => ({ data: [] })),
        pfetch('/api/portal/sessions', {}, tkn).catch(() => ({ data: [], current_id: '' })),
        pfetch('/api/portal/ledger', {}, tkn).catch(() => ({ data: null })),
        pfetch('/api/portal/movie-servers', {}, tkn).catch(() => ({ data: [] })),
      ]);
      setInvoices(inv.data || []);
      setPayments(pay.data || []);
      const gwList = Array.isArray(gw?.data) ? gw.data : Array.isArray(gw) ? gw : [];
      // Never invent a gateway on the client: the server's public list decides
      // what can be used, and checkout fails closed when none is enabled.
      const validGateways = gwList.filter((x: any) => x && x.gateway);
      setGateways(validGateways);
      setAcs(acsStatus);
      setWifi(w => ({ ...w, device_id: w.device_id || acsStatus?.devices?.[0]?.genieacs_id || '' }));
      setTickets(tix.data || []);
      setUsage(usg);
      setAnn(an.data || []);
      setPackages(pkgs.data || []);
      setDocuments(docs.data || []);
      setNotifications(notifs || { announcements: [], messages: [] });
      const loadedPrefs = prefRes.preferences || { auto_pay_enabled: false, preferred_gateway: '' };
      setPrefs(loadedPrefs);
      setPlanGateway(curr => curr || (validGateways.some((g: any) => g.gateway === loadedPrefs.preferred_gateway) ? loadedPrefs.preferred_gateway : validGateways[0]?.gateway || ''));
      setLiveData(liveRes || null);
      setSavedMethods(pmRes.data || []);
      setSessions(sessRes.data || []);
      setLedgerData(ledRes?.data || null);
      setMovieServers(movRes?.data || []);
      if (liveRes.session) setLiveHistory(h => [...h.slice(-29), { t: Date.now(), rx: Number(liveRes.session.rx_bps || 0), tx: Number(liveRes.session.tx_bps || 0) }]);
    } catch (e: any) {
      setErr(e.message);
      if (e?.status === 401) {
        localStorage.removeItem('portal_token');
        setToken(null);
        setMe(null);
      }
    }
  }, [token]);

  useEffect(() => { if (token) void load(token); }, [token, load]);

  useEffect(() => {
    if (!token) return;
    const poll = async () => {
      try {
        const r = await pfetch('/api/portal/live', {}, token);
        const sess = r.session || null;
        setLiveData(r);
        if (sess) setLiveHistory(h => [...h.slice(-29), { t: Date.now(), rx: Number(sess.rx_bps || 0), tx: Number(sess.tx_bps || 0) }]);
      } catch { /* live polling is best-effort */ }
    };
    const iv = setInterval(poll, 15000);
    return () => clearInterval(iv);
  }, [token]);

  // Customer live-traffic popup: 1s focused SNMP samples for their own account.
  const focusPoll = useCallback(async () => {
    if (!token || focusInFlight.current) return;
    focusInFlight.current = true;
    try {
      const r = await pfetch('/api/portal/live/focus', { method: 'POST' }, token);
      if (r.ok) { setFocusSamples((s) => [...s.slice(-299), r]); setFocusError(null); }
    } catch (e: any) { setFocusError(e?.message || t('portal.live.unavailable')); }
    finally { focusInFlight.current = false; }
  }, [token, t]);

  useEffect(() => {
    if (!focusOpen || focusPaused || !token) return;
    void focusPoll();
    const iv = setInterval(() => { if (!document.hidden) void focusPoll(); }, 1000);
    return () => clearInterval(iv);
  }, [focusOpen, focusPaused, focusPoll, token]);

  useEffect(() => {
    if (!focusOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocusOpen(false); };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [focusOpen]);

  const focusView = useMemo(() => {
    const view = focusSamples.slice(-focusWindow);
    const stat = (key: string) => {
      const vals = view.map((s) => Number(s[key] || 0));
      return {
        peak: vals.length ? Math.max(...vals) : 0,
        avg: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0,
        now: vals.length ? vals[vals.length - 1] : 0,
      };
    };
    return { view, rx: stat('rx_bps'), tx: stat('tx_bps') };
  }, [focusSamples, focusWindow]);

  // Gateway callbacks hard-redirect to /portal. Read the reference but never
  // trust the query string as proof of payment — poll the authenticated API.
  useEffect(() => {
    if (!token) return;
    const q = new URLSearchParams(window.location.search);
    const ref = q.get('payment_ref') || q.get('paymentRef') || q.get('ref');
    const callbackStatus = String(q.get('status') || q.get('bkash') || '');
    const callbackMsg = q.get('message');
    if (!ref && !callbackStatus) return;
    if (ref) {
      setCheckout({
        payment_ref: ref,
        gateway: q.get('gateway') || (q.has('bkash') ? 'bkash' : 'gateway'),
        checkout_url: null,
        simulated: false,
        fromCallback: true,
        trx_id: q.get('trx_id') || q.get('trx') || q.get('trxID') || null,
      });
    }
    if (/fail|cancel|declined|error/i.test(callbackStatus)) {
      setErr(callbackMsg || t('portal.payment.callbackFailed', { status: callbackStatus }));
    }
    const clean = new URL(window.location.href);
    ['payment_ref', 'paymentRef', 'ref', 'status', 'trx_id', 'trx', 'trxID', 'gateway', 'bkash', 'message', 'paymentID'].forEach(k => clean.searchParams.delete(k));
    window.history.replaceState({}, '', `${clean.pathname}${clean.search}${clean.hash}`);
  }, [token, t]);

  useEffect(() => {
    const ref = checkout?.payment_ref;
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
        const r = await pfetch(`/api/portal/payments/${encodeURIComponent(ref)}`, {}, token);
        if (done) return;
        setPaymentStatus(r);
        setErr(null);
        const st = String(r?.payment?.status || '').toUpperCase();
        const ns = String(r?.subscriber?.normalized_state || '').toUpperCase();
        if (st === 'COMPLETED' || st === 'FAILED') {
          finish();
          await load(token);
          if (st === 'COMPLETED') {
            setMsg(ns === 'ACTIVE'
              ? t('portal.payment.restored', { date: fmtDate(r?.subscriber?.expiry_date, language) })
              : t('portal.payment.pendingState', { state: ns || r?.subscriber?.status || 'PENDING' }));
          } else {
            setErr(t('portal.payment.failed', { status: st.toLowerCase(), trx: r?.payment?.trx_id || '' }));
          }
          return;
        }
      } catch (e: any) {
        if (!done) setErr(t('portal.payment.checkError', { message: e.message }));
      }
      if (attempts >= 60) {
        finish();
        setErr(`${t('portal.payment.stillPending', { ref })} ${t('portal.payment.stillPendingHint')}`);
      }
    };
    void poll();
    timer = setInterval(poll, 4000);
    const onFocus = () => { void poll(); };
    window.addEventListener('focus', onFocus);
    return () => { done = true; if (timer) clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [checkout?.payment_ref, token, load, language, t]);

  const doLogin = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await pfetch('/api/portal/login', { method: 'POST', body: JSON.stringify({ client_code: login.id, username: login.id, phone: login.id, password: login.password }) });
      localStorage.setItem('portal_token', r.token);
      setToken(r.token);
      setMsg(t('portal.loggedIn'));
      setErr(null);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const logout = () => {
    const current = token;
    localStorage.removeItem('portal_token');
    setToken(null); setMe(null); setMenuOpen(false); setCheckout(null); setPaymentStatus(null);
    router.replace('/portal');
    if (current) void pfetch('/api/portal/logout', { method: 'POST' }, current).catch(() => {});
  };

  const startCheckout = async (path: string, body: any, meta: any) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null); setPaymentStatus(null);
    try {
      const r = await pfetch(path, { method: 'POST', body: JSON.stringify(body) }, token);
      const url = r.paymentUrl || r.url || r.checkout?.paymentUrl || r.checkout?.url || r.checkout_url || null;
      const ref = r.payment_ref || r.checkout?.payment_ref;
      if (!ref) throw new Error(t('portal.payment.noReference'));
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
      setCheckout({ ...meta, payment_ref: ref, gateway: body.gateway || meta.gateway || '', checkout_url: url, simulated: !!r.simulated });
      setMsg(r.simulated
        ? t('portal.payment.sandbox', { label: meta.label || 'payment', ref })
        : t('portal.payment.opened', { label: meta.label || 'payment', ref }));
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const payInvoice = async (inv: any, gateway: string) => startCheckout(
    '/api/portal/payments/checkout',
    { invoice_id: inv.id, gateway, amount: inv.due_amount || inv.total_amount, return_url: '/portal' },
    { label: `${t('portal.invoices.invoice')} ${inv.invoice_number}`, purpose: 'INVOICE_PAYMENT' },
  );

  const payAdvance = async (gateway: string) => {
    const amount = Number(advanceAmount);
    if (!(amount > 0)) { setErr(t('portal.invoices.invalidAmount')); return; }
    await startCheckout(
      '/api/portal/payments/checkout',
      { gateway, amount, return_url: '/portal', metadata: { type: 'ADVANCE_PAYMENT' } },
      { label: t('portal.invoices.advanceLabel', { amount: money(amount) }), purpose: 'ADVANCE_PAYMENT' },
    );
    setAdvanceAmount('');
  };

  const buyPackage = async (pkg: any) => {
    const enabledPreferred = prefs.preferred_gateway && gateways.some(g => g.gateway === prefs.preferred_gateway) ? prefs.preferred_gateway : '';
    const gw = (planGateway && gateways.some(g => g.gateway === planGateway) ? planGateway : '') || enabledPreferred || gateways[0]?.gateway;
    if (!gw) { setErr(t('portal.noGateway')); return; }
    await startCheckout(
      `/api/portal/packages/${encodeURIComponent(pkg.id)}/checkout`,
      { gateway: gw, return_url: '/portal' },
      { label: t('portal.plans.packageLabel', { name: pkg.name }), purpose: 'PACKAGE_PURCHASE', package_name: pkg.name },
    );
  };

  const recheckCheckout = async (ref?: string) => {
    const targetRef = ref || checkout?.payment_ref;
    if (!token || !targetRef) return;
    try {
      const r = await pfetch(`/api/portal/payments/${encodeURIComponent(targetRef)}`, {}, token);
      setPaymentStatus(r);
      setErr(null);
      const st = String(r?.payment?.status || '').toUpperCase();
      const ns = String(r?.subscriber?.normalized_state || '').toUpperCase();
      if (st === 'COMPLETED') {
        // The checkout card already renders the completion message.
        await load(token);
      } else if (st === 'FAILED') {
        await load(token);
        setErr(t('portal.payment.failed', { status: st.toLowerCase(), trx: r?.payment?.trx_id ? ` (${r.payment.trx_id})` : '' }));
      }
    } catch (e: any) { setErr(t('portal.payment.checkError', { message: e.message })); }
  };

  const toggleInvoiceDetail = async (invoiceId: string) => {
    if (expandedInvoice === invoiceId) { setExpandedInvoice(null); return; }
    setExpandedInvoice(invoiceId);
    if (!token || invoiceDetails[invoiceId]) return;
    try {
      const r = await pfetch(`/api/portal/invoices/${encodeURIComponent(invoiceId)}`, {}, token);
      const invData = r?.invoice || (r?.items ? r : null);
      if (invData) {
        setInvoiceDetails(prev => ({ ...prev, [invoiceId]: invData }));
      }
    } catch (e: any) { setErr(e.message); }
  };

  const runSpeedtest = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setSpeed(null);
    const mapSpeedErr = (status: number) => {
      if (status === 429) return t('portal.speedtest.rateLimited');
      if (status === 401) return t('portal.speedtest.authError');
      return t('portal.speedtest.failed');
    };
    try {
      const base = getApiBaseUrl();
      const headers = { Authorization: `Bearer ${token}` };
      const t1 = performance.now();
      const dl = await fetch(`${base}/api/portal/speedtest/download?cb=${Date.now()}`, { cache: 'no-store', headers });
      if (!dl.ok) throw new Error(mapSpeedErr(dl.status));
      const buf = await dl.arrayBuffer();
      const t2 = performance.now();
      const downMbps = ((buf.byteLength * 8) / Math.max(0.001, (t2 - t1) / 1000)) / 1e6;
      const upData = new Uint8Array(1024 * 1024);
      const t3 = performance.now();
      const up = await fetch(`${base}/api/portal/speedtest/upload?cb=${Date.now()}`, { method: 'POST', body: upData, headers: { 'Content-Type': 'application/octet-stream', ...headers } });
      if (!up.ok) throw new Error(mapSpeedErr(up.status));
      const t4 = performance.now();
      const upMbps = ((upData.byteLength * 8) / Math.max(0.001, (t4 - t3) / 1000)) / 1e6;
      const pings: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        const pingStart = performance.now();
        const pingRes = await fetch(`${base}/api/health`, { cache: 'no-store' });
        if (pingRes.ok) pings.push(performance.now() - pingStart);
      }
      if (!pings.length) throw new Error(t('portal.speedtest.failed'));
      pings.sort((a, b) => a - b);
      const medianPing = pings[Math.floor(pings.length / 2)];
      setSpeed({
        downMbps: +downMbps.toFixed(2), upMbps: +upMbps.toFixed(2), pingMs: +medianPing.toFixed(1),
        at: fmtDateTime(Date.now(), language),
      });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const saveWifi = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      if (!token) throw new Error(t('portal.sessionExpired'));
      await pfetch('/api/portal/acs/wifi', { method: 'POST', body: JSON.stringify(wifi) }, token);
      setWifi(w => ({ ...w, password: '' }));
      setMsg(t('portal.wifi.submitted'));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const saveProfile = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch('/api/portal/profile', { method: 'PUT', body: JSON.stringify(profile) }, token);
      setMsg(t('portal.profile.saved'));
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const changePassword = async () => {
    if (!token) return;
    if (pw.new_password !== pw.confirm_password) {
      setErr(t('portal.profile.passwordMismatch'));
      return;
    }
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch('/api/portal/change-password', { method: 'POST', body: JSON.stringify({ current_password: pw.current_password, new_password: pw.new_password }) }, token);
      setPw({ current_password: '', new_password: '', confirm_password: '' });
      const notice = t('portal.profile.passwordChanged');
      sessionStorage.setItem('portal_flash_msg', notice);
      localStorage.removeItem('portal_token');
      setToken(null); setMe(null);
      setMsg(notice);
      router.replace('/portal');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const revokeSession = async (id: string) => {
    if (!token) return;
    if (id === decodeJti(token)) return logout();
    setBusy(true); setErr(null);
    try {
      await pfetch(`/api/portal/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }, token);
      await load(token);
      setMsg(t('portal.profile.sessionRevoked'));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const revokeOtherSessions = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch('/api/portal/sessions/revoke-others', { method: 'POST' }, token);
      await load(token);
      setMsg(t('portal.profile.othersRevoked'));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const createTicket = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch('/api/portal/tickets', { method: 'POST', body: JSON.stringify({ ...newTicket, subject: newTicket.subject.trim(), description: newTicket.description.trim() }) }, token);
      setMsg(t('portal.tickets.submitted'));
      setNewTicket({ subject: '', description: '', priority: 'MEDIUM', category: 'SUPPORT' });
      await load(token);
      navigateTab('tickets');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const openTicket = async (id: string) => {
    if (!token) return;
    try { const r = await pfetch(`/api/portal/tickets/${id}`, {}, token); setTicketDetail(r.data); }
    catch (e: any) { setErr(e.message); }
  };

  const addComment = async () => {
    if (!token || !ticketDetail || !comment.trim()) return;
    setBusy(true);
    try {
      await pfetch(`/api/portal/tickets/${ticketDetail.id}/comments`, { method: 'POST', body: JSON.stringify({ body: comment.trim() }) }, token);
      setComment('');
      await openTicket(ticketDetail.id);
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const requestPlan = async (pkg: any) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch('/api/portal/package-request', { method: 'POST', body: JSON.stringify({ package_id: pkg.id, package_name: pkg.name }) }, token);
      setMsg(t('portal.plans.requested', { name: pkg.name }));
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const uploadDoc = async (file: File) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('doc_type', docType);
      if (reuploadFor) fd.append('reupload_of', reuploadFor);
      if (docMeta.document_number.trim()) fd.append('document_number', docMeta.document_number.trim());
      if (docMeta.issuer.trim()) fd.append('issuer', docMeta.issuer.trim());
      if (docMeta.expires_at) fd.append('expires_at', docMeta.expires_at);
      const res = await fetch(`${getApiBaseUrl()}/api/portal/documents`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.message || t('portal.documents.uploadFailed'));
      setMsg(reuploadFor ? t('portal.documents.replacementDone') : t('portal.documents.uploadDone'));
      setReuploadFor(null);
      setDocMeta({ document_number: '', issuer: '', expires_at: '' });
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const openDocument = async (url: string, fallbackName = 'document') => {
    try {
      const res = await fetch(`${getApiBaseUrl()}${url}`, { headers: { Authorization: `Bearer ${token || ''}` } });
      if (!res.ok) throw new Error(t('portal.documents.openFailed'));
      const objectUrl = URL.createObjectURL(await res.blob());
      const win = window.open(objectUrl, '_blank', 'noopener,noreferrer');
      if (!win) {
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = fallbackName;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (e: any) { setErr(e.message); }
  };

  const savePrefs = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await pfetch('/api/portal/preferences', { method: 'PUT', body: JSON.stringify(prefs) }, token);
      setPrefs(r.preferences || prefs);
      setMsg(t('portal.profile.prefsSaved'));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const addPaymentMethod = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const gw = newMethod.gateway || prefs.preferred_gateway || gateways[0]?.gateway || '';
      await pfetch('/api/portal/payment-methods', { method: 'POST', body: JSON.stringify({ ...newMethod, gateway: gw }) }, token);
      setNewMethod({ gateway: '', label: '', masked_identifier: '', is_default: false });
      setMsg(t('portal.profile.methodSaved'));
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const setDefaultPaymentMethod = async (id: string) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await pfetch(`/api/portal/payment-methods/${encodeURIComponent(id)}/default`, { method: 'PATCH' }, token);
      setMsg(t('portal.profile.defaultUpdated'));
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const removePaymentMethod = async (id: string) => {
    if (!token) return;
    setBusy(true); setErr(null);
    try {
      await pfetch(`/api/portal/payment-methods/${id}`, { method: 'DELETE' }, token);
      await load(token);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const brandName = brand?.company_name || 'IzanDesk';
  const brandInitial = String(brandName).trim()[0]?.toUpperCase() || 'I';

  if (!authReady || (token && !me && !err)) {
    return (
      <div className={`min-h-screen ${styles.loginPage} flex items-center justify-center p-6`}>
        <div className={styles.loginCard} role="status" aria-live="polite">
          <div className={styles.loginCardMark}>{brandInitial}</div>
          <p className="text-sm text-muted-foreground text-center mt-2">{t('portal.loading')}</p>
        </div>
      </div>
    );
  }

  if (token && !me && err) {
    return (
      <div className={`min-h-screen ${styles.loginPage} flex items-center justify-center p-6`}>
        <div className={`${styles.loginCard} max-w-md`} role="alert">
          <div className="text-lg font-bold">{t('portal.loadFailed.title')}</div>
          <p className="text-sm text-muted-foreground mt-2">{err}</p>
          <p className="text-xs text-muted-foreground mt-1">{t('portal.loadFailed.hint')}</p>
          <div className="flex gap-2 mt-4">
            <button type="button" onClick={() => { setErr(null); void load(token); }} className="btn btn-primary btn-sm">{t('portal.refresh')}</button>
            <button type="button" onClick={logout} className="btn btn-outline btn-sm">{t('portal.logout')}</button>
          </div>
        </div>
      </div>
    );
  }

  if (!token || !me) {
    return (
      <div className={`min-h-screen ${styles.loginPage}`}>
        <div className={styles.loginGrid}>
          <section className={styles.loginStory} aria-label={t('portal.login.kicker')}>
            <div className={styles.loginStoryTop}>
              <div className={styles.loginBrand}>
                <span className={styles.loginMark}>{brand?.logo_url ? <img src={brand.logo_url} alt={brandName} className="w-full h-full object-contain rounded" /> : brandInitial}</span>
                <span>{brandName}</span>
              </div>
              <h2 className={styles.loginHeadline}>{t('portal.login.headline')}</h2>
              <p className={styles.loginLead}>{t('portal.login.lead')}</p>
            </div>
            <div className={styles.loginStoryBottom}>
              <div className={styles.loginPoints}>
                {['portal.login.point1', 'portal.login.point2', 'portal.login.point3'].map((key) => (
                  <div key={key} className={styles.loginPoint}>
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                    <span>{t(key)}</span>
                  </div>
                ))}
              </div>
              <div className={styles.loginStoryFoot}><ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />{t('portal.login.secured')}</div>
            </div>
          </section>

          <div className={styles.loginCard}>
            <div className={styles.loginCardTop}><LanguageToggle /></div>
            <div className={styles.loginCardMark}>{brandInitial}</div>
            <h1 className={styles.loginCardTitle}>{t('portal.title')}</h1>
            <p className={styles.loginCardSubtitle}>{t('portal.subtitle')}</p>
            {err && <div className="alert alert-danger" role="alert">{err}</div>}
            {msg && <div className="alert alert-success" role="status">{msg}</div>}
            <form className={styles.loginForm} onSubmit={(e) => { e.preventDefault(); void doLogin(); }}>
              <label className="block" htmlFor="portal-login-id">
                <span className={styles.fieldLabel}>{t('portal.login.id')}</span>
                <input id="portal-login-id" className={styles.fieldInput} autoComplete="username" value={login.id} onChange={e => setLogin({ ...login, id: e.target.value })} />
              </label>
              <label className="block" htmlFor="portal-login-password">
                <span className={styles.fieldLabel}>{t('portal.login.password')}</span>
                <div className="relative flex items-center">
                  <input id="portal-login-password" type={showLoginPw ? 'text' : 'password'} className={`${styles.fieldInput} pr-10`} autoComplete="current-password" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })} />
                  <button type="button" onClick={() => setShowLoginPw(v => !v)} aria-label={t(showLoginPw ? 'portal.login.hidePassword' : 'portal.login.showPassword')} className="absolute right-2.5 text-muted-foreground hover:text-foreground p-1">
                    {showLoginPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>
              <div className="flex justify-end">
                <Link href="/forgot-password" className="text-xs text-primary hover:underline">{t('portal.login.forgotPassword')}</Link>
              </div>
              <button type="submit" disabled={busy} className={styles.loginButton}>
                {busy ? t('portal.login.busy') : t('portal.login.button')}
              </button>
            </form>
            <div className={styles.secureNote}>
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-info" aria-hidden="true" />
              <span>{t('portal.login.note')}</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const sub = me.subscriber || {};
  const sess = liveData?.session || me.session || null;
  const liveRateUnavailable = !!(liveData?.error || liveData?.rate_available === false);
  const isOnline = String(sess?.status || '').toUpperCase() === 'ONLINE';
  const normalizedState = String(me.normalized_state || sub.normalized_state || sub.status || 'PENDING').toUpperCase();
  const expiryDate = me.expiry_date || sub.expiry_date || null;
  const daysRemaining = me.days_remaining ?? sub.days_remaining ?? null;
  const needsRenewal = ['EXPIRED', 'GRACE', 'SUSPENDED'].includes(normalizedState);
  const renewSoon = normalizedState === 'WARNING' || (typeof daysRemaining === 'number' && daysRemaining <= 7);
  const stateTone = normalizedState === 'ACTIVE' ? 'badge-success'
    : ['EXPIRED', 'SUSPENDED'].includes(normalizedState) ? 'badge-danger'
      : normalizedState === 'PENDING' ? 'badge-secondary' : 'badge-warning';
  const stateAction = normalizedState === 'ACTIVE'
    ? t('portal.state.active')
    : needsRenewal
      ? t('portal.state.renewal')
      : renewSoon
        ? t('portal.state.soon')
        : normalizedState === 'PENDING'
          ? t('portal.state.pending')
          : t('portal.state.default');

  const expiryMs = expiryDate ? new Date(expiryDate).getTime() : NaN;
  const hoursLeft = (!needsRenewal && Number.isFinite(expiryMs) && expiryMs > Date.now())
    ? Math.floor(((expiryMs - Date.now()) % 86400000) / 3600000)
    : 0;
  const isTerminated = normalizedState === 'TERMINATED' || String(sub.status || '').toUpperCase() === 'TERMINATED';
  const advanceCredit = Number(me.advance_credit ?? sub.advance_credit ?? 0);
  const displayAnnouncements = (Array.isArray(notifications?.announcements) && notifications.announcements.length ? notifications.announcements : ann) as any[];
  const validityCycleDays = (() => {
    const unit = String(packages.find(p => p.name === sub.package_name)?.validity_unit || me.package?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
    const value = Math.max(1, Number(packages.find(p => p.name === sub.package_name)?.validity_value || me.package?.validity_value || 1));
    return unit === 'DAYS' ? value : value * 30;
  })();
  const validityProgress = Number.isFinite(expiryMs)
    ? Math.min(100, Math.max(0, 100 - (Math.max(0, expiryMs - Date.now()) / (validityCycleDays * 86400000)) * 100))
    : 0;

  const usageDaily = Array.isArray(usage?.daily) ? usage.daily : [];
  const usageUnavailable = !!usage?.error;
  const monthUsage = usageDaily.reduce((a: any, d: any) => ({
    rx: a.rx + Number(d.rx_bytes || 0), tx: a.tx + Number(d.tx_bytes || 0), sec: a.sec + Number(d.session_seconds || 0),
  }), { rx: 0, tx: 0, sec: 0 });
  // /api/portal/usage returns daily rows oldest → newest, so the last seven are
  // the newest seven and keep that left-to-right order in the chart.
  const chartDays = usageDaily.slice(-7);
  const chartUsage = chartDays.reduce((a: any, d: any) => ({
    rx: a.rx + Number(d.rx_bytes || 0), tx: a.tx + Number(d.tx_bytes || 0),
  }), { rx: 0, tx: 0 });
  const chartMax = Math.max(1, ...chartDays.map((d: any) => Number(d.rx_bytes || 0) + Number(d.tx_bytes || 0)));

  const quota = me.quota || null;
  const quotaUnavailable = !!(me.quota_error || quota?.error || quota?.quota_error);
  const quotaExempt = !!quota?.exempt;
  const quotaThrottled = !quotaExempt && !!(quota?.throttled || sub.fup_exceeded);

  const rawAlerts: Array<{ id: string; tone: string; title: string; body: string; tab: PortalTab; cta: string }> = [];
  if (needsRenewal) rawAlerts.push({ id: 'renewal', tone: 'danger', title: t('portal.alert.renewal.title'), body: t('portal.state.renewal'), tab: 'plans', cta: t('portal.viewPlans') });
  else if (daysRemaining !== null && daysRemaining <= 7) rawAlerts.push({ id: 'soon', tone: 'warning', title: t('portal.alert.soon.title'), body: t('portal.state.soon'), tab: 'plans', cta: t('portal.viewPlans') });
  if (Number(sub.current_due || 0) > 0) rawAlerts.push({ id: 'due', tone: 'warning', title: t('portal.alert.due.title'), body: t('portal.alert.due.body', { amount: money(sub.current_due) }), tab: 'invoices', cta: t('portal.payNow') });
  if (quota && !quota.error && !quota.quota_error && !quota.exempt && !me.quota_error && (quota.over_cap || Number(quota.percent || 0) >= 80)) rawAlerts.push({ id: 'fup', tone: 'warning', title: t('portal.alert.fup.title'), body: t('portal.alert.fup.body', { percent: Number(quota.percent || 0).toFixed(1) }), tab: 'usage', cta: t('portal.usage') });
  if (documents.some((d: any) => ['REJECTED', 'RESUBMISSION_REQUIRED', 'EXPIRED'].includes(String(d.status)))) rawAlerts.push({ id: 'kyc', tone: 'warning', title: t('portal.alert.kyc.title'), body: t('portal.alert.kyc.body'), tab: 'documents', cta: t('portal.documents') });
  if (checkout && String(paymentStatus?.payment?.status || 'PENDING').toUpperCase() === 'PENDING') rawAlerts.push({ id: 'payment', tone: 'info', title: t('portal.alert.payment.title'), body: t('portal.alert.payment.body', { ref: checkout.payment_ref }), tab: 'payments', cta: t('portal.payments') });
  if (acs?.configured && !acs?.reachable && acs?.devices?.length) rawAlerts.push({ id: 'acs', tone: 'info', title: t('portal.alert.acs.title'), body: t('portal.alert.acs.body'), tab: 'wifi', cta: t('portal.wifi') });
  const alerts = rawAlerts.filter(a => !dismissedAlerts.includes(a.id));

  const tabs: Array<[PortalTab, string, any]> = [
    ['overview', t('portal.overview'), Wifi],
    ['invoices', t('portal.invoices'), Receipt],
    ['payments', t('portal.payments'), CreditCard],
    ['usage', t('portal.usage'), BarChart3],
    ['tickets', t('portal.tickets'), LifeBuoy],
    ['plans', t('portal.plans'), Package],
    ['documents', t('portal.documents'), FileText],
    ['notifications', t('portal.notifications'), Bell],
    ['speedtest', t('portal.speedtest'), Gauge],
    ['wifi', t('portal.wifi'), Wifi],
    ['ledger', t('portal.ledger'), BookOpen],
    ['notices', t('portal.notices'), Megaphone],
    ['movies', t('portal.movies'), Clapperboard],
    ['profile', t('portal.profile'), User],
  ];
  const current = tabs.find(([key]) => key === tab) || tabs[0];
  const sectionTitle = tab === 'invoices' ? t('portal.payNow') : current[1];
  const sectionSubtitle = t(SECTION_COPY[tab]);
  const currentId = decodeJti(token);
  const navigateTab = (k: PortalTab) => {
    setMenuOpen(false);
    if (k === 'tickets') setTicketDetail(null);
    if (k === 'wifi' && !wifi.device_id && acs?.devices?.length) setWifi(w => ({ ...w, device_id: acs.devices[0].genieacs_id }));
    const href = portalHref(k);
    if (pathname !== href) router.push(href);
  };

  const openFocus = () => {
    setFocusSamples([]);
    setFocusError(null);
    setFocusPaused(false);
    setMenuOpen(false);
    setFocusOpen(true);
  };

  const initials = String(sub.full_name || 'IZ').trim().split(/\s+/).slice(0, 2).map((part: string) => part[0] || '').join('').toUpperCase() || 'IZ';

  const navGroups: Array<{ label: string; items: Array<[PortalTab, string, any]> }> = [
    { label: t('portal.nav.service'), items: [['overview', t('portal.overview'), Wifi], ['usage', t('portal.usage'), BarChart3], ['speedtest', t('portal.speedtest'), Gauge], ['wifi', t('portal.wifi'), MonitorSmartphone]] },
    { label: t('portal.nav.billing'), items: [['invoices', t('portal.invoices'), Receipt], ['payments', t('portal.payments'), CreditCard], ['ledger', t('portal.ledger'), BookOpen], ['plans', t('portal.plans'), Package]] },
    { label: t('portal.nav.account'), items: [['tickets', t('portal.tickets'), LifeBuoy], ['documents', t('portal.documents'), FileText], ['notifications', t('portal.notifications'), Bell], ['notices', t('portal.notices'), Megaphone], ['movies', t('portal.movies'), Clapperboard], ['profile', t('portal.profile'), User]] },
  ];

  const dockItems: Array<[PortalTab, string, any]> = [
    ['overview', t('portal.overview'), Wifi],
    ['invoices', t('portal.invoices'), CreditCard],
    ['plans', t('portal.plans'), Package],
    ['usage', t('portal.usage'), BarChart3],
  ];

  const renderNavButton = ([key, label, Icon]: [PortalTab, string, any]) => (
    <button key={key} type="button" onClick={() => navigateTab(key)} aria-current={tab === key ? 'page' : undefined}
      className={`${styles.navItem} ${tab === key ? styles.navItemActive : ''}`}>
      <Icon className="w-4 h-4" aria-hidden="true" />
      <span>{label}</span>
      {tab === key && <span className={styles.navDot} aria-hidden="true" />}
    </button>
  );

  const renderDockButton = ([key, label, Icon]: [PortalTab, string, any]) => (
    <button key={key} type="button" onClick={() => navigateTab(key)} aria-current={tab === key ? 'page' : undefined}
      className={`${styles.dockItem} ${tab === key ? styles.dockItemActive : ''}`}>
      <Icon className="w-4 h-4" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <div className={styles.topbarBrand}>
            <span className={styles.mark}>{brand?.logo_url ? <img src={brand.logo_url} alt={brandName} className="w-full h-full object-contain rounded" /> : brandInitial}</span>
            <span className={styles.brandCopy}>
              <strong>{brand?.company_name ? brandName : t('portal.customerPortal')}</strong>
              <small>{sub.client_code}</small>
            </span>
          </div>
          <div className={styles.topbarCenter}>
            <span className={styles.crumb}>{t('portal.selfCare')}</span>
            <span className={styles.crumbDot}>•</span>
            <span className={styles.crumbStrong}>{current[1]}</span>
          </div>
          <div className={styles.topActions}>
            <span className={`${styles.livePill} ${isOnline ? styles.liveOn : ''}`}>{isOnline ? t('portal.online') : t('portal.offline')}</span>
            <LanguageToggle />
            <button type="button" onClick={() => void load(token)} aria-label={t('portal.refresh')} className={styles.iconButton}><RefreshCw className="w-4 h-4" /></button>
            <button type="button" onClick={logout} aria-label={t('portal.logout')} className={styles.iconButton}><LogOut className="w-4 h-4" /></button>
          </div>
        </div>
      </header>

      <div className={styles.layout}>
        <aside className={styles.rail}>
          <div className={styles.railHead}>
            <span className={styles.markLarge}>{brand?.logo_url ? <img src={brand.logo_url} alt={brandName} className="w-full h-full object-contain rounded" /> : brandInitial}</span>
            <div><strong>{brandName}</strong><small>{t('portal.selfCare')}</small></div>
          </div>
          <div className={styles.railProfile}>
            <span className={styles.profileAvatar}>{initials}</span>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{sub.full_name}</div>
              <div className="truncate text-[11px] text-muted-foreground">{sub.client_code} • {sub.username || '-'}</div>
            </div>
          </div>
          <nav className={styles.railNav} aria-label={t('portal.nav')}>
            {navGroups.map(group => (
              <div key={group.label} className={styles.navGroup}>
                <div className={styles.navLabel}>{group.label}</div>
                {group.items.map(renderNavButton)}
              </div>
            ))}
            <button type="button" onClick={openFocus} data-testid="portal-live-nav"
              className={`${styles.navItem} ${focusOpen ? styles.navItemActive : ''}`}>
              <Activity className="w-4 h-4" aria-hidden="true" />
              <span>{t('portal.overview.liveTraffic')}</span>
              {focusOpen && <span className={styles.navDot} aria-hidden="true" />}
            </button>
          </nav>
          <div className={styles.railFooter}>
            <button type="button" onClick={() => void load(token)} className={styles.railAction}><RefreshCw className="w-4 h-4" />{t('portal.refresh')}</button>
            <button type="button" onClick={logout} className={styles.railAction}><LogOut className="w-4 h-4" />{t('portal.logout')}</button>
          </div>
        </aside>

        <main className={styles.main}>
          <div className={styles.content}>
            {err && <div className="alert alert-danger" role="alert">{err}</div>}
            {msg && <div className="alert alert-success" role="status">{msg}</div>}

            <div className={styles.greeting}>
              <div>
                <span className={styles.eyebrow}>{t('portal.selfCare')} · {current[1]}</span>
                <h1 className={styles.greetingTitle}>{tab === 'overview' ? t('portal.welcome', { name: sub.full_name, code: sub.client_code }) : sectionTitle}</h1>
                <p className={styles.greetingText}>{sectionSubtitle}</p>
              </div>
              <div className={styles.greetingMeta}>
                <span className={`badge ${stateTone}`}>{enumLabel(normalizedState, t)}</span>
                <span className={styles.connectionChip}>{isOnline ? t('portal.online') : t('portal.offline')}</span>
              </div>
            </div>

            {tab === 'overview' && (
            <section className={styles.hero} data-testid="portal-status-banner" aria-label={t('portal.subscriptionStatus')}>
              <div className={styles.heroMain}>
                <div className={styles.heroEyebrow}>
                  <span className={styles.statusPill}>{enumLabel(normalizedState, t)}</span>
                  <span>{t('portal.subscriptionStatus')}</span>
                </div>
                <h2 className={styles.heroTitle}>{sub.package_name || t('portal.stat.package')}</h2>
                <div className={styles.heroMeta}>
                  <span>{t('portal.expiry')} <b>{fmtDate(expiryDate, language)}</b></span>
                  {Number.isFinite(expiryMs) && !needsRenewal && !isTerminated && expiryMs > Date.now() && (
                    <span className={styles.statusPill}>{t('portal.validity.countdown', { days: daysRemaining ?? 0, hours: hoursLeft })}</span>
                  )}
                  {daysRemaining !== null && <span>{daysRemaining > 0 ? t('portal.daysRemaining', { days: daysRemaining }) : t('portal.noDaysRemaining')}</span>}
                </div>
                <p className={styles.heroNote}>{isTerminated ? t('portal.plans.terminated') : stateAction}</p>
                <div className={styles.heroActions}>
                  <button type="button" onClick={() => navigateTab('invoices')} className={styles.heroSecondary}><CreditCard className="w-4 h-4" />{t('portal.payNow')}</button>
                  <button type="button" onClick={() => navigateTab('plans')} className={styles.heroPrimary} data-testid="portal-buy-cta"><Package className="w-4 h-4" />{needsRenewal ? t('portal.buyRenew') : t('portal.viewPlans')}</button>
                </div>
              </div>
              <div className={styles.heroAside}>
                <div className={styles.heroAsideTop}>
                  <span className={styles.heroAsideLabel}>{t('portal.validity.progress')}</span>
                  <span className={styles.heroPercent}>{Math.round(validityProgress)}%</span>
                </div>
                <div className={styles.heroMeter} role="progressbar" aria-valuenow={Math.round(validityProgress)} aria-valuemin={0} aria-valuemax={100} aria-label={t('portal.validity.progress')}>
                  <div className={styles.heroMeterFill} style={{ width: `${validityProgress}%` }} />
                </div>
                <div className={styles.heroCountdown}>{sub.bandwidth_mbps ? `${sub.bandwidth_mbps} ${t('portal.units.mbps')} • ` : ''}{sub.connection_type || '-'}</div>
              </div>
            </section>
            )}

            {tab === 'overview' && Array.isArray(notifications?.marquee) && notifications.marquee.length > 0 && (
              <div className="card px-4 py-2.5 mb-4 overflow-hidden" role="marquee" aria-label={t('portal.notices')}>
                <div className="flex gap-10 whitespace-nowrap overflow-x-auto text-sm">
                  {notifications.marquee.map((m: any, i: number) => (
                    <span key={m.id || i} className="inline-flex items-center gap-2 shrink-0"><Megaphone className="w-3.5 h-3.5 text-warning" /><b>{m.title}:</b><span className="text-muted-foreground">{m.body}</span></span>
                  ))}
                </div>
              </div>
            )}

            {tab === 'overview' && (<>
            {!gateways.length && <div className="alert alert-warning" data-testid="portal-no-gateway" role="status">{t('portal.noGateway')}</div>}

            {!!alerts.length && <section className={styles.alertStack} aria-label={t('portal.alerts.title')}>
              {alerts.map(a => (
                <div key={a.id} className={`${styles.alertCard} ${a.tone === 'danger' ? styles.alertDanger : a.tone === 'info' ? styles.alertInfo : ''}`}>
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  <div className={styles.alertBody}>
                    <div className={styles.alertTitle}>{a.title}</div>
                    <div className={styles.alertText}>{a.body}</div>
                  </div>
                  <div className={styles.alertActions}>
                    <button type="button" onClick={() => navigateTab(a.tab)} className="btn btn-outline btn-sm inline-flex items-center gap-1">{a.cta}<ArrowRight className="w-3 h-3" /></button>
                    <button type="button" onClick={() => setDismissedAlerts((d) => {
                      const next = [...d, a.id];
                      try { localStorage.setItem('portal_dismissed_alerts', JSON.stringify(next)); } catch {}
                      return next;
                    })} aria-label={t('portal.dismiss')} className={styles.iconButton}><X className="w-4 h-4" /></button>
                  </div>
                </div>
              ))}
            </section>}
            </>)}

            {checkout && <div className={styles.checkoutCard} data-testid="portal-payment-status">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="font-bold">{paymentStatus ? t('portal.payment.update') : t('portal.payment.submitted')}</div>
                  <div className="text-sm">{t('portal.payment.reference')} <b>{checkout.payment_ref}</b>{checkout.package_name ? ` • ${checkout.package_name}` : ''}{checkout.gateway ? ` • ${String(checkout.gateway).toUpperCase()}` : ''}{checkout.simulated || checkout.fromCallback && /sandbox/i.test(String(checkout.gateway)) ? ' • SANDBOX' : ''}</div>
                  {paymentStatus?.payment && <div className="text-xs text-muted-foreground">{String(paymentStatus.payment.status)} • {money(paymentStatus.payment.amount)} • {String(paymentStatus.payment.purpose || '').replaceAll('_', ' ')}{paymentStatus.payment.trx_id ? ` • ${paymentStatus.payment.trx_id}` : ''}</div>}
                  {paymentStatus?.subscriber && <div className="text-xs text-muted-foreground">{t('portal.payment.account', { state: paymentStatus.subscriber.normalized_state, date: fmtDate(paymentStatus.subscriber.expiry_date, language) })}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {checkout.checkout_url && String(paymentStatus?.payment?.status || 'PENDING').toUpperCase() === 'PENDING' && (
                    <a href={checkout.checkout_url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
                      {t('portal.payment.openCheckout')}
                    </a>
                  )}
                  <button type="button" onClick={() => void recheckCheckout(checkout.payment_ref)} className="btn btn-outline btn-sm">
                    {t('portal.payment.checkStatus')}
                  </button>
                  {polling && <span className="badge badge-info">{t('portal.payment.verifying')}</span>}
                </div>
              </div>
              {paymentStatus?.payment?.status === 'COMPLETED' && paymentStatus?.subscriber?.normalized_state === 'ACTIVE' && <div className="alert alert-success mt-3">{t('portal.payment.restored', { date: fmtDate(paymentStatus.subscriber.expiry_date, language) })}</div>}
              {paymentStatus?.payment?.status === 'COMPLETED' && paymentStatus?.subscriber?.normalized_state !== 'ACTIVE' && <div className="alert alert-warning mt-3">{t('portal.payment.pendingState', { state: paymentStatus.subscriber.normalized_state || paymentStatus.subscriber.status })}</div>}
              {polling && <div className="text-xs text-muted-foreground mt-2">{t('portal.payment.checking')}</div>}
            </div>}

            {tab === 'overview' && (
            <div className={styles.metricGrid}>
              <div className={styles.metricCard}>
                <span className={`${styles.metricIcon} ${isOnline ? styles.metricIconSuccess : ''}`}><Wifi className="w-4 h-4" /></span>
                <span className={styles.metricBody}>
                  <span className={styles.metricLabel}>{t('portal.stat.connection')}</span>
                  <span className={styles.metricValue}>{isOnline ? t('portal.online') : t('portal.offline')}</span>
                  <span className={styles.metricHint}>{sess?.ip_address ? `IP ${sess.ip_address}` : t('portal.noLiveSession')}</span>
                </span>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricIcon}><Package className="w-4 h-4" /></span>
                <span className={styles.metricBody}>
                  <span className={styles.metricLabel}>{t('portal.stat.package')}</span>
                  <span className={styles.metricValue}>{sub.package_name || '-'}</span>
                  <span className={styles.metricHint}>{sub.bandwidth_mbps ? `${sub.bandwidth_mbps} ${t('portal.units.mbps')}` : ''} {sub.connection_type}</span>
                </span>
              </div>
              <div className={styles.metricCard}>
                <span className={`${styles.metricIcon} ${styles.metricIconWarning}`}><Receipt className="w-4 h-4" /></span>
                <span className={styles.metricBody}>
                  <span className={styles.metricLabel}>{t('portal.stat.due')}</span>
                  <span className={styles.metricValue}>{money(sub.current_due)}</span>
                  <span className={styles.metricHint}>{t('portal.stat.dueHint')}</span>
                </span>
              </div>
              <div className={styles.metricCard}>
                <span className={`${styles.metricIcon} ${styles.metricIconInfo}`}><BarChart3 className="w-4 h-4" /></span>
                <span className={styles.metricBody}>
                  <span className={styles.metricLabel}>{t('portal.stat.usage')}</span>
                  <span className={styles.metricValue} data-testid="portal-kpi-usage">{usageUnavailable ? '—' : `↓ ${fmtBytes(monthUsage.rx)} ↑ ${fmtBytes(monthUsage.tx)}`}</span>
                  <span className={styles.metricHint}>{usageUnavailable ? t('portal.usage.unavailable') : t('portal.stat.sessionHoursWindow', { hours: Math.round(monthUsage.sec / 3600) })}</span>
                </span>
              </div>
            </div>
            )}

            <div className={`${styles.workspace} ${tab === 'overview' ? '' : styles.workspaceSingle}`}>
              <div className={styles.tabStack}>
            {tab === 'overview' && <div className="space-y-4">
              <section aria-label={t('portal.quickActions')}>
                <div className="flex items-center gap-2 text-sm font-semibold mb-2"><CheckCircle2 className="w-4 h-4 text-success" />{t('portal.quickActions')}</div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    { key: 'invoices' as PortalTab, icon: CreditCard, label: t('portal.payNow'), hint: t('portal.quick.payHint') },
                    { key: 'plans' as PortalTab, icon: Package, label: t('portal.buyRenew'), hint: t('portal.quick.renewHint') },
                    { key: 'speedtest' as PortalTab, icon: Gauge, label: t('portal.speedtest'), hint: t('portal.quick.speedHint') },
                    { key: 'tickets' as PortalTab, icon: LifeBuoy, label: t('portal.getSupport'), hint: t('portal.quick.supportHint') },
                  ].map(({ key, icon: Icon, label, hint }) => (
                    <button key={key} type="button" onClick={() => navigateTab(key)} className="card p-4 text-left hover:border-primary/50 hover:shadow-lg transition-all inline-flex flex-col gap-1">
                      <Icon className="w-5 h-5 text-primary" aria-hidden="true" />
                      <span className="font-semibold text-sm">{label}</span>
                      <span className="text-[11px] text-muted-foreground">{hint}</span>
                    </button>
                  ))}
                </div>
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-info" />{t('portal.overview.subscription')}</h2>
                  <div className="text-sm space-y-2">
                    <div><b>{t('portal.overview.account')}:</b> {sub.client_code} • {sub.username || '-'}</div>
                    <div><b>{t('portal.overview.status')}:</b> <span className={`badge ${stateTone}`}>{enumLabel(normalizedState, t)}</span>{sub.status && String(sub.status).toUpperCase() !== normalizedState ? ` (${sub.status})` : ''}{sub.suspension_stage && sub.suspension_stage !== 'NONE' ? ` (${sub.suspension_stage})` : ''}</div>
                    <div><b>{t('portal.overview.expiry')}:</b> {fmtDate(expiryDate, language)}{daysRemaining !== null ? ` (${daysRemaining > 0 ? t('portal.daysRemaining', { days: daysRemaining }) : t('portal.noDaysRemaining')})` : ''}</div>
                    <div><b>{t('portal.overview.connection')}:</b> {sub.connection_type} ({sub.provisioning_mode})</div>
                    <div><b>{t('portal.overview.monthlyBill')}:</b> {money(sub.monthly_bill)}</div>
                    {advanceCredit > 0 && <div><b>{t('portal.overview.advanceCredit')}:</b> {money(advanceCredit)}</div>}
                    <div><b>{t('portal.overview.address')}:</b> {sub.address || '-'}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-muted/30 border border-border/60 space-y-2" data-testid="portal-live-traffic">
                    <div className="text-xs text-muted-foreground">{t('portal.overview.liveSession')}</div>
                    <div className="text-sm font-medium">{sess ? `${sessionStatusLabel(sess.status, t)} • ${sess.ip_address || '-'}` : t('portal.noLiveSession')}</div>
                    <div className="text-xs">{t('portal.units.rx')} {fmtBytes(sess?.rx_bytes || 0)} • {t('portal.units.tx')} {fmtBytes(sess?.tx_bytes || 0)}
                      {liveRateUnavailable ? ` • ${t('portal.live.rateUnavailable')}` : ` • ↓${Math.round(Number(sess?.rx_bps || 0) / 1000)} ${t('portal.units.kbps')} ↑${Math.round(Number(sess?.tx_bps || 0) / 1000)} ${t('portal.units.kbps')}`}
                      {sess?.source === 'radacct' ? ` • ${t('portal.live.lastReported')}` : ''}
                    </div>
                    {isOnline && sess?.uptime_seconds != null && <div className="text-xs text-muted-foreground">{t('portal.overview.uptime')}: {Math.round(Number(sess.uptime_seconds || 0) / 60)} {t('portal.units.minutes')}</div>}
                    {liveHistory.length > 1 && !liveRateUnavailable && <div role="img" aria-label={t('portal.overview.liveRate')}>
                      <div className="text-[10px] text-muted-foreground mb-1">{t('portal.overview.liveRate')}</div>
                      <div className="flex items-end gap-0.5 h-10">
                        {liveHistory.slice(-24).map((h, i) => {
                          const max = Math.max(1, ...liveHistory.map(x => Math.max(x.rx, x.tx)));
                          return <div key={i} className="flex-1 flex flex-col justify-end gap-px h-full">
                            <div className="w-full bg-info/70 rounded-sm" style={{ height: `${Math.max(2, (h.rx / max) * 100)}%` }} title={`${t('portal.units.rx')} ${Math.round(h.rx / 1000)} ${t('portal.units.kbps')}`} />
                            <div className="w-full bg-primary/70 rounded-sm" style={{ height: `${Math.max(2, (h.tx / max) * 100)}%` }} title={`${t('portal.units.tx')} ${Math.round(h.tx / 1000)} ${t('portal.units.kbps')}`} />
                          </div>;
                        })}
                      </div>
                    </div>}
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="card p-3">
                    <h2 className="font-bold mb-3 flex items-center gap-2"><BarChart3 className="w-4 h-4 text-info" />{t('portal.overview.usageChart')}</h2>
                    {usageUnavailable && <div className="alert alert-warning mb-3" role="status" data-testid="portal-overview-usage-unavailable">
                      <div>{t('portal.usage.unavailable')}</div>
                      <button type="button" onClick={() => void load(token)} className="btn btn-outline btn-sm mt-2">{t('portal.refresh')}</button>
                    </div>}
                    {!usageUnavailable && chartDays.length ? <div className="flex items-end gap-2 h-28" role="img" aria-label={t('portal.overview.usageChart')}>
                      {chartDays.map((d: any, i: number) => {
                        const total = Number(d.rx_bytes || 0) + Number(d.tx_bytes || 0);
                        return <div key={i} data-testid="portal-usage-chart-bar" data-day={d.day} className="flex-1 flex flex-col items-center gap-1">
                          <div className="w-full bg-info/70 rounded-t-md min-h-[3px]" style={{ height: `${Math.max(4, (total / chartMax) * 100)}%` }} title={fmtBytes(total)} />
                          <div className="text-[9px] text-muted-foreground whitespace-nowrap">{d.day ? new Date(d.day).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' }) : '-'}</div>
                        </div>;
                      })}
                    </div> : !usageUnavailable ? <div className="empty-state">{t('portal.overview.noUsage')}</div> : null}
                    <div className="text-xs text-muted-foreground mt-2" data-testid="portal-chart-total">{t('portal.overview.last7Days')} • {usageUnavailable ? '—' : fmtBytes(chartUsage.rx + chartUsage.tx)}</div>
                  </div>
                  <div className="card p-3">
                    <h2 className="font-bold mb-3 flex items-center gap-2"><Receipt className="w-4 h-4 text-info" />{t('portal.overview.recentInvoices')}</h2>
                    <div className="space-y-2">
                      {invoices.slice(0, 5).map(inv => (
                        <div key={inv.id} className="p-3 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between gap-3">
                          <div><div className="font-medium text-sm">{inv.invoice_number}</div><div className="text-xs text-muted-foreground">{inv.bill_month} • {t('portal.invoices.dueAt')} {fmtDate(inv.due_date, language)}</div></div>
                          <div className="text-right">
                            <div className="font-semibold">{money(Number(inv.due_amount || 0) > 0 ? inv.due_amount : inv.total_amount)}</div>
                            <div className="text-xs text-muted-foreground">{enumLabel(inv.status, t)}</div>
                          </div>
                        </div>
                      ))}
                      {!invoices.length && <div className="empty-state">{t('portal.overview.noInvoices')}</div>}
                    </div>
                  </div>
                </div>
              </div>

              {displayAnnouncements.length > 0 && <div className="card p-4 border-info/30">
                <div className="font-semibold flex items-center gap-2 mb-2"><Bell className="w-4 h-4 text-info" />{t('portal.announcements')}</div>
                <div className="space-y-2">{displayAnnouncements.slice(0, 3).map((a: any, i: number) => (
                  <div key={a.id || i} className="text-sm"><div className="font-medium">{a.title}</div><div className="text-muted-foreground">{a.body}</div></div>
                ))}</div>
              </div>}
            </div>}

            {tab === 'invoices' && <div className="space-y-4">
              <div className="card p-4 border-info/30 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-info" />{t('portal.invoices.advance')}</h2>
                <p className="text-sm text-muted-foreground">{t('portal.invoices.advanceBody')}</p>
                <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                  <label className="block flex-1 max-w-xs" htmlFor="portal-advance-amount">
                    <div className="form-label">{t('portal.invoices.amount')}</div>
                    <input id="portal-advance-amount" type="number" min="1" max="100000" step="0.01" className="form-control" value={advanceAmount} onChange={e => setAdvanceAmount(e.target.value)} placeholder="0.00" />
                  </label>
                  <div className="flex flex-wrap gap-2">{gateways.slice(0, 5).map(g => (
                    <button key={g.gateway} type="button" onClick={() => void payAdvance(g.gateway)} disabled={busy || polling || isTerminated || !(Number(advanceAmount) > 0)} className="btn btn-primary btn-sm">{t('portal.invoices.payWith', { gateway: String(g.gateway).toUpperCase() })}</button>
                  ))}</div>
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('portal.invoices.currentDue')}: <b>{money(sub.current_due)}</b>
                  {advanceCredit > 0 ? ` • ${t('portal.invoices.advanceBalance', { amount: money(advanceCredit) })}` : ''}
                  . {t('portal.invoices.confirmHint')}
                </div>
              </div>
              <div className="card p-4 space-y-3">
                <h2 className="font-bold">{t('portal.invoices.list')}</h2>
                {invoices.map(inv => {
                  const detail = invoiceDetails[inv.id];
                  const isExpanded = expandedInvoice === inv.id;
                  return (
                  <div key={inv.id} className="p-3 rounded-xl bg-muted/30 border border-border/60 space-y-2">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div>
                        <div className="font-medium">{inv.invoice_number} <span className="text-xs text-muted-foreground">({enumLabel(inv.status, t)})</span></div>
                        <div className="text-xs text-muted-foreground">{t('portal.invoices.period')} {inv.period_start ? fmtDate(inv.period_start, language) : ''} - {inv.period_end ? fmtDate(inv.period_end, language) : ''} • {t('portal.invoices.total')} {money(inv.total_amount)} • {t('portal.invoices.due')} {money(inv.due_amount)}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => void toggleInvoiceDetail(inv.id)}>{isExpanded ? t('portal.invoices.hideDetails') : t('portal.invoices.details')}</button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => void openDocument(`/api/portal/invoices/${inv.id}/pdf`, `${inv.invoice_number || 'invoice'}.pdf`)}><Download className="w-4 h-4" />PDF</button>
                        {Number(inv.due_amount || 0) > 0 && gateways.slice(0, 4).map(g => (
                          <button key={g.gateway} type="button" onClick={() => void payInvoice(inv, g.gateway)} disabled={busy || polling} className="btn btn-primary btn-sm">{t('portal.invoices.payWith', { gateway: String(g.gateway).toUpperCase() })}</button>
                        ))}
                      </div>
                    </div>
                    {isExpanded && <div className="pt-2 border-t border-border/60 text-xs space-y-1">
                      <div className="font-semibold text-muted-foreground">{t('portal.invoices.items')}</div>
                      {(detail?.items || []).map((item: any, idx: number) => (
                        <div key={item.id || idx} className="flex items-center justify-between gap-2">
                          <span>{item.description || item.title || item.item_type || '-'}</span>
                          <span>{money(item.amount ?? item.total_amount ?? 0)}</span>
                        </div>
                      ))}
                      {detail && !(detail.items || []).length && <div className="text-muted-foreground">{t('portal.invoices.noItems')}</div>}
                    </div>}
                  </div>
                  );
                })}
                {!invoices.length && <div className="empty-state">{t('portal.invoices.none')}</div>}
              </div>
            </div>}

            {tab === 'payments' && <div className="card p-3">
              <h2 className="font-bold mb-3">{t('portal.payments.history')}</h2>
              <div className="space-y-2">{payments.map(p => {
                const purposeKey = p.purpose ? `portal.payments.purpose.${String(p.purpose).toUpperCase()}` : '';
                const purposeTranslated = purposeKey ? t(purposeKey) : '';
                const purposeText = purposeTranslated && purposeTranslated !== purposeKey ? purposeTranslated : String(p.purpose || '').replaceAll('_', ' ');
                const contextLabel = p.invoice_number || p.package_name || '';
                const isPending = String(p.status || '').toUpperCase() === 'PENDING';
                return (
                <div key={p.id} className="p-3 rounded-xl bg-muted/30 border border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-sm">{p.payment_ref}{contextLabel ? ` • ${contextLabel}` : ''}</div>
                    <div className="text-xs text-muted-foreground">{String(p.gateway).toUpperCase()}{purposeText ? ` • ${purposeText}` : ''} • {p.trx_id || '-'} • {fmtDateTime(p.created_at, language)}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    {isPending && (
                      <div className="flex items-center gap-2">
                        {p.checkout_url && <a href={p.checkout_url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">{t('portal.payment.openCheckout')}</a>}
                        <button type="button" onClick={() => { setCheckout({ payment_ref: p.payment_ref, gateway: p.gateway, checkout_url: p.checkout_url || null, package_name: p.package_name || null }); void recheckCheckout(p.payment_ref); }} className="btn btn-outline btn-sm">{t('portal.payment.checkStatus')}</button>
                      </div>
                    )}
                    <div className="text-right"><div className="font-semibold">{money(p.amount)}</div><div className="text-xs text-muted-foreground">{enumLabel(p.status, t)}</div></div>
                  </div>
                </div>
                );
              })}{!payments.length && <div className="empty-state">{t('portal.payments.none')}</div>}</div>
            </div>}

            {tab === 'usage' && <div className="space-y-4">
              {quotaUnavailable && <div className="alert alert-warning" role="status" data-testid="portal-quota-unavailable">
                <div>{t('portal.usage.quotaUnavailable')}</div>
                <button type="button" onClick={() => void load(token)} className="btn btn-outline btn-sm mt-2">{t('portal.refresh')}</button>
              </div>}
              {usage?.error && <div className="alert alert-warning" role="status" data-testid="portal-usage-unavailable">{t('portal.usage.unavailable')}</div>}
              {quota && !quotaUnavailable && <div className="card p-3">
                <h2 className="font-bold mb-2">{t('portal.usage.fup')}</h2>
                {quotaExempt ? <div className="text-sm" data-testid="portal-quota-exempt">{t('portal.usage.exempt')}</div> : <>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-sm">
                    <div>{t('portal.usage.usedOf', { used: fmtBytes(quota.used_bytes), cap: `${quota.cap_gb} GB` })}{quota.fup_speed_mbps ? ` • ${t('portal.usage.fupSpeed', { speed: quota.fup_speed_mbps })}` : ''}{quotaThrottled ? <span className="badge badge-warning ml-1">{t('portal.usage.throttled')}</span> : ''}</div>
                    <div className={quota.over_cap ? 'text-danger font-semibold' : 'text-success'}>{quota.over_cap ? t('portal.usage.overCap') : t('portal.usage.withinCap')} • {Number(quota.percent || 0).toFixed(2)}%</div>
                  </div>
                  <div className="mt-2 h-2.5 rounded-full bg-border/60 overflow-hidden"><div className={`${quota.over_cap ? 'bg-danger' : 'bg-info'} h-full`} style={{ width: `${Math.min(100, Number(quota.percent || 0))}%` }} /></div>
                  <div className="text-xs text-muted-foreground mt-1">{t('portal.usage.remaining', { bytes: fmtBytes(quota.remaining_bytes), period: quotaPeriodLabel(quota.period, t) })}</div>
                </>}
              </div>}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="card p-3">
                  <h2 className="font-bold mb-3 flex items-center gap-2"><BarChart3 className="w-4 h-4 text-info" />{t('portal.usage.daily')}</h2>
                  <div className="space-y-2 max-h-[420px] overflow-auto">{usage?.error ? <div className="empty-state">{t('portal.usage.unavailable')}</div> : [...usageDaily].reverse().map((d: any, i: number) => {
                    const total = Number(d.rx_bytes || 0) + Number(d.tx_bytes || 0);
                    const max = Math.max(1, ...(usageDaily.map((x: any) => Number(x.rx_bytes || 0) + Number(x.tx_bytes || 0))));
                    return <div key={d.day || i} className="p-2.5 rounded-xl bg-muted/30 border border-border/60 text-sm">
                      <div className="flex items-center justify-between"><div><div className="font-medium">{d.day ? fmtDate(d.day, language) : '-'}</div><div className="text-xs text-muted-foreground">{d.sessions} {t('portal.units.sessions')} • {Math.round(Number(d.session_seconds || 0) / 60)} {t('portal.units.minutes')}</div></div><div className="text-right text-xs"><div>↓ {fmtBytes(d.rx_bytes)}</div><div>↑ {fmtBytes(d.tx_bytes)}</div></div></div>
                      <div className="mt-2 h-1.5 rounded-full bg-border/60 overflow-hidden"><div className="h-full bg-info" style={{ width: `${total === 0 ? 0 : Math.max(4, Math.round((total / max) * 100))}%` }} /></div>
                    </div>;
                  })}{!usage?.error && !usageDaily.length && <div className="empty-state">{t('portal.usage.noDaily')}</div>}</div>
                </div>
                <div className="card p-3">
                  <h2 className="font-bold mb-3">{t('portal.usage.sessions')}</h2>
                  <div className="space-y-2 max-h-[420px] overflow-auto">{usage?.error ? <div className="empty-state">{t('portal.usage.unavailable')}</div> : (usage?.sessions || []).slice(0, 20).map((s: any, i: number) => (
                    <div key={i} className="p-2.5 rounded-xl bg-muted/30 border border-border/60 text-sm">
                      <div className="flex items-center justify-between"><div className="font-medium">{s.ip_address || '-'}</div><div className="text-xs text-muted-foreground">{s.acctstoptime ? t('portal.usage.ended') : t('portal.usage.open')}</div></div>
                      <div className="text-xs text-muted-foreground mt-1">{t('portal.usage.start')}: {s.acctstarttime ? fmtDateTime(s.acctstarttime, language) : '-'}{s.acctstoptime ? ` • ${t('portal.usage.stop')}: ${fmtDateTime(s.acctstoptime, language)}` : ''}</div>
                      <div className="text-xs mt-1">↓ {fmtBytes(s.rx_bytes)} ↑ {fmtBytes(s.tx_bytes)} • {Math.round(Number(s.acctsessiontime || 0) / 60)} {t('portal.units.minutes')}{s.acctterminatecause ? ` • ${s.acctterminatecause}` : ''}</div>
                    </div>
                  ))}{!usage?.error && !(usage?.sessions || []).length && <div className="empty-state">{t('portal.usage.noSessions')}</div>}</div>
                </div>
              </div>
            </div>}

            {tab === 'tickets' && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-4">
                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><LifeBuoy className="w-4 h-4 text-info" />{t('portal.tickets.create')}</h2>
                  <label className="block" htmlFor="portal-ticket-subject"><div className="form-label">{t('portal.tickets.subject')}</div><input id="portal-ticket-subject" className="form-control" value={newTicket.subject} onChange={e => setNewTicket({ ...newTicket, subject: e.target.value })} /></label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block"><div className="form-label">{t('portal.tickets.priority')}</div><select className="form-select w-full" value={newTicket.priority} onChange={e => setNewTicket({ ...newTicket, priority: e.target.value })}>{['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map(p => <option key={p} value={p}>{enumLabel(p, t)}</option>)}</select></label>
                    <label className="block"><div className="form-label">{t('portal.tickets.category')}</div><select className="form-select w-full" value={newTicket.category} onChange={e => setNewTicket({ ...newTicket, category: e.target.value })}>{['SUPPORT', 'BILLING', 'NETWORK', 'INSTALLATION', 'OTHER'].map(p => <option key={p} value={p}>{enumLabel(p, t)}</option>)}</select></label>
                  </div>
                  <label className="block" htmlFor="portal-ticket-description"><div className="form-label">{t('portal.tickets.description')}</div><textarea id="portal-ticket-description" className="form-control" value={newTicket.description} onChange={e => setNewTicket({ ...newTicket, description: e.target.value })} /></label>
                  <button type="button" onClick={() => void createTicket()} disabled={busy || !newTicket.subject.trim()} className="btn btn-primary">{t('portal.tickets.submit')}</button>
                </div>
                <div className="card p-3">
                  <h2 className="font-bold mb-3">{t('portal.tickets.mine')}</h2>
                  <div className="space-y-2 max-h-[420px] overflow-auto">{tickets.map(ticket => (
                    <button key={ticket.id} type="button" onClick={() => void openTicket(ticket.id)} className={`w-full text-left p-3 rounded-xl border ${ticketDetail?.id === ticket.id ? 'border-primary bg-primary/5' : 'border-border/60 bg-muted/30 hover:bg-muted/50'}`}>
                      <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{ticket.ticket_no} — {ticket.subject}</div><span className="badge badge-secondary">{enumLabel(ticket.status, t)}</span></div>
                      <div className="text-xs text-muted-foreground mt-1">{enumLabel(ticket.priority, t)} • {enumLabel(ticket.category, t)} • {fmtDateTime(ticket.created_at, language)}{Number(ticket.comment_count || 0) > 0 ? ` • ${t('portal.tickets.repliesCount', { count: Number(ticket.comment_count) })}` : ''}</div>
                    </button>
                  ))}{!tickets.length && <div className="empty-state">{t('portal.tickets.none')}</div>}</div>
                </div>
              </div>
              <div className="card p-3">{!ticketDetail ? <div className="empty-panel">
                <span className="empty-panel-icon"><LifeBuoy className="w-5 h-5" /></span>
                <div><div className="text-sm font-semibold">{t('portal.tickets.select')}</div><p className="text-[11px] text-muted-foreground mt-1 max-w-[280px] leading-relaxed">{t('portal.tickets.selectBody')}</p></div>
              </div> : <div className="space-y-3">
                <div><h2 className="font-bold">{ticketDetail.ticket_no}</h2><div className="text-sm">{ticketDetail.subject}</div><div className="text-xs text-muted-foreground mt-1">{enumLabel(ticketDetail.status, t)} • {enumLabel(ticketDetail.priority, t)} • {t('portal.tickets.sla')} {ticketDetail.sla_due_at ? fmtDateTime(ticketDetail.sla_due_at, language) : '-'}{ticketDetail.assigned_to_name ? ` • ${t('portal.tickets.assignedTo', { name: ticketDetail.assigned_to_name })}` : ''}</div></div>
                {ticketDetail.description && <div className="text-sm p-3 rounded-xl bg-muted/30 border border-border/60 whitespace-pre-wrap">{ticketDetail.description}</div>}
                <div className="space-y-2 max-h-[320px] overflow-auto">{(ticketDetail.comments || []).map((c: any) => (
                  <div key={c.id} className="p-2.5 rounded-xl bg-muted/30 border border-border/60 text-sm">
                    <div className="flex items-center justify-between text-xs text-muted-foreground mb-1"><span>{c.author_name} ({c.author_role || 'USER'})</span><span>{fmtDateTime(c.created_at, language)}</span></div>
                    <div className="whitespace-pre-wrap">{c.body}</div>
                  </div>
                ))}{!(ticketDetail.comments || []).length && <div className="empty-state">{t('portal.tickets.noReplies')}</div>}</div>
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void addComment(); }}><label className="sr-only" htmlFor="portal-ticket-reply">{t('portal.tickets.reply')}</label><input id="portal-ticket-reply" className="form-control flex-1" placeholder={t('portal.tickets.reply')} value={comment} onChange={e => setComment(e.target.value)} /><button type="submit" disabled={busy || !comment.trim()} aria-label={t('portal.tickets.reply')} className="btn btn-primary btn-icon"><Send className="w-4 h-4" /></button></form>
              </div>}</div>
            </div>}

            {tab === 'plans' && <div className="card p-4 space-y-3">
              <h2 className="font-bold flex items-center gap-2"><Package className="w-4 h-4 text-info" />{t('portal.plans.buyRenew')}</h2>
              <p className="text-sm text-muted-foreground">{t('portal.plans.body', { name: sub.package_name || '-', speed: sub.bandwidth_mbps || '-' })}</p>
              {isTerminated && <div className="alert alert-danger" role="status">{t('portal.plans.terminated')}</div>}
              {!isTerminated && !gateways.length && <div className="alert alert-warning" role="status">{t('portal.plans.noGateway')}</div>}
              {gateways.length > 1 && !isTerminated && (
                <label className="block max-w-xs">
                  <div className="form-label">{t('portal.payment.gatewayLabel')}</div>
                  <select className="form-select w-full" value={planGateway} onChange={e => setPlanGateway(e.target.value)} data-testid="portal-plan-gateway">
                    {gateways.map((g: any) => <option key={g.gateway} value={g.gateway}>{String(g.gateway).toUpperCase()}</option>)}
                  </select>
                </label>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {packages.map(p => {
                  const hasPrice = Number(p.price) > 0;
                  return (
                  <div key={p.id} className="card card-body-sm space-y-2" data-testid={`portal-plan-${p.id}`}>
                    <div className="font-semibold">{p.name}</div>
                    <div className="text-sm">{p.download_mbps}/{p.upload_mbps} {t('portal.units.mbps')} • <b>{money(p.price)}</b> • {validityLabel(p, t)}</div>
                    <div className="text-xs text-muted-foreground">{p.data_cap_gb ? t('portal.plan.dataCap', { cap: Number(p.data_cap_gb) }) : t('portal.plan.unlimited')}{p.fup_speed_mbps ? ` • ${t('portal.plan.fup', { speed: p.fup_speed_mbps })}` : ''}</div>
                    {p.description && <div className="text-xs text-muted-foreground">{p.description}</div>}
                    <button type="button" onClick={() => void buyPackage(p)} disabled={busy || polling || !gateways.length || isTerminated || !hasPrice} className="btn btn-primary btn-sm w-full mt-1" data-testid={`portal-buy-package-${p.id}`}>{!hasPrice ? t('portal.plans.notAvailable') : sub.package_name === p.name ? t('portal.plans.renewNow') : t('portal.plans.buyThis')}</button>
                    <button type="button" onClick={() => void requestPlan(p)} disabled={busy || isTerminated || sub.package_name === p.name} className="btn btn-outline btn-sm w-full">{sub.package_name === p.name ? t('portal.plans.current') : t('portal.plans.requestChange')}</button>
                  </div>
                  );
                })}
                {!packages.length && <div className="empty-state">{t('portal.plans.none')}</div>}
              </div>
            </div>}

            {tab === 'documents' && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card p-4 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><FileText className="w-4 h-4 text-info" />{t('portal.documents.mine')}</h2>
                <div className="space-y-2">{documents.map(d => {
                  const tone = d.status === 'APPROVED' ? 'badge-success' : ['REJECTED', 'EXPIRED'].includes(String(d.status)) ? 'badge-danger' : d.status === 'RESUBMISSION_REQUIRED' ? 'badge-warning' : d.status === 'UNDER_REVIEW' ? 'badge-info' : 'badge-secondary';
                  return <div key={d.id} className="p-3 rounded-xl bg-muted/30 border border-border/60" data-testid={`portal-kyc-${d.id}`}>
                    <div className="flex items-center justify-between gap-2"><button type="button" onClick={() => void openDocument(`/api/portal/documents/${d.id}/download`, d.file_name)} className="text-left"><div className="font-medium text-sm">{enumLabel(d.doc_type, t)} — {d.file_name}</div></button><span className={`badge ${tone}`}>{String(d.status || 'PENDING').replaceAll('_', ' ')}</span></div>
                    <div className="text-xs text-muted-foreground mt-1">{d.uploaded_at ? fmtDateTime(d.uploaded_at, language) : ''}{d.reviewed_at ? ` · ${t('portal.documents.reviewed')} ${fmtDate(d.reviewed_at, language)}` : ''}{d.expires_at ? ` · ${t('portal.expiry')} ${fmtDate(d.expires_at, language)}` : ''}</div>
                    {d.rejection_reason && <div className="text-xs text-danger mt-2" data-testid={`portal-kyc-reason-${d.id}`}>{t('portal.documents.reviewNote')}: {d.rejection_reason}</div>}
                    {['REJECTED', 'RESUBMISSION_REQUIRED', 'EXPIRED'].includes(String(d.status)) && <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => { setReuploadFor(d.id); setDocType(d.doc_type); setMsg(t('portal.documents.selectReplacement')); }} data-testid={`portal-kyc-reupload-${d.id}`}>{t('portal.documents.uploadReplacement')}</button>}
                  </div>;
                })}{!documents.length && <div className="empty-state">{t('portal.documents.none')}</div>}</div>
              </div>
              <div className="card p-4 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><Upload className="w-4 h-4 text-info" />{reuploadFor ? t('portal.documents.replacement') : t('portal.documents.upload')}</h2>
                {reuploadFor && <div className="alert alert-warning !py-2 !text-xs flex items-center justify-between gap-2" role="status">
                  <span>{t('portal.documents.replacementNote')}</span>
                  <button type="button" onClick={() => setReuploadFor(null)} className="btn btn-outline btn-sm">{t('portal.documents.cancelReplacement')}</button>
                </div>}
                <label className="block"><div className="form-label">{t('portal.documents.type')}</div><select className="form-select w-full" value={docType} onChange={e => setDocType(e.target.value)}>{['NID', 'PASSPORT', 'CONTRACT', 'PHOTO', 'UTILITY_BILL', 'TRADE_LICENSE', 'OTHER'].map(x => <option key={x} value={x}>{x}</option>)}</select></label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="block"><div className="form-label">{t('portal.documents.number')}</div><input className="form-control" value={docMeta.document_number} onChange={e => setDocMeta({ ...docMeta, document_number: e.target.value })} /></label>
                  <label className="block"><div className="form-label">{t('portal.documents.issuer')}</div><input className="form-control" value={docMeta.issuer} onChange={e => setDocMeta({ ...docMeta, issuer: e.target.value })} /></label>
                  <label className="block sm:col-span-2"><div className="form-label">{t('portal.documents.expiresAt')}</div><input type="date" className="form-control" value={docMeta.expires_at} onChange={e => setDocMeta({ ...docMeta, expires_at: e.target.value })} /></label>
                </div>
                <label className="block"><div className="form-label">{t('portal.documents.file')}</div><input type="file" className="form-control" onChange={e => { const f = e.target.files?.[0]; if (f) { void uploadDoc(f); e.currentTarget.value = ''; } }} disabled={busy} data-testid="portal-kyc-upload" /></label>
                <p className="text-xs text-muted-foreground">{t('portal.documents.hint')}</p>
              </div>
            </div>}

            {tab === 'notifications' && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card p-3"><h2 className="font-bold mb-3 flex items-center gap-2"><Bell className="w-4 h-4 text-info" />{t('portal.notifications.announcements')}</h2><div className="space-y-2">{displayAnnouncements.map((a: any, i: number) => (
                <div key={a.id || i} className="p-3 rounded-xl bg-muted/30 border border-border/60">
                  <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{a.title}</div>{a.created_at && <span className="text-[11px] text-muted-foreground">{fmtDate(a.created_at, language)}</span>}</div>
                  <div className="text-sm mt-1 whitespace-pre-wrap">{a.body}</div>
                </div>
              ))}{!displayAnnouncements.length && <div className="empty-state">{t('portal.notifications.none')}</div>}</div></div>
              <div className="card p-3"><h2 className="font-bold mb-3">{t('portal.notifications.messages')}</h2><div className="space-y-2 max-h-[480px] overflow-auto">{((notifications.messages || []) as any[]).map((m: any, i: number) => (
                <div key={m.id || i} className="p-3 rounded-xl bg-muted/30 border border-border/60"><div className="flex items-center justify-between gap-2"><div className="text-xs text-muted-foreground">{String(m.channel_type || '').toUpperCase()} • {String(m.provider || '')}</div><div className="text-[10px] px-2 py-0.5 rounded-full border border-border/60">{enumLabel(m.status, t)}</div></div>{m.subject && <div className="font-medium text-sm mt-1">{m.subject}</div>}<div className="text-sm mt-1 whitespace-pre-wrap">{m.body}</div><div className="text-xs text-muted-foreground mt-1">{fmtDateTime(m.sent_at || m.created_at, language)}</div></div>
              ))}{!(notifications.messages || []).length && <div className="empty-state">{t('portal.notifications.noMessages')}</div>}</div></div>
            </div>}

            {tab === 'ledger' && (
              <div className="card p-4 space-y-3">
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className={`badge ${Number(ledgerData?.balance || 0) > 0 ? 'badge-warning' : 'badge-success'}`}>{t('portal.ledger.balance')}: {fmtMoney(ledgerData?.balance || 0)}</span>
                  <span className="badge badge-secondary">{t('portal.ledger.due')}: {fmtMoney(ledgerData?.current_due ?? sub.current_due ?? 0)}</span>
                  <span className="badge badge-secondary">{t('portal.ledger.advance')}: {fmtMoney(ledgerData?.excess_amount ?? sub.excess_amount ?? 0)}</span>
                </div>
                <div className="table-wrap overflow-auto max-h-[520px]">
                  <table className="table table-hover min-w-[640px]">
                    <thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5 text-left">{t('portal.ledger.date')}</th><th className="px-2 py-1.5 text-left">{t('portal.ledger.description')}</th><th className="px-2 py-1.5 text-right">{t('portal.ledger.debit')}</th><th className="px-2 py-1.5 text-right">{t('portal.ledger.credit')}</th><th className="px-2 py-1.5 text-right">{t('portal.ledger.balance')}</th></tr></thead>
                    <tbody>
                      {(ledgerData?.entries || []).map((e: any, i: number) => (
                        <tr key={i} className="border-b border-border/50 text-[12px]">
                          <td className="px-3 py-2 whitespace-nowrap">{fmtDate(e.date, language)}</td>
                          <td className="px-3 py-2">{e.description}<div className="text-muted-foreground text-[10px] font-mono">{e.ref}</div></td>
                          <td className="px-3 py-2 text-right tabular-nums">{Number(e.debit) ? fmtMoney(e.debit) : '-'}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-success">{Number(e.credit) ? fmtMoney(e.credit) : '-'}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium">{fmtMoney(e.balance)}</td>
                        </tr>
                      ))}
                      {(!ledgerData?.entries || ledgerData.entries.length === 0) && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground text-[12px]">{t('portal.ledger.none')}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tab === 'notices' && (
              <div className="card p-4 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><Megaphone className="w-4 h-4 text-info" />{t('portal.notices')}</h2>
                <div className="space-y-2">
                  {displayAnnouncements.map((a: any, i: number) => (
                    <div key={a.id || i} className="p-3 rounded-xl bg-muted/30 border border-border/60">
                      <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{a.title}{a.is_marquee ? ' 📣' : ''}</div>{a.created_at && <span className="text-[11px] text-muted-foreground">{fmtDate(a.created_at, language)}</span>}</div>
                      <div className="text-sm mt-1 whitespace-pre-wrap">{a.body}</div>
                    </div>
                  ))}
                  {!displayAnnouncements.length && <div className="empty-state">{t('portal.notifications.none')}</div>}
                </div>
              </div>
            )}

            {tab === 'movies' && (
              <div className="card p-4 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><Clapperboard className="w-4 h-4 text-info" />{t('portal.movies')}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {movieServers.map((m: any) => (
                    <a key={m.id} href={m.url} target="_blank" rel="noopener noreferrer" className="p-4 rounded-xl bg-muted/30 border border-border/60 hover:border-primary/50 transition-colors">
                      <div className="font-medium text-sm flex items-center gap-2"><Clapperboard className="w-4 h-4 text-primary" />{m.name}</div>
                      <div className="text-[11px] text-muted-foreground mt-1">{m.category || '-'}</div>
                      <div className="text-[11px] text-primary mt-2 truncate">{m.url}</div>
                    </a>
                  ))}
                  {!movieServers.length && <div className="empty-state col-span-full">{t('portal.movies.empty')}</div>}
                </div>
              </div>
            )}

            {tab === 'speedtest' && <div className="card p-4 space-y-4">
              <h2 className="font-bold flex items-center gap-2"><Gauge className="w-4 h-4 text-info" />{t('portal.speedtest.title')}</h2>
              <p className="text-sm text-muted-foreground">{t('portal.speedtest.body')}</p>
              <button type="button" onClick={() => void runSpeedtest()} disabled={busy} className="btn btn-primary">{busy ? t('portal.speedtest.testing') : t('portal.speedtest.run')}</button>
              {speed && <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[['download', `${speed.downMbps} ${t('portal.units.mbps')}`], ['upload', `${speed.upMbps} ${t('portal.units.mbps')}`], ['ping', `${speed.pingMs} ${t('portal.units.ms')}`]].map(([key, value]) => (
                  <div key={key} className="card p-3"><div className="text-xs text-muted-foreground">{t(`portal.speedtest.${key}`)}</div><div className="text-xl font-black mt-1">{value}</div></div>
                ))}
              </div>}
              {speed && <div className="text-xs text-muted-foreground">{t('portal.speedtest.measured', { at: speed.at })}</div>}
            </div>}

            {tab === 'wifi' && <div className="card p-4 space-y-4">
              <h2 className="font-bold flex items-center gap-2"><Wifi className="w-4 h-4 text-info" />{t('portal.wifi.title')}</h2>
              <p className="text-sm text-muted-foreground">{t('portal.wifi.body')}</p>
              <div className={`alert ${acs?.reachable ? 'alert-success' : 'alert-warning'} text-xs`} role="status">
                {t('portal.wifi.status')}: <b>{acs?.configured ? (acs.reachable ? t('portal.wifi.reachable') : t('portal.wifi.unreachable')) : t('portal.wifi.notConfigured')}</b>
                {acs?.devices?.length ? ` • ${t('portal.wifi.devices', { count: acs.devices.length })}` : ''}
              </div>
              {!acs?.devices?.length ? (
                <div className="empty-state">{t('portal.wifi.noDevices')}</div>
              ) : (<>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="block"><div className="form-label">{t('portal.wifi.device')}</div>
                    <select className="form-select w-full" value={wifi.device_id} onChange={e => setWifi({ ...wifi, device_id: e.target.value })}>
                      <option value="">{t('portal.wifi.selectDevice')}</option>
                      {acs.devices.map((d: any) => <option key={d.genieacs_id} value={d.genieacs_id}>{d.model_name || d.serial_number || d.genieacs_id}{d.status ? ` • ${d.status}` : ''}</option>)}
                    </select>
                  </label>
                  <label className="block"><div className="form-label">{t('portal.wifi.ssid')}</div><input className="form-control" value={wifi.ssid} onChange={e => setWifi({ ...wifi, ssid: e.target.value })} /></label>
                  <label className="block"><div className="form-label">{t('portal.wifi.password')}</div><input type="password" className="form-control" value={wifi.password} onChange={e => setWifi({ ...wifi, password: e.target.value })} /></label>
                </div>
                {(() => {
                  const selectedDev = acs.devices.find((d: any) => d.genieacs_id === wifi.device_id) || acs.devices[0];
                  if (!selectedDev) return null;
                  return (
                    <div className="text-xs text-muted-foreground">
                      {[selectedDev.manufacturer, selectedDev.model_name, selectedDev.serial_number].filter(Boolean).join(' • ')}
                      {selectedDev.last_inform_at ? ` • ${t('portal.wifi.lastInform', { at: fmtDateTime(selectedDev.last_inform_at, language) })}` : ''}
                    </div>
                  );
                })()}
                <button type="button" onClick={() => void saveWifi()} disabled={busy || !wifi.device_id || (!wifi.ssid && !wifi.password)} className="btn btn-primary">{t('portal.wifi.apply')}</button>
              </>)}
            </div>}

            {tab === 'profile' && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card p-4 space-y-3">
                <h2 className="font-bold flex items-center gap-2"><User className="w-4 h-4 text-info" />{t('portal.profile.contact')}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block"><div className="form-label">{t('portal.profile.phone')}</div><input className="form-control" value={profile.phone || ''} onChange={e => setProfile({ ...profile, phone: e.target.value })} /></label>
                  <label className="block"><div className="form-label">{t('portal.profile.email')}</div><input type="email" className="form-control" value={profile.email || ''} onChange={e => setProfile({ ...profile, email: e.target.value })} /></label>
                  <label className="block sm:col-span-2"><div className="form-label">{t('portal.profile.address')}</div><input className="form-control" value={profile.address || ''} onChange={e => setProfile({ ...profile, address: e.target.value })} /></label>
                </div>
                <div className="text-xs text-muted-foreground p-3 rounded-xl bg-muted/30 border border-border/60"><ShieldCheck className="w-3.5 h-3.5 inline-block mr-1" />{t('portal.profile.nidHint')}</div>
                <button type="button" onClick={() => void saveProfile()} disabled={busy} className="btn btn-primary">{t('portal.profile.save')}</button>
              </div>

              <div className="space-y-4">
                <div className="card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-bold flex items-center gap-2"><KeyRound className="w-4 h-4 text-info" />{t('portal.profile.password')}</h2>
                    <button type="button" onClick={() => setShowPwFields(v => !v)} className="btn btn-outline btn-sm">
                      {showPwFields ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      {t(showPwFields ? 'portal.login.hidePassword' : 'portal.login.showPassword')}
                    </button>
                  </div>
                  <label className="block"><div className="form-label">{t('portal.profile.currentPassword')}</div><input type={showPwFields ? 'text' : 'password'} className="form-control" autoComplete="current-password" value={pw.current_password} onChange={e => setPw({ ...pw, current_password: e.target.value })} /></label>
                  <label className="block"><div className="form-label">{t('portal.profile.newPassword')}</div><input type={showPwFields ? 'text' : 'password'} className="form-control" autoComplete="new-password" value={pw.new_password} onChange={e => setPw({ ...pw, new_password: e.target.value })} /></label>
                  <label className="block"><div className="form-label">{t('portal.profile.confirmPassword')}</div><input type={showPwFields ? 'text' : 'password'} className="form-control" autoComplete="new-password" value={pw.confirm_password} onChange={e => setPw({ ...pw, confirm_password: e.target.value })} /></label>
                  <button type="button" onClick={() => void changePassword()} disabled={busy || !pw.new_password || !pw.confirm_password} className="btn btn-primary">{t('portal.profile.updatePassword')}</button>
                  <div className="text-xs text-muted-foreground p-3 rounded-xl bg-muted/30 border border-border/60">{t('portal.profile.passwordHint')}</div>
                </div>

                <div className="card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-bold flex items-center gap-2"><MonitorSmartphone className="w-4 h-4 text-info" />{t('portal.profile.sessions')}</h2>
                    {sessions.some(s => s.id !== currentId) && (
                      <button type="button" onClick={() => void revokeOtherSessions()} disabled={busy} className="btn btn-outline btn-sm">{t('portal.profile.revokeOthers')}</button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{t('portal.profile.sessionHint')}</p>
                  <div className="space-y-2">{sessions.map(s => (
                    <div key={s.id} className="p-2.5 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between gap-2 text-sm">
                      <div className="min-w-0"><div className="font-medium truncate">{s.id === currentId ? t('portal.profile.currentDevice') : (s.user_agent || t('portal.profile.unknownDevice')).slice(0, 60)}</div><div className="text-xs text-muted-foreground">{s.ip_address || '-'} • {fmtDateTime(s.created_at, language)}</div></div>
                      {s.id === currentId ? <span className="badge badge-success">{t('portal.profile.currentDevice')}</span> : <button type="button" onClick={() => void revokeSession(s.id)} disabled={busy} className="btn btn-outline btn-sm">{t('portal.profile.revoke')}</button>}
                    </div>
                  ))}{!sessions.length && <div className="empty-state">{t('portal.profile.noSessions')}</div>}</div>
                </div>

                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-info" />{t('portal.profile.prefs')}</h2>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!prefs.auto_pay_enabled} onChange={e => setPrefs({ ...prefs, auto_pay_enabled: e.target.checked })} />{t('portal.profile.autoPay')}</label>
                  <p className="text-[11px] text-warning">{t('portal.profile.autoPayNote')}</p>
                  <label className="block"><div className="form-label">{t('portal.profile.preferredGateway')}</div><select className="form-select w-full" value={prefs.preferred_gateway || ''} onChange={e => setPrefs({ ...prefs, preferred_gateway: e.target.value })}><option value="">{t('portal.profile.selectGateway')}</option>{gateways.map(g => <option key={g.gateway} value={g.gateway}>{String(g.gateway).toUpperCase()}</option>)}</select></label>
                  <button type="button" onClick={() => void savePrefs()} disabled={busy} className="btn btn-primary">{t('portal.profile.savePrefs')}</button>
                  <div className="text-xs text-muted-foreground">{t('portal.profile.autoPayHint')}</div>
                  <div className="pt-2 border-t border-border/60">
                    <div className="font-semibold text-sm mb-2">{t('portal.profile.savedMethods')}</div>
                    <div className="space-y-2">{savedMethods.map(m => (
                      <div key={m.id} className="p-2.5 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between gap-2 text-sm">
                        <div><div className="font-medium">{String(m.gateway || '').toUpperCase()}{m.label ? ` • ${m.label}` : ''}{m.is_default ? <span className="text-[10px] text-info ml-1">{t('portal.profile.default')}</span> : ''}</div><div className="text-xs text-muted-foreground">{m.masked_identifier || t('portal.profile.referenceSaved')} • {enumLabel(m.status, t)}</div></div>
                        <div className="flex items-center gap-1.5">
                          {!m.is_default && <button type="button" onClick={() => void setDefaultPaymentMethod(m.id)} disabled={busy} className="btn btn-outline btn-sm">{t('portal.profile.setDefault')}</button>}
                          <button type="button" onClick={() => void removePaymentMethod(m.id)} disabled={busy} className="btn btn-outline btn-sm">{t('portal.profile.remove')}</button>
                        </div>
                      </div>
                    ))}{!savedMethods.length && <div className="text-xs text-muted-foreground">{t('portal.profile.noMethods')}</div>}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
                      <select className="form-select w-full" aria-label={t('portal.profile.gateway')} value={newMethod.gateway || prefs.preferred_gateway || ''} onChange={e => setNewMethod({ ...newMethod, gateway: e.target.value })}><option value="">{t('portal.profile.gateway')}</option>{gateways.map(g => <option key={g.gateway} value={g.gateway}>{String(g.gateway).toUpperCase()}</option>)}</select>
                      <input className="form-control" aria-label={t('portal.profile.label')} placeholder={t('portal.profile.label')} value={newMethod.label || ''} onChange={e => setNewMethod({ ...newMethod, label: e.target.value })} />
                      <input className="form-control sm:col-span-2" aria-label={t('portal.profile.masked')} placeholder={t('portal.profile.masked')} value={newMethod.masked_identifier || ''} onChange={e => setNewMethod({ ...newMethod, masked_identifier: e.target.value })} />
                      <label className="flex items-center gap-2 text-xs sm:col-span-2"><input type="checkbox" checked={!!newMethod.is_default} onChange={e => setNewMethod({ ...newMethod, is_default: e.target.checked })} />{t('portal.profile.setDefault')}</label>
                    </div>
                    <button type="button" onClick={() => void addPaymentMethod()} disabled={busy || !(newMethod.gateway || prefs.preferred_gateway || gateways[0]?.gateway) || !(newMethod.label?.trim() || newMethod.masked_identifier?.trim())} className="btn btn-outline btn-sm mt-2">{t('portal.profile.saveMethod')}</button>
                  </div>
                </div>
              </div>
            </div>}

              </div>
              {tab === 'overview' && (
              <div className={styles.sideColumn}>
                <div className={styles.sideCard}>
                  <div className={styles.sideCardHead}><ShieldCheck className="w-4 h-4" />{t('portal.service.title')}</div>
                  <p className={styles.sideCardText}>{t('portal.service.line')}</p>
                </div>
                <div className={styles.sideCard}>
                  <div className={styles.sideCardHead}><LifeBuoy className="w-4 h-4" />{t('portal.help.title')}</div>
                  <p className={styles.sideCardText}>{t('portal.help.body')}</p>
                  {(brand?.company_phone || brand?.company_email || brand?.support_whatsapp || brand?.support_hours) && (
                    <div className="text-xs text-muted-foreground space-y-0.5 mb-2">
                      {brand?.company_phone && <div>{t('portal.profile.phone')}: {brand.company_phone}</div>}
                      {brand?.company_email && <div>{t('portal.profile.email')}: {brand.company_email}</div>}
                      {brand?.support_whatsapp && <div>WhatsApp: {brand.support_whatsapp}</div>}
                      {brand?.support_hours && <div>{brand.support_hours}</div>}
                    </div>
                  )}
                  <button type="button" onClick={() => navigateTab('tickets')} className={`btn btn-outline btn-sm ${styles.sideAction}`}>{t('portal.getSupport')}</button>
                </div>
              </div>
              )}
            </div>
          </div>
        </main>
      </div>

      <nav className={styles.mobileDock} aria-label={t('portal.nav')}>
        {dockItems.map(renderDockButton)}
        <button type="button" onClick={openFocus} data-testid="portal-live-dock" className={`${styles.dockItem} ${focusOpen ? styles.dockItemActive : ''}`}>
          <Activity className="w-4 h-4" aria-hidden="true" /><span>{t('portal.overview.liveTraffic')}</span>
        </button>
        <button type="button" onClick={() => setMenuOpen(true)} aria-expanded={menuOpen} className={styles.dockItem}>
          <Menu className="w-4 h-4" aria-hidden="true" /><span>{t('portal.more')}</span>
        </button>
      </nav>

      {menuOpen && <div className={styles.drawerScrim} onClick={() => setMenuOpen(false)}>
        <div className={styles.drawer} onClick={e => e.stopPropagation()}>
          <div className={styles.drawerHead}>
            <div className={styles.brandGroup}><span className={styles.mark}>{brand?.logo_url ? <img src={brand.logo_url} alt={brandName} className="w-full h-full object-contain rounded" /> : brandInitial}</span><span className={styles.brandCopy}><strong>{brand?.company_name ? brandName : t('portal.customerPortal')}</strong><small>{sub.client_code}</small></span></div>
            <button type="button" onClick={() => setMenuOpen(false)} aria-label={t('portal.menu.close')} className={styles.iconButton}><X className="w-4 h-4" /></button>
          </div>
          <nav className={styles.drawerNav} aria-label={t('portal.nav')}>
            {tabs.map(renderNavButton)}
            <button type="button" onClick={openFocus} data-testid="portal-live-drawer" className={styles.navItem}>
              <Activity className="w-4 h-4" aria-hidden="true" /><span>{t('portal.overview.liveTraffic')}</span>
            </button>
          </nav>
          <div className={styles.drawerFooter}>
            <button type="button" onClick={() => { void load(token); setMenuOpen(false); }} className={styles.railAction}><RefreshCw className="w-4 h-4" />{t('portal.refresh')}</button>
            <button type="button" onClick={logout} className={styles.railAction}><LogOut className="w-4 h-4" />{t('portal.logout')}</button>
          </div>
        </div>
      </div>}

      {focusOpen && <div className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={t('portal.live.open')}>
        <div className="w-full max-w-3xl max-h-[92vh] overflow-auto rounded-2xl bg-card border border-border shadow-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-bold flex items-center gap-2"><Activity className="w-4 h-4 text-teal" />{t('portal.overview.liveTraffic')}</h2>
              <div className="text-xs text-muted-foreground">{sub.client_code} • {sub.username || ''}</div>
            </div>
            <div className="flex items-center gap-2">
              <span className={`badge ${focusOpen && !focusPaused && !focusError ? 'badge-success' : 'badge-secondary'}`}>{focusError ? 'ERROR' : focusPaused ? t('portal.live.pause') : '● LIVE · 1s'}</span>
              <button type="button" onClick={() => setFocusOpen(false)} aria-label={t('portal.menu.close')} className="p-2 rounded-lg hover:bg-muted"><X className="w-4 h-4" /></button>
            </div>
          </div>

          {focusError && <div className="alert alert-warning">{focusError}</div>}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3 rounded-xl border border-success/30 bg-success/5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-success">{t('portal.units.rx')}</div>
              <div className="text-2xl font-black tabular-nums">{fmtBps(focusView.rx.now)}</div>
              <div className="text-[11px] text-muted-foreground flex gap-3"><span>{t('portal.live.peak')}: {fmtBps(focusView.rx.peak)}</span><span>{t('portal.live.avg')}: {fmtBps(focusView.rx.avg)}</span></div>
            </div>
            <div className="p-3 rounded-xl border border-primary/30 bg-primary/5">
              <div className="text-[11px] font-bold uppercase tracking-wide text-primary">{t('portal.units.tx')}</div>
              <div className="text-2xl font-black tabular-nums">{fmtBps(focusView.tx.now)}</div>
              <div className="text-[11px] text-muted-foreground flex gap-3"><span>{t('portal.live.peak')}: {fmtBps(focusView.tx.peak)}</span><span>{t('portal.live.avg')}: {fmtBps(focusView.tx.avg)}</span></div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-muted-foreground">{t('portal.live.window')}:</span>
            <select className="form-select !w-auto !h-8 !text-xs" value={focusWindow} onChange={(e) => setFocusWindow(Number(e.target.value))}>
              <option value={30}>30 s</option><option value={60}>1 min</option><option value={120}>2 min</option><option value={300}>5 min</option>
            </select>
            <button type="button" onClick={() => setFocusPaused((p) => !p)} className="btn btn-outline btn-sm">{focusPaused ? t('portal.live.resume') : t('portal.live.pause')}</button>
            <button type="button" onClick={() => setFocusSamples([])} className="btn btn-outline btn-sm">{t('portal.refresh')}</button>
          </div>

          <div className="w-full h-44 sm:h-56 rounded-xl border border-border/60 bg-muted/20 p-2">
            {focusView.view.length > 1 ? (
              <svg viewBox="0 0 700 160" className="w-full h-full" preserveAspectRatio="none" role="img" aria-label={t('portal.overview.liveRate')}>
                <defs>
                  <linearGradient id="portalLtRx" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style={{ stopColor: 'var(--glass-teal)' }} stopOpacity="0.35"/><stop offset="100%" style={{ stopColor: 'var(--glass-teal)' }} stopOpacity="0.02"/></linearGradient>
                  <linearGradient id="portalLtTx" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style={{ stopColor: 'var(--glass-blue)' }} stopOpacity="0.28"/><stop offset="100%" style={{ stopColor: 'var(--glass-blue)' }} stopOpacity="0.02"/></linearGradient>
                </defs>
                {(() => {
                  const vals = focusView.view;
                  const max = Math.max(1, ...vals.map((s) => Math.max(Number(s.rx_bps || 0), Number(s.tx_bps || 0))));
                  const px = (i: number) => vals.length === 1 ? 350 : (i / (vals.length - 1)) * 700;
                  const py = (v: number) => 154 - (v / max) * 148;
                  const rx = vals.map((s, i) => `${px(i)},${py(Number(s.rx_bps || 0))}`).join(' ');
                  const tx = vals.map((s, i) => `${px(i)},${py(Number(s.tx_bps || 0))}`).join(' ');
                  return <>
                    <polygon points={`0,160 ${tx} 700,160`} fill="url(#portalLtTx)" />
                    <polygon points={`0,160 ${rx} 700,160`} fill="url(#portalLtRx)" />
                    <polyline fill="none" style={{ stroke: 'var(--glass-blue)' }} strokeWidth="2" points={tx} />
                    <polyline fill="none" style={{ stroke: 'var(--glass-teal)' }} strokeWidth="2.5" points={rx} />
                  </>;
                })()}
              </svg>
            ) : <div className="h-full flex items-center justify-center text-xs text-muted-foreground">{focusError ? t('portal.live.unavailable') : 'Collecting samples…'}</div>}
          </div>
        </div>
      </div>}
    </div>
  );
}
