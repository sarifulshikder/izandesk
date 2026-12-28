'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle, ArrowUpRight, BellRing, CheckCircle2, CreditCard, LifeBuoy,
  Radio, Router, ShieldAlert, Wallet, Wrench,
} from 'lucide-react';
import { useT } from '@/lib/use-translation';
import { apiFetch } from '@/lib/api';
import { useToast } from '@/components/ui/toast';

export type ActionItem = {
  id: string;
  icon: any;
  label: string;
  detail: string;
  count?: number;
  impact?: string;
  href: string;
  cta: string;
  tone: 'danger' | 'warning' | 'info';
  category: 'billing' | 'network' | 'support' | 'system';
  actionHint: string;
};

function money(v: any) {
  return `৳${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export function buildActionItems(d: any, canBilling: boolean, canNetwork: boolean): ActionItem[] {
  if (!d) return [];
  const sum = d.summary || {};
  const b = d.billing || {};
  const routers = d.routers || [];
  const olts = d.olts || [];
  const onus = d.onus || [];
  const items: ActionItem[] = [];

  const overdueInvoices = Number(b.overdueInvoices || 0);
  const outstanding = Number(b.totalDueOutstanding || 0);
  if (canBilling && (overdueInvoices > 0 || outstanding > 0)) {
    items.push({
      id: 'overdue-invoices',
      icon: Wallet,
      label: 'Collect overdue balance',
      detail: overdueInvoices > 0 ? `${overdueInvoices} overdue invoice${overdueInvoices === 1 ? '' : 's'} are waiting for collection.` : 'Outstanding balance is still uncollected.',
      count: overdueInvoices || undefined,
      impact: outstanding > 0 ? money(outstanding) : undefined,
      href: '/billing',
      cta: 'Open billing',
      tone: overdueInvoices > 0 ? 'danger' : 'warning',
      category: 'billing',
      actionHint: 'Call or message customers, then record payments.',
    });
  }

  const suspended = Number(sum.suspended || 0);
  if (suspended > 0) {
    items.push({
      id: 'suspended',
      icon: ShieldAlert,
      label: 'Review suspended subscribers',
      detail: 'Suspended lines may need payment recovery, grace handling, or manual review.',
      count: suspended,
      href: '/subscribers?status=SUSPENDED',
      cta: 'Review accounts',
      tone: 'warning',
      category: 'billing',
      actionHint: 'Confirm reason and reactivate after payment if appropriate.',
    });
  }

  const expired = Number(sum.expired_validity || 0);
  if (expired > 0) {
    items.push({
      id: 'expired',
      icon: AlertTriangle,
      label: 'Expired validity accounts',
      detail: 'These accounts are past validity and may churn if not renewed.',
      count: expired,
      href: '/subscribers?validity_expired=1',
      cta: 'Open renewals',
      tone: 'warning',
      category: 'billing',
      actionHint: 'Prioritize high-value or recently expired customers.',
    });
  }

  const dueCount = Number(sum.overdue || 0);
  if (canBilling && dueCount > 0) {
    items.push({
      id: 'due-subscribers',
      icon: CreditCard,
      label: 'Subscribers with due balance',
      detail: 'Customers owe money and should be contacted before the next suspension cycle.',
      count: dueCount,
      href: '/subscribers?due=1',
      cta: 'Collect dues',
      tone: 'warning',
      category: 'billing',
      actionHint: 'Start with largest balances or oldest dues.',
    });
  }

  const expiringTomorrow = Number(sum.expiring_tomorrow || 0);
  if (expiringTomorrow > 0) {
    items.push({
      id: 'expiring-tomorrow',
      icon: BellRing,
      label: 'Expiring tomorrow',
      detail: 'Renew these customers now to avoid service interruption and support tickets.',
      count: expiringTomorrow,
      href: '/subscribers?expiring=tomorrow',
      cta: 'Renew now',
      tone: 'warning',
      category: 'billing',
      actionHint: 'Send reminders and take payments today.',
    });
  }

  const expiringSoon = Number(sum.expiring_soon || 0);
  if (expiringSoon > 0) {
    items.push({
      id: 'expiring-soon',
      icon: BellRing,
      label: 'Expiring in next 7 days',
      detail: 'Upcoming renewals are a good proactive retention target.',
      count: expiringSoon,
      href: '/subscribers?expiring=7',
      cta: 'View queue',
      tone: 'info',
      category: 'billing',
      actionHint: 'Plan reminders before the expiry day.',
    });
  }

  if (canNetwork) {
    const criticalOnus = onus.filter((u: any) => String(u.optical_status).toUpperCase() === 'CRITICAL' || String(u.status).toUpperCase() === 'LOS');
    if (criticalOnus.length > 0) {
      items.push({
        id: 'critical-onus',
        icon: Radio,
        label: 'Critical / LOS ONUs',
        detail: 'Fiber signal or LOS issues may be affecting customers right now.',
        count: criticalOnus.length,
        href: '/olts?onu_status=CRITICAL_LOS',
        cta: 'Inspect fiber',
        tone: 'danger',
        category: 'network',
        actionHint: 'Check OLT port, splitter, and last-mile fiber.',
      });
    }

    const routersOff = routers.filter((r: any) => String(r.status).toUpperCase() !== 'ONLINE');
    if (routersOff.length > 0) {
      items.push({
        id: 'routers-offline',
        icon: Router,
        label: 'Routers offline',
        detail: 'Offline NAS/router devices can block authentication or traffic.',
        count: routersOff.length,
        href: '/routers',
        cta: 'Open routers',
        tone: 'danger',
        category: 'network',
        actionHint: 'Verify power, uplink, and management reachability.',
      });
    }

    const oltsOff = olts.filter((o: any) => String(o.status).toUpperCase() !== 'ONLINE');
    if (oltsOff.length > 0) {
      items.push({
        id: 'olts-offline',
        icon: Radio,
        label: 'OLTs offline',
        detail: 'An OLT outage can impact many subscribers at once.',
        count: oltsOff.length,
        href: '/olts?olt_status=OFFLINE',
        cta: 'Open OLTs',
        tone: 'danger',
        category: 'network',
        actionHint: 'Check device reachability and upstream connectivity.',
      });
    }
  }

  const breached = Number(d?.kpis?.support?.sla_breached || 0);
  if (breached > 0) {
    items.push({
      id: 'sla-breached',
      icon: LifeBuoy,
      label: 'SLA breaches need attention',
      detail: 'Tickets exceeded response or resolution targets.',
      count: breached,
      href: '/tickets',
      cta: 'Open tickets',
      tone: 'danger',
      category: 'support',
      actionHint: 'Assign owners and update customers.',
    });
  }

  const disk = d?.health?.checks?.disk;
  if (disk && Number(disk.usedPercent || 0) > 90) {
    items.push({
      id: 'disk',
      icon: Wrench,
      label: 'Disk usage critical',
      detail: `Server disk is ${disk.usedPercent}% full. Low disk can cause outages or failed backups.`,
      href: '/system/health',
      cta: 'System health',
      tone: 'danger',
      category: 'system',
      actionHint: 'Clean old backups/logs or expand storage.',
    });
  }

  const severity = { danger: 0, warning: 1, info: 2 } as const;
  return items.sort((a, b) => (severity[a.tone] - severity[b.tone]) || ((b.count || 0) - (a.count || 0))).slice(0, 10);
}

const CATS = ['all', 'billing', 'network', 'support', 'system'] as const;

function quickActionsFor(item: ActionItem): { label: string; href: string }[] {
  if (item.category === 'billing') {
    return [
      { label: 'Renew queue', href: '/subscribers?expiring=7' },
      { label: 'Record payment', href: '/billing' },
    ];
  }
  if (item.category === 'network') {
    return [
      { label: 'Live diagnostics', href: '/subscribers/live' },
      { label: 'Open NOC', href: item.href || '/routers' },
    ];
  }
  if (item.category === 'support') return [{ label: 'Tickets', href: '/tickets' }];
  return [{ label: 'System health', href: '/system/health' }];
}

export function ActionQueue({ items, loaded, token, onRefresh }: { items: ActionItem[]; loaded: boolean; token?: string | null; onRefresh?: () => void }) {
  const t = useT();
  const toast = useToast();
  const [cat, setCat] = useState<(typeof CATS)[number]>('all');
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const filtered = useMemo(() => items.filter((i) => cat === 'all' || i.category === cat), [items, cat]);
  const visible = expanded || cat !== 'all' ? filtered : filtered.slice(0, 6);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items.length, billing: 0, network: 0, support: 0, system: 0 };
    for (const i of items) c[i.category] = (c[i.category] || 0) + 1;
    return c;
  }, [items]);

  const acknowledgeAlert = async (item: ActionItem) => {
    if (!token) return;
    setBusyId(item.id);
    try {
      await apiFetch('/api/system/alerts/ack-all', { method: 'POST' }, token);
      toast.success(t('Alerts acknowledged'));
      onRefresh?.();
    } catch (e: any) {
      toast.error(e?.message || t('Failed to acknowledge alerts'));
    } finally { setBusyId(null); }
  };

  return (
    <div className="card deck-card action-queue">
      <div className="card-header action-queue-header">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="icon-tile shrink-0"><BellRing /></span>
          <div className="min-w-0">
            <h3 className="card-title">{t('Action center')}</h3>
            <div className="card-subtitle">{t('What needs attention first, with the next step')}</div>
          </div>
        </div>
        {loaded && (
          <span className={`badge ${items.length ? 'badge-warning' : 'badge-success'}`}>
            {items.length ? t('{n} pending', { n: items.length }) : t('All clear')}
          </span>
        )}
      </div>
      <div className="action-filter-row">
        {CATS.map((c) => {
          const count = counts[c] || 0;
          if (c !== 'all' && count === 0) return null;
          return (
            <button key={c} type="button" className={`action-filter ${cat === c ? 'is-active' : ''}`} onClick={() => setCat(c)}>
              <span>{t(c === 'all' ? 'All' : c.charAt(0).toUpperCase() + c.slice(1))}</span>
              <b>{count}</b>
            </button>
          );
        })}
      </div>
      <div className="action-queue-body">
        {!loaded ? (
          <div className="q-empty"><span>{t('Waiting for first sync')}</span></div>
        ) : visible.length === 0 ? (
          <div className="q-empty">
            <CheckCircle2 aria-hidden="true" />
            <span>{items.length === 0 ? t('No urgent actions detected. Systems and billing look stable.') : t('No actions in this category.')}</span>
          </div>
        ) : (
          <div className="action-list">
            {visible.map((item) => {
              const Icon = item.icon;
              const quick = quickActionsFor(item).slice(0, 2);
              return (
                <div key={item.id} className={`action-item action-item--${item.tone}`}>
                  <span className="action-item-icon"><Icon aria-hidden="true" /></span>
                  <div className="action-item-main">
                    <div className="action-item-top">
                      <div className="action-item-title-wrap">
                        <span className="action-item-label">{t(item.label)}</span>
                        <span className={`action-item-cat action-item-cat--${item.category}`}>{t(item.category)}</span>
                      </div>
                      <div className="action-item-meta">
                        {item.impact && <span className="action-item-impact">{item.impact}</span>}
                        {typeof item.count === 'number' && <span className="action-item-count">{item.count}</span>}
                      </div>
                    </div>
                    <div className="action-item-detail">{t(item.detail)}</div>
                    <div className="action-item-hint"><span className="action-item-hint-label">{t('Next step')}:</span> {t(item.actionHint)}</div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      <Link href={item.href} className="btn btn-outline btn-sm h-7 px-2 text-[10px]">{t(item.cta)} <ArrowUpRight className="w-3 h-3" /></Link>
                      {quick.map((q) => (
                        <Link key={q.href + q.label} href={q.href} className="btn btn-ghost btn-sm h-7 px-2 text-[10px] text-muted-foreground hover:text-foreground">{t(q.label)}</Link>
                      ))}
                      {(item.category === 'network' || item.category === 'system') && (
                        <button type="button" className="btn btn-ghost btn-sm h-7 px-2 text-[10px] text-muted-foreground hover:text-foreground" disabled={busyId === item.id} onClick={() => void acknowledgeAlert(item)}>
                          {busyId === item.id ? t('Working…') : t('Acknowledge alert')}
                        </button>
                      )}
                      {item.category === 'billing' && (
                        <Link href="/messaging" className="btn btn-ghost btn-sm h-7 px-2 text-[10px] text-muted-foreground hover:text-foreground">{t('Send reminder SMS')}</Link>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {cat === 'all' && filtered.length > 6 && (
        <button type="button" className="action-more" onClick={() => setExpanded((v) => !v)}>
          {expanded ? t('Show fewer') : t('Show all {n} actions', { n: filtered.length })}
        </button>
      )}
    </div>
  );
}
