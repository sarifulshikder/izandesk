'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Wifi, Server, Power, RotateCcw, Link2, Search, AlertTriangle, CheckCircle2, XCircle, Activity, Settings2, ListChecks, Database, FileCode2, Bug, Play, Gauge, Users, Radio, Binary, Network } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { useLiveRefresh } from '@/lib/use-live-refresh';

function fmtDate(v: any) { if (!v) return '-'; try { return new Date(v).toLocaleString(); } catch { return String(v); } }
function bytesHuman(n: any) {
  const x = Number(n);
  if (!Number.isFinite(x)) return n == null || n === '' ? '-' : String(n);
  const units = ['B','KB','MB','GB','TB'];
  let i = 0, v = Math.abs(x);
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(2)} ${units[i]}`;
}

export default function AcsPage() {
  const { token, user } = useAuth();
  const canManage = ['SUPER_ADMIN','NOC_ENGINEER','BILLING_OPERATOR'].includes(String(user?.role));
  const canDanger = ['SUPER_ADMIN','NOC_ENGINEER'].includes(String(user?.role));
  const [status, setStatus] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);
  const [tab, setTab] = useState<'overview'|'diagnostics'|'raw'|'actions'|'tasks'|'faults'|'catalog'>('overview');
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void;tone?:'danger'|'primary'}|null>(null);
  const [tasks, setTasks] = useState<any[]>([]);
  const [faults, setFaults] = useState<any[]>([]);
  const [local, setLocal] = useState<any>(null);
  const [catalog, setCatalog] = useState<{presets:any[];provisions:any[];files:any[]}>({presets:[],provisions:[],files:[]});
  const [wifi, setWifi] = useState({ ssid: '', password: '', ssid_path: '', password_path: '' });
  const [restore, setRestore] = useState({ username: '', ssid: '', password: '', reboot: true });
  const [param, setParam] = useState({ mode: 'get' as 'get'|'set', name: 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress', value: '', type: 'xsd:string' });
  const [subscribers, setSubscribers] = useState<any[]>([]);
  const [linkSubId, setLinkSubId] = useState('');
  const [paramSearch, setParamSearch] = useState('');
  const [flatParams, setFlatParams] = useState<any[] | null>(null);
  const [flatTotal, setFlatTotal] = useState(0);
  const [showFullRaw, setShowFullRaw] = useState(false);
  const [autoPolling, setAutoPolling] = useState(false);
  const prevStatsRef = useRef<Record<string, { t: number; rx: number; tx: number }>>({});
  const pollStopRef = useRef(false);
  const selectedIdRef = useRef<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!token) return;
    try { const r = await apiFetch<any>('/api/acs/status', {}, token); setStatus(r); } catch (e:any) { setStatus({ ok:false, configured:false, message:e.message }); }
  }, [token]);

  const loadDevices = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setErr(null);
    try {
      const r = await apiFetch<any>('/api/acs/devices?limit=200', {}, token);
      setDevices(r.data || []);
      setUpdatedAt(new Date());
    } catch (e:any) { setErr(e.message); }
    finally { if (silent) setRefreshing(false); else setLoading(false); }
  }, [token]);

  const loadSubscribers = useCallback(async () => {
    if (!token) return;
    try { const r = await apiFetch<any>('/api/subscribers?limit=500', {}, token); setSubscribers(r.data || []); } catch (e: any) { setErr(e.message); }
  }, [token]);

  const loadDetail = useCallback(async (id: string, opts: { keepMsg?: boolean } = {}) => {
    if (!token || !id) return;
    setBusy('detail');
    if (!opts.keepMsg) { /* keep existing msg/err context */ }
    try {
      const [d, t, f, l] = await Promise.all([
        apiFetch<any>(`/api/acs/devices/${encodeURIComponent(id)}`, {}, token),
        apiFetch<any>(`/api/acs/devices/${encodeURIComponent(id)}/tasks`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/acs/faults?device=${encodeURIComponent(id)}`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/acs/devices/${encodeURIComponent(id)}/local`, {}, token).catch(()=>({local:null,actions:[]})),
      ]);
      setDetail(d);
      setTasks(t.data || []);
      setFaults(f.data || []);
      setLocal(l);
      setLinkSubId(String(d?.local?.subscriber_id || ''));
      setRestore(r => ({ ...r, username: String(d?.local?.subscriber_username || r.username || '') }));
    } catch (e:any) { setErr(e.message); }
    finally { setBusy(null); }
  }, [token]);

  const loadCatalog = useCallback(async () => {
    if (!token) return;
    try {
      const [p, pr, fi] = await Promise.all([
        apiFetch<any>('/api/acs/presets', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/acs/provisions', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/acs/files', {}, token).catch(()=>({data:[]})),
      ]);
      setCatalog({ presets: p.data || [], provisions: pr.data || [], files: fi.data || [] });
    } catch (e: any) { setErr(e.message); }
  }, [token]);

  const loadParams = useCallback(async (id: string, search = '') => {
    if (!token || !id) return;
    setBusy('params');
    try {
      const r = await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(id)}/parameters?search=${encodeURIComponent(search)}&limit=3000`, {}, token);
      setFlatParams(r.data || []);
      setFlatTotal(r.total || (r.data || []).length);
    } catch (e:any) { setErr(e.message); }
    finally { setBusy(null); }
  }, [token]);

  useEffect(() => { if (token) { loadStatus(); loadSubscribers(); } }, [token, loadStatus, loadSubscribers]);
  useEffect(() => { if (token) { void loadDevices(); loadCatalog(); } }, [token, loadDevices, loadCatalog]);
  useLiveRefresh(async () => { await Promise.all([loadStatus(), loadDevices(true)]); }, { intervalMs: 30000, enabled: !!token && !livePaused && !busy && !autoPolling });
  useEffect(() => {
    if (selected?.id && token) {
      prevStatsRef.current = {};
      setFlatParams(null); setParamSearch(''); setShowFullRaw(false);
      loadDetail(selected.id);
    }
  }, [selected?.id, token, loadDetail]);

  // Track the currently shown device for async loops, and stop any running
  // auto-diagnose polling when the page unmounts.
  useEffect(() => { selectedIdRef.current = selected?.id || null; }, [selected?.id]);
  useEffect(() => () => { pollStopRef.current = true; }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return devices;
    return devices.filter(d => [d.id, d.serial_number, d.manufacturer, d.model_name, d.ip_address, d?.local?.subscriber_name, d?.local?.client_code].some(x => String(x||'').toLowerCase().includes(s)));
  }, [devices, q]);

  const run = async (label: string, fn: () => Promise<any>, refresh = true) => {
    setErr(null); setMsg(null); setBusy(label);
    try { await fn(); setMsg(`${label} completed/queued.`); if (refresh && selected?.id) await loadDetail(selected.id, { keepMsg: true }); if (refresh) await loadDevices(); }
    catch (e:any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const sync = () => run('Sync', async () => { await apiFetch('/api/acs/sync', { method:'POST' }, token!); });
  const refreshDevice = () => selected?.id && run('Refresh', async () => { await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/refresh`, { method:'POST', body: JSON.stringify({ root: 'InternetGatewayDevice.' }) }, token!); });
  const rebootDevice = () => { if (!selected?.id) return; setConfirmAction({ title:'Reboot CPE device?', message:'Reboot this CPE device via TR-069?', tone:'primary', onConfirm: () => void run('Reboot', async () => { await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/reboot`, { method:'POST' }, token!); }) }); };
  const factoryReset = () => { if (!selected?.id) return; setConfirmAction({ title:'Factory reset CPE?', message:'Reset this router to factory defaults? This wipes its configuration (Wi-Fi and PPPoE login). You can push the saved config back afterwards with "Restore router config" in the Actions tab. Continue?', tone:'danger', onConfirm: () => void run('Factory reset', async () => { await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/factory-reset`, { method:'POST', body: JSON.stringify({ confirm: 'FACTORY_RESET' }) }, token!); }, false) }); };
  const saveWifi = () => selected?.id && run('Wi-Fi update', async () => { await apiFetch('/api/acs/wifi', { method:'POST', body: JSON.stringify({ device_id: selected.id, ssid: wifi.ssid || undefined, password: wifi.password || undefined, ssid_path: wifi.ssid_path || undefined, password_path: wifi.password_path || undefined }) }, token!); });

  const restoreConfig = async () => {
    if (!selected?.id || !token) return;
    setErr(null); setMsg(null); setBusy('Restore router config');
    try {
      const r = await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(selected.id)}/restore-config`, { method: 'POST', body: JSON.stringify({ pppoe_username: restore.username || undefined, ssid: restore.ssid || undefined, wifi_password: restore.password || undefined, reboot: restore.reboot }) }, token);
      setMsg(`Restore queued for ${r.subscriber?.username || 'this subscriber'}: ${(r.applied || []).join(', ')}. ${r.note || ''}`);
      await loadDetail(selected.id, { keepMsg: true });
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };

  const installAutoRecovery = async () => {
    if (!token) return;
    setErr(null); setMsg(null); setBusy('Install auto-recovery');
    try {
      const r = await apiFetch<any>('/api/acs/install-auto-recovery', { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(`Auto-recovery installed in GenieACS (provision + preset "${r.provision}"). ${r.note || ''}`);
      await loadCatalog();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(null); }
  };
  const runParam = () => selected?.id && run(param.mode === 'get' ? 'Get parameter' : 'Set parameter', async () => {
    if (param.mode === 'get') await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/get-params`, { method:'POST', body: JSON.stringify({ parameterNames: [param.name] }) }, token!);
    else await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/set-params`, { method:'POST', body: JSON.stringify({ parameterValues: [[param.name, param.value, param.type || 'xsd:string']] }) }, token!);
  });
  const linkSubscriber = () => selected?.id && run('Link subscriber', async () => { await apiFetch(`/api/acs/devices/${encodeURIComponent(selected.id)}/link`, { method:'POST', body: JSON.stringify({ subscriber_id: linkSubId || null }) }, token!); });
  const deleteTask = (taskId: string) => run('Delete task', async () => { await apiFetch(`/api/acs/tasks/${encodeURIComponent(taskId)}`, { method:'DELETE' }, token!); });
  const deleteFault = (id: string) => run('Delete fault', async () => { await apiFetch(`/api/acs/faults/${encodeURIComponent(id)}`, { method:'DELETE' }, token!); });

  const diagnosticRefresh = (profile: 'basic'|'standard'|'full'|'auto') => selected?.id && run(`Diagnostic refresh (${profile})`, async () => {
    const r = await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(selected.id)}/diagnostic-refresh`, { method:'POST', body: JSON.stringify({ profile }) }, token!);
    setMsg(`Queued ${r.queued || 0} diagnostic task(s). ${r.note || ''}`);
  }, false);

  const discoverParameters = () => selected?.id && run('Discover parameters', async () => {
    const r = await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(selected.id)}/discover-parameters`, { method:'POST', body: JSON.stringify({ parameterPaths: ['InternetGatewayDevice.', 'Device.'], nextLevel: false }) }, token!);
    setMsg(`Queued ${r.queued || 0} parameter-discovery task(s). ${r.note || ''}`);
  }, false);

  const autoDiagnose = async () => {
    if (!selected?.id || !token) return;
    const deviceId = String(selected.id);
    setErr(null); setMsg(null); setBusy('Auto diagnose'); pollStopRef.current = false;
    try {
      await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(deviceId)}/discover-parameters`, { method:'POST', body: JSON.stringify({ parameterPaths: ['InternetGatewayDevice.', 'Device.'] }) }, token);
      const r = await apiFetch<any>(`/api/acs/devices/${encodeURIComponent(deviceId)}/diagnostic-refresh`, { method:'POST', body: JSON.stringify({ profile: 'auto' }) }, token);
      setMsg(`Auto-diagnose started: queued discovery + ${r.queued || 0} refresh task(s). Waiting for CPE response and auto-reloading...`);
      setAutoPolling(true);
      const started = Date.now();
      while (!pollStopRef.current && Date.now() - started < 180000) { // up to 3 minutes
        await new Promise(res => setTimeout(res, 7000));
        if (pollStopRef.current) break;
        try {
          const [d, t] = await Promise.all([
            apiFetch<any>(`/api/acs/devices/${encodeURIComponent(deviceId)}`, {}, token),
            apiFetch<any>(`/api/acs/devices/${encodeURIComponent(deviceId)}/tasks`, {}, token).catch(()=>({data:[]})),
          ]);
          // Never land one CPE's results on a newly selected device.
          if (selectedIdRef.current !== deviceId) break;
          setDetail(d);
          setTasks(t.data || []);
          if (tab === 'raw') await loadParams(deviceId, paramSearch).catch(()=>{});
          if (!Array.isArray(t.data) || t.data.length === 0) {
            setMsg('Auto-diagnose: CPE responded and tasks completed. Latest diagnostics/parameters loaded.');
            break;
          }
          setMsg(`Auto-diagnose running: ${t.data.length} task(s) still queued on GenieACS. Waiting for CPE session...`);
        } catch {}
      }
      if (!pollStopRef.current && Date.now() - started >= 180000) setMsg('Auto-diagnose timed out waiting for CPE response. If tasks remain queued, the router must inform (or be reachable for connection request). Reload live data after it responds.');
    } catch (e:any) { setErr(e.message); }
    finally { setBusy(null); setAutoPolling(false); }
  };

  const stopAutoDiagnose = () => { pollStopRef.current = true; setAutoPolling(false); setMsg('Auto-diagnose polling stopped. You can reload live data manually.'); };

  const reloadLive = async () => {
    if (!selected?.id) return;
    await loadDetail(selected.id, { keepMsg: true });
    if (tab === 'raw' || flatParams !== null) await loadParams(selected.id, paramSearch);
    setMsg('Reloaded latest device data from GenieACS.');
  };

  const diagnostics = detail?.diagnostics;
  const interfacesWithRate = useMemo(() => {
    const ifaces = diagnostics?.interfaces || [];
    const now = Date.now();
    return ifaces.map((it: any) => {
      const key = it.source_path || it.name;
      const rx = Number(it.bytes_received);
      const tx = Number(it.bytes_sent);
      const prev = prevStatsRef.current[key];
      let rxRate: number | null = null, txRate: number | null = null;
      if (prev && Number.isFinite(rx) && Number.isFinite(tx) && now > prev.t) {
        const dt = (now - prev.t) / 1000;
        if (dt > 0 && dt < 3600) { rxRate = Math.max(0, (rx - prev.rx) / dt); txRate = Math.max(0, (tx - prev.tx) / dt); }
      }
      if (Number.isFinite(rx) && Number.isFinite(tx)) prevStatsRef.current[key] = { t: now, rx, tx };
      return { ...it, rxRate, txRate };
    });
  }, [diagnostics]);

  const deviceCount = devices.length;
  const onlineish = devices.filter(d => d.last_inform_at).length;

  const tabs: Array<{id: typeof tab, label: string, icon?: any}> = [
    { id: 'overview', label: 'Overview', icon: Server },
    { id: 'diagnostics', label: 'Diagnostics / Live', icon: Gauge },
    { id: 'raw', label: 'Full Output', icon: Binary },
    { id: 'actions', label: 'Actions', icon: Settings2 },
    { id: 'tasks', label: 'Tasks', icon: ListChecks },
    { id: 'faults', label: 'Faults', icon: Bug },
    { id: 'catalog', label: 'Catalog', icon: FileCode2 },
  ];

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Network · CPE Management"
        icon={<Network />}
        title="Home Wi-Fi devices"
        subtitle="Customer home routers (CPEs), managed remotely via GenieACS — see who is connected, check Wi-Fi, restart a device, or run diagnostics without a visit. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={updatedAt} polling={!livePaused} onToggle={() => setLivePaused((v) => !v)} onRefresh={() => void loadDevices(true)} refreshing={refreshing} staleAfterMs={90000} />
            <button onClick={() => void loadDevices()} disabled={loading || refreshing} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading || refreshing ?'animate-spin':''}`}/>Refresh</button>
            <button onClick={sync} disabled={!canDanger || !status?.configured || busy==='Sync'} className="btn btn-primary" title="Sync from ACS"><Database className="w-4 h-4"/>Sync devices</button>
          </>
        )}
      />

      {err && <ErrorState message={err} onRetry={() => void loadDevices()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="stat-grid">
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-icon"><Server className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">ACS Status</span><span className="dash-stat-value text-sm flex items-center gap-2">{status?.configured ? (status?.reachable !== false ? <><CheckCircle2 className="w-4 h-4 text-success"/>Configured</> : <><AlertTriangle className="w-4 h-4 text-warning"/>Unreachable</>) : <><XCircle className="w-4 h-4 text-danger"/>Not configured</>}</span><span className="dash-stat-hint">{status?.baseUrl || 'Set in Settings → ACS / TR-069 (or GENIEACS_URL env)'}{status?.source ? ` • source: ${status.source}` : ''}</span></span></div>
        <div className="dash-stat dash-stat-info"><span className="dash-stat-icon"><Wifi className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Devices (loaded)</span><span className="dash-stat-value">{deviceCount}</span><span className="dash-stat-hint">From GenieACS</span></span></div>
        <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><Activity className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">With inform timestamp</span><span className="dash-stat-value">{onlineish}</span><span className="dash-stat-hint">Recently seen CPEs</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-icon"><Database className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Catalog</span><span className="dash-stat-value text-xs tabular-nums">{catalog.presets.length} presets • {catalog.provisions.length} provisions • {catalog.files.length} files</span></span></div>
      </div>

      {!status?.configured && (
        <div className="alert alert-warning space-y-2">
          <div className="font-semibold">GenieACS is not configured</div>
          <div>Configure GenieACS from the UI or via environment variables, then (optionally) start the ACS stack:</div>
          <ul className="list-disc ml-5">
            <li><b>UI (recommended):</b> go to <a href="/settings" className="underline font-semibold">Settings & Security → ACS / TR-069</a> and set the GenieACS NBI URL (and credentials if needed), then save.</li>
            <li><b>Env fallback:</b> set <code>GENIEACS_URL</code> (and <code>GENIEACS_USER</code>/<code>GENIEACS_PASS</code>) for the API service.</li>
            <li>Docker: enable compose profile <code>acs</code> to run GenieACS + MongoDB (<code>docker compose --profile acs up -d</code>).</li>
            <li>Point CPE TR-069/CWMP ACS URL to your GenieACS CWMP endpoint (e.g. <code>http://&lt;server&gt;:7547/</code>) and wait for devices to inform.</li>
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-1 card overflow-hidden">
          <div className="p-3 border-b border-border">
            <div className="input-icon"><Search className="w-4 h-4"/><input className="form-control" placeholder="Search device, serial, model, subscriber..." value={q} onChange={e=>setQ(e.target.value)} /></div>
          </div>
          <div className="max-h-[70vh] overflow-auto divide-y divide-border/70">
            {loading ? <div className="p-6 text-sm text-muted-foreground">Loading devices...</div> :
             filtered.length === 0 ? <div className="p-6 text-sm text-muted-foreground">No ACS devices found.</div> :
             filtered.map(d => (
              <button key={d.id} onClick={()=>{ setSelected(d); setTab('overview'); }} className={`w-full text-left p-3 hover:bg-muted/30 ${selected?.id===d.id?'bg-primary/5':''}`}>
                <div className="flex items-center justify-between gap-2"><div className="font-semibold text-sm truncate">{d.model_name || d.product_class || d.id}</div><span className="badge badge-outline">{d?.status === 'STALE' ? 'Stale' : d?.last_inform_at ? 'Seen' : 'Unknown'}</span></div>
                <div className="text-xs text-muted-foreground truncate">{d.manufacturer || '-'} • {d.serial_number || 'no serial'}</div>
                <div className="text-xs text-muted-foreground truncate">{d.ip_address || '-'} {d?.local?.client_code ? `• ${d.local.client_code}` : ''}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="xl:col-span-2 card p-4 min-h-[400px]">
          {!selected ? <div className="empty-panel"><span className="empty-panel-icon"><Server className="w-5 h-5"/></span><div><div className="text-sm font-semibold">Select a device</div><p className="text-[11px] text-muted-foreground mt-1">View connected clients, live traffic/stats, diagnostics, and full GenieACS output.</p></div></div> : (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="text-lg font-bold">{detail?.summary?.model_name || selected.model_name || selected.id}</div>
                  <div className="text-xs text-muted-foreground break-all">{selected.id}</div>
                  <div className="text-xs text-muted-foreground mt-1">Serial: {detail?.summary?.serial_number || selected.serial_number || '-'} • IP: {detail?.summary?.ip_address || selected.ip_address || '-'} • Last inform: {fmtDate(detail?.summary?.last_inform_at || selected.last_inform_at)}</div>
                </div>
                <div className="page-actions">
                  <button onClick={refreshDevice} disabled={!canManage || busy==='Refresh'} className="btn btn-outline btn-sm"><RotateCcw className="w-3.5 h-3.5"/>Refresh this device</button>
                  <button onClick={rebootDevice} disabled={!canDanger || busy==='Reboot'} className="btn btn-warning btn-sm" title="Reboot"><Power className="w-3.5 h-3.5"/>Restart device</button>
                  {String(user?.role)==='SUPER_ADMIN' && <button onClick={factoryReset} disabled={busy==='Factory reset'} className="btn btn-danger btn-sm" title="Factory Reset"><AlertTriangle className="w-3.5 h-3.5"/>Reset to factory</button>}
                </div>
              </div>

              <div className="page-tabbar">
                {tabs.map(t => (
                  <button key={t.id} onClick={()=>{ setTab(t.id); if (t.id==='raw' && flatParams===null && selected?.id) loadParams(selected.id, paramSearch); }} className={`page-tab ${tab===t.id?'active':''}`}>{t.icon ? <t.icon className="w-3.5 h-3.5"/> : null}{t.label}</button>
                ))}
              </div>

              {tab==='overview' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-border p-3 space-y-2 text-sm">
                    <div className="font-semibold flex items-center gap-2"><Server className="w-4 h-4"/>Device Summary</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                      <div className="text-muted-foreground">Manufacturer</div><div>{detail?.summary?.manufacturer || selected.manufacturer || '-'}</div>
                      <div className="text-muted-foreground">Model</div><div>{detail?.summary?.model_name || selected.model_name || '-'}</div>
                      <div className="text-muted-foreground">Product Class</div><div>{detail?.summary?.product_class || selected.product_class || '-'}</div>
                      <div className="text-muted-foreground">OUI</div><div>{detail?.summary?.oui || selected.oui || '-'}</div>
                      <div className="text-muted-foreground">Software</div><div>{detail?.summary?.software_version || selected.software_version || '-'}</div>
                      <div className="text-muted-foreground">Hardware</div><div>{detail?.summary?.hardware_version || selected.hardware_version || '-'}</div>
                      <div className="text-muted-foreground">Connection URL</div><div className="truncate" title={detail?.summary?.connection_request_url || ''}>{detail?.summary?.connection_request_url || '-'}</div>
                      <div className="text-muted-foreground">Cached params</div><div>{diagnostics?.parameter_count ?? '-'}</div>
                    </div>
                  </div>
                  <div className="rounded-xl border border-border p-3 space-y-3">
                    <div className="font-semibold flex items-center gap-2 text-sm"><Link2 className="w-4 h-4"/>Subscriber Linking</div>
                    <div className="text-xs text-muted-foreground">Link this ACS device to an IzanDesk subscriber for operational mapping.</div>
                    <select className="form-select" value={linkSubId} onChange={e=>setLinkSubId(e.target.value)}>
                      <option value="">(Not linked)</option>
                      {subscribers.map(s => <option key={s.id} value={s.id}>{s.client_code || s.username || s.id} • {s.full_name || s.name || ''}</option>)}
                    </select>
                    <button onClick={linkSubscriber} disabled={!canManage || busy==='Link subscriber'} className="btn btn-primary">Save Link</button>
                    {detail?.local?.subscriber_name && <div className="text-xs"><span className="badge badge-success">Linked: {detail.local.client_code || ''} {detail.local.subscriber_name}</span></div>}
                  </div>
                  <div className="rounded-xl border border-border p-3 lg:col-span-2 space-y-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><Gauge className="w-4 h-4"/>Troubleshooting Snapshot (from cached GenieACS data)</div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="dash-stat compact dash-stat-info"><span className="dash-stat-icon"><Users className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Connected hosts</span><span className="dash-stat-value">{diagnostics?.counts?.hosts ?? 0}</span></span></div>
                      <div className="dash-stat compact dash-stat-teal"><span className="dash-stat-icon"><Wifi className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Wi-Fi associations</span><span className="dash-stat-value">{diagnostics?.counts?.wifi_associations ?? 0}</span></span></div>
                      <div className="dash-stat compact dash-stat-purple"><span className="dash-stat-icon"><Radio className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Wi-Fi radios</span><span className="dash-stat-value">{diagnostics?.counts?.wifi_radios ?? 0}</span></span></div>
                      <div className="dash-stat compact dash-stat-secondary"><span className="dash-stat-icon"><Server className="w-3.5 h-3.5"/></span><span className="dash-stat-body"><span className="dash-stat-label">Interfaces</span><span className="dash-stat-value">{(diagnostics?.interfaces || []).length}</span></span></div>
                    </div>
                    <div className="text-xs text-muted-foreground">For live/complete troubleshooting (connected devices, traffic counters, signal), open <b>Diagnostics / Live</b> and run a diagnostic refresh, then reload live data after the CPE responds.</div>
                  </div>
                </div>
              )}

              {tab==='diagnostics' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold flex items-center gap-2"><Gauge className="w-4 h-4"/>Subscriber Router Diagnostics (GenieACS)</div>
                      <div className="text-xs text-muted-foreground">Connected devices, Wi-Fi associations, traffic counters, and potential issues. TR-069 data is polled/cached (not a continuous stream); auto-diagnose queues discovery+refresh and waits for CPE response.</div>
                    </div>
                    <div className="page-actions">
                      {!autoPolling ? (
                        <button onClick={autoDiagnose} disabled={!canManage || !!busy} className="btn btn-primary btn-sm" title="Auto Diagnose (Full)"><Play className="w-3.5 h-3.5"/>Run full check</button>
                      ) : (
                        <button onClick={stopAutoDiagnose} className="btn btn-warning btn-sm">Stop check</button>
                      )}
                      <button onClick={discoverParameters} disabled={!canManage || !!busy} className="btn btn-outline btn-sm">Discover device settings</button>
                      <button onClick={()=>diagnosticRefresh('basic')} disabled={!canManage || !!busy} className="btn btn-outline btn-sm">Quick refresh</button>
                      <button onClick={()=>diagnosticRefresh('standard')} disabled={!canManage || !!busy} className="btn btn-primary btn-sm">Refresh Wi-Fi &amp; usage</button>
                      <button onClick={()=>diagnosticRefresh('auto')} disabled={!canManage || !!busy} className="btn btn-outline btn-sm">Deep refresh (TR-098/181)</button>
                      <button onClick={reloadLive} disabled={busy==='detail' || autoPolling} className="btn btn-outline btn-sm"><RefreshCw className="w-3.5 h-3.5"/>Reload Live Data</button>
                    </div>
                  </div>

                  {(diagnostics?.issues || []).length > 0 && (
                    <div className="alert alert-warning space-y-1">
                      <div className="font-semibold flex items-center gap-2"><AlertTriangle className="w-4 h-4"/>Potential issues / notes</div>
                      {(diagnostics.issues || []).map((it: string, i: number) => <div key={i}>• {it}</div>)}
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-border p-3">
                      <div className="font-semibold text-sm flex items-center gap-2 mb-2"><Users className="w-4 h-4"/>Connected Clients / Hosts ({diagnostics?.counts?.hosts ?? 0})</div>
                      <div className="table-wrap overflow-auto max-h-64" tabIndex={0} role="region" aria-label="Scrollable table">
                        <table className="table table-hover text-[11px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Hostname</th><th className="px-2 py-1.5">IP</th><th className="px-2 py-1.5">MAC</th><th className="px-2 py-1.5">Interface</th><th className="px-2 py-1.5">Active</th></tr></thead>
                        <tbody>{(diagnostics?.hosts || []).length ? (diagnostics.hosts || []).map((h:any,i:number)=>(
                          <tr key={i} className="border-t border-border/60"><td data-label="Hostname" className="px-2 py-1.5 truncate max-w-[180px]">{h.hostname || '-'}</td><td data-label="IP" className="px-2 py-1.5 font-mono tabular-nums">{h.ip || '-'}</td><td data-label="MAC" className="px-2 py-1.5 font-mono">{h.mac || '-'}</td><td data-label="Interface" className="px-2 py-1.5">{h.interface || '-'}</td><td data-label="Active" className="px-2 py-1.5">{String(h.active ?? '-')}</td></tr>
                        )) : <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No host data cached. Run "Refresh Hosts/Wi-Fi/Stats" then reload.</td></tr>}</tbody></table>
                      </div>
                    </div>
                    <div className="rounded-xl border border-border p-3">
                      <div className="font-semibold text-sm flex items-center gap-2 mb-2"><Wifi className="w-4 h-4"/>Wi-Fi Associated Devices ({diagnostics?.counts?.wifi_associations ?? 0})</div>
                      <div className="table-wrap overflow-auto max-h-64" tabIndex={0} role="region" aria-label="Scrollable table">
                        <table className="table table-hover text-[11px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">SSID</th><th className="px-2 py-1.5">MAC</th><th className="px-2 py-1.5">IP</th><th className="px-2 py-1.5">Signal</th><th className="px-2 py-1.5">Rate</th></tr></thead>
                        <tbody>{(diagnostics?.wifi_associations || []).length ? (diagnostics.wifi_associations || []).map((w:any,i:number)=>(
                          <tr key={i} className="border-t border-border/60"><td data-label="SSID" className="px-2 py-1.5 truncate max-w-[180px]">{w.ssid || '-'} {w.wlan_index ? `(WLAN ${w.wlan_index})` : ''}</td><td data-label="MAC" className="px-2 py-1.5 font-mono">{w.mac || '-'}</td><td data-label="IP" className="px-2 py-1.5 font-mono tabular-nums">{w.ip || '-'}</td><td data-label="Signal" className="px-2 py-1.5 tabular-nums">{w.signal_strength ?? '-'}</td><td data-label="Rate" className="px-2 py-1.5 tabular-nums">{w.tx_rate ?? w.rx_rate ?? '-'}</td></tr>
                        )) : <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No Wi-Fi association data cached (or not exposed by this CPE). Refresh Hosts/Wi-Fi/Stats.</td></tr>}</tbody></table>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-3">
                    <div className="font-semibold text-sm flex items-center gap-2 mb-2"><Activity className="w-4 h-4"/>Interface / Traffic Stats (bandwidth usage counters)</div>
                    <div className="text-xs text-muted-foreground mb-2">Counters are from GenieACS cached values. "Live rate" is estimated between reloads in this session (bytes delta / time). Run "Refresh Hosts/Wi-Fi/Stats" then "Reload Live Data" twice (a few seconds apart) to estimate current throughput.</div>
                    <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                      <table className="table table-hover text-[11px] min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Interface</th><th className="px-2 py-1.5">Status/IP</th><th className="px-2 py-1.5">RX (total)</th><th className="px-2 py-1.5">TX (total)</th><th className="px-2 py-1.5">RX rate</th><th className="px-2 py-1.5">TX rate</th><th className="px-2 py-1.5">Errors</th></tr></thead>
                      <tbody>{interfacesWithRate.length ? interfacesWithRate.map((it:any,i:number)=>(
                        <tr key={i} className="border-t border-border/60"><td data-label="Interface" className="px-2 py-1.5 font-medium truncate max-w-[160px]">{it.name}</td><td data-label="Status/IP" className="px-2 py-1.5 truncate max-w-[180px]">{it.connection_status || '-'} {it.external_ip ? `• ${it.external_ip}` : ''}</td><td data-label="RX (total)" className="px-2 py-1.5 tabular-nums">{bytesHuman(it.bytes_received)}</td><td data-label="TX (total)" className="px-2 py-1.5 tabular-nums">{bytesHuman(it.bytes_sent)}</td><td data-label="RX rate" className="px-2 py-1.5 tabular-nums">{it.rxRate != null ? `${bytesHuman(it.rxRate)}/s` : '-'}</td><td data-label="TX rate" className="px-2 py-1.5 tabular-nums">{it.txRate != null ? `${bytesHuman(it.txRate)}/s` : '-'}</td><td data-label="Errors" className="px-2 py-1.5 tabular-nums">{(Number(it.errors_received||0)+Number(it.errors_sent||0)) || 0}</td></tr>
                      )) : <tr><td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">No interface/traffic stats cached. Run diagnostic refresh and reload.</td></tr>}</tbody></table>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-3">
                    <div className="font-semibold text-sm flex items-center gap-2 mb-2"><Radio className="w-4 h-4"/>Wi-Fi Radios / Signal Info</div>
                    <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                      <table className="table table-hover text-[11px] min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">WLAN</th><th className="px-2 py-1.5">SSID</th><th className="px-2 py-1.5">Enabled</th><th className="px-2 py-1.5">Channel</th><th className="px-2 py-1.5">Standard</th><th className="px-2 py-1.5">Associations</th><th className="px-2 py-1.5">TX Power</th></tr></thead>
                      <tbody>{(diagnostics?.wifi_radios || []).length ? (diagnostics.wifi_radios || []).map((w:any,i:number)=>(
                        <tr key={i} className="border-t border-border/60"><td data-label="WLAN" className="px-2 py-1.5 tabular-nums">{w.index}</td><td data-label="SSID" className="px-2 py-1.5 truncate max-w-[180px]">{w.ssid || '-'}</td><td data-label="Enabled" className="px-2 py-1.5">{String(w.enabled ?? '-')}</td><td data-label="Channel" className="px-2 py-1.5 tabular-nums">{w.channel ?? '-'}{w.auto_channel ? ' (auto)' : ''}</td><td data-label="Standard" className="px-2 py-1.5">{w.standard || '-'}</td><td data-label="Associations" className="px-2 py-1.5 tabular-nums">{w.total_associations ?? '-'}</td><td data-label="TX Power" className="px-2 py-1.5 tabular-nums">{w.transmit_power ?? '-'}</td></tr>
                      )) : <tr><td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">No Wi-Fi radio data cached. Run diagnostic refresh and reload.</td></tr>}</tbody></table>
                    </div>
                    <div className="text-xs text-muted-foreground mt-2">Per-client RSSI/signal is shown in "Wi-Fi Associated Devices" when the CPE exposes it (vendor/model/firmware dependent). Optical/DSL signal parameters (if applicable) appear in the Full Output parameter view.</div>
                  </div>
                </div>
              )}

              {tab==='raw' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold flex items-center gap-2"><Binary className="w-4 h-4"/>Full GenieACS Output (Device Parameters)</div>
                      <div className="text-xs text-muted-foreground">Complete cached device data/parameters from GenieACS for this CPE. Use this to inspect any TR-069 parameter (Hosts, Wi-Fi, WAN, signal, etc.).</div>
                    </div>
                    <div className="page-actions">
                      <button onClick={discoverParameters} disabled={!canManage || !!busy} className="btn btn-outline btn-sm">Discover Parameters</button>
                      <button onClick={()=>diagnosticRefresh('full')} disabled={!canManage || !!busy} className="btn btn-outline btn-sm">Refresh Full Tree</button>
                      <button onClick={()=>selected?.id && loadParams(selected.id, paramSearch)} disabled={busy==='params'} className="btn btn-primary btn-sm"><RefreshCw className="w-3.5 h-3.5"/>Load/Reload Parameters</button>
                    </div>
                  </div>

                  <div className="toolbar-strip">
                    <div className="input-icon flex-1"><Search className="w-4 h-4"/><input className="form-control" placeholder="Search parameter path or value (e.g. Hosts, WLAN, RSSI, Bytes, Signal)" value={paramSearch} onChange={e=>setParamSearch(e.target.value)} /></div>
                    <button onClick={()=>selected?.id && loadParams(selected.id, paramSearch)} disabled={busy==='params'} className="btn btn-outline">Search</button>
                  </div>

                  <div className="rounded-xl border border-border p-3">
                    <div className="flex items-center justify-between mb-2"><div className="font-semibold text-sm">Flattened Parameters {flatParams ? `(${flatParams.length}${flatTotal>flatParams.length?` of ${flatTotal}`:''})` : ''}</div><div className="text-xs text-muted-foreground">From GenieACS cached device document</div></div>
                    <div className="table-wrap overflow-auto max-h-[420px]" tabIndex={0} role="region" aria-label="Scrollable table">
                      <table className="table table-hover text-[11px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Path</th><th className="px-2 py-1.5">Value</th><th className="px-2 py-1.5">Type</th><th className="px-2 py-1.5">Timestamp</th></tr></thead>
                      <tbody>{busy==='params' ? <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">Loading parameters...</td></tr> :
                        (flatParams && flatParams.length) ? flatParams.map((p:any,i:number)=>(
                          <tr key={i} className="border-t border-border/60 align-top"><td data-label="Path" className="px-2 py-1.5 font-mono break-all">{p.path}</td><td data-label="Value" className="px-2 py-1.5 break-all max-w-[260px]">{typeof p.value === 'object' ? JSON.stringify(p.value) : String(p.value ?? '')}</td><td data-label="Type" className="px-2 py-1.5 whitespace-nowrap">{p.type || (p.object ? 'object' : '')}</td><td data-label="Timestamp" className="px-2 py-1.5 whitespace-nowrap tabular-nums">{fmtDate(p.timestamp)}</td></tr>
                        )) : <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">No parameters loaded yet. Click "Load/Reload Parameters" (and run "Refresh Full Tree" if data is missing, then reload after CPE responds).</td></tr>}</tbody></table>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-3">
                    <div className="flex items-center justify-between mb-2"><div className="font-semibold text-sm">Raw GenieACS Device JSON</div><button onClick={()=>setShowFullRaw(v=>!v)} className="btn btn-outline btn-sm">{showFullRaw ? 'Show less' : 'Show full JSON'}</button></div>
                    <pre className="mono text-xs bg-muted/30 border border-border rounded-lg p-3 overflow-auto max-h-[420px] whitespace-pre-wrap break-all">{JSON.stringify(detail?.data || {}, null, 2).slice(0, showFullRaw ? undefined : 20000)}{!showFullRaw && JSON.stringify(detail?.data || {}, null, 2).length > 20000 ? '\n\n... (truncated, click "Show full JSON")' : ''}</pre>
                  </div>
                </div>
              )}

              {tab==='actions' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-border p-3 space-y-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><RotateCcw className="w-4 h-4"/>Restore router config</div>
                    <p className="text-xs text-muted-foreground">Customer reset their router? Push their saved PPPoE login (from their subscriber record) back to this router, optionally set Wi-Fi, and restart it — no home visit needed. Leave the password field empty to use the saved subscriber password.</p>
                    <input className="form-control" placeholder="PPPoE username (from subscriber)" value={restore.username} onChange={e=>setRestore({...restore,username:e.target.value})} />
                    <input className="form-control" placeholder="New Wi-Fi name / SSID (optional)" value={restore.ssid} onChange={e=>setRestore({...restore,ssid:e.target.value})} />
                    <input type="password" className="form-control" placeholder="New Wi-Fi password (optional)" value={restore.password} onChange={e=>setRestore({...restore,password:e.target.value})} autoComplete="new-password" />
                    <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={restore.reboot} onChange={e=>setRestore({...restore,reboot:e.target.checked})} />Restart router after pushing config</label>
                    <button onClick={restoreConfig} disabled={!canDanger || !detail?.local?.subscriber_id || busy==='Restore router config'} className="btn btn-primary w-full"><RotateCcw className="w-4 h-4"/>{busy==='Restore router config' ? 'Queueing…' : 'Push saved PPPoE config'}</button>
                    {!detail?.local?.subscriber_id && <div className="text-xs text-warning">Link this device to a subscriber first (Overview tab) — Restore needs their saved PPPoE login.</div>}
                  </div>
                  <div className="rounded-xl border border-border p-3 space-y-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><Wifi className="w-4 h-4"/>Wi-Fi Update</div>
                    <input className="form-control" placeholder="New SSID (optional)" value={wifi.ssid} onChange={e=>setWifi({...wifi,ssid:e.target.value})} />
                    <input type="password" className="form-control" placeholder="New Wi-Fi password (optional)" value={wifi.password} onChange={e=>setWifi({...wifi,password:e.target.value})} />
                    <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Advanced parameter paths</summary>
                      <div className="mt-2 space-y-2">
                        <input className="form-control w-full" placeholder="SSID path (TR-098/TR-181)" value={wifi.ssid_path} onChange={e=>setWifi({...wifi,ssid_path:e.target.value})} />
                        <input className="form-control w-full" placeholder="Password path (KeyPassphrase)" value={wifi.password_path} onChange={e=>setWifi({...wifi,password_path:e.target.value})} />
                      </div>
                    </details>
                    <button onClick={saveWifi} disabled={!canManage || (!wifi.ssid && !wifi.password) || busy==='Wi-Fi update'} className="btn btn-primary w-full">Queue Wi-Fi Task</button>
                    <div className="text-xs text-muted-foreground">Device must support the parameter paths and be reachable by GenieACS (connection request/inform).</div>
                  </div>
                  <div className="rounded-xl border border-border p-3 space-y-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><Settings2 className="w-4 h-4"/>Get / Set Parameter</div>
                    <div className="page-tabbar">
                      <button onClick={()=>setParam(p=>({...p,mode:'get'}))} className={`page-tab ${param.mode==='get'?'active':''}`}>Get</button>
                      <button onClick={()=>setParam(p=>({...p,mode:'set'}))} className={`page-tab ${param.mode==='set'?'active':''}`}>Set</button>
                    </div>
                    <input className="form-control font-mono" placeholder="Parameter name/path" value={param.name} onChange={e=>setParam({...param,name:e.target.value})} />
                    {param.mode==='set' && <>
                      <input className="form-control" placeholder="Value" value={param.value} onChange={e=>setParam({...param,value:e.target.value})} />
                      <select className="form-select" value={param.type} onChange={e=>setParam({...param,type:e.target.value})}>
                        {['xsd:string','xsd:boolean','xsd:int','xsd:unsignedInt'].map(t=> <option key={t} value={t}>{t}</option>)}
                      </select>
                    </>}
                    <button onClick={runParam} disabled={!canManage || !param.name || busy==='Get parameter' || busy==='Set parameter'} className="btn btn-outline w-full"><Play className="w-4 h-4"/>Queue {param.mode === 'get' ? 'GetParameterValues' : 'SetParameterValues'}</button>
                    <div className="text-xs text-muted-foreground">Use TR-098 (InternetGatewayDevice.*) or TR-181 (Device.*) paths depending on the CPE.</div>
                  </div>
                </div>
              )}

              {tab==='tasks' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between"><div className="font-semibold text-sm flex items-center gap-2"><ListChecks className="w-4 h-4"/>ACS Tasks (queued/active on GenieACS)</div><button onClick={()=>selected?.id && loadDetail(selected.id)} className="btn btn-outline btn-sm">Refresh</button></div>
                  <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                    <table className="table table-hover text-[11px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Task</th><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Time</th><th className="px-2 py-1.5">Fault</th><th className="px-2 py-1.5">Action</th></tr></thead>
                    <tbody>{tasks.length ? tasks.map((t:any)=>(
                      <tr key={t._id || JSON.stringify(t)} className="border-t border-border/60"><td data-label="Task" className="px-2 py-1.5 font-mono truncate max-w-[180px]" title={t._id}>{t._id || '-'}</td><td data-label="Name" className="px-2 py-1.5">{t.name || '-'}</td><td data-label="Time" className="px-2 py-1.5 tabular-nums">{fmtDate(t.timestamp || t._timestamp)}</td><td data-label="Fault" className="px-2 py-1.5 text-danger truncate max-w-[180px]">{t.fault ? (t.fault.message || JSON.stringify(t.fault)) : '-'}</td><td data-label="Action" className="px-2 py-1.5 text-right">{t._id && <button onClick={()=>deleteTask(t._id)} disabled={!canDanger} className="btn btn-outline btn-sm">Delete</button>}</td></tr>
                    )) : <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No tasks found for this device.</td></tr>}</tbody></table>
                  </div>
                  <div className="font-semibold text-sm mt-2">Local action history</div>
                  <div className="space-y-2 max-h-48 overflow-auto">{(local?.actions||[]).length ? (local.actions||[]).map((a:any)=>(<div key={a.id} className="p-2 rounded-lg border border-border text-xs"><div className="flex justify-between gap-2"><span className="font-semibold">{a.action}</span><span className="text-muted-foreground">{fmtDate(a.created_at)}</span></div><div className="text-muted-foreground">{a.status}{a.error_message ? ` • ${a.error_message}`:''}</div></div>)) : <div className="text-xs text-muted-foreground">No local actions recorded.</div>}</div>
                </div>
              )}

              {tab==='faults' && (
                <div className="space-y-3">
                  <div className="font-semibold text-sm flex items-center gap-2"><Bug className="w-4 h-4"/>Device Faults</div>
                  <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                    <table className="table table-hover text-[11px] mobile-card-table"><thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5">Fault ID</th><th className="px-2 py-1.5">Channel/Code</th><th className="px-2 py-1.5">Message</th><th className="px-2 py-1.5">Time</th><th className="px-2 py-1.5">Action</th></tr></thead>
                    <tbody>{faults.length ? faults.map((f:any)=>(
                      <tr key={f._id || JSON.stringify(f)} className="border-t border-border/60"><td data-label="Fault ID" className="px-2 py-1.5 font-mono truncate max-w-[160px]" title={f._id}>{f._id || '-'}</td><td data-label="Channel/Code" className="px-2 py-1.5">{f.channel || f.code || '-'}</td><td data-label="Message" className="px-2 py-1.5 text-danger truncate max-w-[220px]">{f.message || f.detail?.message || JSON.stringify(f.detail || f).slice(0,120)}</td><td data-label="Time" className="px-2 py-1.5 tabular-nums">{fmtDate(f.timestamp)}</td><td data-label="Action" className="px-2 py-1.5 text-right">{f._id && <button onClick={()=>deleteFault(f._id)} disabled={!canDanger} className="btn btn-outline btn-sm">Delete</button>}</td></tr>
                    )) : <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No faults reported for this device.</td></tr>}</tbody></table>
                  </div>
                </div>
              )}

              {tab==='catalog' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="rounded-xl border border-border p-3 lg:col-span-3 space-y-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><RotateCcw className="w-4 h-4"/>Auto-recovery after factory reset</div>
                    <p className="text-xs text-muted-foreground">Installs a GenieACS provision + preset: when a linked router informs GenieACS after a reset, IzanDesk automatically re-applies that customer&apos;s saved PPPoE credentials — the router heals itself, no visit and no phone call. {String(user?.role)==='SUPER_ADMIN' ? 'Super Admin only.' : ''}</p>
                    {String(user?.role)==='SUPER_ADMIN'
                      ? <button onClick={installAutoRecovery} disabled={busy==='Install auto-recovery'} className="btn btn-outline btn-sm">{busy==='Install auto-recovery' ? 'Installing…' : 'Install / update auto-recovery in GenieACS'}</button>
                      : <span className="text-xs text-muted-foreground">Only Super Admin can install this.</span>}
                  </div>
                  <div className="rounded-xl border border-border p-3"><div className="font-semibold text-sm flex items-center gap-2 mb-2"><FileCode2 className="w-4 h-4"/>Presets ({catalog.presets.length})</div><div className="space-y-1 max-h-72 overflow-auto text-xs">{catalog.presets.length ? catalog.presets.map((p:any,i:number)=><div key={p._id||i} className="p-2 rounded border border-border/60"><div className="font-medium">{p._id || p.name || '(preset)'}</div><div className="text-muted-foreground truncate">weight: {p.weight ?? '-'} • events: {Array.isArray(p.events)?p.events.join(', '):'-'}</div></div>) : <div className="text-muted-foreground">No presets or ACS not reachable.</div>}</div></div>
                  <div className="rounded-xl border border-border p-3"><div className="font-semibold text-sm flex items-center gap-2 mb-2"><Activity className="w-4 h-4"/>Provisions ({catalog.provisions.length})</div><div className="space-y-1 max-h-72 overflow-auto text-xs">{catalog.provisions.length ? catalog.provisions.map((p:any,i:number)=><div key={p._id||i} className="p-2 rounded border border-border/60 font-mono truncate" title={p._id}>{p._id || '(provision)'}</div>) : <div className="text-muted-foreground">No provisions or ACS not reachable.</div>}</div></div>
                  <div className="rounded-xl border border-border p-3"><div className="font-semibold text-sm flex items-center gap-2 mb-2"><Database className="w-4 h-4"/>Files ({catalog.files.length})</div><div className="space-y-1 max-h-72 overflow-auto text-xs">{catalog.files.length ? catalog.files.map((f:any,i:number)=><div key={f._id||i} className="p-2 rounded border border-border/60"><div className="font-medium truncate" title={f._id || f.filename}>{f.filename || f._id || '(file)'}</div><div className="text-muted-foreground truncate">{f.metadata?.fileType || f['metadata.fileType'] || ''} {f.length ? `• ${f.length} bytes` : ''}</div></div>) : <div className="text-muted-foreground">No files or ACS not reachable.</div>}</div></div>
                  <div className="lg:col-span-3 text-xs text-muted-foreground">Presets/provisions/files are managed by GenieACS. IzanDesk surfaces them for visibility; create/edit advanced provisioning logic in GenieACS UI/config for your CPE fleet (including Tenda/vendor-specific parameter models).</div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone={confirmAction?.tone || 'danger'} confirmLabel="Confirm" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
