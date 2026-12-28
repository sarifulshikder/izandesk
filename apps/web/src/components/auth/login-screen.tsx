'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { LanguageToggle } from '@/components/layout/language-toggle';
import {
  LogIn, User, Lock, Moon, Sun, ShieldCheck, Activity, RadioTower,
  ArrowUpRight, CheckCircle2, Network, Eye, EyeOff, Users, UserCog, Signal,
} from 'lucide-react';

export function LoginScreen() {
  const { login, verifyMfa, mfaRequired, mfaEnrollmentRequired, mfaEnrollment, loading, error, theme, toggleTheme } = useAuth();
  const router = useRouter();
  const [role, setRole] = useState<'admin' | 'customer'>('admin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [code, setCode] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerPassword, setCustomerPassword] = useState('');
  const [showCustomerPassword, setShowCustomerPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [apiStatus, setApiStatus] = useState<'checking' | 'ok' | 'down'>('checking');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  React.useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const r = await fetch(`${getApiBaseUrl()}/api/health`, { cache: 'no-store' });
        if (!alive) return;
        setApiStatus(r.ok ? 'ok' : 'down');
      } catch {
        if (alive) setApiStatus('down');
      }
    };
    void check();
    const t = setInterval(check, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const errs: Record<string, string> = {};
    if (!email.trim()) errs.email = 'Email or username is required';
    if (!password) errs.password = 'Password is required';
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      await login(email, password, remember);
    } catch (err: any) {
      setLocalError(err?.message || 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  const submitMfa = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSubmitting(true);
    setLocalError(null);
    try {
      await verifyMfa(code.trim());
    } catch (err: any) {
      setLocalError(err?.message || 'Verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCustomer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const errs: Record<string, string> = {};
    if (!customerId.trim()) errs.customerId = 'Client code, username, or phone is required';
    if (!customerPassword) errs.customerPassword = 'Password is required';
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;
    setSubmitting(true);
    setLocalError(null);
    try {
      const identifier = customerId.trim();
      if (!identifier || !customerPassword) throw new Error('Enter your client code and password');
      const result = await apiFetch<{ token: string }>('/api/portal/login', {
        method: 'POST',
        body: JSON.stringify({
          client_code: identifier,
          username: identifier,
          phone: identifier,
          password: customerPassword,
        }),
      });
      if (!result.token) throw new Error('Portal login did not return a session');
      localStorage.setItem('portal_token', result.token);
      router.push('/portal');
    } catch (err: any) {
      setLocalError(err?.message || 'Customer sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-shell">
      <aside className="auth-brand">
        <div className="flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/izan-logo.svg" alt="Izan" className="w-9 h-9 rounded-xl shadow-[var(--auth-logo-shadow)]" />
            <div className="leading-none">
              <div className="text-[16px] font-extrabold tracking-tight text-[var(--auth-title)]">Izan<span className="text-[var(--auth-accent)]">Desk</span></div>
              <div className="text-[9px] font-mono font-semibold uppercase tracking-[0.16em] text-[var(--auth-muted)] mt-1">ISP Control Plane</div>
            </div>
          </Link>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--auth-border)] bg-[var(--auth-chip-bg)] font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[var(--auth-muted)]">
            <span className="status-dot online" /> Optical Edition
          </span>
        </div>

        <div className="max-w-xl py-8 relative">
          <div className="pointer-events-none absolute -right-6 top-8 hidden lg:block" aria-hidden="true">
            <div className="relative w-40 h-40">
              <span className="absolute inset-0 rounded-full border border-[var(--auth-accent)]/15 animate-ping" style={{ animationDuration: '3s' }} />
              <span className="absolute inset-4 rounded-full border border-[var(--auth-accent)]/20 animate-ping" style={{ animationDuration: '2.4s' }} />
              <span className="absolute inset-8 rounded-full border border-[var(--auth-accent)]/25" />
              <span className="absolute inset-[4.2rem] rounded-full bg-[var(--auth-accent)]/15 border border-[var(--auth-accent)]/30" />
            </div>
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--auth-border)] bg-[var(--auth-chip-bg)] font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-[var(--auth-accent)] mb-5">
            <Signal className="w-3 h-3" /> Precision telecom operations
          </div>
          <h1 className="auth-title">The <em>calm</em> control room for modern ISPs.</h1>
          <p className="auth-lede mt-4">
            Subscribers, billing, optical telemetry, and field dispatch united in a single high-clarity workspace built for daily speed.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-7 max-w-lg">
            <div className="auth-feature">
              <RadioTower className="w-4 h-4" />
              <div><div className="auth-feature-title">Optical intelligence</div><div className="auth-feature-desc">OLT &amp; ONU telemetry with real-time dBm health.</div></div>
            </div>
            <div className="auth-feature">
              <Activity className="w-4 h-4" />
              <div><div className="auth-feature-title">Revenue pulse</div><div className="auth-feature-desc">Collections, MFS sync, and dues updated live.</div></div>
            </div>
            <div className="auth-feature">
              <Network className="w-4 h-4" />
              <div><div className="auth-feature-title">Network command</div><div className="auth-feature-desc">MikroTik, RADIUS, IPAM, and WireGuard together.</div></div>
            </div>
            <div className="auth-feature">
              <ShieldCheck className="w-4 h-4" />
              <div><div className="auth-feature-title">Role-aware access</div><div className="auth-feature-desc">Scoped workspaces for staff, NOC, and resellers.</div></div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-[var(--auth-border)] pt-4">
          <div className="flex items-center gap-7">
            {[['565+', 'Capabilities'], ['18', 'Telecom domains'], ['<2s', 'Auto-reactivation']].map(([v, l]) => (
              <div key={l}>
                <div className="text-[17px] font-bold tracking-tight text-[var(--auth-title)] font-mono tabular-nums">{v}</div>
                <div className="text-[9.5px] font-mono uppercase tracking-[0.1em] text-[var(--auth-muted)] font-semibold mt-0.5">{l}</div>
              </div>
            ))}
          </div>
          <span className="inline-flex items-center gap-1.5 text-[10.5px] text-[var(--auth-muted)]">
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--auth-accent-2)]" /> Platform ready
          </span>
        </div>
      </aside>

      <main className="auth-form-side relative">
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-mono ${apiStatus === 'ok' ? 'border-emerald-500/30 text-emerald-600 bg-emerald-500/5' : apiStatus === 'down' ? 'border-red-500/30 text-red-500 bg-red-500/5' : 'border-border text-muted-foreground bg-card'}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${apiStatus === 'ok' ? 'bg-emerald-500 animate-pulse' : apiStatus === 'down' ? 'bg-red-500' : 'bg-muted-foreground/50'}`} />
            {apiStatus === 'ok' ? 'API online' : apiStatus === 'down' ? 'API offline' : 'Checking API'}
          </span>
          <LanguageToggle />
          <button
            type="button"
            onClick={toggleTheme}
            className="topbar-icon-btn border border-border bg-card shadow-xs"
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-warning" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="w-full max-w-[416px]">
          <div className="flex lg:hidden items-center justify-center gap-2.5 mb-5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/izan-logo.svg" alt="Izan" className="w-8 h-8 rounded-lg" />
            <div className="leading-none">
              <div className="text-[15.5px] font-extrabold tracking-tight">Izan<span className="text-primary">Desk</span></div>
              <div className="text-[8.5px] font-mono font-semibold uppercase tracking-[0.16em] text-muted-foreground mt-0.5">ISP Control Plane</div>
            </div>
          </div>

          <div className="auth-card">
            <div className="auth-role-switch mb-5" role="tablist" aria-label="Sign in as">
              <button
                type="button"
                className={`auth-role-btn ${role === 'admin' ? 'active' : ''}`}
                role="tab"
                aria-selected={role === 'admin'}
                onClick={() => { setRole('admin'); setLocalError(null); }}
              >
                <UserCog className="w-3.5 h-3.5" /> Admin / Staff
              </button>
              <button
                type="button"
                className={`auth-role-btn ${role === 'customer' ? 'active' : ''}`}
                role="tab"
                aria-selected={role === 'customer'}
                onClick={() => { setRole('customer'); setLocalError(null); }}
              >
                <Users className="w-3.5 h-3.5" /> Customer Portal
              </button>
            </div>

            <div className="mb-5">
              <span className="page-eyebrow"><span className="w-1.5 h-1.5 rounded-full bg-primary" /> Secure access</span>
              <h2 className="text-[1.42rem] font-extrabold tracking-[-0.032em] leading-tight">
                {role === 'customer' ? 'Customer self-care' : 'Sign in to IzanDesk'}
              </h2>
              <p className="text-[12px] text-muted-foreground mt-1">
                {role === 'customer'
                  ? 'Use your client code, PPPoE username, or phone number.'
                  : 'Enter your operator credentials to open the workspace.'}
              </p>
            </div>

            {role === 'customer' ? (
              <form onSubmit={submitCustomer} className="space-y-3.5" data-testid="customer-login-form">
                <div>
                  <label className="form-label" htmlFor="customer-id">Client code / username / phone</label>
                  <div className="input-icon">
                    <User />
                    <input
                      id="customer-id"
                      value={customerId}
                      onChange={(e) => { setCustomerId(e.target.value); if (fieldErrors.customerId) setFieldErrors((p) => ({ ...p, customerId: '' })); }}
                      type="text"
                      autoComplete="username"
                      className={`form-control !h-[38px] ${fieldErrors.customerId ? '!border-danger focus:!ring-danger/20' : ''}`}
                      placeholder="IZN-00142 or 017..."
                      aria-invalid={!!fieldErrors.customerId}
                      required
                    />
                  </div>
                  {fieldErrors.customerId && <div className="text-[11px] text-danger mt-1">{fieldErrors.customerId}</div>}
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="form-label" htmlFor="customer-password">Password</label>
                    <Link href="/forgot-password" className="text-[11px] text-primary font-semibold hover:underline underline-offset-2 mb-1">Forgot password?</Link>
                  </div>
                  <div className="input-icon">
                    <Lock />
                    <input
                      id="customer-password"
                      value={customerPassword}
                      onChange={(e) => { setCustomerPassword(e.target.value); if (fieldErrors.customerPassword) setFieldErrors((p) => ({ ...p, customerPassword: '' })); }}
                      type={showCustomerPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      className={`form-control !h-[38px] !pr-9 ${fieldErrors.customerPassword ? '!border-danger focus:!ring-danger/20' : ''}`}
                      placeholder="Your portal password"
                      aria-invalid={!!fieldErrors.customerPassword}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowCustomerPassword((v) => !v)}
                      className="input-icon-btn"
                      aria-label={showCustomerPassword ? 'Hide password' : 'Show password'}
                      title={showCustomerPassword ? 'Hide password' : 'Show password'}
                    >
                      {showCustomerPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {fieldErrors.customerPassword && <div className="text-[11px] text-danger mt-1">{fieldErrors.customerPassword}</div>}
                </div>
                {localError && <div className="alert alert-danger">{localError}</div>}
                <button disabled={submitting || loading} type="submit" className="btn btn-primary w-full !h-[38px]">
                  <Users className="w-4 h-4" /> {submitting ? 'Signing in…' : 'Sign in to self-care'}
                </button>
              </form>
            ) : mfaRequired ? (
              <form onSubmit={submitMfa} className="space-y-3.5" data-testid="mfa-challenge">
                <div className="alert alert-primary">
                  <ShieldCheck className="w-4 h-4 shrink-0" /> {mfaEnrollmentRequired ? 'Set up two-factor authentication to continue.' : 'Two-factor verification is required for this account.'}
                </div>
                {mfaEnrollment && (
                  <div className="rounded-lg border border-border bg-muted/50 p-3 text-[11px]">
                    <div className="font-semibold mb-1.5">1. Add this secret to your authenticator app</div>
                    <code className="block break-all font-mono text-[12px] tracking-wide select-all">{mfaEnrollment.secret}</code>
                    <a href={mfaEnrollment.otpauth_uri} className="mt-1.5 inline-block text-primary underline underline-offset-2">Open otpauth:// link</a>
                    <div className="font-semibold mt-2.5 mb-1">2. Enter the 6-digit code below to confirm</div>
                  </div>
                )}
                <div>
                  <label className="form-label" htmlFor="mfa-code">{mfaEnrollmentRequired ? 'Authenticator code' : 'Authenticator or recovery code'}</label>
                  <div className="input-icon">
                    <Lock />
                    <input id="mfa-code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" className="form-control !h-[38px] tracking-[0.3em] font-mono" placeholder="000000" required autoFocus />
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1.5">{mfaEnrollmentRequired ? 'Enter the current code from your authenticator app.' : 'Enter the current 6-digit code, or a saved one-time recovery code.'}</p>
                </div>
                {(localError || error) && <div className="alert alert-danger">{localError || error}</div>}
                <button disabled={submitting || loading} type="submit" className="btn btn-primary w-full !h-[38px]">
                  <ShieldCheck className="w-4 h-4" /> {submitting ? 'Verifying…' : 'Verify and sign in'}
                </button>
              </form>
            ) : (
              <form onSubmit={submit} className="space-y-3.5">
                <div>
                  <label className="form-label" htmlFor="login-username">Username or email</label>
                  <div className="input-icon">
                    <User />
                    <input id="login-username" value={email} onChange={(e) => { setEmail(e.target.value); if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: '' })); }} type="text" autoComplete="username" className={`form-control !h-[38px] ${fieldErrors.email ? '!border-danger focus:!ring-danger/20' : ''}`} placeholder="you@company.com" aria-invalid={!!fieldErrors.email} required />
                  </div>
                  {fieldErrors.email && <div className="text-[11px] text-danger mt-1">{fieldErrors.email}</div>}
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="form-label" htmlFor="login-password">Password</label>
                    <Link href="/forgot-password" className="text-[11px] text-primary font-semibold hover:underline underline-offset-2 mb-1">Forgot password?</Link>
                  </div>
                  <div className="input-icon">
                    <Lock />
                    <input id="login-password" value={password} onChange={(e) => { setPassword(e.target.value); if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: '' })); }} type={showPassword ? 'text' : 'password'} autoComplete="current-password" className={`form-control !h-[38px] !pr-9 ${fieldErrors.password ? '!border-danger focus:!ring-danger/20' : ''}`} placeholder="Your password" aria-invalid={!!fieldErrors.password} required />
                    <button type="button" onClick={() => setShowPassword((v) => !v)} className="input-icon-btn" aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'}>
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {fieldErrors.password && <div className="text-[11px] text-danger mt-1">{fieldErrors.password}</div>}
                </div>
                <label className="form-check cursor-pointer select-none">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  Keep me signed in on this device
                </label>
                {(localError || error) && <div className="alert alert-danger">{localError || error}</div>}
                <button disabled={submitting || loading} type="submit" className="btn btn-primary w-full !h-[38px]">
                  <LogIn className="w-4 h-4" /> {submitting ? 'Signing in…' : 'Sign in to workspace'}
                </button>
              </form>
            )}

            <div className="mt-4 pt-3.5 border-t border-border flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              Customer? <Link href="/portal" className="text-primary font-semibold hover:underline underline-offset-2 inline-flex items-center gap-0.5">Open self-care portal <ArrowUpRight className="w-3 h-3" /></Link>
            </div>
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground mt-3.5 px-1">
            <span>© 2026 IzanDesk</span>
            <span>v1.0 · signal-atelier</span>
          </div>
        </div>
      </main>
    </div>
  );
}
