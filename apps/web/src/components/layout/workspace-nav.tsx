'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { ChevronDown } from 'lucide-react';

type WorkspaceTab = {
  label: string;
  href: string;
  exact?: boolean;
};

type Workspace = {
  label: string;
  routes: string[];
  tabs: WorkspaceTab[];
  moreTabs?: WorkspaceTab[];
};

const WORKSPACES: Workspace[] = [
  {
    label: 'Clients',
    routes: ['/subscribers', '/clients', '/kyc-review', '/leads', '/installation-orders'],
    tabs: [
      { label: 'All Subscribers', href: '/subscribers' },
      { label: 'Add Subscriber', href: '/subscribers?new=1', exact: true },
      { label: 'Live Sessions', href: '/subscribers/live' },
      { label: 'Leads Pipeline', href: '/leads', exact: true },
      { label: 'Installations', href: '/installation-orders', exact: true },
      { label: 'KYC Queue', href: '/kyc-review', exact: true },
    ],
    moreTabs: [
      { label: 'Zone Health', href: '/subscribers/zones', exact: true },
      { label: 'Expired Validity', href: '/subscribers?validity_expired=1', exact: true },
      { label: 'Suspended', href: '/subscribers?status=SUSPENDED', exact: true },
      { label: 'Pending / Inactive', href: '/subscribers?status=PENDING', exact: true },
      { label: 'Clients Directory', href: '/clients', exact: true },
      { label: 'All Client Info', href: '/clients/all-info', exact: true },
    ],
  },
  {
    label: 'Billing',
    routes: ['/billing', '/payments', '/collections', '/due-report'],
    tabs: [
      { label: 'Overview', href: '/billing', exact: true },
      { label: 'MFS Reconciliation', href: '/billing/mfs', exact: true },
      { label: 'Adjust Bill', href: '/billing/adjust-bill', exact: true },
      { label: 'Waivers', href: '/billing/waivers', exact: true },
      { label: 'Tax & VAT', href: '/billing/tax-profiles', exact: true },
      { label: 'BW & Upstream', href: '/bw', exact: true },
    ],
    moreTabs: [
      { label: 'All Bills', href: '/billing/all', exact: true },
      { label: 'Invoices', href: '/billing/invoices', exact: true },
      { label: 'Payments', href: '/billing/payments', exact: true },
      { label: 'Collections', href: '/collections', exact: true },
      { label: 'Due Report', href: '/due-report', exact: true },
      { label: 'Monthly Generate', href: '/billing/monthly-generate', exact: true },
      { label: 'Auto Suspend', href: '/billing/auto-suspend', exact: true },
      { label: 'Due Analytics', href: '/billing/due-analytics', exact: true },
      { label: 'Paid Invoices', href: '/billing/paid', exact: true },
      { label: 'Unpaid Invoices', href: '/billing/unpaid', exact: true },
    ],
  },
  {
    label: 'Resellers',
    routes: ['/resellers'],
    tabs: [
      { label: 'All Resellers', href: '/resellers', exact: true },
      { label: 'Add Reseller', href: '/resellers/add', exact: true },
      { label: 'Wallet & Recharge', href: '/resellers/wallet', exact: true },
      { label: 'Renew Subscriber', href: '/resellers/renew', exact: true },
    ],
  },
  {
    label: 'Network',
    routes: ['/routers', '/olts', '/bandwidth', '/bw', '/ipam', '/radius', '/wireguard', '/acs', '/walled-garden'],
    tabs: [
      { label: 'Routers & Edge', href: '/routers' },
      { label: 'FTTH & OLTs', href: '/olts' },
      { label: 'Bandwidth & QoS', href: '/bandwidth', exact: true },
      { label: 'BW & Upstream', href: '/bw', exact: true },
      { label: 'IPAM', href: '/ipam', exact: true },
      { label: 'RADIUS', href: '/radius', exact: true },
    ],
    moreTabs: [
      { label: 'WireGuard Overlay', href: '/wireguard', exact: true },
      { label: 'ACS / TR-069', href: '/acs', exact: true },
      { label: 'Walled Garden', href: '/walled-garden', exact: true },
    ],
  },
  {
    label: 'Hotspot',
    routes: ['/hotspot'],
    tabs: [
      { label: 'Overview', href: '/hotspot', exact: true },
      { label: 'Live Sessions', href: '/hotspot/live', exact: true },
      { label: 'Vouchers', href: '/hotspot/vouchers', exact: true },
      { label: 'Online Purchases', href: '/hotspot/purchases', exact: true },
      { label: 'Packages', href: '/hotspot/packages', exact: true },
    ],
    moreTabs: [
      { label: 'Router Users', href: '/hotspot/users', exact: true },
      { label: 'Subscriptions (Legacy)', href: '/hotspot/subscriptions', exact: true },
      { label: 'Portal Users', href: '/hotspot/portal-users', exact: true },
      { label: 'Servers & Profiles', href: '/hotspot/servers', exact: true },
      { label: 'Portal & Template', href: '/hotspot/portal', exact: true },
    ],
  },
  {
    label: 'Support & AI',
    routes: ['/tickets', '/messaging', '/ai-assistant', '/ai-settings'],
    tabs: [
      { label: 'CRM & Tickets', href: '/tickets', exact: true },
      { label: 'Omnichannel SMS', href: '/messaging', exact: true },
      { label: 'AI Copilot', href: '/ai-assistant', exact: true },
      { label: 'AI Settings', href: '/ai-settings', exact: true },
      { label: 'Customer Portal', href: '/portal', exact: true },
    ],
  },
  {
    label: 'Finance & Ops',
    routes: ['/finance', '/reports', '/hr', '/procurement', '/audit', '/gis', '/inventory', '/accounts', '/client-locations'],
    tabs: [
      { label: 'Finance', href: '/finance', exact: true },
      { label: 'Reports', href: '/reports', exact: true },
      { label: 'HR & Payroll', href: '/hr', exact: true },
      { label: 'Procurement', href: '/procurement', exact: true },
      { label: 'Audit Log', href: '/audit', exact: true },
      { label: 'Fiber GIS', href: '/gis', exact: true },
      { label: 'Inventory', href: '/inventory', exact: true },
    ],
  },
  {
    label: 'Administration',
    routes: ['/plugins', '/settings', '/system', '/migration'],
    tabs: [
      { label: 'System Health', href: '/system/health', exact: true },
      { label: 'Settings & Security', href: '/settings', exact: true },
      { label: 'Plugin Manager', href: '/plugins', exact: true },
      { label: 'Data Migration', href: '/migration', exact: true },
      { label: 'Geo Locations', href: '/settings/geo-locations', exact: true },
    ],
    moreTabs: [
      { label: 'System Update', href: '/settings/update', exact: true },
      { label: 'SMS Gateways', href: '/plugins?category=SMS_GATEWAY', exact: true },
      { label: 'bKash', href: '/plugins/payment-gateways/bkash' },
      { label: 'Nagad', href: '/plugins/payment-gateways/nagad' },
      { label: 'Rocket', href: '/plugins/payment-gateways/rocket' },
      { label: 'Stripe', href: '/plugins/payment-gateways/stripe' },
      { label: 'PayPal', href: '/plugins/payment-gateways/paypal' },
    ],
  },
];

function isTabActive(tab: WorkspaceTab, pathname: string, search: URLSearchParams) {
  const [path, query] = tab.href.split('?');
  if (pathname !== path && (tab.exact || !pathname.startsWith(`${path}/`))) return false;
  if (query) {
    return Array.from(new URLSearchParams(query)).every(([key, value]) => search.get(key) === value);
  }
  if (path === '/subscribers' && search.get('new') === '1') return false;
  if (path === '/subscribers' && (search.get('validity_expired') === '1' || search.get('status'))) return false;
  return true;
}

export function WorkspaceNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const t = useT();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const workspace = WORKSPACES.find((item) => item.routes.some((route) => pathname === route || pathname.startsWith(`${route}/`)));

  useEffect(() => setMoreOpen(false), [pathname]);
  useEffect(() => {
    if (!moreOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!moreMenuRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [moreOpen]);

  if (!workspace || user?.role === 'RESELLER') return null;
  if (workspace.label === 'Hotspot' && !['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role || ''))) return null;
  const search = new URLSearchParams(searchParams?.toString());
  const moreTabs = workspace.moreTabs?.filter((tab) => tab.href !== '/settings/update' || user?.role === 'SUPER_ADMIN');
  const activeMoreTab = moreTabs?.find((tab) => isTabActive(tab, pathname, search));

  return (
    <nav className="workspace-rail" aria-label={t(workspace.label)}>
      <div className="workspace-tabs-scroll">
        {workspace.tabs.map((tab) => {
          const active = isTabActive(tab, pathname, search);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={`workspace-tab ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              {t(tab.label)}
            </Link>
          );
        })}
      </div>
      {moreTabs?.length ? (
        <div className="relative shrink-0" ref={moreMenuRef}>
          <button
            type="button"
            className={`workspace-tab ${activeMoreTab ? 'active' : ''}`}
            onClick={() => setMoreOpen((open) => !open)}
            aria-expanded={moreOpen}
            aria-haspopup="menu"
          >
            <span className="truncate max-w-36">{activeMoreTab ? t(activeMoreTab.label) : t('More')}</span>
            <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
          </button>
          {moreOpen && (
            <div className="dropdown-menu right-0 w-56 max-h-[70vh] overflow-y-auto" role="menu">
              {moreTabs.map((tab) => {
                const active = isTabActive(tab, pathname, search);
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    role="menuitem"
                    onClick={() => setMoreOpen(false)}
                    className={`dropdown-item ${active ? 'active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                  >
                    {t(tab.label)}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </nav>
  );
}
