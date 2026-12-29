'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { RefreshCw, Database, Server, HardDrive, Activity, ShieldCheck, Clock, Gauge, Play, HeartPulse, Bot, ToggleLeft, ToggleRight, X } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { useLiveRefresh } from '@/lib/use-live-refresh';

export default function SystemHealthPage() {
  const { token } = useAuth();
  const [health, setHealth] = useState<any>(null);
  const [diag, setDiag] = useState<any>(null);
  const [backups, setBackups] = useState<any>(null);
  const [fupLogs, setFupLogs] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [schedulers, setSchedulers] = useState<any>(null);
  const [queues, setQueues] = useState<any>(null);
  const [migrations, setMigrations] = useState<any[]>([]);
  const [msg, setMsg] = useState<string|null>(null);
  const [err, setErr] = useState<string|null>(null);
  const [busy, setBusy] = useState(false);
  const [fupBusy, setFupBusy] = useState(false);
  const [automationRules, setAutomationRules] = useState<any[]>([]);
  const [autoRuns, setAutoRuns] = useState<any[]>([]);
  const [autoBusy, setAutoBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<'overview'|'automation'|'storage'>('overview');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [ruleCategory, setRuleCategory] = useState('');
  const [ruleQuery, setRuleQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setRefreshing(true); setErr(null);
    try {
      const h = await fetch(`${getApiBaseUrl()}/api/system/health`).then(r=>r.json());
      setHealth(h);
      const [d,b,f,a,sched,q,m,ar,ars] = await Promise.all([
        apiFetch<any>('/api/system/diagnostics', {}, token).catch(()=>null),
        apiFetch<any>('/api/system/backups', {}, token).catch(()=>null),
        apiFetch<any>('/api/billing/fup/logs', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/alerts?limit=20', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/schedulers', {}, token).catch(()=>null),
        apiFetch<any>('/api/system/queues', {}, token).catch(()=>null),
        apiFetch<any>('/api/system/migrations', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/automation-rules', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/automation-runs?limit=20', {}, token).catch(()=>({data:[]})),
      ]);
      setDiag(d); setBackups(b); setFupLogs(f?.data || []); setAlerts(a?.data || []); setSchedulers(sched); setQueues(q); setMigrations(m?.data || []);
      setAutomationRules(ar?.data || []); setAutoRuns(ars?.data || []);
      setUpdatedAt(new Date());
    } catch(e:any){ setErr(e.message); } finally { setRefreshing(false); }
  }, [token]);
  useEffect(()=>{ void load(); }, [load]);

  // Deep links from other workspaces: /system/health?tab=automation&category=billing&rule=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('tab');
    if (requestedTab === 'automation' || requestedTab === 'storage' || requestedTab === 'overview') setTab(requestedTab);
    const category = params.get('category') || '';
    const rule = params.get('rule') || '';
    if (category) setRuleCategory(category);
    if (rule) setRuleQuery(rule);
  }, []);

  const selectTab = (next: 'overview' | 'automation' | 'storage') => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      if (next === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch { /* ignore */ }
  };

  useLiveRefresh(load, { intervalMs: 30000, enabled: !!token && !livePaused });

  const visibleRules = useMemo(() => {
    const q = ruleQuery.trim().toLowerCase();
    return automationRules.filter((r: any) => {
      if (ruleCategory && String(r.category || '').toLowerCase() !== ruleCategory.toLowerCase()) return false;
      if (q && !`${r.rule_key || ''} ${r.name || ''} ${r.description || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [automationRules, ruleCategory, ruleQuery]);


  const runBackup = async () => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/system/backups/run', { method:'POST' }, token);
      const pruned = r.retention?.deleted ? ` (pruned ${r.retention.deleted})` : '';
      setMsg(`Backup created: ${r.backup?.name}${pruned}`);
      await load();
    } catch(e:any){ setErr(e.message || 'Backup failed'); } finally { setBusy(false); }
  };

  const runFup = async () => {
    if (!token) return;
    setFupBusy(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/billing/fup/evaluate', { method:'POST' }, token);
      setMsg(`FUP sweep: evaluated ${r.evaluated ?? 0}, applied ${r.applied ?? 0}, cleared ${r.cleared ?? 0}, skipped ${r.skipped ?? 0}`);
      await load();
    } catch(e:any){ setErr(e.message || 'FUP evaluation failed'); } finally { setFupBusy(false); }
  };

  const ackAlert = async (id: string) => {
    if (!token) return;
    try { await apiFetch(`/api/system/alerts/${id}/ack`, { method:'POST' }, token); await load(); }
    catch (e:any) { setErr(e.message || 'Failed to acknowledge alert'); }
  };

  const retryQueue = async (name: string) => {
    if (!token) return;
    setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/system/queues/${name}/retry`, { method: 'POST' }, token);
      setMsg(`Retried ${r.retried ?? 0} failed job(s) in ${name}.`);
      await load();
    } catch (e: any) { setErr(e.message || 'Queue retry failed'); }
  };

  const toggleRule = async (rule: any, patch: any) => {
    if (!token) return;
    setAutoBusy(rule.rule_key); setErr(null);
    try {
      await apiFetch<any>(`/api/system/automation-rules/${encodeURIComponent(rule.rule_key)}`, { method: 'PUT', body: JSON.stringify(patch) }, token);
      await load();
    } catch (e: any) { setErr(e.message || 'Failed to update rule'); } finally { setAutoBusy(null); }
  };
  const runRule = async (ruleKey: string) => {
    if (!token) return;
    setAutoBusy(ruleKey); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/system/automation-rules/${encodeURIComponent(ruleKey)}/run`, { method: 'POST' }, token);
      setMsg(`Automation rule ${ruleKey} ran: ${r?.run?.status || 'OK'}.`);
      await load();
    } catch (e: any) { setErr(e.message || 'Automation run failed'); } finally { setAutoBusy(null); }
  };

  const ok = (v:any) => v?.ok === true;
  const cfg = backups?.config;
  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'automation', label: 'Automation & Schedulers' },
    { key: 'storage', label: 'Backups & Storage' },
  ] as const;
  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Operations · Diagnostics"
        icon={<HeartPulse />}
        title="System Health & Diagnostics"
        subtitle="Runtime health checks, diagnostics, backups, and FUP enforcement audit. Auto-refreshes every 30 seconds while this tab is visible."
        actions={(
          <>
            <LiveIndicator
              updatedAt={updatedAt}
              polling={!livePaused}
              onToggle={() => setLivePaused((v) => !v)}
              onRefresh={() => void load()}
              refreshing={refreshing}
              staleAfterMs={90000}
            />
            <button onClick={() => void load()} disabled={refreshing} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}/>Refresh</button>
          </>
        )}
      />
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="page-tabbar" role="tablist" aria-label="System health sections">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => selectTab(t.key)} className={`page-tab ${tab===t.key ? 'active' : ''}`}>{t.label}</button>
        ))}
      </div>

      {tab === 'overview' && (<>
      <div className="stat-grid">
        <div className={`dash-stat ${ok(health) ? 'dash-stat-success' : 'dash-stat-danger'}`}><span className="dash-stat-icon"><Activity className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Overall</span><span className="dash-stat-value text-base">{ok(health)?'Healthy':'Degraded'}</span></span></div>
        <div className={`dash-stat ${ok(health?.checks?.db)?'dash-stat-success':'dash-stat-danger'}`}><span className="dash-stat-icon"><Database className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Database</span><span className="dash-stat-value text-base">{ok(health?.checks?.db)?'OK':'Error'}</span></span></div>
        <div className={`dash-stat ${ok(health?.checks?.redis)?'dash-stat-success':health?.checks?.redis==null?'dash-stat-secondary':'dash-stat-warning'}`}><span className="dash-stat-icon"><Server className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Redis</span><span className="dash-stat-value text-base">{health?.checks?.redis==null?'N/A': ok(health?.checks?.redis)?'OK':'Unavailable'}</span></span></div>
        <div className={`dash-stat ${ok(health?.checks?.disk) || health?.checks?.disk?.ok===null ?'dash-stat-secondary':'dash-stat-warning'}`}><span className="dash-stat-icon"><HardDrive className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Disk</span><span className="dash-stat-value text-base tabular-nums">{health?.checks?.disk?.usedPercent!=null?`${health.checks.disk.usedPercent}% used`:'N/A'}</span></span></div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div className="card overflow-hidden">
          <div className="card-header"><h2 className="card-title flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary"/>Diagnostics</h2></div>
          <div className="card-body">
          {!diag ? <div className="text-xs text-muted-foreground">Diagnostics require admin access.</div> : (
            <div className="space-y-3 text-xs">
              <div className="font-mono text-[11px] text-muted-foreground">Uptime <b className="text-foreground">{diag.uptime_sec}s</b> · Node <b className="text-foreground">{diag.env?.node}</b> · <b className="text-foreground">{diag.env?.platform}</b></div>
              <div><div className="font-semibold mb-1.5">Subscribers by status</div><div className="flex flex-wrap gap-1.5">{(diag.subscribers||[]).map((r:any)=>(<span key={r.status} className="badge badge-secondary font-mono">{r.status}: {r.count}</span>))}</div></div>
              <div><div className="font-semibold mb-1.5">Invoices by status</div><div className="flex flex-wrap gap-1.5">{(diag.invoices||[]).map((r:any)=>(<span key={r.status} className="badge badge-secondary font-mono">{r.status}: {r.count} (due {Number(r.due||0).toFixed(2)})</span>))}</div></div>
            </div>
          )}
          </div>
        </div>
        <div className="card overflow-hidden">
          <div className="card-header"><h2 className="card-title flex items-center gap-2"><Database className="w-4 h-4 text-primary"/>Database Backups</h2><button onClick={runBackup} disabled={busy} className="btn btn-primary btn-sm">{busy?'Running…':'Run Backup'}</button></div>
          <div className="card-body">
          {!backups ? <div className="text-sm text-muted-foreground">Backup management requires admin access. Backups require <code>pg_dump</code> availability and writable storage.</div> : (
            <div className="space-y-3">
              <div className="alert alert-primary text-xs space-y-1">
                <div className="flex items-center gap-2 font-medium"><Clock className="w-3.5 h-3.5"/>Schedule: <span className={cfg?.enabled?'badge badge-success':'badge badge-secondary'}>{cfg?.enabled ? `Enabled every ${cfg.schedule_hours}h` : 'Disabled'}</span></div>
                <div>Retention: keep last <b>{cfg?.retention_count ?? 0}</b> files and/or <b>{cfg?.retention_days ?? 0}</b> days (applied after runs).</div>
                <div>Last run: {backups.last_run ? <span className={backups.last_run.ok ? 'badge badge-success' : 'badge badge-danger'}>{backups.last_run.ok ? 'OK' : 'FAILED'}</span> : <span className="badge badge-secondary">None</span>} {backups.last_run?.created_at ? ` • ${new Date(backups.last_run.created_at).toLocaleString()}` : ''}{backups.last_run?.message ? ` • ${backups.last_run.message}` : ''}</div>
                <div className="text-muted-foreground">Configure via env: <code>BACKUP_SCHEDULE_ENABLED</code>, <code>BACKUP_SCHEDULE_HOURS</code>, <code>BACKUP_RETENTION_COUNT</code>, <code>BACKUP_RETENTION_DAYS</code>, <code>BACKUP_DIR</code>.</div>
              </div>
              <div className="space-y-2">{(backups.files||[]).slice(0,10).map((f:any)=>(<div key={f.name} className="p-2.5 rounded-lg border border-border bg-card-cap/50 flex items-center justify-between text-xs"><div><div className="font-mono font-semibold">{f.name}</div><div className="text-[10.5px] text-muted-foreground">{new Date(f.created_at).toLocaleString()}</div></div><div className="text-[11px] font-mono text-muted-foreground tabular-nums">{(Number(f.size||0)/1024/1024).toFixed(2)} MB</div></div>))}{!(backups.files||[]).length && <div className="empty-panel"><span className="empty-panel-icon"><Database className="w-4 h-4"/></span><div><div className="text-[12.5px] font-bold">No backups yet</div><p className="text-[11px] text-muted-foreground mt-1">Run a backup to create the first snapshot.</p></div></div>}</div>
            </div>
          )}
          </div>
        </div>
      </div>

      <div className="card p-3">
        <div className="flex items-center justify-between mb-3 gap-3">
          <div><h2 className="font-bold flex items-center gap-2"><Gauge className="w-4 h-4 text-primary"/>FUP Enforcement &amp; Audit</h2><p className="text-xs text-muted-foreground mt-1">Monthly cap/FUP evaluation (RADIUS CoA/rate-limit and best-effort direct PPPoE profile throttling). Billing restrictions take precedence.</p></div>
          <button onClick={runFup} disabled={fupBusy} className="btn btn-primary"><Play className="w-4 h-4"/>{fupBusy?'Running...':'Run FUP Sweep'}</button>
        </div>
        <div className="space-y-2 max-h-[360px] overflow-auto">
          {fupLogs.map((l:any)=>(
            <div key={l.id} className="p-3 rounded-xl border border-border bg-muted/20 text-sm">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                <div className="font-medium">{l.client_code || '-'} — {l.full_name || l.username || l.subscriber_id || 'Subscriber'} <span className="text-xs text-muted-foreground">({l.package_name || '-'})</span></div>
                <div className="flex items-center gap-2">
                  <span className={`badge ${l.action==='APPLIED'?'badge-warning':'badge-success'}`}>{l.action}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{l.created_at ? new Date(l.created_at).toLocaleString() : ''}</span>
                </div>
              </div>
              <div className="text-xs text-muted-foreground mt-1 tabular-nums">
                Used {Number(l.used_bytes||0) > 1e9 ? (Number(l.used_bytes)/1e9).toFixed(2)+' GB' : Number(l.used_bytes||0) > 1e6 ? (Number(l.used_bytes)/1e6).toFixed(2)+' MB' : `${Number(l.used_bytes||0)} B`}
                {l.cap_gb!=null ? ` / ${Number(l.cap_gb)} GB` : ''}{l.fup_speed_mbps!=null ? ` • FUP ${l.fup_speed_mbps} Mbps` : ''} • over_cap: {String(!!l.over_cap)}
              </div>
              {l.details && <div className="text-[11px] text-muted-foreground mt-1">RADIUS sync: {String(l.details.radius_sync_ok)} • CoA: {String(l.details.coa_ok)} • Router PPPoE: {String(l.details.router_ok)} {l.details.rate_limit ? `• rate ${l.details.rate_limit}` : ''}</div>}
            </div>
          ))}
          {!fupLogs.length && <div className="empty-panel"><span className="empty-panel-icon"><Gauge className="w-5 h-5"/></span><div><div className="text-sm font-semibold">No FUP actions logged</div><p className="text-[11px] text-muted-foreground mt-1">Transitions appear when caps are applied/cleared.</p></div></div>}
        </div>
      </div>

      <div className="card p-3">
        <div className="flex items-center justify-between mb-3"><h2 className="font-bold flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary"/>NOC Alerts / Notification Feed</h2><span className="text-xs text-muted-foreground">{alerts.filter((a:any)=>!a.acknowledged).length} unread</span></div>
        <div className="space-y-2 max-h-[320px] overflow-auto">
          {alerts.map((a:any) => (
            <div key={a.id} className="p-3 rounded-xl border border-border bg-muted/20 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-medium">{a.title} <span className={`badge ${a.severity==='CRITICAL'?'badge-danger':a.severity==='INFO'?'badge-secondary':'badge-warning'}`}>{a.severity}</span></div>
                  <div className="text-xs text-muted-foreground">{a.source} • {a.created_at ? new Date(a.created_at).toLocaleString() : ''}</div>
                  {a.message && <div className="text-xs mt-1">{a.message}</div>}
                </div>
                {!a.acknowledged ? <button onClick={()=>ackAlert(a.id)} className="btn btn-ghost btn-sm">Ack</button> : <span className="text-xs text-muted-foreground">Acked</span>}
              </div>
            </div>
          ))}
          {!alerts.length && <div className="empty-panel"><span className="empty-panel-icon"><ShieldCheck className="w-5 h-5"/></span><div><div className="text-sm font-semibold">No alerts</div><p className="text-[11px] text-muted-foreground mt-1">NOC alerts will appear here when emitted.</p></div></div>}
        </div>
      </div>

      </>)}

      {tab === 'automation' && (<>
      <div className="card overflow-hidden">
        <div className="card-header">
          <h2 className="card-title flex items-center gap-2"><Clock className="w-4 h-4 text-primary"/>Scheduler Status</h2>
          <span className="badge badge-secondary font-mono">{(schedulers?.jobs||[]).length} jobs</span>
        </div>
        <div className="table-wrap">
          <table className="table table-hover mobile-card-table">
            <thead><tr><th>Job</th><th>Last Status</th><th>Last Run</th><th className="num">Duration</th><th className="num">24h Err</th></tr></thead>
            <tbody>{(schedulers?.metrics||[]).map((j:any)=>(
              <tr key={j.job_name}>
                <td data-label="Job" className="font-mono text-[11.5px]">{j.job_name}</td>
                <td data-label="Last Status"><span className={`badge ${j.last_status==='OK'?'badge-success':j.last_status==='ERROR'?'badge-danger':'badge-secondary'}`}>{j.last_status || '—'}</span></td>
                <td data-label="Last Run" className="font-mono text-[11px] text-muted-foreground">{j.last_run_at ? new Date(j.last_run_at).toLocaleString() : '—'}</td>
                <td data-label="Duration" className="num font-mono text-[11px]">{j.avg_duration_ms_24h != null ? `${j.avg_duration_ms_24h}ms` : '—'}</td>
                <td data-label="24h Errors" className="num font-mono text-[11px]">{Number(j.errors_24h ?? 0) > 0 ? <span className="text-danger font-bold">{j.errors_24h}</span> : (j.errors_24h ?? 0)}</td>
              </tr>
            ))}</tbody>
          </table>
          {!((schedulers?.metrics||[]).length) && <div className="text-xs text-muted-foreground p-4 text-center">No scheduler runs recorded yet.</div>}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div className="card overflow-hidden">
          <div className="card-header">
            <h2 className="card-title flex items-center gap-2"><Server className="w-4 h-4 text-primary"/>BullMQ Job Queues</h2>
            <span className={`badge ${queues?.active ? 'badge-success' : 'badge-secondary'}`}>{queues?.active ? 'Active (Redis)' : 'Fallback / Lite'}</span>
          </div>
          {!queues?.active ? (
            <div className="card-body text-xs text-muted-foreground">BullMQ queues are inactive (Redis disabled or LITE_MODE). Jobs run via DB-locked in-process schedulers.</div>
          ) : (
            <div className="table-wrap">
              <table className="table table-hover mobile-card-table">
                <thead><tr><th>Queue</th><th className="num">Wait</th><th className="num">Active</th><th className="num">Done</th><th className="num">Failed</th><th></th></tr></thead>
                <tbody>
                  {(queues.queues || []).map((q: any) => (
                    <tr key={q.name}>
                      <td data-label="Queue" className="font-mono text-[11.5px]">{q.name}</td>
                      <td data-label="Waiting" className="num font-mono">{q.counts?.waiting ?? 0}</td>
                      <td data-label="Active" className="num font-mono">{q.counts?.active ?? 0}</td>
                      <td data-label="Done" className="num font-mono">{q.counts?.completed ?? 0}</td>
                      <td data-label="Failed" className="num font-mono"><span className={Number(q.counts?.failed || 0) > 0 ? 'text-danger font-bold' : ''}>{q.counts?.failed ?? 0}</span></td>
                      <td data-label="Actions" className="num">{Number(q.counts?.failed || 0) > 0 && <button onClick={() => retryQueue(q.name)} className="btn btn-outline btn-sm">Retry</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card overflow-hidden lg:col-span-2">
          <div className="card-header flex-wrap">
            <div>
              <h2 className="card-title flex items-center gap-2"><Bot className="w-4 h-4 text-primary"/>Automation Rules & Runs</h2>
              <p className="card-subtitle">Every rule can run in dry-run before going live, or be triggered manually now.</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {(ruleCategory || ruleQuery) && (
                <button type="button" className="filter-chip active" onClick={() => { setRuleCategory(''); setRuleQuery(''); }}>
                  {ruleCategory ? `Category: ${ruleCategory}` : `Rule: ${ruleQuery}`} <X className="w-3 h-3" />
                </button>
              )}
              <span className="badge badge-secondary font-mono">{visibleRules.length} of {automationRules.length} rules</span>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table table-hover mobile-card-table">
              <thead><tr><th>Rule</th><th>Category</th><th>Status</th><th>Dry Run</th><th>Last Run</th><th>Result</th><th></th></tr></thead>
              <tbody>
                {visibleRules.map((r: any) => (
                  <tr key={r.rule_key}>
                    <td data-label="Rule"><div className="font-semibold text-[12.5px]">{r.name || r.rule_key}</div><div className="text-[11px] text-muted-foreground">{r.description || r.rule_key}</div></td>
                    <td data-label="Category"><span className="badge badge-secondary">{r.category || 'system'}</span></td>
                    <td data-label="Status">
                      <button onClick={() => toggleRule(r, { enabled: !r.enabled })} disabled={autoBusy===r.rule_key} className={`btn btn-sm ${r.enabled ? 'btn-success' : 'btn-outline'}`}>
                        {r.enabled ? <><ToggleRight className="w-3.5 h-3.5"/>Enabled</> : <><ToggleLeft className="w-3.5 h-3.5"/>Disabled</>}
                      </button>
                    </td>
                    <td data-label="Mode">
                      <button onClick={() => toggleRule(r, { dry_run: !r.dry_run })} disabled={autoBusy===r.rule_key} className={`btn btn-sm ${r.dry_run ? 'btn-warning' : 'btn-outline'}`}>{r.dry_run ? 'Dry run' : 'Live'}</button>
                    </td>
                    <td data-label="Last Run" className="font-mono text-[11px] text-muted-foreground">{r.last_run_at ? new Date(r.last_run_at).toLocaleString() : '—'}</td>
                    <td data-label="Result"><span className={`badge ${r.last_status==='SUCCESS'?'badge-success':r.last_status==='FAILED'?'badge-danger':r.last_status==='SKIPPED'?'badge-secondary':'badge-warning'}`}>{r.last_status || '—'}</span></td>
                    <td data-label="Action" className="num"><button onClick={() => runRule(r.rule_key)} disabled={autoBusy===r.rule_key} className="btn btn-primary btn-sm"><Play className="w-3.5 h-3.5"/>{autoBusy===r.rule_key ? 'Running…' : 'Run now'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!visibleRules.length && (
              <div className="p-4 text-center text-xs text-muted-foreground">
                {automationRules.length ? 'No automation rules match this filter.' : 'No automation rules configured.'}
                {automationRules.length > 0 && <button type="button" className="btn btn-outline btn-sm ml-2" onClick={() => { setRuleCategory(''); setRuleQuery(''); }}>Clear filter</button>}
              </div>
            )}
          </div>
          {autoRuns.length > 0 && (
            <div className="card-body border-t border-border">
              <div className="font-semibold text-xs mb-2">Recent Runs</div>
              <div className="space-y-1.5 max-h-[220px] overflow-auto">
                {autoRuns.slice(0, 12).map((run: any) => (
                  <div key={run.id} className="flex items-center justify-between gap-2 text-[11px] p-2 rounded-lg bg-muted/20 border border-border">
                    <div className="min-w-0"><span className="font-mono font-semibold">{run.rule_key}</span> <span className="text-muted-foreground">• {run.trigger}</span>{run.error ? <span className="text-danger"> • {String(run.error).slice(0, 80)}</span> : null}</div>
                    <div className="flex items-center gap-2 shrink-0"><span className={`badge ${run.status==='SUCCESS'?'badge-success':run.status==='FAILED'?'badge-danger':'badge-secondary'}`}>{run.status}</span><span className="text-muted-foreground font-mono">{run.created_at ? new Date(run.created_at).toLocaleString() : ''}</span></div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      </>)}

      {tab === 'storage' && (<>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div className="card overflow-hidden">
          <div className="card-header">
            <h2 className="card-title flex items-center gap-2"><Database className="w-4 h-4 text-primary"/>Database Migrations</h2>
            <span className="badge badge-secondary font-mono">{migrations.filter((m) => m.applied).length}/{migrations.length} applied</span>
          </div>
          <div className="table-wrap max-h-[240px]">
            <table className="table table-hover mobile-card-table">
              <thead><tr><th>Version</th><th>File</th><th>Status</th><th>Applied</th></tr></thead>
              <tbody>
                {migrations.map((m: any) => (
                  <tr key={m.version}>
                    <td data-label="Version" className="font-mono text-[11.5px]">{m.version}</td>
                    <td data-label="File" className="font-mono text-[11px] truncate max-w-[200px]">{m.file}</td>
                    <td data-label="Status"><span className={`badge ${m.applied ? 'badge-success' : 'badge-warning'}`}>{m.applied ? 'Applied' : 'Pending'}</span></td>
                    <td data-label="Applied" className="font-mono text-[11px] text-muted-foreground">{m.applied_at ? new Date(m.applied_at).toLocaleString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!migrations.length && <div className="text-xs text-muted-foreground p-4 text-center">No migration files found.</div>}
          </div>
        </div>
      </div>

        <div className="card overflow-hidden">
          <div className="card-header"><h2 className="card-title flex items-center gap-2"><HardDrive className="w-4 h-4 text-primary"/>Backup Controls</h2><button onClick={runBackup} disabled={busy} className="btn btn-primary btn-sm">{busy?'Running…':'Run Backup Now'}</button></div>
          <div className="card-body text-xs space-y-2">
            <div>Schedule: <span className={cfg?.enabled?'badge badge-success':'badge badge-secondary'}>{cfg?.enabled ? `Enabled every ${cfg?.schedule_hours}h` : 'Disabled (env)'}</span></div>
            <div>Retention: keep last <b>{cfg?.retention_count ?? 0}</b> files / <b>{cfg?.retention_days ?? 0}</b> days.</div>
            <div>Last run: {backups?.last_run ? <span className={backups.last_run.ok ? 'badge badge-success' : 'badge badge-danger'}>{backups.last_run.ok ? 'OK' : 'FAILED'}</span> : <span className="badge badge-secondary">None</span>} {backups?.last_run?.created_at ? ` • ${new Date(backups.last_run.created_at).toLocaleString()}` : ''}</div>
            <div className="text-muted-foreground">Backup schedule is env-configured (`BACKUP_SCHEDULE_ENABLED/HOURS/RETENTION_*`). Use Run Backup Now for immediate snapshots; queue retries are available in Automation tab.</div>
          </div>
        </div>
      </>)}

      {tab === 'overview' && (
      <details className="card overflow-hidden">
        <summary className="card-header cursor-pointer font-bold text-[13px]">Raw Health Payload</summary>
        <div className="card-body">
          <pre className="mono text-[11px] overflow-auto max-h-[280px] p-3 rounded-lg bg-muted/40 border border-border">{JSON.stringify(health, null, 2)}</pre>
        </div>
      </details>
      )}
    </div>
  );
}
