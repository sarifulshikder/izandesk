'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { getApiBaseUrl } from '@/lib/api';
import { useT } from '@/lib/use-translation';
import {
  LayoutDashboard, MapPin, Boxes, Users, Activity,
  CreditCard, Wallet, Landmark, BarChart3,
  ScrollText, Briefcase, Radio, Network, Shield, ShieldCheck, Wifi, Package,
  LifeBuoy, MessageSquare, Puzzle, Settings, Server,
  X, ChevronDown, ChevronRight, BellRing, Building2, AlertCircle, Ban, Sparkles,
  Globe2, Database, PanelLeftClose, PanelLeftOpen, RefreshCw, Gauge,
} from 'lucide-react';

interface NavLinkItem {
  name: string;
  href: string;
  icon: any;
  badge?: string;
  match?: string[];
  exact?: boolean;
}

interface NavCluster {
  label: string;
  items: NavLinkItem[];
}

interface ResellerGroup {
  label: string;
  href: string;
  icon: any;
  items: any[];
}

function isItemActive(pathname: string, searchParams: URLSearchParams | null, href?: string, match?: string[], exact?: boolean) {
  if (!href) return false;
  if (match?.length) {
    return match.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  }
  if (href.includes('?')) {
    const [p, q] = href.split('?');
    if (pathname !== p) return false;
    const want = new URLSearchParams(q);
    for (const [k, v] of want.entries()) {
      if (searchParams?.get(k) !== v) return false;
    }
    return true;
  }
  if (href === '/') return pathname === '/';
  if (href === '/resellers') return pathname === '/resellers' && !searchParams?.get('tab');
  if (href === '/settings' && pathname.startsWith('/settings/')) return false;
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Sidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { activeRole, user, isMobileMenuOpen, setMobileMenuOpen, sidebarCollapsed, toggleSidebarCollapsed } = useAuth();
  const t = useT();
  const [isDesktop, setIsDesktop] = useState(false);
  const collapsed = sidebarCollapsed && isDesktop;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ 'Reseller Portal': true });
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
    const timer = setInterval(probe, 30000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!isReseller) return;
    const resellerTab = searchParams?.get('tab') || '';
    let activeGroup = 'Reseller Portal';
    if (pathname.startsWith('/tickets')) activeGroup = 'Support';
    else if (pathname.startsWith('/ai-')) activeGroup = 'AI Copilot';
    else if (pathname.startsWith('/resellers/wallet') || ['balance', 'sharing', 'billing', 'invoice-payments', 'online-payments'].includes(resellerTab)) activeGroup = 'Partner Finance';
    else if (pathname.startsWith('/resellers/renew') || ['branches', 'radius-log', 'login-log', 'complaints', 'parental'].includes(resellerTab)) activeGroup = 'Partner Operations';

    setOpenGroups((current) => {
      const next = Object.fromEntries(Object.keys(current).map((label) => [label, false]));
      next[activeGroup] = true;
      return next;
    });
  }, [pathname, searchParams, isReseller]);

  if (!user || !activeRole) return null;

  const toggleGroup = (label: string) => setOpenGroups((current) => {
    const next = Object.fromEntries(Object.keys(current).map((key) => [key, false]));
    next[label] = !current[label];
    return next;
  });

  const hotspotAllowed = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role || ''));
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  const staffClusters: NavCluster[] = [
    {
      label: 'Command',
      items: [
        { name: 'Overview', href: '/', icon: LayoutDashboard, exact: true },
        { name: 'AI Copilot', href: '/ai-assistant', icon: Sparkles, badge: 'AI', match: ['/ai-assistant', '/ai-settings'] },
      ],
    },
    {
      label: 'Commercial',
      items: [
        {
          name: 'Subscribers',
          href: '/subscribers',
          icon: Users,
          match: ['/subscribers', '/clients', '/kyc-review', '/leads', '/installation-orders'],
        },
        {
          name: 'Billing & Dues',
          href: '/billing',
          icon: CreditCard,
          match: ['/billing', '/payments', '/collections', '/due-report'],
        },
        { name: 'Resellers', href: '/resellers', icon: Briefcase, match: ['/resellers'] },
      ],
    },
    {
      label: 'Infrastructure',
      items: [
        { name: 'Routers & Edge', href: '/routers', icon: Network, match: ['/routers', '/walled-garden'] },
        { name: 'FTTH & OLTs', href: '/olts', icon: Package, match: ['/olts'] },
        { name: 'Bandwidth & QoS', href: '/bandwidth', icon: Gauge, match: ['/bandwidth', '/bw'] },
        { name: 'IPAM', href: '/ipam', icon: Globe2 },
        { name: 'RADIUS & AAA', href: '/radius', icon: ShieldCheck },
        { name: 'WireGuard', href: '/wireguard', icon: Shield, badge: 'WG' },
        { name: 'ACS / TR-069', href: '/acs', icon: Wifi },
        ...(hotspotAllowed ? [{ name: 'Hotspot', href: '/hotspot', icon: Radio, match: ['/hotspot'] }] : []),
      ],
    },
    {
      label: 'Operations',
      items: [
        { name: 'Tickets & CRM', href: '/tickets', icon: LifeBuoy },
        { name: 'Messaging', href: '/messaging', icon: MessageSquare },
        { name: 'Fiber GIS', href: '/gis', icon: MapPin, badge: 'GIS' },
        { name: 'Inventory', href: '/inventory', icon: Boxes },
        { name: 'Finance', href: '/finance', icon: Landmark, match: ['/finance', '/accounts', '/procurement'] },
        { name: 'Reports', href: '/reports', icon: BarChart3, match: ['/reports', '/hr', '/audit'] },
      ],
    },
    {
      label: 'Platform',
      items: [
        { name: 'Plugins', href: '/plugins', icon: Puzzle, match: ['/plugins'] },
        { name: 'Migration', href: '/migration', icon: Database },
        { name: 'System Health', href: '/system/health', icon: Server, match: ['/system'] },
        ...(isSuperAdmin ? [{ name: 'Updates', href: '/settings/update', icon: RefreshCw }] : []),
        { name: 'Settings', href: '/settings', icon: Settings, exact: true },
      ],
    },
  ];

  const resellerGroups: ResellerGroup[] = [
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
      label: 'Support',
      href: '/tickets',
      icon: LifeBuoy,
      items: [{ name: 'My Tickets', href: '/tickets', icon: LifeBuoy }],
    },
    {
      label: 'AI Copilot',
      href: '/ai-assistant',
      icon: Sparkles,
      items: [{ name: 'AI Copilot', href: '/ai-assistant', icon: Sparkles, badge: 'AI' }],
    },
  ];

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
              <span className="brand-sub">{t('ISP Control Plane')}</span>
            </span>
          </Link>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="w-7 h-7 rounded-md text-[var(--rail-muted)] hover:text-[var(--rail-hover-text)] hover:bg-[var(--rail-hover)] lg:hidden flex items-center justify-center"
            aria-label="Close menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="sidebar-scroll" aria-label={t('Primary navigation')}>
          {!isReseller ? (
            staffClusters.map((cluster) => (
              <div key={cluster.label} className="sidebar-cluster">
                <div className="sidebar-cluster-label">{t(cluster.label)}</div>
                <div className="space-y-px">
                  {cluster.items.map((item) => {
                    const Icon = item.icon;
                    const active = isItemActive(pathname, searchParams, item.href, item.match, item.exact);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileMenuOpen(false)}
                        className={`sidebar-link ${active ? 'active' : ''}`}
                        title={collapsed ? t(item.name) : undefined}
                        aria-label={collapsed ? t(item.name) : undefined}
                        aria-current={active ? 'page' : undefined}
                      >
                        <span className="truncate">
                          <Icon />
                          <span className="truncate sidebar-label">{t(item.name)}</span>
                        </span>
                        {item.badge && <span className="sidebar-badge">{item.badge}</span>}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))
          ) : (
            resellerGroups.map((group) => {
              const GroupIcon = group.icon;
              const groupActive = group.items.some((item: any) => isItemActive(pathname, searchParams, item.href));
              return (
                <div key={group.label} className="sidebar-cluster">
                  {collapsed ? (
                    <Link
                      href={group.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className={`sidebar-link ${groupActive ? 'active' : ''}`}
                      title={t(group.label)}
                      aria-label={t(group.label)}
                    >
                      <span><GroupIcon /></span>
                    </Link>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.label)}
                        className={`sidebar-section-title ${groupActive && !openGroups[group.label] ? 'active' : ''}`}
                      >
                        <span className="flex items-center gap-2"><GroupIcon className="w-3.5 h-3.5" />{t(group.label)}</span>
                        {openGroups[group.label] ? <ChevronDown className="w-3 h-3 sidebar-caret" /> : <ChevronRight className="w-3 h-3 sidebar-caret" />}
                      </button>
                      {openGroups[group.label] && (
                        <div className="sidebar-sub-tree !ml-2 !pl-2 mt-1">
                          {group.items.map((item: any) => {
                            const active = isItemActive(pathname, searchParams, item.href);
                            const Icon = item.icon;
                            return (
                              <Link
                                key={item.name}
                                href={item.href}
                                onClick={() => setMobileMenuOpen(false)}
                                className={`sidebar-link ${active ? 'active' : ''}`}
                              >
                                <span className="truncate">
                                  {Icon && <Icon />}
                                  <span className="truncate sidebar-label">{t(item.name)}</span>
                                </span>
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
            })
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-meta">
            <div className="rail-status">
              <span className="flex items-center gap-1.5 text-[var(--rail-muted)]">
                <span className={`status-dot ${apiStatus === 'ok' ? 'online' : apiStatus === 'down' ? 'danger' : ''}`} />
                {t('API')}
              </span>
              <span className={`font-mono text-[10px] font-bold ${apiStatus === 'ok' ? 'text-[var(--rail-active-text)]' : apiStatus === 'down' ? 'text-danger' : 'text-[var(--rail-muted)]'}`}>
                {apiStatus === 'ok' ? t('ONLINE') : apiStatus === 'down' ? t('OFFLINE') : '…'}
              </span>
            </div>
            <div className="flex items-center gap-2 mt-2 px-0.5">
              <span className="avatar avatar-sm avatar-primary shrink-0">
                {(user.name || user.email || '?').charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 leading-tight">
                <div className="text-[11.5px] font-bold text-[var(--rail-text-strong)] truncate">{user.name}</div>
                <div className="text-[9.5px] font-mono text-[var(--rail-muted)] truncate uppercase">{String(activeRole).replace(/_/g, ' ')}</div>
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
            <span className="sidebar-collapse-label">{sidebarCollapsed ? t('Expand') : t('Collapse')}</span>
          </button>
        </div>
      </aside>

      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-[var(--overlay)] backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}
    </>
  );
}
