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
  Search, Bell, Command, ChevronDown, Menu,
  LogOut, User, ShieldCheck, Plus, Ticket, Network, RadioTower, Receipt, Palette, CreditCard,
} from 'lucide-react';

const PAGE_LABELS: Record<string, string> = {
  '': 'Command Center',
  subscribers: 'Subscribers',
  leads: 'Leads Pipeline',
  'installation-orders': 'Installation Orders',
  billing: 'Billing & Invoices',
  collections: 'Collections',
  payments: 'Payments',
  'due-report': 'Due Report',
  resellers: 'Resellers',
  routers: 'Network & Routers',
  bandwidth: 'Bandwidth & QoS',
  radius: 'RADIUS & AAA',
  wireguard: 'WireGuard Overlay',
  acs: 'ACS / TR-069',
  olts: 'FTTH & OLTs',
  gis: 'Fiber GIS',
  inventory: 'Inventory & Serials',
  tickets: 'CRM & Tickets',
  messaging: 'Omnichannel Messaging',
  finance: 'Finance & Accounts',
  reports: 'Reports & Analytics',
  hr: 'HR & Payroll',
  procurement: 'Procurement & Assets',
  hotspot: 'Hotspot Vouchers',
  audit: 'Audit & Field Ops',
  plugins: 'Plugin Manager',
  settings: 'Settings & Security',
  system: 'System Health',
  'ai-assistant': 'AI Copilot',
  'ai-settings': 'AI Copilot Settings',
  portal: 'Customer Portal',
  'walled-garden': 'Walled Garden',
  'client-locations': 'Client Locations',
  accounts: 'Accounts',
  'all-info': 'All Client Info',
};

function titleCase(s: string) {
  return s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function Header() {
  const { user, token, activeRole, switchRole, setCommandPaletteOpen, isMobileMenuOpen, toggleMobileMenu, logout } = useAuth();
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
    const load = async () => { try { const r = await apiFetch<any>('/api/resellers/me/notification-log?unread=1', {}, token).catch(()=>null); if (alive && r) { setNotifications(r.data || []); setUnread(r.unread || 0); } } catch {} };
    load(); const t = setInterval(load, 60000); return () => { alive = false; clearInterval(t); };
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
  const pageTitle = t(PAGE_LABELS[seg[0] || ''] || (seg[0] ? titleCase(seg[0]) : 'Command Center'));
  const crumbTail = seg.length > 1 ? t(PAGE_LABELS[seg[1]] || titleCase(seg[1])) : null;

  return (
    <header className="topbar">
      <button onClick={toggleMobileMenu} className="topbar-icon-btn lg:hidden shrink-0" aria-label={isMobileMenuOpen ? t('Close menu') : t('Open menu')} aria-expanded={isMobileMenuOpen}><Menu className="w-4 h-4" /></button>

      <div className="topbar-crumb hidden md:block shrink-0 max-w-[220px]">
        <div className="topbar-crumb-label">{t('IzanDesk · Operations')}</div>
        <div className="topbar-crumb-title">{pageTitle}{crumbTail ? <span className="text-muted-foreground font-medium"> / {crumbTail}</span> : null}</div>
      </div>

      <button
        onClick={() => setCommandPaletteOpen(true)}
        className="topbar-search flex-1 md:flex-none md:w-auto min-w-0"
        title={t('Search (Ctrl/⌘ + K)')}
      >
        <Search className="w-4 h-4 shrink-0" />
        <span className="flex-1 truncate">{t('Search subscribers, routers, invoices…')}</span>
        <span className="kbd hidden sm:inline-flex"><Command className="w-2.5 h-2.5" /> K</span>
      </button>

      <div className="flex-1 hidden md:block" />

      {/* Quick create — one-click paths to the most common creates */}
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
          <Plus className="w-4 h-4" />
          <span className="hidden lg:inline">{t('Quick create')}</span>
          <ChevronDown className="w-3 h-3 hidden sm:block opacity-80" />
        </button>
        {quickOpen && (
          <div className="dropdown-menu right-0 w-60" role="menu">
            <div className="px-2 py-1.5 text-[9px] font-bold uppercase tracking-[0.14em] text-muted-foreground border-b border-border mb-1.5">{t('Quick create')}</div>
            {quickActions.map((action, i) => {
              const Icon = action.icon;
              return (
                <React.Fragment key={action.href}>
                  {isReseller && i === 2 && <div className="divider my-1" />}
                  {!isReseller && i === 3 && <div className="divider my-1" />}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { closeAll(); router.push(action.href); }}
                    className="dropdown-item"
                  >
                    <Icon className="w-4 h-4 text-primary" />
                    <span className="flex-1">{action.label}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* Role switcher (RBAC preview) — SUPER_ADMIN only. It changes only the
          cosmetic preview role; it never grants the switched-to role's API
          permissions, and other staff must not be led to think it does. */}
      {user?.role === 'SUPER_ADMIN' && <div className="relative shrink-0" data-topbar-menu>
        <button onClick={() => { setRoleOpen(!roleOpen); setNotifOpen(false); setUserOpen(false); setAppearanceOpen(false); setQuickOpen(false); }} className="topbar-chip" title={t('Switch user role (RBAC)')}>
          <ShieldCheck className="w-3.5 h-3.5 text-primary" />
          <span className="hidden sm:inline">{roles.find((r) => r.role === activeRole)?.label}</span>
          <ChevronDown className="w-3 h-3 text-muted-foreground" />
        </button>
        {roleOpen && (
          <div className="dropdown-menu right-0 w-64">
            <div className="px-2 py-1.5 text-[9px] font-bold uppercase tracking-[0.14em] text-muted-foreground border-b border-border mb-1.5">{t('Preview perspective only — permissions unchanged')}</div>
            {roles.map((r) => (
              <button
                key={r.role}
                onClick={() => { switchRole(r.role); setRoleOpen(false); }}
                className={`dropdown-item flex-col items-start gap-0 ${activeRole === r.role ? 'active' : ''}`}
              >
                <span className="font-semibold">{r.label}</span>
                <span className="text-[10px] text-muted-foreground font-normal">{r.desc}</span>
              </button>
            ))}
          </div>
        )}
      </div>}

      <LanguageToggle />

      {/* Appearance & theme popover */}
      <div className="relative shrink-0" data-topbar-menu>
        <button
          type="button"
          onClick={() => { setAppearanceOpen((v) => !v); setRoleOpen(false); setNotifOpen(false); setUserOpen(false); setQuickOpen(false); }}
          className="topbar-icon-btn"
          title={t('Appearance & Theme')}
          aria-label={t('Appearance & Theme')}
          aria-expanded={appearanceOpen}
          aria-haspopup="dialog"
        >
          <Palette className="w-4 h-4" />
        </button>
        {appearanceOpen && (
          <div className="dropdown-menu right-0 w-[288px] p-3.5" role="dialog" aria-label={t('Appearance & Theme')}>
            <div className="flex items-center gap-2.5 pb-2.5 mb-3 border-b border-border">
              <span className="icon-tile w-8 h-8 rounded-lg"><Palette className="w-3.5 h-3.5" /></span>
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">{t('Appearance & Theme')}</div>
                <div className="text-[10px] text-muted-foreground truncate">{t('Appearance controls are saved on this device.')}</div>
              </div>
            </div>
            <AppearanceControls showSidebarOption />
          </div>
        )}
      </div>

      <div className="relative shrink-0" data-topbar-menu>
        <button onClick={() => { setNotifOpen(!notifOpen); setRoleOpen(false); setUserOpen(false); setAppearanceOpen(false); setQuickOpen(false); }} className="topbar-icon-btn relative" title={t('Notifications')} aria-label={t('Notifications')} aria-expanded={notifOpen}>
          <Bell className="w-4 h-4" />
          {unread > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center px-1 ring-2 ring-[var(--card)]">{unread}</span>}
        </button>
        {notifOpen && (
          <div className="dropdown-menu right-0 w-80 p-2">
            <div className="px-1.5 pb-2 mb-1.5 border-b border-border text-xs font-semibold flex items-center justify-between">{t('Notifications')} {isReseller && <button onClick={()=>{ setNotifOpen(false); router.push('/resellers?tab=notifications'); }} className="text-primary text-[11px]">{t('View log →')}</button>}</div>
            {isReseller && notifications.length ? notifications.slice(0,6).map(n => (
              <div key={n.id} className={`px-2 py-1.5 rounded-lg mb-1 ${n.is_read ? '' : 'bg-primary/5'}`}>
                <div className="text-xs font-semibold truncate">{n.title}</div>
                <div className="text-[11px] text-muted-foreground truncate">{n.message}</div>
              </div>
            )) : <div className="text-xs text-muted-foreground p-3 rounded-lg bg-muted/50 border border-border leading-relaxed">{t('No new alerts. Live operational alerts appear here as they are generated.')}</div>}
          </div>
        )}
      </div>

      <div className="relative pl-2.5 border-l border-border shrink-0" data-topbar-menu>
        <button onClick={() => { setUserOpen(!userOpen); setRoleOpen(false); setNotifOpen(false); setAppearanceOpen(false); setQuickOpen(false); }} className="flex items-center gap-2.5 group">
          <span className="avatar avatar-primary avatar-sm">{(user.name || user.email || '?').charAt(0).toUpperCase()}</span>
          <span className="hidden xl:flex flex-col text-left leading-tight">
            <span className="text-[11.5px] font-bold">{user.name}</span>
            <span className="text-[9.5px] text-muted-foreground">{user.email}</span>
          </span>
          <ChevronDown className="w-3 h-3 text-muted-foreground hidden sm:block group-hover:text-foreground transition-colors" />
        </button>
        {userOpen && (
          <div className="dropdown-menu right-0 w-56">
            <div className="px-2 py-1.5 border-b border-border mb-1.5">
              <div className="text-xs font-semibold truncate">{user.name}</div>
              <div className="text-[10px] text-muted-foreground truncate">{user.email}</div>
            </div>
            <button onClick={()=>{ setUserOpen(false); router.push(isReseller ? '/resellers?tab=dashboard' : '/settings'); }} className="dropdown-item"><User className="w-4 h-4 text-muted-foreground" />{t('My profile')}</button>
            <button onClick={()=>{ setUserOpen(false); router.push(isReseller ? '/resellers?tab=notifications' : '/settings'); }} className="dropdown-item"><SettingsIcon />{t('Settings')}</button>
            <div className="divider my-1" />
            <button onClick={logout} className="dropdown-item text-danger"><LogOut className="w-4 h-4" />{t('Logout')}</button>
          </div>
        )}
      </div>
    </header>
  );
}

function SettingsIcon() {
  return (
    <svg className="w-4 h-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 0 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 0 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 0 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 0 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z" />
    </svg>
  );
}
