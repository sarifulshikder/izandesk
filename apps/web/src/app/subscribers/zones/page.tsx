'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { ErrorState, TableSkeleton, EmptyState } from '@/components/ui/state-panels';
import { MapPin, Download, ArrowLeft, RefreshCw } from 'lucide-react';

export default function ZoneHealthPage() {
  const router = useRouter();
  const { token } = useAuth();
  const [zones, setZones] = useState<any[]>([]);
  const [areas, setAreas] = useState<any[]>([]);
  const [areaFilter, setAreaFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setError(null);
    try {
      const qs = areaFilter ? `?area_id=${encodeURIComponent(areaFilter)}` : '';
      const [z, a] = await Promise.all([
        apiFetch<{ data: any[]; total: number }>(`/api/subscribers/zone-health${qs}`, {}, token),
        apiFetch<{ data: any[] }>('/api/topology/areas', {}, token).catch(() => ({ data: [] })),
      ]);
      setZones(z.data || []);
      setAreas(a.data || []);
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, [token, areaFilter]);

  useEffect(() => { void load(); }, [load]);

  const exportCsv = () => {
    const cell = (v: any) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Area', 'Zone', 'Total', 'Active', 'Online', 'Offline', 'Suspended', 'Expired', 'Expired Validity', 'Due', 'Expiring'];
    const lines = [header.join(',')];
    for (const z of zones) {
      lines.push([
        z.area_name, z.zone_name,
        z.total, z.active, z.online, z.offline, z.suspended, z.expired, z.expired_validity, z.due, z.expiring,
      ].map(cell).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'zone-health.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Subscribers · Geographic coverage</span>
          <h1 className="page-title"><span className="page-title-icon"><MapPin /></span>Zone Health</h1>
          <p className="page-subtitle">Active ratios, online sessions, dues, and upcoming renewals grouped by service zone.</p>
        </div>
        <div className="page-actions">
          <Link href="/subscribers" className="btn btn-ghost btn-sm"><ArrowLeft className="w-3.5 h-3.5" />Subscribers</Link>
          <select value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} className="form-select !w-auto min-w-[140px]">
            <option value="">All areas</option>
            {areas.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <Link href="/gis?manage=1" className="btn btn-outline btn-sm"><MapPin className="w-3.5 h-3.5" />Manage GIS</Link>
          <button onClick={() => void load()} disabled={loading} className="btn btn-outline btn-sm"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          <button onClick={exportCsv} className="btn btn-primary btn-sm"><Download className="w-3.5 h-3.5" />Export CSV</button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <div className="card overflow-hidden">
        <div className="table-wrap">
          <table className="table table-hover min-w-[760px] mobile-card-table">
            <thead>
              <tr>
                <th>Area</th>
                <th>Zone</th>
                <th className="num">Total</th>
                <th className="num">Active</th>
                <th className="num">Online</th>
                <th className="num">Offline</th>
                <th className="num">Suspended</th>
                <th className="num">Expired</th>
                <th className="num">Due</th>
                <th className="num">Expiring</th>
                <th className="num"></th>
              </tr>
            </thead>
            <tbody>
              {loading && !zones.length ? (
                <tr><td colSpan={11} className="p-0"><TableSkeleton rows={6} cols={8} /></td></tr>
              ) : zones.length === 0 ? (
                <tr><td colSpan={11} className="p-3"><EmptyState icon={<MapPin className="w-4 h-4" />} title="No zones found" description="Create service areas and zones in the Fiber GIS workbench to track health here." /></td></tr>
              ) : zones.map((z) => {
                const total = Number(z.total || 0);
                const activePct = total > 0 ? Math.round((Number(z.active || 0) / total) * 100) : 0;
                const onlinePct = total > 0 ? Math.round((Number(z.online || 0) / total) * 100) : 0;
                const health = Math.round((activePct * 0.6) + (onlinePct * 0.4));
                const healthTone = health >= 80 ? 'badge-success' : health >= 55 ? 'badge-warning' : 'badge-danger';
                const qs = new URLSearchParams();
                if (z.area_id) qs.set('area_id', String(z.area_id));
                if (z.zone_id) qs.set('zone_id', String(z.zone_id));
                return (
                  <tr key={`${z.area_id || 'none'}:${z.zone_id || 'none'}`} className="cursor-pointer hover:bg-muted/20" onClick={() => { router.push(`/subscribers?${qs.toString()}`); }}>
                    <td data-label="Area" className="text-muted-foreground">{z.area_name || 'Unassigned'}</td>
                    <td data-label="Zone">
                      <div className="flex items-center gap-2">
                        <div className="font-semibold text-foreground">{z.zone_name || 'Unassigned'}</div>
                        <span className={`badge ${healthTone}`}>{health}%</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1 max-w-[180px]">
                        <div className="progress !h-1.5 flex-1"><div className="progress-bar" style={{ width: `${activePct}%` }} /></div>
                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">Active {activePct}%</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1 max-w-[180px]">
                        <div className="progress !h-1.5 flex-1"><div className="progress-bar bg-info" style={{ width: `${onlinePct}%` }} /></div>
                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">Online {onlinePct}%</span>
                      </div>
                    </td>
                    <td data-label="Total" className="num font-semibold">{total}</td>
                    <td data-label="Active" className="num text-success font-semibold">{z.active}</td>
                    <td data-label="Online" className="num">{z.online}</td>
                    <td data-label="Offline" className="num text-muted-foreground">{z.offline}</td>
                    <td data-label="Suspended" className="num">{Number(z.suspended || 0) > 0 ? <span className="text-danger font-semibold">{z.suspended}</span> : z.suspended}</td>
                    <td data-label="Expired" className="num">{Number(z.expired_validity || 0) > 0 ? <span className="text-warning font-semibold">{z.expired_validity}</span> : z.expired_validity}</td>
                    <td data-label="Due" className="num">{Number(z.due || 0) > 0 ? <span className="text-warning font-semibold">{z.due}</span> : z.due}</td>
                    <td data-label="Expiring" className="num">{z.expiring}</td>
                    <td data-label="View" className="num">
                      {z.zone_id ? (
                        <Link href={`/subscribers?zone_id=${encodeURIComponent(z.zone_id)}`} className="btn btn-outline btn-sm">View</Link>
                      ) : (
                        <span className="text-[11px] text-muted-foreground" title="No zone assigned">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
