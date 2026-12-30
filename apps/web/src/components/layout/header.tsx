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
  AlertTriangle, CheckCircle2, Info, XCircle, Keyboard,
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

function relTime(ts: string) {
  const d = new Date(ts).getTime();
  if (!Number.isFinite(d)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - d) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

const SEVERITY_ICON: Record<string, any> = {
  danger: XCircle,
  warning: AlertTriangle,
  success: CheckCircle2,
  info: Info,
};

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
  const [feed, setFeed] = useState<any[]>([]);
  const [unread, setUnread] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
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

  const markAllRead = async () => {
    if (!token) return;
    try {
      await apiFetch('/api/system/notifications/read-all', { method: 'POST' }, token);
      setFeed((f) => f.map((x) => ({ ...x, unread: false })));
      setUnread(0);
    } catch { /* ignore */ }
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
    let gPending = false;
    let gTimer: any = null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setShortcutsOpen(false); gPending = false; return; }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const editable = (e.target as HTMLElement | null)?.isContentEditable;
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || editable;
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (typing) return;
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (gPending) {
        gPending = false;
        if (gTimer) clearTimeout(gTimer);
        const map: Record<string, string> = { d: '/', s: '/subscribers', b: '/billing', r: '/routers', o: '/olts', t: '/tickets' };
        if (map[k]) { e.preventDefault(); router.push(map[k]); }
        return;
      }
      if (k === 'g') {
        gPending = true;
        if (gTimer) clearTimeout(gTimer);
        gTimer = setTimeout(() => { gPending = false; }, 800);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); if (gTimer) clearTimeout(gTimer); };
  }, [router]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await apiFetch<any>('/api/system/activity-feed?limit=20', {}, token).catch(() => null);
        if (alive && r) { setFeed(r.data || []); setUnread(Number(r.unread || 0)); }
      } catch {}
    };
    void load();
    const timer = setInterval(load, 30000);
    const onVis = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [token]);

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

      <button
        type="button"
        onClick={() => setShortcutsOpen(true)}
        className="topbar-icon-btn shrink-0 hidden md:inline-flex"
        title={t('Keyboard shortcuts (?)')}
        aria-label={t('Keyboard shortcuts')}
      >
        <Keyboard className="w-3.5 h-3.5" />
      </button>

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
          aria-label={unread > 0 ? `${unread} ${t('Notifications')}` : t('Notifications')}
          aria-expanded={notifOpen}
        >
          <Bell className="w-3.5 h-3.5" aria-hidden="true" />
          {unread > 0 && (
            <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 min-w-4 h-4 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center px-1 ring-2 ring-[var(--card)]">
              {unread}
            </span>
          )}
        </button>
        {notifOpen && (
          <div className="dropdown-menu right-0 w-80 p-2">
            <div className="px-1.5 pb-1.5 mb-1.5 border-b border-border text-xs font-bold flex items-center justify-between gap-2">
              <span>{t('Notifications')}</span>
              <div className="flex items-center gap-2">
                <button onClick={() => void markAllRead()} className="text-[11px] font-semibold text-muted-foreground hover:text-foreground">{t('Mark all read')}</button>
                {isReseller && (
                  <button onClick={() => { setNotifOpen(false); router.push('/resellers?tab=notifications'); }} className="text-primary text-[11px] font-semibold">
                    {t('View log →')}
                  </button>
                )}
              </div>
            </div>
            {feed.length ? feed.slice(0, 8).map((n) => {
              const Icon = SEVERITY_ICON[n.severity] || Info;
              const tone = n.severity === 'danger' ? 'text-danger' : n.severity === 'warning' ? 'text-warning' : n.severity === 'success' ? 'text-success' : 'text-primary';
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => { setNotifOpen(false); if (n.href) router.push(n.href); }}
                  className={`w-full text-left px-2 py-2 rounded-lg mb-1 hover:bg-muted/70 transition-colors ${n.unread ? 'bg-primary-soft/50' : ''}`}
                >
                  <div className="flex items-start gap-2">
                    <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${tone}`} />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold truncate">{n.title}</div>
                      {n.message ? <div className="text-[11px] text-muted-foreground line-clamp-2">{n.message}</div> : null}
                      <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">{relTime(n.timestamp)}</div>
                    </div>
                  </div>
                </button>
              );
            }) : (
              <div className="text-[11.5px] text-muted-foreground p-2.5 rounded-lg bg-muted/60 border border-border leading-relaxed">
                {t('No new alerts. Live operational alerts appear here as they are generated.')}
              </div>
            )}
            <div className="pt-1.5 mt-1 border-t border-border flex items-center justify-between gap-2">
              <button onClick={() => { setNotifOpen(false); router.push('/system/health'); }} className="text-[11px] font-semibold text-primary hover:underline">{t('Open System Health')}</button>
              <span className="text-[10px] text-muted-foreground font-mono">{unread} unread</span>
            </div>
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

      {shortcutsOpen && (
        <div className="fixed inset-0 z-50 modal-backdrop items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={t('Keyboard shortcuts')} onMouseDown={(e) => { if (e.target === e.currentTarget) setShortcutsOpen(false); }}>
          <div className="card palette-panel w-full max-w-lg p-4.5 shadow-xl">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
              <div>
                <div className="text-sm font-bold">{t('Keyboard shortcuts')}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">{t('Move faster across IzanDesk.')}</div>
              </div>
              <button type="button" className="topbar-icon-btn" onClick={() => setShortcutsOpen(false)} aria-label={t('Close')}><XCircle className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-3">
              {[
                ['Ctrl/⌘ + K', 'Open command palette / search'],
                ['?', 'Open this shortcuts guide'],
                ['C', 'Quick create menu (use Create button)'],
                ['G then D', 'Dashboard'],
                ['G then S', 'Subscribers'],
                ['G then B', 'Billing'],
                ['G then R', 'Routers'],
                ['G then O', 'OLTs'],
                ['G then T', 'Tickets'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <span className="text-[12px] text-foreground/90">{t(v)}</span>
                  <span className="kbd shrink-0">{k}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
