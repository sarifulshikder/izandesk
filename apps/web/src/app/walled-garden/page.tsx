'use client';

import React, { useEffect, useState } from 'react';
import { getApiBaseUrl } from '@/lib/api';
import { LanguageToggle } from '@/components/layout/language-toggle';
import { useT } from '@/lib/use-translation';
import { AlertTriangle, CreditCard, Home, Phone, Mail, MessageCircle } from 'lucide-react';

export default function WalledGardenPage() {
  const t = useT();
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
  const whatsapp = String(brand?.support_whatsapp || '').replace(/[^0-9]/g, '');

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center p-4 sm:p-6 gap-4">
      <div className="w-full max-w-xl">
        <div className="flex justify-end mb-3">
          <LanguageToggle />
        </div>

        <div className="card overflow-hidden">
          <div className="px-6 py-5 border-b border-border bg-card-cap/60 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-warning/10 text-warning border border-warning/20">
              <AlertTriangle className="w-5 h-5" />
            </span>
            <div>
              <span className="page-eyebrow">{brandName} · {t('portal.selfCare')}</span>
              <h1 className="text-[17px] font-bold text-foreground">
                {t('portal.captive.titleWalledGarden')}
              </h1>
            </div>
          </div>

          <div className="p-6 space-y-4">
            <p className="text-[13px] text-muted-foreground leading-relaxed">
              {t('portal.captive.walledHint')}
            </p>

            <div className="alert alert-warning">
              <div className="font-semibold text-sm mb-1">
                {t('portal.captive.subtitle')}
              </div>
              <ul className="list-disc pl-5 space-y-1 text-[12px] leading-relaxed">
                <li>{t('portal.captive.supportHint')}</li>
              </ul>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <a
                href="/portal/pay-now"
                className="btn btn-primary justify-center"
              >
                <CreditCard className="w-4 h-4" />
                {t('portal.captive.payDueNow')}
              </a>
              <a href="/portal" className="btn btn-outline justify-center">
                <Home className="w-4 h-4" />
                {t('portal.captive.openPortal')}
              </a>
            </div>

            <p className="text-[11px] text-muted-foreground leading-relaxed border-t border-border pt-3">
              {t('portal.invoices.confirmHint')}
            </p>

            {(phone || email || whatsapp) && (
              <div className="flex flex-wrap gap-2 text-[11px]">
                {phone && (
                  <a href={`tel:${phone}`} className="btn btn-outline btn-sm">
                    <Phone className="w-3 h-3" />
                    {phone}
                  </a>
                )}
                {whatsapp && (
                  <a href={`https://wa.me/${whatsapp}`} target="_blank" rel="noreferrer" className="btn btn-outline btn-sm">
                    <MessageCircle className="w-3 h-3" />
                    WhatsApp
                  </a>
                )}
                {email && (
                  <a href={`mailto:${email}`} className="btn btn-outline btn-sm">
                    <Mail className="w-3 h-3" />
                    {email}
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
