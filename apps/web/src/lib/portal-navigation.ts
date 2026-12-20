export type PortalTab =
  | 'overview'
  | 'invoices'
  | 'payments'
  | 'usage'
  | 'tickets'
  | 'plans'
  | 'documents'
  | 'notifications'
  | 'speedtest'
  | 'wifi'
  | 'ledger'
  | 'notices'
  | 'movies'
  | 'profile';

/**
 * Canonical customer-portal URLs. The pathname is the source of truth for the
 * active section, so browser back/forward and shared links behave like pages.
 */
export const PORTAL_TAB_PATHS: Record<PortalTab, string> = {
  overview: '/portal',
  invoices: '/portal/pay-now',
  payments: '/portal/payments',
  usage: '/portal/usage',
  tickets: '/portal/tickets',
  plans: '/portal/plans',
  documents: '/portal/documents',
  notifications: '/portal/notifications',
  speedtest: '/portal/speed-test',
  wifi: '/portal/wifi',
  ledger: '/portal/ledger',
  notices: '/portal/notices',
  movies: '/portal/movies',
  profile: '/portal/profile',
};

/** Extra URLs kept as aliases so old/bookmarked tab names still resolve. */
const PORTAL_TAB_ALIASES: Record<string, PortalTab> = {
  portal: 'overview',
  overview: 'overview',
  invoices: 'invoices',
  paynow: 'invoices',
  speedtest: 'speedtest',
};

const PATH_SEGMENT_TO_TAB: Record<string, PortalTab> = {
  ...Object.fromEntries(
    Object.entries(PORTAL_TAB_PATHS)
      .filter(([, path]) => path !== '/portal')
      .map(([tab, path]) => [path.split('/').pop() as string, tab as PortalTab]),
  ),
  ...PORTAL_TAB_ALIASES,
};

/** All segments the dynamic /portal/[tab] route is allowed to render. */
export const PORTAL_ROUTE_SEGMENTS = Array.from(new Set(Object.keys(PATH_SEGMENT_TO_TAB))).sort();

export function portalHref(tab: PortalTab): string {
  return PORTAL_TAB_PATHS[tab];
}

export function portalTabFromPathname(pathname: string | null): PortalTab {
  if (!pathname) return 'overview';
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] !== 'portal') return 'overview';
  const segment = segments[1] || 'portal';
  return PATH_SEGMENT_TO_TAB[segment] || 'overview';
}
