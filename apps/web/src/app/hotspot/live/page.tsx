'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Activity, RefreshCw, Unplug, Play, Pause, Search } from 'lucide-react';
import { ErrorState } from '@/components/ui/state-panels';
import { useLiveRefresh } from '@/lib/use-live-refresh';

type SortKey = 'user' | 'mac' | 'ip' | 'login_by' | 'bytes_in' | 'bytes_out' | 'profile' | 'comment';

/** Live hotspot sessions — auto-refreshing view of who is online on the router. */
export default function HotspotLive() {
  const { token, user } = useAuth();
  const [live, setLive] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refreshErr, setRefreshErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  const [visible, setVisible] = useState(true);
  const [busyMac, setBusyMac] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'user', dir: 'asc' });
  const [confirm, setConfirm] = useState<{ mac: string; user: string } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const canDisconnect = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async (quiet = false) => {
    if (!token) return;
    if (!quiet) { setErr(null); setRefreshErr(null); setLoading(true); }
    try {
      const r = await apiFetch<any>('/api/hotspot/live', {}, token);
      setLive(r);
      setErr(null);
      setRefreshErr(null);
    } catch (e: any) {
      const m = e?.message || 'Could not refresh live sessions';
      if (quiet) setRefreshErr(m);
      else setErr(m);
    } finally { if (!quiet) setLoading(false); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useLiveRefresh(() => load(true), { intervalMs: 5000, enabled: !!token && auto });
  // Reflect hidden-tab auto-pause in the button label.
  const autoRunning = auto && visible;

  const disconnect = async (mac: string) => {
    if (!token || !mac || busyMac) return;
    setBusyMac(mac); setErr(null);
    try {
      await apiFetch('/api/hotspot/live/disconnect', { method: 'POST', body: JSON.stringify({ mac }) }, token);
      await load(true);
    } catch (e: any) { setErr(e?.message || 'Could not disconnect session'); }
    finally { setBusyMac(null); }
  };

  const bytes = (n: any) => {
    const v = Number(n || 0);
    if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
    if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
    if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
    return v + ' B';
  };

  const sessions: any[] = useMemo(() => live?.sessions || [], [live]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = sessions.filter((s) => {
      if (!needle) return true;
      return [s.user, s.display_user, s.portal_name, s.phone, s.mac, s.ip, s.profile, s.comment, s.login_by, s.hostname, s.plan_name]
        .some((v) => String(v || '').toLowerCase().includes(needle));
    });
    const mul = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = a[sort.key];
      const vb = b[sort.key];
      if (sort.key === 'bytes_in' || sort.key === 'bytes_out') return (Number(va || 0) - Number(vb || 0)) * mul;
      if (sort.key === 'user') return String(a.display_user || a.portal_name || a.phone || a.user || '').localeCompare(String(b.display_user || b.portal_name || b.phone || b.user || ''), undefined, { numeric: true, sensitivity: 'base' }) * mul;
      return String(va || '').localeCompare(String(vb || ''), undefined, { numeric: true, sensitivity: 'base' }) * mul;
    });
  }, [sessions, q, sort]);

  const toggleSort = (key: SortKey) => setSort((s) => s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' });
  const sortHead = (k: SortKey, label: string, align: 'left' | 'right' = 'left') => (
    <SortHead key={k} k={k} label={label} align={align} sort={sort} onSort={toggleSort} />
  );

  return (
    <div className="space-y-2.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Live</span>
          <h1 className="page-title"><span className="page-title-icon"><Activity /></span>Live Sessions</h1>
          <p className="page-subtitle">Real-time authenticated hotspot sessions from the router. Auto-refreshes every 5 seconds while this tab is visible.</p>
        </div>
        <div className="page-actions">
          <button type="button" onClick={() => setAuto(!auto)} className="btn btn-outline" aria-pressed={auto}>
            {autoRunning ? <><Pause className="w-4 h-4" /> Pause</> : <><Play className="w-4 h-4" /> Resume</>}
          </button>
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {refreshErr && <div className="alert alert-warning text-xs" role="status">Auto-refresh failed: {refreshErr}. Retrying every 5 seconds.</div>}
      {auto && !visible && <div className="text-xs text-muted-foreground">Auto-refresh is paused while this tab is hidden.</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="dash-stat compact dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Online sessions</span><span className="dash-stat-value">{loading && !live ? '…' : sessions.length}</span></span></div>
        <div className="dash-stat compact dash-stat-secondary"><span className="dash-stat-body"><span className="dash-stat-label">Associated hosts</span><span className="dash-stat-value">{loading && !live ? '…' : live?.hosts_total ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-warning"><span className="dash-stat-body"><span className="dash-stat-label">Unauthenticated hosts</span><span className="dash-stat-value">{loading && !live ? '…' : live?.unauth_hosts ?? '—'}</span></span></div>
        <div className="dash-stat compact dash-stat-success"><span className="dash-stat-body"><span className="dash-stat-label">Router</span><span className="dash-stat-value text-sm">{loading && !live ? '…' : live?.router?.name || '—'}</span></span></div>
      </div>

      <div className="card p-3">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" aria-hidden="true" />
            <input className="form-control pl-9 w-64" placeholder="Filter user / MAC / IP / profile…" aria-label="Filter active sessions" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {q && (
            <button type="button" onClick={() => setQ('')} className="btn btn-outline btn-sm">Clear filter</button>
          )}
          <span className="ml-auto text-xs text-muted-foreground">
            {q ? `${filtered.length} of ${sessions.length} sessions` : `${sessions.length} session(s)`}
          </span>
        </div>
        <div className="table-wrap overflow-auto max-h-[520px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-[10px] mobile-card-table">
            <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground">
              <tr>
                {sortHead('user', 'User')}
                {sortHead('mac', 'MAC')}
                {sortHead('ip', 'IP')}
                {sortHead('login_by', 'Login by')}
                <th className="text-left px-2 py-1.5">Uptime</th>
                {sortHead('bytes_in', '↓ In', 'right')}
                {sortHead('bytes_out', '↑ Out', 'right')}
                {sortHead('profile', 'Profile')}
                {sortHead('comment', 'Comment')}
                <th className="text-right px-2 py-1.5"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {loading && !live && <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">Loading live sessions…</td></tr>}
              {filtered.map((s: any) => (
                <tr key={s.id} className="border-b border-border/50">
                  <td data-label="User" className="px-2.5 py-1.5">
                    <div className="font-semibold">{s.portal_name || s.phone || s.user || '(anonymous)'}</div>
                    {(s.portal_name || s.phone) && s.user ? <div className="text-[10px] font-mono text-muted-foreground">{s.user}</div> : null}
                    {s.plan_name ? <div className="text-[10px] text-muted-foreground">{s.plan_name}</div> : null}
                  </td>
                  <td data-label="MAC" className="px-2.5 py-1.5 font-mono text-muted-foreground">{s.mac}</td>
                  <td data-label="IP" className="px-2.5 py-1.5 font-mono">{s.ip}</td>
                  <td data-label="Login by" className="px-2.5 py-1.5"><span className="badge badge-info">{s.login_by || '—'}</span></td>
                  <td data-label="Uptime" className="px-2.5 py-1.5 tabular-nums">{s.uptime || '—'}</td>
                  <td data-label="↓ In" className="px-2.5 py-1.5 text-right tabular-nums">{bytes(s.bytes_in)}</td>
                  <td data-label="↑ Out" className="px-2.5 py-1.5 text-right tabular-nums">{bytes(s.bytes_out)}</td>
                  <td data-label="Profile" className="px-2.5 py-1.5">{s.profile || '-'}</td>
                  <td data-label="Comment" className="px-2.5 py-1.5 text-muted-foreground max-w-[220px] truncate" title={s.comment}>{s.comment || '-'}</td>
                  <td data-label="Actions" className="px-2.5 py-1.5 text-right">
                    {canDisconnect && (
                      <button type="button" onClick={() => setConfirm({ mac: s.mac, user: s.user || s.mac })} disabled={busyMac === s.mac} className="btn btn-outline btn-sm" aria-label={`Disconnect ${s.user || s.mac}`} title="Disconnect">
                        <Unplug className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!loading && live && !filtered.length && <tr><td colSpan={10} className="px-3 py-10 text-center text-muted-foreground">{q ? 'No sessions match this filter.' : 'No active sessions right now.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={!!confirm}
        title={confirm ? `Disconnect ${confirm.user}?` : ''}
        message={confirm ? `The device ${confirm.mac} will be forced offline and must sign in again.` : ''}
        confirmLabel="Disconnect"
        busy={confirmBusy}
        onCancel={() => { if (!confirmBusy) setConfirm(null); }}
        onConfirm={async () => {
          if (!confirm) return;
          setConfirmBusy(true);
          try { await disconnect(confirm.mac); } finally { setConfirmBusy(false); setConfirm(null); }
        }}
      />
    </div>
  );
}

function SortHead({ k, label, align = 'left', sort, onSort }: {
  k: SortKey; label: string; align?: 'left' | 'right';
  sort: { key: SortKey; dir: 'asc' | 'desc' };
  onSort: (k: SortKey) => void;
}) {
  return (
    <th className={`${align === 'right' ? 'text-right' : 'text-left'} px-2 py-1.5`} aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex items-center gap-1 uppercase hover:text-foreground" onClick={() => onSort(k)}>
        {label}{sort.key === k ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
}
