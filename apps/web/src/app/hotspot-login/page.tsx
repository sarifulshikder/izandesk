'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getApiBaseUrl } from '@/lib/api';
import { safeLoginTarget, savePortalToken } from '@/lib/hotspot';
import { Wifi, Ticket, Smartphone, Loader2, CheckCircle2, AlertCircle, CreditCard, ShieldCheck } from 'lucide-react';

/**
 * Hotspot captive-portal sign-in (public, no staff auth).
 *
 * A phone that joins the Wi-Fi hotspot is captive-redirected here by the router.
 * The redirect carries the client's MAC (and optionally the router login URL +
 * original destination) as query params:
 *   /hotspot-login?mac=AA:BB:...&login_url=http://172.31.0.1/login&dst=...
 *
 * The visitor either:
 *   1) signs in with a voucher code or a mobile number + PIN, or
 *   2) buys a pass online (Buy tab): IzanDesk opens a bKash tokenized checkout
 *      for the package price; after the verified gateway callback the page
 *      polls /purchase-status and calls /connect, which provisions and logs the
 *      device in server-side (the voucher code is never exposed to the page).
 *
 * The gateway redirect lands back here with ?purchase=<payment_ref> (plus the
 * original mac/login_url/dst), which triggers the status polling + auto-login.
 */

type Mode = 'voucher' | 'mobile' | 'buy';

type Pkg = {
  id: string;
  name: string;
  price: number;
  validity: string;
  description?: string | null;
};

export default function HotspotLoginPage() {
  const router = useRouter();
  const [brand, setBrand] = useState<any>(null);
  const [mode, setMode] = useState<Mode>('voucher');
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [remember, setRemember] = useState(true);
  const [lang, setLang] = useState<'en'|'bn'>('en');
  const [mac, setMac] = useState('');
  const [loginUrl, setLoginUrl] = useState('');
  const [dst, setDst] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Buy-tab state
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [packagesLoaded, setPackagesLoaded] = useState(false);
  const [packagesError, setPackagesError] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);
  const [payWait, setPayWait] = useState<string | null>(null); // payment_ref awaiting gateway confirmation
  // payment_ref we are finishing server-side via /connect. While set, an effect
  // calls /connect and retries while the phone is off the Wi-Fi (needs_wifi).
  const [connectWait, setConnectWait] = useState<string | null>(null);
  const [payerPhone, setPayerPhone] = useState('');

  const pollStop = useRef(false);

  // Read captive-portal query params on the client (avoids Suspense/useSearchParams).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setMac(String(q.get('mac') || '').trim());
    // Query params are attacker-controlled: only keep safe http(s) targets.
    setLoginUrl(safeLoginTarget(q.get('login_url') || q.get('loginUrl')));
    setDst(safeLoginTarget(q.get('dst')));
    const purchaseRef = String(q.get('purchase') || q.get('payment_ref') || '').trim();
    const bkashStatus = String(q.get('bkash') || '').trim().toLowerCase();
    // Deep-link into a tab (e.g. the status page's Renew button uses ?tab=buy).
    const tabParam = String(q.get('tab') || '').trim().toLowerCase();
    if (tabParam === 'buy' || tabParam === 'mobile') setMode(tabParam);
    try {
      const savedCode = localStorage.getItem('iz_hotspot_voucher') || '';
      const savedPhone = localStorage.getItem('iz_hotspot_phone') || '';
      if (savedCode) setCode(savedCode);
      if (savedPhone) { setPhone(savedPhone); setPayerPhone(savedPhone); }
      const savedLang = localStorage.getItem('iz_hotspot_lang');
      if (savedLang === 'bn' || savedLang === 'en') setLang(savedLang);
    } catch {}
    const failed = ['failed', 'cancelled', 'cancel', 'error'].includes(bkashStatus);
    if (purchaseRef && failed) {
      // The gateway bounced us back with a non-success status: the payment did
      // not go through. Do not poll — show the real outcome and let them retry.
      setMode('buy');
      setError(bkashStatus === 'cancelled' || bkashStatus === 'cancel'
        ? 'The payment was cancelled. Nothing was charged — you can try again.'
        : 'The payment was not completed. Nothing was charged — please try again.');
    } else if (purchaseRef) {
      // Returned from the payment gateway: wait for the verified status.
      setMode('buy');
      setPayWait(purchaseRef.startsWith('HOTSPOT-') ? purchaseRef : null);
    }
    fetch(`${getApiBaseUrl()}/api/hotspot/portal/brand`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.brand) setBrand(d.brand); })
      .catch(() => {});
  }, []);

  const brandName = brand?.company_name || 'IzanDesk';
  const supportPhone = String(brand?.company_phone || '');
  const currencySymbol = String(brand?.currency_symbol || '৳');

  /** After a successful server-side login the device is online: go straight to
   *  the premium status page (carrying mac + original destination when present). */
  const goToStatus = useCallback(() => {
    const params = new URLSearchParams();
    if (mac) params.set('mac', mac);
    if (dst) params.set('dst', dst);
    const qs = params.toString();
    router.push(`/hotspot-status${qs ? `?${qs}` : ''}`);
  }, [router, mac, dst]);

  /** Complete the MikroTik HTTP login by auto-submitting the provisioned credentials. */
  const completeRouterLogin = useCallback((login: { username: string; password: string }) => {
    const target = safeLoginTarget(loginUrl) || 'http://172.31.0.1/login';
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = target;
    form.style.display = 'none';
    const add = (name: string, value: string) => {
      const i = document.createElement('input');
      i.type = 'hidden'; i.name = name; i.value = value;
      form.appendChild(i);
    };
    add('username', login.username);
    add('password', login.password);
    if (safeLoginTarget(dst)) add('dst', safeLoginTarget(dst));
    document.body.appendChild(form);
    form.submit();
  }, [loginUrl, dst]);

  // Auto-connect on page load: if this device already has a PAID purchase whose
  // router login never happened (e.g. the payment finished while the phone was
  // locked or the page was closed), complete it hands-free via /connect.
  const triedAutoConnect = useRef(false);
  useEffect(() => {
    if (!mac || payWait || connectWait || triedAutoConnect.current) return;
    triedAutoConnect.current = true;
    (async () => {
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/purchase-latest?mac=${encodeURIComponent(mac)}`, { cache: 'no-store' });
        const d = await res.json().catch(() => ({}));
        const p = d?.purchase;
        if (!res.ok || !p?.auto_login || !p?.payment_ref) return;
        // A PAID purchase is still waiting to be logged in: finish it hands-free
        // via /connect (server-side /ip/hotspot/active/login). No voucher code is
        // ever shown or typed by the customer.
        setMode('buy');
        setDone('Payment found — connecting you automatically…');
        setConnectWait(String(p.payment_ref));
      } catch { /* offline/hiccup: the customer can still sign in manually */ }
    })();
  }, [mac, payWait, connectWait]);

  const loadPackages = useCallback(async () => {
    if (packagesLoaded || buying) return;
    setPackagesError(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/packages`, { cache: 'no-store' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.message || `Could not load packages (${res.status})`);
      setPackages(Array.isArray(d?.packages) ? d.packages : []);
      setPackagesLoaded(true);
    } catch (e: any) {
      setPackagesError(e?.message || 'Could not load packages.');
    }
  }, [packagesLoaded, buying]);

  // Load the catalogue when the Buy tab is first shown (or on gateway return).
  useEffect(() => {
    if (mode === 'buy' && !packagesLoaded && !payWait) void loadPackages();
  }, [mode, packagesLoaded, payWait, loadPackages]);

  /** Finish a PAID purchase server-side: call /connect (MikroTik
   *  /ip/hotspot/active/login). If the phone is not on the Wi-Fi yet (mobile
   *  data during the bKash app switch) the API answers needs_wifi; keep retrying
   *  until the device rejoins, so the customer is connected hands-free. */
  useEffect(() => {
    if (!connectWait || !mac) return;
    let stopped = false;
    let attempts = 0;
    const tick = async () => {
      if (stopped) return;
      attempts++;
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ mac, payment_ref: connectWait }),
        });
        const d = await res.json().catch(() => ({}));
        if (stopped) return;
        if (res.ok && d?.connected) {
          // Online: straight to the premium status page.
          savePortalToken(mac, d.portal_token);
          setConnectWait(null);
          setPayWait(null);
          goToStatus();
          return;
        }
        if (res.ok && d?.needs_wifi) {
          setDone('Payment received. Reconnect to this Wi-Fi to finish — this page will connect you automatically.');
        } else {
          setDone(null);
          setError(d?.message || 'Could not complete the purchase automatically. Please contact support with your reference.');
          setConnectWait(null);
          return;
        }
      } catch {
        if (stopped) return;
        setDone('Payment received. Reconnect to this Wi-Fi to finish — this page will connect you automatically.');
      }
      if (!stopped && attempts < 60) window.setTimeout(() => void tick(), 4000);
      else if (!stopped) {
        setError('Still waiting for the Wi-Fi connection. Please reconnect to the Wi-Fi and reopen the login page.');
        setConnectWait(null);
      }
    };
    void tick();
    return () => { stopped = true; };
  }, [connectWait, mac, goToStatus]);

  /** Poll the purchase status after a gateway redirect; on PAID, hand off to the
   *  /connect flow above. The voucher code is never exposed to the page. */
  useEffect(() => {
    if (!payWait || !mac) return;
    pollStop.current = false;
    const started = Date.now();
    const tick = async () => {
      if (pollStop.current) return;
      try {
        const res = await fetch(
          `${getApiBaseUrl()}/api/hotspot/portal/purchase-status?mac=${encodeURIComponent(mac)}&ref=${encodeURIComponent(payWait)}`,
          { cache: 'no-store' },
        );
        const d = await res.json().catch(() => ({}));
        if (pollStop.current) return;
        if (res.ok && d?.paid) {
          // Payment confirmed: finish the login server-side via /connect.
          setPayWait(null);
          setConnectWait(payWait);
          return;
        }
        if (res.ok && (d?.status === 'FAILED' || d?.status === 'EXPIRED')) {
          setPayWait(null);
          setError('The payment was not completed. Nothing was charged — please try again.');
          return;
        }
        if (Date.now() - started > 180_000) {
          setPayWait(null);
          setError('Still waiting for payment confirmation. If you completed the payment, press Refresh in a moment.');
          return;
        }
      } catch { /* network hiccup: keep polling */ }
      if (!pollStop.current) window.setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => { pollStop.current = true; };
  }, [payWait, mac]);

  /** Start an online purchase: open the bKash tokenized checkout for a package. */
  const buy = async (p: Pkg) => {
    setError(null); setDone(null);
    if (!mac) {
      setError('This page must be opened from the Wi-Fi captive portal (no device MAC detected). Please reconnect to the hotspot and try again.');
      return;
    }
    const payer = payerPhone.replace(/[\s-]/g, '');
    if (payer && !/^01[3-9]\d{8}$/.test(payer)) {
      setError('Enter a valid Bangladeshi mobile number for the bKash payer (01XXXXXXXXX), or leave it blank.');
      return;
    }
    setBuying(p.id);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/purchase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ mac, package_id: p.id, login_url: loginUrl || undefined, dst: dst || undefined, payer_phone: payer || undefined }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.message || `Could not start the purchase (${res.status})`);
      if (d?.passthrough_warning) setError(d.passthrough_warning);
      if (d?.checkout_url) {
        setDone('Redirecting to the secure payment page…');
        window.setTimeout(() => { window.location.href = String(d.checkout_url); }, 400);
        return;
      }
      if (d?.simulated) {
        // Sandbox/dev simulation: no external page to open; poll like a real return.
        setPayWait(String(d.payment_ref));
        setDone('Sandbox checkout — waiting for confirmation…');
        return;
      }
      throw new Error('The payment gateway did not return a checkout page. Please try again.');
    } catch (e: any) {
      setError(e?.message || 'Could not start the purchase.');
    } finally {
      setBuying(null);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setDone(null);
    if (!mac) { setError('This page must be opened from the Wi-Fi captive portal (no device MAC detected). Please reconnect to the hotspot and try again.'); return; }
    if (remember) { try { localStorage.setItem('iz_hotspot_voucher', code.trim()); localStorage.setItem('iz_hotspot_phone', phone.trim()); localStorage.setItem('iz_hotspot_lang', lang); } catch {} }
    setBusy(true);
    try {
      const body = mode === 'voucher'
        ? { mode: 'voucher', code: code.trim(), mac }
        : { mode: 'mobile', phone: phone.trim(), pin, mac };
      const res = await fetch(`${getApiBaseUrl()}/api/hotspot/portal/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `Sign-in failed (${res.status})`);
      savePortalToken(mac, data?.portal_token);
      if (data?.connected) {
        // Server-side /ip/hotspot/active/login succeeded — go to the premium status page.
        goToStatus();
      } else if (data?.needs_wifi) {
        // Off the Wi-Fi (e.g. mobile data): never submit router credentials.
        setDone('Signed in. Reconnect to the Wi-Fi to finish connecting.');
      } else if (data?.login?.username && data?.login?.password) {
        // Fallback: the server could not log the device in directly, so submit the
        // MikroTik HTTP login form. Only works on the plain-HTTP captive portal
        // (the public HTTPS portal's CSP blocks cross-origin form POSTs).
        setDone('Signed in — connecting you to the internet…');
        completeRouterLogin(data.login);
      } else {
        setDone('Signed in. You may now close this page.');
      }
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const primary = brand?.primary_color || '#067a57';

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4">
      <div className="card w-full max-w-md overflow-hidden shadow-lg">
        <div className="px-6 pt-6 pb-5 sm:px-7 text-center border-b border-border/70" style={{ background: `radial-gradient(420px 180px at 50% -20%, ${primary}22, transparent 70%)` }}>
          {brand?.logo_url
            ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brand.logo_url} alt={brandName} className="h-11 mx-auto mb-2.5 object-contain" />
            )
            : <div className="mx-auto mb-2.5 w-11 h-11 rounded-xl flex items-center justify-center shadow-sm" style={{ background: primary }}><Wifi className="w-5 h-5 text-white" /></div>}
          <span className="page-eyebrow justify-center">{brandName} · Wi-Fi</span>
          <h1 className="text-lg font-extrabold tracking-tight mt-0.5">Connect to {brandName}</h1>
          <p className="text-xs text-muted-foreground mt-1">Sign in with a voucher, buy a pass, or use your mobile number &amp; PIN.</p>
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-muted border border-border">
            <button type="button" onClick={() => { setMode('voucher'); setError(null); }}
              className={`h-8 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${mode === 'voucher' ? 'bg-card text-primary shadow-xs border border-primary/20' : 'text-muted-foreground hover:text-foreground'}`}>
              <Ticket className="w-3.5 h-3.5" /> Voucher
            </button>
            <button type="button" onClick={() => { setMode('buy'); setError(null); }}
              className={`h-8 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${mode === 'buy' ? 'bg-card text-primary shadow-xs border border-primary/20' : 'text-muted-foreground hover:text-foreground'}`}>
              <CreditCard className="w-3.5 h-3.5" /> Buy
            </button>
            <button type="button" onClick={() => { setMode('mobile'); setError(null); }}
              className={`h-8 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${mode === 'mobile' ? 'bg-card text-primary shadow-xs border border-primary/20' : 'text-muted-foreground hover:text-foreground'}`}>
              <Smartphone className="w-3.5 h-3.5" /> Mobile
            </button>
          </div>

          {error && <div className="alert alert-danger flex items-start gap-2 text-sm"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /><span>{error}</span></div>}
          {done && <div className="alert alert-success flex items-start gap-2 text-sm"><CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /><span>{done}</span></div>}

          {mode === 'buy' ? (
            <div className="space-y-3">
              {!payWait && (
                <div>
                  <label htmlFor="buyer-phone" className="text-xs font-semibold text-muted-foreground">bKash payer number (optional)</label>
                  <input id="buyer-phone" className="form-control mt-1" placeholder="01XXXXXXXXX" inputMode="tel" autoComplete="tel"
                    value={payerPhone} onChange={(e) => setPayerPhone(e.target.value)} />
                  <div className="text-[11px] text-muted-foreground mt-1">Add the number you pay from to help us verify your payment faster.</div>
                </div>
              )}
              {payWait ? (
                <div className="space-y-3 py-2 text-center">
                  <Loader2 className="w-8 h-8 mx-auto animate-spin text-primary" />
                  <div className="text-sm font-semibold">Waiting for payment confirmation…</div>
                  <div className="text-xs text-muted-foreground">Complete the payment in the page that just opened. This screen updates automatically — you will be connected without typing anything.</div>
                  <button type="button" className="btn btn-outline btn-sm mx-auto" onClick={() => { setPayWait(null); void loadPackages(); }}>
                    Cancel and pick another package
                  </button>
                </div>
              ) : (
                <>
                  {!packagesLoaded && !packagesError && (
                    <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                      <Loader2 className="w-4 h-4 animate-spin" /> Loading packages…
                    </div>
                  )}
                  {packagesError && (
                    <div className="space-y-2">
                      <div className="text-sm text-muted-foreground">{packagesError}</div>
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => { setPackagesLoaded(false); void loadPackages(); }}>Retry</button>
                    </div>
                  )}
                  {packagesLoaded && packages.length === 0 && (
                    <div className="text-sm text-muted-foreground py-4 text-center">No packages are on sale right now. Please contact support.</div>
                  )}
                  {packagesLoaded && packages.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-3 rounded-xl border p-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2"><div className="text-sm font-semibold truncate">{p.name}</div>{packages.length > 1 && p.id === packages[Math.min(1, packages.length-1)]?.id && <span className="badge badge-warning text-[9px]">Popular</span>}</div>
                        <div className="text-xs text-muted-foreground">{p.validity}{p.description ? ` · ${p.description}` : ''}</div>
                      </div>
                      <button type="button" disabled={!!buying || !!payWait} className="btn btn-primary btn-sm shrink-0" onClick={() => void buy(p)}>
                        {buying === p.id
                          ? <><Loader2 className="w-4 h-4 animate-spin" /> Opening…</>
                          : <>{currencySymbol}{Number(p.price).toFixed(0)} · Pay</>}
                      </button>
                    </div>
                  ))}
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground pt-1">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Secure payment via bKash tokenized checkout. Your pass activates automatically after payment.</span>
                  </div>
                </>
              )}
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              {mode === 'voucher' ? (
                <div>
                  <label htmlFor="voucher-code" className="text-xs font-semibold text-muted-foreground">Voucher code</label>
                  <input id="voucher-code" className="form-control mt-1" placeholder="Enter your voucher code" value={code}
                    onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" required />
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor="portal-phone" className="text-xs font-semibold text-muted-foreground">Mobile number</label>
                    <input id="portal-phone" className="form-control mt-1" placeholder="01XXXXXXXXX" inputMode="tel" value={phone}
                      onChange={(e) => setPhone(e.target.value)} autoComplete="tel" required />
                  </div>
                  <div>
                    <label htmlFor="portal-pin" className="text-xs font-semibold text-muted-foreground">PIN</label>
                    <input id="portal-pin" className="form-control mt-1" placeholder="Your PIN" type="password" inputMode="numeric" value={pin}
                      onChange={(e) => setPin(e.target.value)} autoComplete="current-password" required />
                  </div>
                </>
              )}

              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={remember} onChange={(e)=>setRemember(e.target.checked)} />
                {lang==='bn' ? 'ভাউচার/ফোন মনে রাখুন' : 'Remember voucher/phone'}
              </label>

              <button type="submit" disabled={busy} className="btn btn-primary w-full">
                {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> Signing in…</> : <><Wifi className="w-4 h-4" /> Connect</>}
              </button>
            </form>
          )}

          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pt-1">
            <div className="space-y-1">
              {mac ? <div>{lang==='bn' ? 'ডিভাইস সনাক্ত:' : 'Device detected:'} <span className="font-mono">{mac}</span></div>
                   : <div className="text-warning">{lang==='bn' ? 'স্বয়ংক্রিয় সংযোগের জন্য Wi-Fi লগইন পপআপ থেকে এই পেজ খুলুন।' : 'Open this page from the Wi-Fi login popup to connect automatically.'}</div>}
              {supportPhone && <div>{lang==='bn' ? 'সাহায্য দরকার?' : 'Need help?'} <a href={`tel:${supportPhone}`} className="text-primary hover:underline">{supportPhone}</a></div>}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={()=>{ const next = lang==='en'?'bn':'en'; setLang(next); try{localStorage.setItem('iz_hotspot_lang',next);}catch{} }}>{lang==='en'?'বাংলা':'EN'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
