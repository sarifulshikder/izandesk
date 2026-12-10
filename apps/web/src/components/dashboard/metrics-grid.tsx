'use client';

import React from 'react';
import Link from 'next/link';
import {
  Users, Wifi, UserCheck, WifiOff, UserX, Clock3, BellRing,
  Router, RadioTower, Wallet, Radio,
} from 'lucide-react';
import { useT } from '@/lib/use-translation';

type Tile = {
  label: string; value: string; hint: string; icon: any; accent: string; href: string;
};

export function MetricsGrid({ summary, billing, sessions, routers, olts, onus = [] }: {
  summary: any; billing: any; sessions: any; routers: any[]; olts: any[]; onus?: any[];
}) {
  const tr = useT();
  const s = summary || {};
  const b = billing || {};
  const online = Number(sessions?.online || 0);
  const total = Number(s.total || 0);
  const active = Number(s.active || b.activeSubscribers || 0);
  const routersOnline = (routers || []).filter((r: any) => String(r.status || '').toUpperCase() === 'ONLINE').length;
  const oltsOnline = (olts || []).filter((o: any) => String(o.status || '').toUpperCase() === 'ONLINE').length;
  const onlinePct = total > 0 ? Math.round((online / total) * 100) : 0;
  const inactive = Math.max(total - active, 0);
  const criticalOnus = (onus || []).filter((u: any) => String(u.optical_status || '').toUpperCase() === 'CRITICAL' || String(u.status || '').toUpperCase() === 'LOS').length;

  const tiles: Tile[] = [
    { label: tr('Total Clients'), value: String(total), hint: tr('Across every package'), icon: Users, accent: 'primary', href: '/subscribers' },
    { label: tr('Online Now'), value: String(online), hint: tr('{pct}% of subscriber base', { pct: onlinePct }), icon: Wifi, accent: 'success', href: '/subscribers/live' },
    { label: tr('Active Lines'), value: String(active), hint: tr('{n} inactive accounts', { n: inactive }), icon: UserCheck, accent: 'teal', href: '/subscribers?status=ACTIVE' },
    { label: tr('Offline'), value: String(Number(s.offline || Math.max(total - online, 0))), hint: tr('No active PPPoE session'), icon: WifiOff, accent: 'secondary', href: '/subscribers?status=OFFLINE' },
    { label: tr('With Due'), value: String(Number(s.overdue || 0)), hint: tr('Subscribers owing balance'), icon: Wallet, accent: 'danger', href: '/subscribers?due=1' },
    { label: tr('Suspended'), value: String(Number(s.suspended || 0)), hint: tr('Access currently restricted'), icon: UserX, accent: 'danger', href: '/subscribers?status=SUSPENDED' },
    { label: tr('Expired Validity'), value: String(Number(s.expired_validity ?? s.expired ?? 0)), hint: tr('Past package expiry date'), icon: Clock3, accent: 'warning', href: '/subscribers?validity_expired=1' },
    { label: tr('Expiring Tomorrow'), value: String(Number(s.expiring_tomorrow || 0)), hint: tr('Act before expiry'), icon: BellRing, accent: 'orange', href: '/subscribers?expiring=tomorrow' },
    { label: tr('Expiring · 7 days'), value: String(Number(s.expiring_soon || 0)), hint: tr('Renewal window approaching'), icon: BellRing, accent: 'warning', href: '/subscribers?expiring=7' },
    { label: tr('Critical ONUs'), value: String(criticalOnus), hint: tr('LOS or critical optical'), icon: Radio, accent: 'warning', href: '/olts?onu_status=CRITICAL_LOS' },
    { label: tr('Routers Online'), value: `${routersOnline}/${(routers || []).length}`, hint: tr('Edge & NAS fleet'), icon: Router, accent: 'info', href: '/routers' },
    { label: tr('OLTs Online'), value: `${oltsOnline}/${(olts || []).length}`, hint: tr('Optical line terminals'), icon: RadioTower, accent: 'indigo', href: '/olts' },
  ];

  return (
    <div className="stat-grid dashboard-metrics-grid">
      {tiles.map((tile) => {
        const Icon = tile.icon;
        return (
          <Link key={tile.label} href={tile.href} className={`dash-stat dash-stat-${tile.accent} compact`} title={tile.label}>
            <span className="dash-stat-icon"><Icon /></span>
            <span className="dash-stat-body">
              <span className="dash-stat-label">{tile.label}</span>
              <span className="dash-stat-value">{tile.value}</span>
              <span className="dash-stat-hint">{tile.hint}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
