'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Activity, Wifi, ArrowDown, ArrowUp, Search, Router } from 'lucide-react';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

type AnyObj = Record<string, any>;

function fmtBps(bps: number) {
  const n = Number(bps || 0);
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} Gbps`;
  if (n > 1e6) return `${(n / 1e6).toFixed(2)} Mbps`;
  if (n > 1e3) return `${(n / 1e3).toFixed(1)} Kbps`;
  return `${n.toFixed(0)} bps`;
}
function fmtUptime(sec: any) {
  const s = Math.max(0, Number(sec || 0));
  if (!s) return '-';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export default function LiveSubscribersPage() {
  const { token } = useAuth();
  const router = useRouter();
  const [lookup, setLookup] = useState('');
  const [lookupResults, setLookupResults] = useState<AnyObj[]>([]);
  const [sessions, setSessions] = useState<AnyObj[]>([]);
  const [summary, setSummary] = useState<AnyObj>({ online: 0, total: 0, aggRxBps: 0, aggTxBps: 0 });
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [polling, setPolling] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ONLINE');
  const [routerFilter, setRouterFilter] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [throughputHist, setThroughputHist] = useState<Array<{ t: number; rx: number; tx: number }>>([]);
  const inFlight = useRef(false);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!token || (opts?.silent && inFlight.current)) return;
    inFlight.current = true;
    if (!opts?.silent) { setLoading(true); setError(null); }
    try {
      const res = await apiFetch<{ data: AnyObj[]; summary: AnyObj }>('/api/network/sessions?nopoll=1', {}, token);
      const data = res.data || [];
      const sum = res.summary || {};
      setSessions(data);
      setSummary(sum);
      const rx = Number(sum.aggRxBps || 0); const tx = Number(sum.aggTxBps || 0);
      setThroughputHist((h) => [...h.slice(-59), { t: Date.now(), rx, tx }]);
      setError(null);
      setUpdatedAt(new Date());
    } catch (e: any) {
      if (!opts?.silent) setError(e.message);
    } finally {
      inFlight.current = false;
      if (!opts?.silent) setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load({ silent: true }), { intervalMs: 5000, enabled: !!token && polling });

  const routers = useMemo(() => Array.from(new Set(sessions.map((s:any) => String(s.router_name || '').trim()).filter(Boolean))).sort(), [sessions]);
  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    return sessions.filter((s) => {
      if (status && String(s.status || '').toUpperCase() !== status) return false;
      if (routerFilter && String(s.router_name || '') !== routerFilter) return false;
      if (!qq) return true;
      return [s.username, s.full_name, s.client_code, s.router_name, s.ip_address, s.provisioning_mode].some(v => String(v || '').toLowerCase().includes(qq));
    });
  }, [sessions, q, status, routerFilter]);

  const toggleSelect = (id: string) => setSelected((p) => ({ ...p, [id]: !p[id] }));
  const selectedIds = Object.keys(selected).filter((k) => selected[k]);
  const bulkDisconnect = async () => {
    if (!token || selectedIds.length === 0) return;
    setError(null);
    try {
      for (const sid of selectedIds) {
        const row = sessions.find((x: any) => String(x.id || x.session_id || x.username) === sid);
        if (row?.subscriber_id) {
          await apiFetch(`/api/subscribers/${row.subscriber_id}/disconnect`, { method: 'POST', body: JSON.stringify({}) }, token).catch(() => null);
        }
      }
      setSelected({});
      await load();
    } catch (e: any) { setError(e?.message || 'Bulk disconnect failed'); }
  };

  const findSubscriber = async () => {
    if (!token || !lookup.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ data: AnyObj[] }>(`/api/subscribers?q=${encodeURIComponent(lookup.trim())}&limit=5`, {}, token);
      const rows = res.data || [];
      setLookupResults(rows);
      if (rows.length === 1) router.push(`/subscribers/${rows[0].id}/live`);
      else if (rows.length === 0) setError(`No subscriber matched "${lookup.trim()}".`);
    } catch (e: any) { setLookupResults([]); setError(e?.message || 'Quick lookup failed'); }
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Network operations · Live sessions</span>
          <h1 className="page-title"><span className="page-title-icon"><Activity /></span>Live Subscribers (Online Sessions)</h1>
          <p className="page-subtitle">PPPoE/RADIUS subscriber sessions, router/NAS binding and provisioning mode from last known state (auto-refreshing, no router polling).</p>
        </div>
        <div className="page-actions">
          <LiveIndicator updatedAt={updatedAt} polling={polling} onToggle={() => setPolling((v) => !v)} onRefresh={() => void load()} refreshing={loading} staleAfterMs={20000} />
          <AutomationShortcut compact category="network" label="Automation" />
          <button onClick={() => void load()} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}/>Refresh</button>
        </div>
      </div>

      <div className="card p-2.5 flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] font-semibold text-muted-foreground">Quick lookup:</span>
        <div className="input-icon flex-1 min-w-[210px] max-w-[320px]">
          <Search />
          <input
            className="form-control"
            placeholder="Phone, client code, or username…"
            value={lookup}
            onChange={(e) => setLookup(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void findSubscriber(); }}
          />
        </div>
        <button onClick={() => void findSubscriber()} className="btn btn-primary btn-sm"><Activity className="w-3.5 h-3.5"/>Open live diagnostics</button>
        {lookupResults.length > 1 && (
          <div className="w-full flex flex-wrap gap-1.5 pt-1">
            {lookupResults.map((s) => (
              <Link key={s.id} href={`/subscribers/${s.id}/live`} className="filter-chip">
                {s.full_name || s.username} <span className="font-mono opacity-75">{s.client_code || s.phone || ''}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}

      <div className="stat-grid">
        <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><Wifi className="w-4 h-4"/></span><span className="dash-stat-body"><span className="dash-stat-label">Online Sessions</span><span className="dash-stat-value">{summary.online || 0}</span><span className="dash-stat-hint">active PPPoE sessions</span></span></div>
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-icon"><Activity className="w-4 h-4"/></span><span className="dash-stat-body"><span className="dash-stat-label">Total Tracked</span><span className="dash-stat-value">{summary.total || sessions.length || 0}</span><span className="dash-stat-hint">in current view</span></span></div>
        <div className="dash-stat dash-stat-info"><span className="dash-stat-icon"><ArrowDown className="w-4 h-4"/></span><span className="dash-stat-body"><span className="dash-stat-label">Aggregate RX</span><span className="dash-stat-value">{fmtBps(Number(summary.aggRxBps || 0))}</span><span className="dash-stat-hint">downstream throughput</span></span></div>
        <div className="dash-stat dash-stat-indigo"><span className="dash-stat-icon"><ArrowUp className="w-4 h-4"/></span><span className="dash-stat-body"><span className="dash-stat-label">Aggregate TX</span><span className="dash-stat-value">{fmtBps(Number(summary.aggTxBps || 0))}</span><span className="dash-stat-hint">upstream throughput</span></span></div>
      </div>

      <div className="toolbar-strip">
        <div className="flex-1 min-w-[210px] input-icon">
          <Search />
          <input className="form-control" placeholder="Search username, name, client code, router, IP…" value={q} onChange={e=>setQ(e.target.value)} />
        </div>
        <span className="toolbar-divider"/>
        <select className="form-select !w-[150px]" value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="ONLINE">ONLINE</option>
          <option value="OFFLINE">OFFLINE</option>
        </select>
        {selectedIds.length > 0 && <button className="btn btn-outline btn-sm" onClick={() => void bulkDisconnect()}>Disconnect selected ({selectedIds.length})</button>}
      </div>
      {routers.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={`filter-chip ${!routerFilter ? 'active' : ''}`} onClick={() => setRouterFilter('')}>All routers</button>
          {routers.map((r) => <button key={r} type="button" className={`filter-chip ${routerFilter===r ? 'active' : ''}`} onClick={() => setRouterFilter(r)}>{r}</button>)}
        </div>
      )}
      <div className="card p-3">
        <div className="text-xs font-semibold mb-2">Aggregate throughput (rolling)</div>
        <div className="flex items-end gap-1 h-16">
          {throughputHist.slice(-40).map((p, i) => {
            const max = Math.max(1, ...throughputHist.map(x => x.rx + x.tx));
            const h = Math.max(2, Math.round(((p.rx + p.tx) / max) * 56));
            return <div key={i} className="flex-1 rounded-sm bg-primary/50" style={{ height: `${h}px` }} title={`RX ${fmtBps(p.rx)} / TX ${fmtBps(p.tx)}`} />;
          })}
          {throughputHist.length === 0 && <div className="text-xs text-muted-foreground">Collecting samples…</div>}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="card-header text-xs text-muted-foreground">Live snapshot from session store · auto-refreshes every 5s when tab is active (no router login polling).</div>
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover min-w-[720px] mobile-card-table">
            <thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5 text-center">Sel</th><th className="text-left px-2 py-1.5">Subscriber</th><th className="text-left px-2 py-1.5">Router / NAS</th><th className="text-left px-2 py-1.5">Session / IP</th><th className="text-left px-2 py-1.5">Throughput</th><th className="text-left px-2 py-1.5">Status</th></tr></thead>
            <tbody>
              {filtered.map((s: AnyObj, i: number) => {
                const rowKey = String(s.id || s.session_id || s.username || i);
                return (
                <tr key={rowKey} className="border-t border-border/70 hover:bg-muted/20">
                  <td data-label="Select" className="px-2 py-1.5 text-center"><input type="checkbox" checked={!!selected[rowKey]} onChange={() => toggleSelect(rowKey)} /></td>
                  <td data-label="Subscriber" className="px-2 py-1.5 text-[11px]">
                    {s.subscriber_id ? (
                      <Link href={`/subscribers/${s.subscriber_id}/live`} className="block group">
                        <div className="font-semibold text-foreground group-hover:text-primary group-hover:underline underline-offset-2 truncate max-w-[210px]" title={s.full_name || s.username || ''}>{s.full_name || s.username || '-'}</div>
                        <div className="text-[10px] text-muted-foreground font-mono truncate max-w-[210px]">{s.username || ''} {s.client_code ? `• ${s.client_code}` : ''}</div>
                        <div className="text-[10px] text-primary/80 mt-0.5">Open live dashboard →</div>
                      </Link>
                    ) : (
                      <>
                        <div className="font-semibold truncate max-w-[210px]" title={s.full_name || s.username || ''}>{s.full_name || s.username || '-'}</div>
                        <div className="text-[10px] text-muted-foreground font-mono truncate max-w-[210px]">{s.username || ''} {s.client_code ? `• ${s.client_code}` : ''}</div>
                        <div className="text-[10px] text-muted-foreground mt-0.5">{s.provisioning_mode || ''}</div>
                      </>
                    )}
                  </td>
                  <td data-label="Router / NAS" className="px-2 py-1.5 text-[11px]"><div className="flex items-center gap-2"><Router className="w-3.5 h-3.5 text-muted-foreground"/><span className="truncate max-w-[130px]">{s.router_name || '-'}</span></div><div className="text-[10px] text-muted-foreground">{s.integration_mode || ''}</div></td>
                  <td data-label="Session / IP" className="px-2 py-1.5 text-[11px] tabular-nums"><div className="font-mono">{s.ip_address || '-'}</div><div className="text-[10px] text-muted-foreground">Uptime: {s.uptime || fmtUptime(s.uptime_sec)}</div></td>
                  <td data-label="Throughput" className="px-2 py-1.5 text-[11px] tabular-nums whitespace-nowrap"><div className="text-info">↓ RX {fmtBps(Number(s.rx_bps || 0))}</div><div className="text-indigo">↑ TX {fmtBps(Number(s.tx_bps || 0))}</div></td>
                  <td data-label="Status" className="px-2 py-1.5"><span className={`badge ${String(s.status).toUpperCase()==='ONLINE' ? 'badge-success' : 'badge-secondary'}`}>{s.status || 'UNKNOWN'}</span></td>
                </tr>
                );
              })}
              {!filtered.length && <tr><td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">{loading ? 'Loading live sessions...' : 'No live sessions found for current filter.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}