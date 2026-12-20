'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Activity, RefreshCw, Unplug, Play, Pause } from 'lucide-react';

/** Live hotspot sessions — auto-refreshing view of who is online on the router. */
export default function HotspotLive() {
  const { token } = useAuth();
  const [live, setLive] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [busyMac, setBusyMac] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!token) return;
    if (!quiet) setErr(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/live', {}, token);
      setLive(r);
    } catch (e: any) { if (!quiet) setErr(e.message); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!auto) return;
    const iv = setInterval(() => { void load(true); }, 5000);
    return () => clearInterval(iv);
  }, [auto, load]);

  const disconnect = async (mac: string, user: string) => {
    if (!token) return;
    if (!confirm(`Disconnect ${user || mac} from the hotspot?`)) return;
    setBusyMac(mac);
    try {
      await apiFetch('/api/hotspot/live/disconnect', { method: 'POST', body: JSON.stringify({ mac }) }, token);
      await load(true);
    } catch (e: any) { setErr(e.message); } finally { setBusyMac(null); }
  };

  const bytes = (n: any) => {
    const v = Number(n || 0);
    if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
    if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
    if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
    return v + ' B';
  };

  const sessions: any[] = live?.sessions || [];

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Activity /></span>Live Sessions</h1>
          <p className="page-subtitle">Real-time authenticated hotspot sessions from the router. Auto-refreshes every 5 seconds.</p>
        </div>
        <div className="page-actions">
          <button onClick={() => setAuto(!auto)} className="btn btn-outline">{auto ? <><Pause className="w-4 h-4" /> Pause</> : <><Play className="w-4 h-4" /> Resume</>}</button>
          <button onClick={() => load()} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}

      <div className="stat-grid-7">
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Online sessions</span><span className="dash-stat-value">{sessions.length}</span></span></div>
        <div className="dash-stat compact dash-stat-secondary"><span className="dash-stat-body"><span className="dash-stat-label">Associated hosts</span><span className="dash-stat-value">{live?.hosts_total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-warning"><span className="dash-stat-body"><span className="dash-stat-label">Unauthenticated hosts</span><span className="dash-stat-value">{live?.unauth_hosts ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Router</span><span className="dash-stat-value text-sm">{live?.router?.name || '—'}</span></span></div>
      </div>

      <div className="card p-4">
        <div className="table-wrap overflow-auto max-h-[600px]">
          <table className="table table-hover text-[11px]">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                <th className="text-left px-3 py-2.5">User</th><th className="text-left px-3 py-2.5">MAC</th><th className="text-left px-3 py-2.5">IP</th>
                <th className="text-left px-3 py-2.5">Login by</th><th className="text-left px-3 py-2.5">Uptime</th>
                <th className="text-right px-3 py-2.5">↓ In</th><th className="text-right px-3 py-2.5">↑ Out</th>
                <th className="text-left px-3 py-2.5">Profile</th><th className="text-left px-3 py-2.5">Comment</th><th className="text-right px-3 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s: any) => (
                <tr key={s.id} className="border-b border-border/50">
                  <td className="px-3 py-2 font-mono font-semibold">{s.user || '(anonymous)'}</td>
                  <td className="px-3 py-2 font-mono text-muted-foreground">{s.mac}</td>
                  <td className="px-3 py-2 font-mono">{s.ip}</td>
                  <td className="px-3 py-2"><span className="badge badge-info">{s.login_by}</span></td>
                  <td className="px-3 py-2 tabular-nums">{s.uptime}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{bytes(s.bytes_in)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{bytes(s.bytes_out)}</td>
                  <td className="px-3 py-2">{s.profile || '-'}</td>
                  <td className="px-3 py-2 text-muted-foreground max-w-[220px] truncate" title={s.comment}>{s.comment || '-'}</td>
                  <td className="px-3 py-2 text-right">
                    <button onClick={() => disconnect(s.mac, s.user)} disabled={busyMac === s.mac} className="btn btn-outline btn-sm" title="Disconnect">
                      <Unplug className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {!sessions.length && <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">No active sessions right now.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
