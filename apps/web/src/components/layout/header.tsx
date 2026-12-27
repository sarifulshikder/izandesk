'use client';

import React, { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { useT } from '@/lib/use-translation';
import { LanguageToggle } from '@/components/layout/language-toggle';
import { AppearanceControls } from '@/components/settings/appearance-controls';
import { UserRole } from '@izandesk/shared-types';
import {
  Search, Bell, Command, ChevronDown, Menu, Sun, Moon,
  LogOut, User, ShieldCheck, Plus, Ticket, Network, RadioTower, Receipt, Palette, CreditCard, Settings,
} from 'lucide-react';

const PAGE_LABELS: Record<string, string> = {
  '': 'Overview',
  subscribers: 'Subscribers',
  leads: 'Leads Pipeline',
  'installation-orders': 'Installation Orders',
  'kyc-review': 'KYC Review',
  billing: 'Billing & Dues',
  collections: 'Collections',
  payments: 'Payments',
  'due-report': 'Due Report',
  mfs: 'MFS Reconciliation',
  'tax-profiles': 'Tax Profiles',
  'adjust-bill': 'Adjust Bill',
  waivers: 'Waivers',
  bw: 'BW & Upstream',
  ipam: 'IPAM',
  resellers: 'Resellers',
  routers: 'Routers & Edge',
  bandwidth: 'Bandwidth & QoS',
  radius: 'RADIUS & AAA',
  wireguard: 'WireGuard',
  acs: 'ACS / TR-069',
  olts: 'FTTH & OLTs',
  gis: 'Fiber GIS',
  inventory: 'Inventory',
  tickets: 'Tickets & CRM',
  messaging: 'Messaging',
  finance: 'Finance',
  reports: 'Reports',
  hr: 'HR & Payroll',
  procurement: 'Procurement',
  hotspot: 'Hotspot',
  audit: 'Audit Log',
  migration: 'Migration',
  plugins: 'Plugins',
  'payment-gateways': 'Gateways',
  settings: 'Settings',
  update: 'System Update',
  'geo-locations': 'Geo Locations',
  system: 'System',
  health: 'Health & Backup',
  'ai-assistant': 'AI Copilot',
  'ai-settings': 'AI Settings',
  portal: 'Customer Portal',
  'walled-garden': 'Walled Garden',
  'client-locations': 'Locations',
  accounts: 'Accounts',
  'all-info': 'All Info',
};

function titleCase(s: string) {
  return s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function Header() {
  const {
    user, token, activeRole, switchRole, theme, toggleTheme,
    setCommandPaletteOpen, isMobileMenuOpen, toggleMobileMenu, logout,
  } = useAuth();
  const t = useT();
  const [roleOpen, setRoleOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unread, setUnread] = useState(0);
  const router = useRouter();
  const pathname = usePathname();
  const isReseller = user?.role === 'RESELLER';

  const closeAll = () => {
    setRoleOpen(false);
    setNotifOpen(false);
    setUserOpen(false);
    setAppearanceOpen(false);
    setQuickOpen(false);
  };

  useEffect(() => {
    if (!roleOpen && !notifOpen && !userOpen && !appearanceOpen && !quickOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.('[data-topbar-menu]')) closeAll();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAll(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [roleOpen, notifOpen, userOpen, appearanceOpen, quickOpen]);

  useEffect(() => {
    if (!isReseller || !token) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await apiFetch<any>('/api/resellers/me/notification-log?unread=1', {}, token).catch(() => null);
        if (alive && r) { setNotifications(r.data || []); setUnread(r.unread || 0); }
      } catch {}
    };
    void load();
    const timer = setInterval(load, 60000);
    return () => { alive = false; clearInterval(timer); };
  }, [isReseller, token]);

  if (!user || !activeRole) return null;

  const roles: { role: UserRole; label: string; desc: string }[] = [
    { role: 'SUPER_ADMIN', label: t('Super Admin'), desc: t('Full ISP ownership & ledger') },
    { role: 'NOC_ENGINEER', label: t('NOC Engineer'), desc: t('Routers, OLTs & AAA policies') },
    { role: 'BILLING_OPERATOR', label: t('Billing Operator'), desc: t('Collections & invoices') },
    { role: 'TECHNICIAN', label: t('Field Technician'), desc: t('Assigned tickets & optical') },
    { role: 'RESELLER', label: t('CyberNet Reseller'), desc: t('Sub-ISP wholesale wallet') },
  ];

  const quickActions = isReseller
    ? [
        { label: t('New Ticket'), href: '/tickets?new=1', icon: Ticket },
        { label: t('Wallet & Recharge'), href: '/resellers/wallet', icon: CreditCard },
        { label: t('Renew Subscriber'), href: '/resellers/renew', icon: Receipt },
      ]
    : [
        { label: t('New Ticket'), href: '/tickets?new=1', icon: Ticket },
        { label: t('Add Router'), href: '/routers?new=1', icon: Network },
        { label: t('Add OLT'), href: '/olts?new=1', icon: RadioTower },
        { label: t('Open Billing'), href: '/billing', icon: Receipt },
      ];

  const seg = (pathname || '/').split('/').filter(Boolean);
  const pageTitle = t(PAGE_LABELS[seg[0] || ''] || (seg[0] ? titleCase(seg[0]) : 'Overview'));
  const crumbTail = seg.length > 1 ? t(PAGE_LABELS[seg[1]] || (seg[1].length > 18 ? 'Details' : titleCase(seg[1]))) : null;

  return (
    <header className="topbar">
      <button
        onClick={toggleMobileMenu}
        className="topbar-icon-btn lg:hidden shrink-0"
        aria-label={isMobileMenuOpen ? t('Close menu') : t('Open menu')}
        aria-expanded={isMobileMenuOpen}
      >
        <Menu className="w-4 h-4" />
      </button>

      <div className="topbar-crumb hidden md:flex shrink-0 max-w-[260px]">
        <span className="topbar-crumb-label">IzanDesk</span>
        <span className="topbar-crumb-sep" aria-hidden="true">/</span>
        <span className="topbar-crumb-title">{pageTitle}</span>
        {crumbTail ? (
          <>
            <span className="topbar-crumb-sep" aria-hidden="true">/</span>
            <span className="topbar-crumb-label truncate">{crumbTail}</span>
          </>
        ) : null}
      </div>

      <div className="flex-1 hidden md:block" />

      <button
        onClick={() => setCommandPaletteOpen(true)}
        className="topbar-search w-8 h-8 justify-center !p-0 sm:!px-2.5 sm:w-auto sm:flex-1 sm:justify-start md:flex-none md:w-[270px] lg:w-[310px] min-w-0 shrink-0 sm:shrink"
        title={t('Search (Ctrl/⌘ + K)')}
        aria-label={t('Search pages, clients, routers…')}
      >
        <Search className="w-3.5 h-3.5 shrink-0" />
        <span className="hidden sm:block flex-1 truncate text-left">{t('Search pages, clients, routers…')}</span>
        <span className="kbd hidden sm:inline-flex"><Command className="w-2.5 h-2.5" />K</span>
      </button>

      {/* Quick create */}
      <div className="relative shrink-0" data-topbar-menu>
        <button
          type="button"
          onClick={() => { setQuickOpen((v) => !v); setRoleOpen(false); setNotifOpen(false); setUserOpen(false); setAppearanceOpen(false); }}
          className="btn btn-primary topbar-quick-btn"
          title={t('Quick create')}
          aria-label={t('Quick create')}
          aria-expanded={quickOpen}
          aria-haspopup="menu"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{t('Create')}</span>
          <ChevronDown className="w-3 h-3 hidden sm:block opacity-80" />
        </button>
        {quickOpen && (
          <div className="dropdown-menu right-0 w-56" role="menu">
            <div className="px-2 py-1 text-[9.5px] font-mono font-bold uppercase tracking-[0.09em] text-muted-foreground border-b border-border mb-1">{t('Quick create')}</div>
            {quickActions.map((action, i) => {
              const Icon = action.icon;
              return (
                <React.Fragment key={action.href}>
                  {((isReseller && i === 2) || (!isReseller && i === 3)) && <div className="divider my-1" />}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { closeAll(); router.push(action.href); }}
                    className="dropdown-item"
                  >
                    <Icon className="w-3.5 h-3.5 text-primary" />
                    <span className="flex-1">{action.label}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* Role switcher (RBAC preview) — SUPER_ADMIN only */}
      {user?.role === 'SUPER_ADMIN' && (
        <div className="relative shrink-0" data-topbar-menu>
          <button
            onClick={() => { setRoleOpen(!roleOpen); setNotifOpen(false); setUserOpen(false); setAppearanceOpen(false); setQuickOpen(false); }}
            className="topbar-chip"
            title={t('Switch user role (RBAC)')}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-primary" />
            <span className="hidden xl:inline">{roles.find((r) => r.role === activeRole)?.label}</span>
            <ChevronDown className="w-3 h-3 text-muted-foreground hidden sm:block" />
          </button>
          {roleOpen && (
            <div className="dropdown-menu right-0 w-64">
              <div className="px-2 py-1 text-[9.5px] font-mono font-bold uppercase tracking-[0.08em] text-muted-foreground border-b border-border mb-1">{t('Preview perspective only — permissions unchanged')}</div>
              {roles.map((r) => (
                <button
                  key={r.role}
                  onClick={() => { switchRole(r.role); setRoleOpen(false); }}
                  className={`dropdown-item flex-col items-start gap-0 ${activeRole === r.role ? 'active' : ''}`}
                >
                  <span className="font-semibold text-[12px]">{r.label}</span>
                  <span className="text-[10.5px] text-muted-foreground font-normal">{r.desc}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <LanguageToggle />

      {/* Direct light/dark toggle for fast comfort switching */}
      <button
        type="button"
        onClick={toggleTheme}
        className="topbar-icon-btn shrink-0"
        title={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
        aria-label={theme === 'dark' ? t('Switch to light mode') : t('Switch to dark mode')}
      >
        {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-warning" /> : <Moon className="w-3.5 h-3.5" />}
      </button>

      {/* Appearance & theme popover */}
      <div className="relative shrink-0 hidden sm:block" data-topbar-menu>
        <button
          type="button"
          onClick={() => { setAppearanceOpen((v) => !v); setRoleOpen(false); setNotifOpen(false); setUserOpen(false); setQuickOpen(false); }}
          className="topbar-icon-btn"
          title={t('Appearance & Theme')}
          aria-label={t('Appearance & Theme')}
          aria-expanded={appearanceOpen}
          aria-haspopup="dialog"
        >
          <Palette className="w-3.5 h-3.5" />
        </button>
        {appearanceOpen && (
          <div className="dropdown-menu right-0 w-[276px] p-3" role="dialog" aria-label={t('Appearance & Theme')}>
            <div className="flex items-center gap-2 pb-2 mb-2.5 border-b border-border">
              <span className="icon-tile w-7 h-7 rounded-lg"><Palette className="w-3.5 h-3.5" /></span>
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">{t('Appearance & Theme')}</div>
                <div className="text-[10px] text-muted-foreground truncate">{t('Saved on this device')}</div>
              </div>
            </div>
            <AppearanceControls showSidebarOption />
          </div>
        )}
      </div>

      <div className="relative shrink-0" data-topbar-menu>
        <button
          onClick={() => { setNotifOpen(!notifOpen); setRoleOpen(false); setUserOpen(false); setAppearanceOpen(false); setQuickOpen(false); }}
          className="topbar-icon-btn relative"
          title={t('Notifications')}
          aria-label={t('Notifications')}
          aria-expanded={notifOpen}
        >
          <Bell className="w-3.5 h-3.5" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center px-1 ring-2 ring-[var(--card)]">
              {unread}
            </span>
          )}
        </button>
        {notifOpen && (
          <div className="dropdown-menu right-0 w-72 p-2">
            <div className="px-1.5 pb-1.5 mb-1.5 border-b border-border text-xs font-bold flex items-center justify-between">
              {t('Notifications')}
              {isReseller && (
                <button onClick={() => { setNotifOpen(false); router.push('/resellers?tab=notifications'); }} className="text-primary text-[11px] font-semibold">
                  {t('View log →')}
                </button>
              )}
            </div>
            {isReseller && notifications.length ? notifications.slice(0, 6).map((n) => (
              <div key={n.id} className={`px-2 py-1.5 rounded-lg mb-1 ${n.is_read ? '' : 'bg-primary-soft'}`}>
                <div className="text-xs font-semibold truncate">{n.title}</div>
                <div className="text-[11px] text-muted-foreground truncate">{n.message}</div>
              </div>
            )) : (
              <div className="text-[11.5px] text-muted-foreground p-2.5 rounded-lg bg-muted/60 border border-border leading-relaxed">
                {t('No new alerts. Live operational alerts appear here as they are generated.')}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="relative pl-2 border-l border-border shrink-0" data-topbar-menu>
        <button
          onClick={() => { setUserOpen(!userOpen); setRoleOpen(false); setNotifOpen(false); setAppearanceOpen(false); setQuickOpen(false); }}
          className="flex items-center gap-2 group"
          aria-label={t('Account menu')}
        >
          <span className="avatar avatar-primary avatar-sm">{(user.name || user.email || '?').charAt(0).toUpperCase()}</span>
          <ChevronDown className="w-3 h-3 text-muted-foreground hidden sm:block group-hover:text-foreground transition-colors" />
        </button>
        {userOpen && (
          <div className="dropdown-menu right-0 w-56">
            <div className="px-2 py-1.5 border-b border-border mb-1">
              <div className="text-xs font-bold truncate">{user.name}</div>
              <div className="text-[10.5px] text-muted-foreground truncate">{user.email}</div>
            </div>
            <button onClick={() => { setUserOpen(false); router.push(isReseller ? '/resellers?tab=dashboard' : '/settings'); }} className="dropdown-item">
              <User className="w-3.5 h-3.5 text-muted-foreground" />{t('My profile')}
            </button>
            <button onClick={() => { setUserOpen(false); router.push(isReseller ? '/resellers?tab=notifications' : '/settings'); }} className="dropdown-item">
              <Settings className="w-3.5 h-3.5 text-muted-foreground" />{t('Settings')}
            </button>
            <div className="divider my-1" />
            <button onClick={logout} className="dropdown-item text-danger">
              <LogOut className="w-3.5 h-3.5" />{t('Logout')}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
