'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { getApiBaseUrl } from '@/lib/api';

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
      <div className="card w-full max-w-md overflow-hidden">
        <div className="px-6 pt-6 sm:px-8 sm:pt-8">
          <span className="page-eyebrow">{brandName} · Account recovery</span>
        </div>
        <div className="p-6 sm:p-8 pt-4 space-y-4">
          <div>
            <h1 className="text-xl font-bold">Forgot password</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Password resets are handled by your administrator or ISP support team for account security.
            </p>
          </div>
          <div className="text-sm text-muted-foreground space-y-2">
            <p>If you cannot sign in:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><b>Subscribers:</b> Contact ISP billing/support with your Client Code or registered phone number to reset your portal password. Once signed in, you can change it anytime from the <b>Profile</b> tab.</li>
              <li><b>Staff / Operators:</b> Contact your Super Admin or NOC lead to reset your workspace password.</li>
            </ul>
            {(phone || email || whatsapp) && (
              <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs space-y-1 mt-2">
                <div className="font-semibold text-foreground">{brandName} Support</div>
                {phone && <div>Phone: <a href={`tel:${phone}`} className="text-primary hover:underline">{phone}</a></div>}
                {whatsapp && <div>WhatsApp: {whatsapp}</div>}
                {email && <div>Email: <a href={`mailto:${email}`} className="text-primary hover:underline">{email}</a></div>}
              </div>
            )}
          </div>
          <div className="pt-2 flex gap-2">
            <Link href="/" className="btn btn-primary">
              Back to sign in
            </Link>
            <Link href="/portal" className="btn btn-outline">
              Open portal
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
