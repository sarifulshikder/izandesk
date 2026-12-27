'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { LoginScreen } from './login-screen';

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const pathname = usePathname();
  // Public/self-contained routes (customer portal, captive notices, password recovery) do not require admin auth
  if (pathname?.startsWith('/portal') || pathname?.startsWith('/expired') || pathname?.startsWith('/walled-garden') || pathname?.startsWith('/forgot-password') || pathname?.startsWith('/hotspot-login') || pathname?.startsWith('/hotspot-status')) {
    return <>{children}</>;
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3.5 text-muted-foreground">
          <div className="relative flex items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/izan-logo.svg" alt="IzanDesk" className="w-11 h-11 rounded-xl shadow-md" />
            <span className="absolute -inset-2 rounded-2xl border border-primary/25 border-t-primary animate-spin" />
          </div>
          <div className="text-center">
            <div className="text-[13px] font-bold tracking-tight text-foreground">IzanDesk</div>
            <div className="text-[11px] font-mono text-muted-foreground mt-0.5">Loading workspace…</div>
          </div>
        </div>
      </div>
    );
  }

  if (!user) return <LoginScreen />;
  return <>{children}</>;
}
