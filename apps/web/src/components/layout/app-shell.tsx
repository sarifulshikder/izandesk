'use client';

import React, { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { Sidebar } from '@/components/layout/sidebar';
import { Header } from '@/components/layout/header';
import { MobileBottomNav } from '@/components/layout/mobile-bottom-nav';
import { WorkspaceNav } from '@/components/layout/workspace-nav';
import { CommandPalette } from '@/components/dashboard/command-palette';
import AiChatBubble from '@/components/ai/chat-bubble';
import { ToastProvider } from '@/components/ui/toast';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const t = useT();
  // Resellers have no use for the admin dashboard — send them straight to their portal.
  const resellerRedirect = user?.role === 'RESELLER' && pathname === '/';
  useEffect(() => {
    if (resellerRedirect) window.location.replace('/resellers');
  }, [resellerRedirect]);
  // Public/self-contained routes render without admin chrome
  if (
    pathname?.startsWith('/portal') ||
    pathname?.startsWith('/expired') ||
    pathname?.startsWith('/walled-garden') ||
    pathname?.startsWith('/forgot-password') ||
    pathname?.startsWith('/hotspot-login') ||
    pathname?.startsWith('/hotspot-status')
  ) {
    return <>{children}</>;
  }

  if (resellerRedirect) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-muted-foreground">
        <div className="flex items-center gap-3 text-xs font-medium" role="status" aria-live="polite">
          <span className="w-4 h-4 rounded-full border-2 border-primary/25 border-t-primary animate-spin" />
          <span>{t('Redirecting…')}</span>
        </div>
      </div>
    );
  }

  return (
    <ToastProvider>
      <a href="#main-content" className="skip-link">{t('Skip to main content')}</a>
      <div className="page">
        <Sidebar />
        <div className="page-wrapper">
          <Header />
          <WorkspaceNav />
          <main id="main-content" tabIndex={-1} className="page-body pb-24 lg:pb-10">
            <div className="container-xl space-y-4">
              {children}
            </div>
          </main>
        </div>
      </div>
      <MobileBottomNav />
      <CommandPalette />
      <AiChatBubble />
    </ToastProvider>
  );
}
