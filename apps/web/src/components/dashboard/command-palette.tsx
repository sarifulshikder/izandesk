'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import {
  Search,
  Users,
  Network,
  CreditCard,
  Puzzle,
  X,
  Radio,
  ArrowRight,
  LayoutDashboard,
  Filter,
  CornerDownLeft,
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
  { id: 'nav-home', category: 'Navigation', title: 'Dashboard', subtitle: 'Executive NOC dashboard and KPIs', href: '/' },
  { id: 'nav-subs', category: 'Navigation', title: 'Subscribers', subtitle: 'Subscriber directory, filters and lifecycle', href: '/subscribers' },
  { id: 'nav-subs-new', category: 'Navigation', title: 'Add Subscriber', subtitle: 'Create a new subscriber account', href: '/subscribers?new=1' },
  { id: 'nav-gis', category: 'Navigation', title: 'Fiber GIS', subtitle: 'Topology and GIS view', href: '/gis' },
  { id: 'nav-inv', category: 'Navigation', title: 'Inventory & Serials', subtitle: 'Hardware inventory shell', href: '/inventory' },
  { id: 'nav-routers', category: 'Navigation', title: 'Network & Routers', subtitle: 'Router telemetry and management', href: '/routers' },
  { id: 'nav-olts', category: 'Navigation', title: 'FTTH & OLTs', subtitle: 'OLT and ONU telemetry views', href: '/olts' },
  { id: 'nav-billing', category: 'Navigation', title: 'Billing & Invoices', subtitle: 'Invoices, collections and billing reports', href: '/billing' },
  { id: 'nav-payments', category: 'Navigation', title: 'Payments', subtitle: 'Payment records and gateways', href: '/billing/payments' },
  { id: 'nav-collections', category: 'Navigation', title: 'Collections', subtitle: 'Collection desk and receipts', href: '/collections' },
  { id: 'nav-tickets', category: 'Navigation', title: 'CRM & Tickets', subtitle: 'Support tickets and field dispatch', href: '/tickets' },
  { id: 'nav-portal', category: 'Navigation', title: 'Customer Portal', subtitle: 'Self-care portal preview', href: '/portal' },
  { id: 'nav-wireguard', category: 'Navigation', title: 'WireGuard Overlay', subtitle: 'Hub-and-spoke tunnels for NAT/CGNAT sites & OLTs', href: '/wireguard', badge: 'WG' },
  { id: 'nav-plugins', category: 'Navigation', title: 'Plugin Manager', subtitle: 'Hot-reload plugin status and controls', href: '/plugins' },
  { id: 'nav-ai', category: 'Navigation', title: 'AI Copilot', subtitle: 'Bilingual, role-scoped assistant for live ISP data', href: '/ai-assistant', badge: 'AI' },
  { id: 'nav-ai-settings', category: 'Navigation', title: 'AI Copilot Settings', subtitle: 'Engine, NVIDIA NIM / Gemini / OpenAI keys and limits', href: '/ai-settings' },
  { id: 'nav-settings', category: 'Navigation', title: 'Settings & Security', subtitle: 'System, appearance and RBAC settings', href: '/settings' },
  { id: 'nav-system-update', category: 'Navigation', title: 'System Update', subtitle: 'Appliance self-update status and app bundle upgrades', href: '/settings/update' },
  { id: 'act-ticket', category: 'Action', title: 'New Ticket', subtitle: 'Open a new support ticket', href: '/tickets?new=1', badge: 'Create' },
  { id: 'act-router', category: 'Action', title: 'Add Router', subtitle: 'Register a MikroTik / NAS router', href: '/routers?new=1', badge: 'Create' },
  { id: 'act-olt', category: 'Action', title: 'Add OLT', subtitle: 'Register a fiber cabinet (OLT)', href: '/olts?new=1', badge: 'Create' },
  { id: 'act-billing', category: 'Action', title: 'Open Billing', subtitle: 'Go to billing and invoices', href: '/billing' },
  { id: 'plugin-kernel', category: 'Plugin', title: 'Plugin Kernel', subtitle: 'Manage chokidar-watched plugins via API', href: '/plugins', badge: 'Live' },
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
  Router: 'Network & Routers',
  Invoice: 'Billing & Invoices',
  Plugin: 'Plugins',
};

export function CommandPalette() {
  const router = useRouter();
  const { user, isCommandPaletteOpen, setCommandPaletteOpen } = useAuth();
  const t = useT();
  const results = user?.role === 'RESELLER'
    ? resellerResults
    : adminResults.filter((item) => item.id !== 'nav-system-update' || user?.role === 'SUPER_ADMIN');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const categories = useMemo(() => Array.from(new Set(results.map((r) => r.category))), [results]);

  useEffect(() => {
    if (!isCommandPaletteOpen) {
      setQuery('');
      setCategory('All');
      setActiveIndex(0);
    }
  }, [isCommandPaletteOpen]);

  const filteredResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    return results.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (!q) return true;
      const title = t(item.title).toLowerCase();
      const subtitle = t(item.subtitle).toLowerCase();
      const cat = t(CATEGORY_LABEL[item.category] || item.category).toLowerCase();
      return (
        title.includes(q) ||
        subtitle.includes(q) ||
        cat.includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [query, category, results, t]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, category]);

  useEffect(() => {
    if (!isCommandPaletteOpen) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isCommandPaletteOpen]);

  useEffect(() => {
    if (!isCommandPaletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setCommandPaletteOpen(false);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (filteredResults.length ? (i + 1) % filteredResults.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (filteredResults.length ? (i - 1 + filteredResults.length) % filteredResults.length : 0));
      } else if (e.key === 'Enter') {
        const target = filteredResults[activeIndex];
        if (target) {
          e.preventDefault();
          setCommandPaletteOpen(false);
          router.push(target.href);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isCommandPaletteOpen, filteredResults, activeIndex, router, setCommandPaletteOpen]);

  if (!isCommandPaletteOpen) return null;

  const iconFor = (cat: Category) => {
    switch (cat) {
      case 'Subscriber': return <Users className="w-4 h-4" />;
      case 'Router': return <Network className="w-4 h-4" />;
      case 'Invoice': return <CreditCard className="w-4 h-4" />;
      case 'Plugin': return <Puzzle className="w-4 h-4" />;
      case 'Action': return <Radio className="w-4 h-4" />;
      case 'Navigation': return <LayoutDashboard className="w-4 h-4" />;
      default: return <Search className="w-4 h-4" />;
    }
  };

  const go = (href: string) => {
    setCommandPaletteOpen(false);
    router.push(href);
  };

  const resetFilters = () => { setQuery(''); setCategory('All'); };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-20 px-4 modal-backdrop" onClick={() => setCommandPaletteOpen(false)}>
      <div
        className="w-full max-w-2xl glass-panel palette-panel rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('Search (Ctrl/⌘ + K)')}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border bg-card">
          <Search className="w-5 h-5 text-primary shrink-0" />
          <input
            type="text"
            placeholder={t('Search pages, actions, subscribers, routers…')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            aria-label={t('Search pages, actions, subscribers, routers…')}
            className="flex-1 min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none font-medium"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground" aria-label="Clear search">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button type="button" onClick={() => setCommandPaletteOpen(false)} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="palette-filter-row" role="tablist" aria-label={t('Filter menu…')}>
          <Filter className="w-3.5 h-3.5 text-muted-foreground mr-0.5" />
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

        <div className="overflow-y-auto p-2 space-y-1">
          {filteredResults.length === 0 ? (
            <div className="py-10 px-4 text-center">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-muted text-muted-foreground mb-2.5">
                <Search className="w-4 h-4" />
              </div>
              <div className="text-xs font-semibold text-foreground">{t('No results found')}</div>
              <div className="text-[11px] text-muted-foreground mt-1">
                {query.trim() ? t('No matches for "{query}". Try a different search or filter.', { query: query.trim() }) : t('Try a different search or filter.')}
              </div>
              <button type="button" onClick={resetFilters} className="btn btn-outline btn-sm mt-3">
                {t('Clear filters')}
              </button>
            </div>
          ) : filteredResults.map((result, idx) => (
            <button
              key={result.id}
              type="button"
              ref={(el) => { itemRefs.current[idx] = el; }}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => go(result.href)}
              className={`palette-result w-full flex items-center justify-between p-3 rounded-xl hover:bg-muted/80 cursor-pointer transition-all group text-left ${idx === activeIndex ? 'selected' : ''}`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="palette-icon-tile w-8 h-8 rounded-lg flex items-center justify-center group-hover:scale-105 transition-transform shrink-0">
                  {iconFor(result.category)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-foreground group-hover:text-primary transition-colors">{t(result.title)}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono">{t(CATEGORY_LABEL[result.category] || result.category)}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">{t(result.subtitle)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 ml-2">
                {result.badge && <span className="palette-badge text-[10px] px-2 py-0.5 rounded-full font-semibold">{result.badge}</span>}
                <ArrowRight className={`w-3.5 h-3.5 text-primary transition-opacity ${idx === activeIndex ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
              </div>
            </button>
          ))}
        </div>

        <div className="px-4 py-2 border-t border-border bg-card-cap text-[10.5px] text-muted-foreground flex items-center justify-between gap-3 flex-wrap">
          <span className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5"><span className="kbd">↑</span><span className="kbd">↓</span>{t('Navigate')}</span>
            <span className="inline-flex items-center gap-1.5"><CornerDownLeft className="w-3 h-3" />{t('Open')}</span>
            <span className="hidden sm:inline-flex items-center gap-1.5"><span className="kbd">Esc</span>{t('Close')}</span>
          </span>
          <span className="text-muted-foreground/80">{filteredResults.length} {t('results')}</span>
        </div>
      </div>
    </div>
  );
}
