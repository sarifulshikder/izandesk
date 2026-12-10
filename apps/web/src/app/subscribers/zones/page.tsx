'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { MapPin, Download, ArrowLeft } from 'lucide-react';

export default function ZoneHealthPage() {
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

  useEffect(() => { load(); }, [load]);

  const exportCsv = () => {
    const header = ['Area','Zone','Total','Active','Online','Offline','Suspended','Expired','Expired Validity','Due','Expiring'];
    const lines = [header.join(',')];
    for (const z of zones) {
      lines.push([
        `"${String(z.area_name || '').replace(/"/g,'""')}"`,
        `"${String(z.zone_name || '').replace(/"/g,'""')}"`,
        z.total, z.active, z.online, z.offline, z.suspended, z.expired, z.expired_validity, z.due, z.expiring
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'zone-health.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-4 space-y-4">
      <div className="page-header">
        <div>
          <Link href="/subscribers" className="btn btn-ghost btn-sm mb-1"><ArrowLeft className="w-3.5 h-3.5" />Subscribers</Link>
          <h1 className="page-title"><span className="page-title-icon"><MapPin /></span>Zone Health</h1>
          <p className="page-subtitle">Subscriber health by zone — online, offline, due and expiring at a glance.</p>
        </div>
        <div className="page-actions">
          <select value={areaFilter} onChange={e => setAreaFilter(e.target.value)} className="form-select !h-[34px] !w-auto">
            <option value="">All areas</option>
            {areas.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <Link href="/gis?manage=1" className="btn btn-ghost btn-sm"><MapPin className="w-3.5 h-3.5" />Manage areas/zones</Link>
          <button onClick={exportCsv} className="btn btn-outline btn-sm"><Download className="w-3.5 h-3.5" />Export CSV</button>
        </div>
      </div>
      {error && <div className="text-danger text-sm">{error}</div>}
      <div className="card">
        <div className="card-body p-0 overflow-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>Area</th><th>Zone</th><th>Total</th><th>Active</th><th>Online</th><th>Offline</th><th>Suspended</th><th>Expired</th><th>Due</th><th>Expiring</th><th></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={11} className="text-center py-6 text-muted-foreground">Loading…</td></tr>
              ) : zones.length === 0 ? (
                <tr><td colSpan={11} className="text-center py-6 text-muted-foreground">No zones found.</td></tr>
              ) : zones.map((z) => (
                <tr key={z.zone_id || z.zone_name}>
                  <td>{z.area_name}</td>
                  <td>{z.zone_name}</td>
                  <td>{z.total}</td>
                  <td>{z.active}</td>
                  <td>{z.online}</td>
                  <td>{z.offline}</td>
                  <td>{z.suspended}</td>
                  <td>{z.expired_validity}</td>
                  <td>{z.due}</td>
                  <td>{z.expiring}</td>
                  <td><Link href={`/subscribers?zone_id=${encodeURIComponent(z.zone_id || '')}`} className="btn btn-ghost btn-sm">View</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
