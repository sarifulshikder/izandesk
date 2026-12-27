'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { getApiBaseUrl } from '@/lib/api';
import { KeyRound, Phone, Mail, MessageCircle, ArrowLeft, ExternalLink } from 'lucide-react';

export default function ForgotPasswordPage() {
  const [brand, setBrand] = useState<any>(null);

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

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4">
      <div className="w-full max-w-md space-y-3">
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
              <h1 className="text-lg font-extrabold tracking-tight leading-tight">Forgot password</h1>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                Password resets are handled by your administrator or ISP support desk to keep accounts protected.
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-2 leading-relaxed">
            <div><b className="text-foreground">Subscribers:</b> Share your Client Code or registered phone number with billing support to reset your portal password. Change it anytime from the Profile tab afterward.</div>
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

          <div className="flex gap-2 pt-1">
            <Link href="/" className="btn btn-primary flex-1">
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
