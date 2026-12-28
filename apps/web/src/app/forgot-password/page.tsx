'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { getApiBaseUrl } from '@/lib/api';
import { KeyRound, Phone, Mail, MessageCircle, ArrowLeft, ExternalLink, ShieldCheck, User, Lock, CheckCircle2 } from 'lucide-react';

type Mode = 'customer' | 'staff';

export default function ForgotPasswordPage() {
  const [brand, setBrand] = useState<any>(null);
  const [tab, setTab] = useState<'reset' | 'support'>('reset');
  const [mode, setMode] = useState<Mode>('customer');
  const [identifier, setIdentifier] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [step, setStep] = useState<'request' | 'confirm' | 'done'>('request');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${getApiBaseUrl()}/api/portal/brand`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.brand) setBrand(d.brand); })
      .catch(() => {});
  }, []);

  const brandName = brand?.company_name || 'IzanDesk';
  const phone = String(brand?.company_phone || '');
  const email = String(brand?.company_email || '');
  const whatsapp = String(brand?.support_whatsapp || '');

  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null); setMsg(null);
    try {
      const endpoint = mode === 'staff' ? '/api/auth/forgot-password' : '/api/portal/forgot-password';
      const payload = mode === 'staff' ? { email: identifier } : { client_code: identifier, username: identifier, phone: identifier, email: identifier };
      const res = await fetch(`${getApiBaseUrl()}${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Could not send reset code');
      setMsg(data?.message || 'If the account exists, a reset code has been sent.');
      setStep('confirm');
    } catch (e: any) {
      setErr(e?.message || 'Could not send reset code');
    } finally { setBusy(false); }
  };

  const confirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null); setMsg(null);
    try {
      const endpoint = mode === 'staff' ? '/api/auth/reset-password' : '/api/portal/reset-password';
      const payload = mode === 'staff'
        ? { email: identifier, otp, new_password: newPassword }
        : { client_code: identifier, username: identifier, phone: identifier, email: identifier, otp, new_password: newPassword };
      const res = await fetch(`${getApiBaseUrl()}${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Could not reset password');
      setMsg(data?.message || 'Password reset successful.');
      setStep('done');
    } catch (e: any) {
      setErr(e?.message || 'Could not reset password');
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4">
      <div className="w-full max-w-lg space-y-3">
        <div className="flex items-center justify-center gap-2 mb-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/izan-logo.svg" alt={brandName} className="w-8 h-8 rounded-lg" />
          <span className="text-sm font-extrabold tracking-tight">{brandName}</span>
        </div>
        <div className="card p-6 space-y-4 shadow-md">
          <div className="flex items-start gap-3">
            <span className="icon-tile shrink-0"><KeyRound /></span>
            <div>
              <span className="page-eyebrow !mb-0.5">Account recovery</span>
              <h1 className="text-lg font-extrabold tracking-tight leading-tight">Reset your password</h1>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                Use a secure OTP reset when SMS/Email is configured, or contact your ISP support desk.
              </p>
            </div>
          </div>

          <div className="flex gap-1 p-1 rounded-lg bg-muted/50 border border-border">
            <button type="button" className={`flex-1 btn btn-sm ${tab === 'reset' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('reset')}>Self-Service OTP Reset</button>
            <button type="button" className={`flex-1 btn btn-sm ${tab === 'support' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('support')}>Contact ISP Support</button>
          </div>

          {tab === 'reset' ? (
            <div className="space-y-4">
              <div className="flex gap-2">
                <button type="button" className={`btn btn-sm ${mode === 'customer' ? 'btn-outline border-primary text-primary' : 'btn-outline'}`} onClick={() => { setMode('customer'); setStep('request'); setMsg(null); setErr(null); }}><User className="w-3.5 h-3.5" />Customer</button>
                <button type="button" className={`btn btn-sm ${mode === 'staff' ? 'btn-outline border-primary text-primary' : 'btn-outline'}`} onClick={() => { setMode('staff'); setStep('request'); setMsg(null); setErr(null); }}><ShieldCheck className="w-3.5 h-3.5" />Staff</button>
              </div>

              {step === 'done' ? (
                <div className="rounded-lg border border-success/30 bg-success/5 p-4 text-sm space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-success"><CheckCircle2 className="w-4 h-4" />Password reset successful</div>
                  <p className="text-muted-foreground text-xs">{msg || 'You can now sign in with your new password.'}</p>
                  <Link href={mode === 'staff' ? '/' : '/portal'} className="btn btn-primary btn-sm">Go to sign in</Link>
                </div>
              ) : (
                <form onSubmit={step === 'request' ? requestReset : confirmReset} className="space-y-3">
                  <div>
                    <label className="form-label">{mode === 'staff' ? 'Staff email' : 'Client code / username / phone / email'}</label>
                    <div className="input-icon">
                      {mode === 'staff' ? <Mail /> : <User />}
                      <input className="form-control !h-[38px]" value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder={mode === 'staff' ? 'you@company.com' : 'IZN-00142 or 017...'} required />
                    </div>
                  </div>

                  {step === 'confirm' && (
                    <>
                      <div>
                        <label className="form-label">6-digit reset code</label>
                        <input className="form-control !h-[38px] font-mono tracking-[0.2em]" value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" required />
                      </div>
                      <div>
                        <label className="form-label">New password</label>
                        <div className="input-icon">
                          <Lock />
                          <input className="form-control !h-[38px]" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Create a strong new password" autoComplete="new-password" required />
                        </div>
                      </div>
                    </>
                  )}

                  {err && <div className="alert alert-danger text-xs">{err}</div>}
                  {msg && !err && <div className="alert alert-primary text-xs">{msg}</div>}

                  <div className="flex gap-2">
                    <button type="submit" className="btn btn-primary flex-1" disabled={busy}>
                      {busy ? 'Please wait…' : step === 'request' ? 'Send reset code' : 'Reset password'}
                    </button>
                    {step === 'confirm' && (
                      <button type="button" className="btn btn-outline" onClick={() => { setStep('request'); setOtp(''); setNewPassword(''); }}>Back</button>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    {mode === 'customer'
                      ? 'A code is sent by SMS/Email when your account contact is registered and messaging is configured.'
                      : 'A code is sent to your staff email when SMTP/email is configured.'}
                  </p>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-2 leading-relaxed">
                <div><b className="text-foreground">Subscribers:</b> Share your Client Code or registered phone number with billing support to reset your portal password.</div>
                <div className="border-t border-border/70 pt-2"><b className="text-foreground">Staff &amp; Operators:</b> Contact your Super Admin or NOC lead to issue a password reset.</div>
              </div>
              {(phone || email || whatsapp) && (
                <div className="grid grid-cols-1 gap-1.5">
                  {phone && (
                    <a href={`tel:${phone}`} className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-primary/40 transition-colors">
                      <Phone className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span className="text-muted-foreground">Phone</span>
                      <span className="ml-auto font-mono font-semibold text-foreground">{phone}</span>
                    </a>
                  )}
                  {whatsapp && (
                    <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                      <MessageCircle className="w-3.5 h-3.5 text-success shrink-0" />
                      <span className="text-muted-foreground">WhatsApp</span>
                      <span className="ml-auto font-mono font-semibold text-foreground">{whatsapp}</span>
                    </div>
                  )}
                  {email && (
                    <a href={`mailto:${email}`} className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-primary/40 transition-colors">
                      <Mail className="w-3.5 h-3.5 text-info shrink-0" />
                      <span className="text-muted-foreground">Email</span>
                      <span className="ml-auto font-mono font-semibold text-foreground truncate">{email}</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <Link href="/" className="btn btn-outline flex-1">
              <ArrowLeft className="w-3.5 h-3.5" /> Back to sign in
            </Link>
            <Link href="/portal" className="btn btn-outline">
              Portal <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
