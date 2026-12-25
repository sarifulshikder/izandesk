'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { useT } from '@/lib/use-translation';
import {
  LayoutDashboard, MapPin, Boxes, Users, UserPlus, Activity, UsersRound, Truck,
  Clock3, UserX, UserMinus, CreditCard, Receipt, Wallet, Landmark, BarChart3,
  ScrollText, Briefcase, Radio, Network, Shield, ShieldCheck, Wifi, Package,
  LifeBuoy, MessageSquare, Puzzle, Smartphone, ShoppingCart, Settings, Server,
  X, ChevronDown, ChevronRight, BellRing, Building2, AlertCircle, Ban, Sparkles,
  ClipboardCheck, Globe2, Percent, Database, PanelLeftClose, PanelLeftOpen, Ticket,
  RefreshCw,
} from 'lucide-react';

interface NavGroup {
  label: string;
  items: any[];
  href: string;
  icon: any;
}

function isItemActive(pathname: string, searchParams: URLSearchParams | null, href?: string) {
  if (!href) return false;
  if (href.includes('?')) {
    const [p, q] = href.split('?');
    if (pathname !== p) return false;
    const want = new URLSearchParams(q);
    for (const [k, v] of want.entries()) {
      if (searchParams?.get(k) !== v) return false;
    }
    return true;
  }
  if (href === '/subscribers' && pathname === '/subscribers') {
    if (searchParams?.get('new') === '1' || searchParams?.get('action') === 'new' || searchParams?.get('add') === '1') return false;
    return true;
  }
  // Reseller "My Portal" is only active when no portal tab is selected.
  if (href === '/resellers') return pathname === '/resellers' && !searchParams?.get('tab');
  // System Update is a dedicated page under /settings; don't double-highlight Settings.
  if (href === '/settings' && pathname.startsWith('/settings/')) return false;
  if (['/resellers', '/olts', '/routers'].includes(href) && pathname !== href) return false;
  return pathname === href || (href !== '/' && pathname.startsWith(href + '/'));
}

export function Sidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { token, activeRole, user, isMobileMenuOpen, setMobileMenuOpen, sidebarCollapsed, toggleSidebarCollapsed } = useAuth();
  const t = useT();
  const [isDesktop, setIsDesktop] = useState(false);
  const collapsed = sidebarCollapsed && isDesktop;
  const [resellers, setResellers] = useState<any[]>([]);
  const [olts, setOlts] = useState<any[]>([]);
  const [routers, setRouters] = useState<any[]>([]);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Dashboard: true });
  const [openSub, setOpenSub] = useState<Record<string, boolean>>({
    'Payment Gateways': true, 'All Resellers': true, 'FTTH & OLTs': true, 'Network & Routers': true,
  });
  const isReseller = user?.role === 'RESELLER';
  const [apiStatus, setApiStatus] = useState<'checking' | 'ok' | 'down'>('checking');

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    let alive = true;
    const probe = async () => {
      try {
        const r = await fetch(`${getApiBaseUrl()}/api/health`);
        const j = r.ok ? await r.json().catch(() => null) : null;
        if (alive) setApiStatus(j?.ok ? 'ok' : 'down');
      } catch { if (alive) setApiStatus('down'); }
    };
    void probe();
    const t = setInterval(probe, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const loadResellers = useCallback(async () => {
    if (!token) return;
    try { setResellers((await apiFetch<any>('/api/resellers', {}, token)).data || []); } catch { setResellers([]); }
  }, [token]);
  const loadOlts = useCallback(async () => {
    if (!token) return;
    try { setOlts((await apiFetch<any>('/api/olt/olts', {}, token)).data || []); } catch { setOlts([]); }
  }, [token]);
  const loadRouters = useCallback(async () => {
    if (!token) return;
    try { setRouters((await apiFetch<any>('/api/network/routers', {}, token)).data || []); } catch { setRouters([]); }
  }, [token]);

  // Admin-only lookups — resellers have no use for (or access to) the router/OLT lists.
  useEffect(() => { if (!isReseller) { loadResellers(); loadOlts(); loadRouters(); } }, [loadResellers, loadOlts, loadRouters, pathname, isReseller]);

  useEffect(() => {
    const resellerTab = searchParams?.get('tab') || '';
    let activeGroup = 'Dashboard';

    if (isReseller) {
      if (pathname.startsWith('/tickets')) activeGroup = 'Support & AI';
      else if (pathname.startsWith('/ai-')) activeGroup = 'AI Copilot';
      else if (pathname.startsWith('/resellers/wallet') || ['balance', 'sharing', 'billing', 'invoice-payments', 'online-payments'].includes(resellerTab)) activeGroup = 'Partner Finance';
      else if (pathname.startsWith('/resellers/renew') || ['branches', 'radius-log', 'login-log', 'complaints', 'parental'].includes(resellerTab)) activeGroup = 'Partner Operations';
      else activeGroup = 'Reseller Portal';
    } else if (
      pathname.startsWith('/subscribers') || pathname.startsWith('/clients') ||
      pathname.startsWith('/kyc-review') || pathname.startsWith('/leads') ||
      pathname.startsWith('/installation-orders')
    ) activeGroup = 'Clients';
    else if (
      pathname.startsWith('/billing') || pathname.startsWith('/payments') ||
      pathname.startsWith('/collections') || pathname.startsWith('/due-report')
    ) activeGroup = 'Billing';
    else if (pathname.startsWith('/resellers')) activeGroup = 'Resellers';
    else if (
      pathname.startsWith('/routers') || pathname.startsWith('/olts') ||
      pathname.startsWith('/bandwidth') || pathname.startsWith('/radius') ||
      pathname.startsWith('/wireguard') || pathname.startsWith('/acs') ||
      pathname.startsWith('/ipam') || pathname.startsWith('/walled-garden') ||
      pathname.startsWith('/bw')
    ) activeGroup = 'Network';
    else if (pathname.startsWith('/hotspot')) activeGroup = 'Hotspot';
    else if (
      pathname.startsWith('/tickets') || pathname.startsWith('/messaging') ||
      pathname.startsWith('/portal') || pathname.startsWith('/ai-')
    ) activeGroup = 'Support & AI';
    else if (
      pathname.startsWith('/finance') || pathname.startsWith('/hr') ||
      pathname.startsWith('/procurement') || pathname.startsWith('/reports') ||
      pathname.startsWith('/audit') || pathname.startsWith('/gis') ||
      pathname.startsWith('/inventory') || pathname.startsWith('/accounts') ||
      pathname.startsWith('/client-locations')
    ) activeGroup = 'Finance & Ops';
    else if (
      pathname.startsWith('/plugins') || pathname.startsWith('/settings') ||
      pathname.startsWith('/system') || pathname.startsWith('/migration')
    ) activeGroup = 'Administration';

    setOpenGroups((current) => {
      const next = Object.fromEntries(Object.keys(current).map((label) => [label, false]));
      next[activeGroup] = true;
      return next;
    });

    if (pathname.startsWith('/resellers') && !isReseller) setOpenSub((current) => ({ ...current, 'All Resellers': true }));
    if (pathname.startsWith('/routers')) setOpenSub((current) => ({ ...current, 'Network & Routers': true }));
    if (pathname.startsWith('/olts')) setOpenSub((current) => ({ ...current, 'FTTH & OLTs': true }));
    if (pathname.startsWith('/plugins')) setOpenSub((current) => ({ ...current, 'Payment Gateways': true }));
  }, [pathname, searchParams, isReseller]);

  if (!user || !activeRole) return null;

  const toggleGroup = (label: string) => setOpenGroups((current) => {
    const next = Object.fromEntries(Object.keys(current).map((key) => [key, false]));
    next[label] = !current[label];
    return next;
  });
  const toggleSub = (label: string) => setOpenSub(s => ({ ...s, [label]: !s[label] }));

  // Resellers only see their own portal, wallet/renew actions and their tickets.
  const resellerGroups: NavGroup[] = [
    {
      label: 'Reseller Portal',
      href: '/resellers',
      icon: LayoutDashboard,
      items: [
        { name: 'My Portal', href: '/resellers', icon: LayoutDashboard },
        { name: 'Users', href: '/resellers?tab=users', icon: Users },
        { name: 'Online Users', href: '/resellers?tab=sessions', icon: Activity },
        { name: 'ONU List', href: '/resellers?tab=onus', icon: Package },
        { name: 'Logs', href: '/resellers?tab=logs', icon: ScrollText },
        { name: 'Notifications', href: '/resellers?tab=notifications', icon: BellRing },
      ],
    },
    {
      label: 'Partner Finance',
      href: '/resellers?tab=balance',
      icon: Wallet,
      items: [
        { name: 'Balance Report', href: '/resellers?tab=balance', icon: Wallet },
        { name: 'Sharing Report', href: '/resellers?tab=sharing', icon: Landmark },
        { name: 'Billing Overview', href: '/resellers?tab=billing', icon: BarChart3 },
        { name: 'Invoice Payments', href: '/resellers?tab=invoice-payments', icon: CreditCard },
        { name: 'Online Payments', href: '/resellers?tab=online-payments', icon: CreditCard },
        { name: 'Wallet & Transactions', href: '/resellers/wallet', icon: Wallet },
      ],
    },
    {
      label: 'Partner Operations',
      href: '/resellers/renew',
      icon: Activity,
      items: [
        { name: 'Renew Subscriber', href: '/resellers/renew', icon: CreditCard },
        { name: 'Branches', href: '/resellers?tab=branches', icon: Building2 },
        { name: 'RADIUS Log', href: '/resellers?tab=radius-log', icon: Radio },
        { name: 'Login Log', href: '/resellers?tab=login-log', icon: ShieldCheck },
        { name: 'Complaints', href: '/resellers?tab=complaints', icon: AlertCircle },
        { name: 'Parental Control', href: '/resellers?tab=parental', icon: Ban },
      ],
    },
    {
      label: 'Support & AI',
      href: '/tickets',
      icon: LifeBuoy,
      items: [
        { name: 'My Tickets', href: '/tickets', icon: LifeBuoy },
      ],
    },
    {
      label: 'AI Copilot',
      href: '/ai-assistant',
      icon: Sparkles,
      items: [
        { name: 'AI Copilot', href: '/ai-assistant', icon: Sparkles, badge: 'AI' },
      ],
    },
  ];

  const sidebarGroups: NavGroup[] = [
    {
      label: 'Dashboard',
      href: '/',
      icon: LayoutDashboard,
      items: [
        { name: 'Overview', href: '/', icon: LayoutDashboard },
      ],
    },
    {
      label: 'Clients',
      href: '/subscribers',
      icon: Users,
      items: [
        { name: 'All Subscribers', href: '/subscribers', icon: Users, badge: 'All' },
        { name: 'KYC Review Queue', href: '/kyc-review', icon: ClipboardCheck, badge: 'KYC' },
        { name: 'Add Subscriber', href: '/subscribers?new=1', icon: UserPlus },
        { name: 'Live Sessions', href: '/subscribers/live', icon: Activity, badge: 'Live' },
        { name: 'Zone Health', href: '/subscribers/zones', icon: MapPin, badge: 'Zones' },
        { name: 'Leads Pipeline', href: '/leads', icon: UsersRound },
        { name: 'Installation Orders', href: '/installation-orders', icon: Truck },
        { name: 'Expired Validity', href: '/subscribers?validity_expired=1', icon: Clock3 },
        { name: 'Suspended', href: '/subscribers?status=SUSPENDED', icon: UserX },
        { name: 'Pending / Inactive', href: '/subscribers?status=PENDING', icon: UserMinus },
        { name: 'Clients', href: '/clients', icon: UsersRound },
      ],
    },
    {
      label: 'Billing',
      href: '/billing',
      icon: CreditCard,
      items: [
        { name: 'Billing & Invoices', href: '/billing', icon: CreditCard },
        { name: 'All Bills', href: '/billing/all', icon: Receipt },
        { name: 'Invoices', href: '/billing/invoices', icon: Receipt },
        { name: 'Payments', href: '/billing/payments', icon: Wallet },
        { name: 'Collections', href: '/collections', icon: Landmark },
        { name: 'Due Report', href: '/due-report', icon: BarChart3 },
        { name: 'Monthly Generate', href: '/billing/monthly-generate', icon: Receipt },
        { name: 'Adjust Bill', href: '/billing/adjust-bill', icon: CreditCard },
        { name: 'Auto Suspend', href: '/billing/auto-suspend', icon: UserX },
        { name: 'MFS Reconciliation', href: '/billing/mfs', icon: Smartphone, badge: 'MFS' },
        { name: 'Tax & VAT Profiles', href: '/billing/tax-profiles', icon: Percent },
      ],
    },
    {
      label: 'Resellers',
      href: '/resellers',
      icon: Briefcase,
      items: [
        {
          name: 'All Resellers', icon: Briefcase,
          children: [
            { name: 'Overview', href: '/resellers' },
            ...resellers.map((r: any) => ({ name: r.name, href: `/resellers/${r.id}` })),
          ],
        },
        { name: 'Add Reseller', href: '/resellers/add', icon: UserPlus },
        { name: 'Wallet & Recharge', href: '/resellers/wallet', icon: Wallet },
        { name: 'Renew Subscriber', href: '/resellers/renew', icon: CreditCard },
      ],
    },
    {
      label: 'Network',
      href: '/routers',
      icon: Network,
      items: [
        { name: 'Bandwidth & QoS', href: '/bandwidth', icon: Radio },
        { name: 'BW & Upstream', href: '/bw', icon: Globe2, badge: 'BW' },
        { name: 'IP Address Management', href: '/ipam', icon: Globe2, badge: 'IPAM' },
        { name: 'RADIUS & AAA', href: '/radius', icon: ShieldCheck },
        { name: 'WireGuard Overlay', href: '/wireguard', icon: Shield, badge: 'WG' },
        { name: 'ACS / TR-069', href: '/acs', icon: Wifi, badge: 'CWMP' },
        {
          name: 'FTTH & OLTs', icon: Package,
          children: [
            { name: 'Overview', href: '/olts' },
            ...olts.map((o: any) => ({ name: o.name || o.host || 'OLT', href: `/olts/${o.id}` })),
          ],
        },
        { name: 'Walled Garden', href: '/walled-garden', icon: Shield },
        {
          name: 'Network & Routers', icon: Network,
          children: [
            { name: 'Overview', href: '/routers' },
            ...routers.map((r: any) => ({ name: r.name || r.host || 'Router', href: `/routers/${r.id}` })),
          ],
        },
      ],
    },
    {
      label: 'Hotspot',
      href: '/hotspot',
      icon: Radio,
      items: [
        { name: 'Overview', href: '/hotspot', icon: LayoutDashboard },
        { name: 'Live Sessions', href: '/hotspot/live', icon: Activity },
        { name: 'Hotspot Users', href: '/hotspot/users', icon: Users },
        { name: 'Subscriptions (Legacy)', href: '/hotspot/subscriptions', icon: Database },
        { name: 'Vouchers', href: '/hotspot/vouchers', icon: Ticket },
        { name: 'Online Purchases', href: '/hotspot/purchases', icon: CreditCard },
        { name: 'Portal Users', href: '/hotspot/portal-users', icon: Smartphone },
        { name: 'Packages', href: '/hotspot/packages', icon: Package },
        { name: 'Servers & Profiles', href: '/hotspot/servers', icon: Server },
        { name: 'Portal & Template', href: '/hotspot/portal', icon: Settings },
      ],
    },
    {
      label: 'Support',
      href: '/tickets',
      icon: LifeBuoy,
      items: [
        { name: 'CRM & Tickets', href: '/tickets', icon: LifeBuoy },
        { name: 'Omnichannel SMS', href: '/messaging', icon: MessageSquare },
        { name: 'Customer Portal', href: '/portal', icon: Users, badge: 'PWA' },
        { name: 'AI Copilot', href: '/ai-assistant', icon: Sparkles, badge: 'AI' },
        { name: 'AI Copilot Settings', href: '/ai-settings', icon: Settings },
      ],
    },
    {
      label: 'Finance & Ops',
      href: '/finance',
      icon: Landmark,
      items: [
        { name: 'Finance & Accounts', href: '/finance', icon: Landmark },
        { name: 'Reports & Analytics', href: '/reports', icon: BarChart3 },
        { name: 'HR & Payroll', href: '/hr', icon: UsersRound },
        { name: 'Procurement & Assets', href: '/procurement', icon: ShoppingCart },
        { name: 'Audit & Field Ops', href: '/audit', icon: ScrollText },
        { name: 'Fiber GIS Map', href: '/gis', icon: MapPin, badge: 'GIS' },
        { name: 'Inventory & Serials', href: '/inventory', icon: Boxes },
        { name: 'Accounts', href: '/accounts', icon: Wallet },
      ],
    },
    {
      label: 'Administration',
      href: '/system/health',
      icon: Settings,
      items: [
        { name: 'System Health & Backup', href: '/system/health', icon: Server },
        ...(user?.role === 'SUPER_ADMIN'
          ? [{ name: 'System Update', href: '/settings/update', icon: RefreshCw }]
          : []),
        { name: 'Settings & Security', href: '/settings', icon: Settings },
        { name: 'Data Migration', href: '/migration', icon: Database },
        { name: 'Plugin Manager', href: '/plugins', icon: Puzzle },
        {
          name: 'Payment Gateways', icon: Wallet,
          children: [
            { name: 'bKash', href: '/plugins/payment-gateways/bkash' },
            { name: 'Nagad', href: '/plugins/payment-gateways/nagad' },
            { name: 'Rocket', href: '/plugins/payment-gateways/rocket' },
            { name: 'Stripe', href: '/plugins/payment-gateways/stripe' },
            { name: 'PayPal', href: '/plugins/payment-gateways/paypal' },
          ],
        },
        { name: 'SMS Gateways', href: '/plugins?category=SMS_GATEWAY', icon: Smartphone },
      ],
    },
  ];

  // Hotspot management is staff-only (matches API ADMIN_ROLES).
  const hotspotAllowed = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role || ''));
  const groups = (isReseller ? resellerGroups : sidebarGroups).filter((g) => g.label !== 'Hotspot' || hotspotAllowed);

  return (
    <>
      <aside
        className={[
          'sidebar',
          collapsed ? 'collapsed' : '',
          'fixed inset-y-0 left-0 lg:sticky lg:top-0',
          'transition-transform duration-200',
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0 hidden lg:flex',
        ].join(' ')}
      >
        <div className="sidebar-brand">
          <Link href="/" className="brand-lockup" onClick={() => setMobileMenuOpen(false)} title="IzanDesk">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/izan-logo.svg" alt="Izan" className="brand-mark" />
            <span className="brand-text leading-none min-w-0">
              <span className="brand-name">Izan<em>Desk</em></span>
              <span className="brand-sub">{t('ISP Operations Suite')}</span>
            </span>
          </Link>
          <button onClick={() => setMobileMenuOpen(false)} className="w-8 h-8 rounded-lg text-[var(--rail-muted)] hover:text-[var(--rail-hover-text)] hover:bg-[var(--rail-hover)] lg:hidden flex items-center justify-center" aria-label="Close menu"><X className="w-4 h-4" /></button>
        </div>

        <div className="sidebar-scroll">
          {groups.map((group) => {
            const GroupIcon = group.icon;
            const groupActive = group.items.some((item: any) => item.children?.length
              ? item.children.some((child: any) => isItemActive(pathname, searchParams, child.href))
              : isItemActive(pathname, searchParams, item.href));
            return (
              <div key={group.label} className="sidebar-section">
                {collapsed ? (
                  <Link
                    href={group.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`sidebar-link ${groupActive ? 'active' : ''}`}
                    title={t(group.label)}
                    aria-label={t(group.label)}
                  >
                    <span><GroupIcon className="w-4 h-4" /></span>
                  </Link>
                ) : !isReseller ? (
                  <Link
                    href={group.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`sidebar-section-title ${groupActive ? 'active' : ''}`}
                  >
                    <span className="flex items-center gap-2">
                      <GroupIcon className="w-3.5 h-3.5" />
                      {t(group.label)}
                    </span>
                  </Link>
                ) : (
                  <>
                    <button onClick={() => toggleGroup(group.label)} className="sidebar-section-title">
                      <span>{t(group.label)}</span>
                      {openGroups[group.label] ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                    </button>
                    {openGroups[group.label] && (
                      <div>
                        {group.items.map((item: any) => {
                          if (item.children?.length) {
                            const subActive = item.children.some((c: any) => isItemActive(pathname, searchParams, c.href));
                            const isOpen = !!openSub[item.name];
                            return (
                              <div key={item.name}>
                                <button onClick={() => toggleSub(item.name)} className={`sidebar-link ${subActive && !isOpen ? 'active' : ''}`}>
                                  <span>{item.icon && <item.icon className="w-4 h-4" />}{t(item.name)}</span>
                                  {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                </button>
                                {isOpen && (
                                  <div className="border-l border-border ml-4">
                                    {item.children.map((c: any) => {
                                      const active = isItemActive(pathname, searchParams, c.href);
                                      return (
                                        <Link key={`${item.name}-${c.href}-${c.name}`} href={c.href} onClick={() => setMobileMenuOpen(false)} className={`sidebar-sublink ${active ? 'active' : ''}`}>
                                          <span className="truncate">{t(c.name)}</span>
                                        </Link>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          }
                          const active = isItemActive(pathname, searchParams, item.href);
                          const Icon = item.icon;
                          return (
                            <Link
                              key={item.name}
                              href={item.href!}
                              onClick={() => setMobileMenuOpen(false)}
                              className={`sidebar-link ${active ? 'active' : ''}`}
                            >
                              <span>{Icon && <Icon className="w-4 h-4" />}<span className="truncate sidebar-label">{t(item.name)}</span></span>
                              {item.badge && <span className="sidebar-badge">{item.badge}</span>}
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-meta">
            <div className="rail-status">
              <span className="flex items-center gap-1.5 text-[var(--rail-muted)]">
                <span className={`status-dot ${apiStatus === 'ok' ? 'online' : apiStatus === 'down' ? 'danger' : ''}`} /> {t('System status')}
              </span>
              <span className="font-semibold text-[var(--rail-active-text)]">{apiStatus === 'ok' ? t('Operational') : apiStatus === 'down' ? t('API unreachable') : t('Checking…')}</span>
            </div>
            <div className="flex items-center gap-2 mt-2.5 px-0.5">
              <span className="w-6 h-6 rounded-full bg-[var(--rail-chip-bg)] border border-[var(--rail-chip-border)] text-[var(--rail-text)] text-[10px] font-bold flex items-center justify-center shrink-0">
                {(user.name || user.email || '?').charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 leading-tight">
                <div className="text-[10px] text-[var(--rail-muted)]">{t('Signed in as')}</div>
                <div className="text-[11px] font-semibold text-[var(--rail-text-strong)] truncate">{user.name}</div>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            className="sidebar-collapse-btn hidden lg:flex"
            title={sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}
            aria-label={sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}
            aria-expanded={!sidebarCollapsed}
          >
            {sidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            <span className="sidebar-collapse-label">{sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}</span>
          </button>
        </div>
      </aside>

      {isMobileMenuOpen && <div className="fixed inset-0 z-30 bg-[var(--overlay)] lg:hidden" onClick={() => setMobileMenuOpen(false)} aria-hidden="true" />}
    </>
  );
}
