'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { apiFetch } from '@/lib/api';
import {
  Search, Users, Network, CreditCard, Puzzle, X, Radio, ArrowRight,
  LayoutDashboard, Filter, CornerDownLeft, Sparkles, Globe2, Shield, MapPin,
  Ticket, Receipt, SunMoon,
} from 'lucide-react';

type Category = 'Navigation' | 'Action' | 'Subscriber' | 'Router' | 'Invoice' | 'Plugin';

interface SearchResult {
  id: string;
  category: Category;
  title: string;
  subtitle: string;
  href: string;
  badge?: string;
}

const adminResults: SearchResult[] = [
  { id: 'nav-home', category: 'Navigation', title: 'Dashboard', subtitle: 'Executive operations deck and live telemetry', href: '/' },
  { id: 'nav-subs', category: 'Navigation', title: 'Subscribers', subtitle: 'Directory, filters, expiry and lifecycle actions', href: '/subscribers' },
  { id: 'nav-subs-new', category: 'Navigation', title: 'Add Subscriber', subtitle: 'Onboard a new subscriber with wizard', href: '/subscribers?new=1' },
  { id: 'nav-live', category: 'Navigation', title: 'Live Sessions', subtitle: 'Active PPPoE sessions & throughput', href: '/subscribers/live', badge: 'Live' },
  { id: 'nav-leads', category: 'Navigation', title: 'Leads Pipeline', subtitle: 'Sales prospects & conversion workflow', href: '/leads' },
  { id: 'nav-kyc', category: 'Navigation', title: 'KYC Review Queue', subtitle: 'Verify subscriber NID and compliance docs', href: '/kyc-review', badge: 'KYC' },
  { id: 'nav-billing', category: 'Navigation', title: 'Billing & Dues', subtitle: 'Invoices, collections and due enforcement', href: '/billing' },
  { id: 'nav-mfs', category: 'Navigation', title: 'MFS Reconciliation', subtitle: 'Match bKash, Nagad & Rocket SMS events', href: '/billing/mfs', badge: 'MFS' },
  { id: 'nav-bw', category: 'Navigation', title: 'BW & Upstream', subtitle: 'Dedicated bandwidth billing & IIG/NTTN bills', href: '/bw' },
  { id: 'nav-routers', category: 'Navigation', title: 'Routers & Edge', subtitle: 'MikroTik telemetry, drift audit & PPPoE', href: '/routers' },
  { id: 'nav-olts', category: 'Navigation', title: 'FTTH & OLTs', subtitle: 'OLT discovery & optical Rx/Tx health', href: '/olts' },
  { id: 'nav-qos', category: 'Navigation', title: 'Bandwidth & QoS', subtitle: 'Speed packages & RouterOS profile sync', href: '/bandwidth' },
  { id: 'nav-ipam', category: 'Navigation', title: 'IP Address Management', subtitle: 'IPv4 pools, leases & conflict scans', href: '/ipam', badge: 'IPAM' },
  { id: 'nav-radius', category: 'Navigation', title: 'RADIUS & AAA', subtitle: 'FreeRADIUS sync, accounting & CoA', href: '/radius' },
  { id: 'nav-wireguard', category: 'Navigation', title: 'WireGuard Overlay', subtitle: 'NAT/CGNAT hub-and-spoke tunnels', href: '/wireguard', badge: 'WG' },
  { id: 'nav-acs', category: 'Navigation', title: 'ACS / TR-069', subtitle: 'CPE Wi-Fi & remote provisioning', href: '/acs', badge: 'CWMP' },
  { id: 'nav-hotspot', category: 'Navigation', title: 'Hotspot Manager', subtitle: 'Captive Wi-Fi, vouchers & online sales', href: '/hotspot' },
  { id: 'nav-gis', category: 'Navigation', title: 'Fiber GIS Map', subtitle: 'PostGIS topology, boxes & fiber routes', href: '/gis', badge: 'GIS' },
  { id: 'nav-inv', category: 'Navigation', title: 'Inventory & Serials', subtitle: 'Warehouses, ONU stock & assignments', href: '/inventory' },
  { id: 'nav-tickets', category: 'Navigation', title: 'Tickets & CRM', subtitle: 'SLA support desk & field dispatch', href: '/tickets' },
  { id: 'nav-finance', category: 'Navigation', title: 'Finance & Accounts', subtitle: 'Journal, vouchers & Tally/QuickBooks export', href: '/finance' },
  { id: 'nav-reports', category: 'Navigation', title: 'Reports & Analytics', subtitle: 'Commercial KPIs & operational summaries', href: '/reports' },
  { id: 'nav-hr', category: 'Navigation', title: 'HR & Payroll', subtitle: 'Employees, attendance & payroll runs', href: '/hr' },
  { id: 'nav-migration', category: 'Navigation', title: 'Data Migration', subtitle: 'Import Splynx/UISP/Sonar/CSV exports', href: '/migration' },
  { id: 'nav-portal', category: 'Navigation', title: 'Customer Portal', subtitle: 'Self-care subscriber portal preview', href: '/portal', badge: 'PWA' },
  { id: 'nav-plugins', category: 'Navigation', title: 'Plugin Manager', subtitle: 'Hot-reload payment & SMS gateways', href: '/plugins' },
  { id: 'nav-ai', category: 'Navigation', title: 'AI Copilot', subtitle: 'Bilingual, role-scoped operations assistant', href: '/ai-assistant', badge: 'AI' },
  { id: 'nav-ai-settings', category: 'Navigation', title: 'AI Copilot Settings', subtitle: 'NVIDIA NIM, Gemini & OpenAI configuration', href: '/ai-settings' },
  { id: 'nav-health', category: 'Navigation', title: 'System Health & Backup', subtitle: 'DB, Redis, disk checks & encrypted backups', href: '/system/health' },
  { id: 'nav-settings', category: 'Navigation', title: 'Settings & Security', subtitle: 'Workspace defaults, RBAC & appearance', href: '/settings' },
  { id: 'nav-system-update', category: 'Navigation', title: 'System Update', subtitle: 'Appliance status & bundle upgrades', href: '/settings/update' },
  { id: 'act-ticket', category: 'Action', title: 'New Ticket', subtitle: 'Open a new support ticket', href: '/tickets?new=1', badge: 'Create' },
  { id: 'act-router', category: 'Action', title: 'Add Router', subtitle: 'Register a MikroTik / NAS router', href: '/routers?new=1', badge: 'Create' },
  { id: 'act-olt', category: 'Action', title: 'Add OLT', subtitle: 'Register a fiber cabinet (OLT)', href: '/olts?new=1', badge: 'Create' },
  { id: 'act-billing', category: 'Action', title: 'Open Billing', subtitle: 'Collect payments and generate invoices', href: '/billing' },
  { id: 'act-record-payment', category: 'Action', title: 'Record Payment', subtitle: 'Open billing desk for collections', href: '/billing', badge: 'Action' },
  { id: 'act-live-sessions', category: 'Action', title: 'Open Live Sessions', subtitle: 'See active PPPoE sessions now', href: '/subscribers/live', badge: 'Live' },
  { id: 'act-toggle-theme', category: 'Action', title: 'Toggle Dark/Light', subtitle: 'Switch appearance mode', href: '#toggle-theme', badge: 'Theme' },
  { id: 'act-ai-copilot', category: 'Action', title: 'Run AI Copilot', subtitle: 'Open the AI operations assistant', href: '/ai-assistant', badge: 'AI' },
  { id: 'plugin-kernel', category: 'Plugin', title: 'Plugin Kernel', subtitle: 'Manage hot-reloadable gateway plugins', href: '/plugins', badge: 'Live' },
];

const resellerResults: SearchResult[] = [
  { id: 'rs-portal', category: 'Navigation', title: 'My Portal', subtitle: 'Reseller dashboard, users and reports', href: '/resellers' },
  { id: 'rs-users', category: 'Navigation', title: 'Users', subtitle: 'Your subscribed customers', href: '/resellers?tab=users' },
  { id: 'rs-sessions', category: 'Navigation', title: 'Online Users', subtitle: 'Live sessions on your network', href: '/resellers?tab=sessions' },
  { id: 'rs-wallet', category: 'Navigation', title: 'Wallet & Transactions', subtitle: 'Reseller wallet ledger and balance', href: '/resellers/wallet' },
  { id: 'rs-renew', category: 'Navigation', title: 'Renew Subscriber', subtitle: 'Renew a subscriber from wallet credit', href: '/resellers/renew' },
  { id: 'rs-complaints', category: 'Navigation', title: 'Complaints', subtitle: 'File and track reseller complaints', href: '/resellers?tab=complaints' },
  { id: 'rs-parental', category: 'Navigation', title: 'Parental Control', subtitle: 'Manage content filtering for your subscribers', href: '/resellers?tab=parental' },
  { id: 'rs-tickets', category: 'Navigation', title: 'My Tickets', subtitle: 'Support tickets for this reseller', href: '/tickets' },
  { id: 'rs-ai', category: 'Navigation', title: 'AI Copilot', subtitle: 'Ask about your own customers and wallet', href: '/ai-assistant', badge: 'AI' },
  { id: 'rs-new-ticket', category: 'Action', title: 'New Ticket', subtitle: 'Open a new support ticket', href: '/tickets?new=1', badge: 'Create' },
];

const CATEGORY_LABEL: Record<string, string> = {
  Navigation: 'Navigation',
  Action: 'Actions',
  Subscriber: 'Subscribers',
  Router: 'Network',
  Invoice: 'Billing',
  Plugin: 'Plugins',
};

export function CommandPalette() {
  const router = useRouter();
  const { user, token, toggleTheme, isCommandPaletteOpen, setCommandPaletteOpen } = useAuth();
  const t = useT();
  const results = user?.role === 'RESELLER'
    ? resellerResults
    : adminResults.filter((item) => item.id !== 'nav-system-update' || user?.role === 'SUPER_ADMIN');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [activeIndex, setActiveIndex] = useState(0);
  const [liveItems, setLiveItems] = useState<SearchResult[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const categories = useMemo(() => Array.from(new Set(results.map((r) => r.category))), [results]);

  useEffect(() => {
    if (!isCommandPaletteOpen) {
      setQuery('');
      setCategory('All');
      setActiveIndex(0);
      setLiveItems([]);
      setLiveLoading(false);
    }
  }, [isCommandPaletteOpen]);

  const filteredStatic = useMemo(() => {
    const q = query.trim().toLowerCase();
    return results.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (!q) return true;
      const title = t(item.title).toLowerCase();
      const subtitle = t(item.subtitle).toLowerCase();
      const cat = t(CATEGORY_LABEL[item.category] || item.category).toLowerCase();
      return (
        title.includes(q) || subtitle.includes(q) || cat.includes(q) ||
        item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q) || item.category.toLowerCase().includes(q)
      );
    });
  }, [query, category, results, t]);

  useEffect(() => {
    const q = query.trim();
    if (!isCommandPaletteOpen || q.length < 2 || !token || user?.role === 'RESELLER') {
      setLiveItems([]);
      setLiveLoading(false);
      return;
    }
    let alive = true;
    setLiveLoading(true);
    const timer = setTimeout(async () => {
      try {
        const r = await apiFetch<any>(`/api/system/global-search?q=${encodeURIComponent(q)}`, {}, token);
        if (!alive) return;
        const items: SearchResult[] = [];
        for (const group of (r.groups || [])) {
          const cat: Category = group.type === 'subscribers' ? 'Subscriber' : group.type === 'routers' ? 'Router' : group.type === 'invoices' ? 'Invoice' : group.type === 'tickets' ? 'Navigation' : 'Navigation';
          for (const it of (group.items || [])) {
            items.push({
              id: `live-${group.type}-${it.id}`,
              category: cat,
              title: it.title,
              subtitle: it.subtitle || group.label,
              href: it.href,
              badge: it.status || undefined,
            });
          }
        }
        setLiveItems(items);
      } catch {
        if (alive) setLiveItems([]);
      } finally {
        if (alive) setLiveLoading(false);
      }
    }, 200);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, isCommandPaletteOpen, token, user?.role]);

  const filteredResults = useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return filteredStatic;
    // merge: static matches first, then live results (dedupe by href+id)
    const seen = new Set<string>();
    const out: SearchResult[] = [];
    for (const item of filteredStatic) { const k = item.id; if (!seen.has(k)) { seen.add(k); out.push(item); } }
    for (const item of liveItems) { const k = item.id; if (!seen.has(k)) { seen.add(k); out.push(item); } }
    return out;
  }, [filteredStatic, liveItems, query]);

  useEffect(() => { setActiveIndex(0); }, [query, category, liveItems.length]);

  useEffect(() => {
    if (!isCommandPaletteOpen) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isCommandPaletteOpen]);

  const go = useCallback((href: string) => {
    if (href === '#toggle-theme') { toggleTheme(); setCommandPaletteOpen(false); return; }
    setCommandPaletteOpen(false);
    router.push(href);
  }, [router, setCommandPaletteOpen, toggleTheme]);

  useEffect(() => {
    if (!isCommandPaletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setCommandPaletteOpen(false); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => (filteredResults.length ? (i + 1) % filteredResults.length : 0)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => (filteredResults.length ? (i - 1 + filteredResults.length) % filteredResults.length : 0)); }
      else if (e.key === 'Enter') {
        const target = filteredResults[activeIndex];
        if (target) { e.preventDefault(); go(target.href); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isCommandPaletteOpen, filteredResults, activeIndex, go, setCommandPaletteOpen]);

  if (!isCommandPaletteOpen) return null;

  const iconFor = (item: SearchResult) => {
    if (item.id === 'nav-ai' || item.id === 'rs-ai' || item.id === 'act-ai-copilot') return <Sparkles className="w-3.5 h-3.5" />;
    if (item.id === 'nav-ipam') return <Globe2 className="w-3.5 h-3.5" />;
    if (item.id === 'nav-wireguard') return <Shield className="w-3.5 h-3.5" />;
    if (item.id === 'nav-gis') return <MapPin className="w-3.5 h-3.5" />;
    if (item.id === 'act-toggle-theme') return <SunMoon className="w-3.5 h-3.5" />;
    if (item.id === 'act-record-payment') return <Receipt className="w-3.5 h-3.5" />;
    if (item.category === 'Subscriber') return <Users className="w-3.5 h-3.5" />;
    if (item.category === 'Router') return <Network className="w-3.5 h-3.5" />;
    if (item.category === 'Invoice') return <CreditCard className="w-3.5 h-3.5" />;
    if (item.category === 'Plugin') return <Puzzle className="w-3.5 h-3.5" />;
    if (item.category === 'Action') return <Radio className="w-3.5 h-3.5" />;
    if (item.id.startsWith('live-tickets')) return <Ticket className="w-3.5 h-3.5" />;
    return <LayoutDashboard className="w-3.5 h-3.5" />;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-14 sm:pt-20 px-4 modal-backdrop" onClick={() => setCommandPaletteOpen(false)}>
      <div
        className="w-full max-w-xl glass-panel palette-panel rounded-2xl overflow-hidden flex flex-col max-h-[72vh]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('Search (Ctrl/⌘ + K)')}
      >
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-border bg-card">
          <Search className="w-4 h-4 text-primary shrink-0" />
          <input
            type="text"
            placeholder={t('Jump to page or action…')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            aria-label={t('Jump to page or action…')}
            className="flex-1 min-w-0 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground outline-none font-medium"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground" aria-label="Clear search">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button type="button" onClick={() => setCommandPaletteOpen(false)} className="kbd cursor-pointer hover:text-foreground">Esc</button>
        </div>

        <div className="palette-filter-row" role="tablist" aria-label={t('Filter menu…')}>
          <Filter className="w-3 h-3 text-muted-foreground mr-0.5" />
          {['All', ...categories].map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={category === cat}
              onClick={() => setCategory(cat)}
              className={`palette-filter-chip ${category === cat ? 'active' : ''}`}
            >
              {cat === 'All' ? t('All') : t(CATEGORY_LABEL[cat] || cat)}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto p-1.5 space-y-0.5">
          {liveLoading && query.trim().length >= 2 ? (
            <div className="px-3 py-2 text-[11px] text-muted-foreground font-mono">Searching live data…</div>
          ) : null}
          {filteredResults.length === 0 && !liveLoading ? (
            <div className="py-10 px-4 text-center">
              <div className="empty-panel-icon mx-auto mb-2.5"><Search className="w-4 h-4" /></div>
              <div className="text-xs font-bold text-foreground">{t('No results found')}</div>
              <div className="text-[11px] text-muted-foreground mt-1">
                {query.trim() ? t('No matches for "{query}". Try a different search or filter.', { query: query.trim() }) : t('Try a different search or filter.')}
              </div>
              <button type="button" onClick={() => { setQuery(''); setCategory('All'); }} className="btn btn-outline btn-sm mt-3">
                {t('Clear filters')}
              </button>
            </div>
          ) : filteredResults.map((result, idx) => {
            const section = result.id.startsWith('live-subscribers') ? 'Subscribers'
              : result.id.startsWith('live-routers') ? 'Routers & OLTs'
              : result.id.startsWith('live-invoices') ? 'Invoices'
              : result.id.startsWith('live-tickets') ? 'Tickets'
              : (!result.id.startsWith('live-') && idx === 0 ? 'Actions & Navigation' : null);
            const prev = idx > 0 ? filteredResults[idx - 1] : null;
            const prevSection = prev?.id.startsWith('live-subscribers') ? 'Subscribers'
              : prev?.id.startsWith('live-routers') ? 'Routers & OLTs'
              : prev?.id.startsWith('live-invoices') ? 'Invoices'
              : prev?.id.startsWith('live-tickets') ? 'Tickets'
              : (prev && !prev.id.startsWith('live-') ? 'Actions & Navigation' : null);
            const showSection = section && section !== prevSection && query.trim().length >= 2;
            return (
              <React.Fragment key={result.id}>
                {showSection ? <div className="px-2.5 pt-2 pb-1 text-[9.5px] font-mono font-bold uppercase tracking-[0.09em] text-muted-foreground">{t(section)}</div> : null}
                <button
                  type="button"
                  ref={(el) => { itemRefs.current[idx] = el; }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => go(result.href)}
                  className={`palette-result w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-muted/80 cursor-pointer transition-colors group text-left ${idx === activeIndex ? 'selected' : ''}`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="palette-icon-tile w-7 h-7 rounded-md flex items-center justify-center shrink-0">
                      {iconFor(result)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[12.5px] font-semibold text-foreground group-hover:text-primary transition-colors">{t(result.title)}</span>
                        <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono">{t(CATEGORY_LABEL[result.category] || result.category)}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate">{t(result.subtitle)}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                    {result.badge && <span className="palette-badge text-[9.5px] font-mono px-1.5 py-0.5 rounded font-bold">{result.badge}</span>}
                    <ArrowRight className={`w-3.5 h-3.5 text-primary transition-opacity ${idx === activeIndex ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
                  </div>
                </button>
              </React.Fragment>
            );
          })}
        </div>

        <div className="px-3.5 py-1.5 border-t border-border bg-card-cap text-[10.5px] text-muted-foreground flex items-center justify-between gap-3">
          <span className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1"><span className="kbd">↑</span><span className="kbd">↓</span>{t('Move')}</span>
            <span className="inline-flex items-center gap-1"><CornerDownLeft className="w-3 h-3" />{t('Open')}</span>
          </span>
          <span className="font-mono text-[10px]">{filteredResults.length} {t('items')}</span>
        </div>
      </div>
    </div>
  );
}
