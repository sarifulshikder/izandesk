'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { formatMoney, useCurrencySymbol } from '@/lib/hotspot';
import { Settings, RefreshCw, CloudDownload, Globe2, ExternalLink } from 'lucide-react';
import { ErrorState } from '@/components/ui/state-panels';

/** Captive-portal info + hotspot template provisioning.
 *  The template files (login/rlogin/status/...) live in izandesk and are pushed
 *  to the router over WireGuard; the router serves them to joining phones. */
export default function HotspotPortal() {
  const { token, user } = useAuth();
  const [info, setInfo] = useState<any>(null);
  const [tpl, setTpl] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [infoErr, setInfoErr] = useState<string | null>(null);
  const [tplErr, setTplErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [syncFailures, setSyncFailures] = useState<Array<{ name: string; error: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const canManage = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role));
  const currency = useCurrencySymbol();

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setErr(null);
    try {
      const [iRes, tRes] = await Promise.allSettled([
        apiFetch<any>('/api/hotspot/portal-info', {}, token),
        apiFetch<any>('/api/hotspot/template-status', {}, token),
      ]);
      const errors: string[] = [];
      if (iRes.status === 'fulfilled') { setInfo(iRes.value); setInfoErr(null); }
      else { setInfo(null); const m = iRes.reason?.message || 'Could not load portal info'; setInfoErr(m); errors.push(`Portal info: ${m}`); }
      if (tRes.status === 'fulfilled') { setTpl(tRes.value); setTplErr(null); }
      else { setTpl(null); const m = tRes.reason?.message || 'Could not load template status'; setTplErr(m); errors.push(`Template status: ${m}`); }
      setErr(errors.length ? errors.join(' · ') : null);
    } finally { setLoading(false); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const sync = async (force = false) => {
    if (!token || syncing) return;
    setSyncing(true); setErr(null); setMsg(null); setSyncFailures([]);
    try {
      const r = await apiFetch<any>('/api/hotspot/template-sync', { method: 'POST', body: JSON.stringify({ force }) }, token);
      const results: any[] = Array.isArray(r.results) ? r.results : [];
      const fetched = results.filter((x) => x.status === 'fetched').length;
      const skipped = results.filter((x) => x.status === 'skipped').length;
      const failed = results.filter((x) => x.status === 'failed' || x.status === 'aborted');
      setSyncFailures(failed.map((f) => ({ name: String(f.name || 'unknown file'), error: String(f.error || f.status || 'sync failed') })));
      setMsg(`Template sync: ${fetched} fetched, ${skipped} up-to-date, ${failed.length} failed.`);
      await load();
    } catch (e: any) { setErr(e?.message || 'Template sync failed'); }
    finally { setSyncing(false); }
  };

  const portal = info?.portal || {};
  const files: any[] = tpl?.files || [];
  const outOfSync = files.filter((f) => !f.in_sync).length;
  const syncBusy = syncing || !!tpl?.syncing;

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot · Portal setup</span>
          <h1 className="page-title"><span className="page-title-icon"><Settings /></span>Portal &amp; Template</h1>
          <p className="page-subtitle">Captive-portal endpoints, package availability, and MikroTik hotspot login template sync/provisioning for joining devices.</p>
        </div>
        <div className="page-actions">
          {canManage && <button type="button" onClick={() => void sync(false)} disabled={syncBusy} className="btn btn-primary">{syncBusy ? <><RefreshCw className="w-4 h-4 animate-spin" /> Syncing…</> : <><CloudDownload className="w-4 h-4" /> Sync template</>}</button>}
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh</button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}
      {syncFailures.length > 0 && (
        <div className="alert alert-danger text-xs" role="alert">
          <div className="font-semibold mb-1">Template files that failed to sync</div>
          <ul className="list-disc pl-4 space-y-0.5">
            {syncFailures.map((f) => <li key={f.name}><span className="font-mono">{f.name}</span>: {f.error}</li>)}
          </ul>
        </div>
      )}
      {canManage && outOfSync > 0 && !syncFailures.length && (
        <div className="text-xs text-muted-foreground">{outOfSync} template file(s) differ from the router — use Sync template or Force re-push all.</div>
      )}
      {!canManage && <div className="text-xs text-muted-foreground">Template syncing changes the router; it requires a Super Admin or Network Engineer account.</div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
        <div className="card p-4 space-y-2">
          <h2 className="font-bold flex items-center gap-2"><Globe2 className="w-4 h-4 text-primary" /> Portal endpoints</h2>
          {infoErr && <div className="alert alert-danger text-xs" role="alert">{infoErr}</div>}
          <div className="text-[11px]">
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr] gap-1 sm:gap-3 px-3 py-2 border-b border-border/50"><span className="text-muted-foreground">Sign-in page</span><span className="font-mono break-all">{loading && !info ? '…' : portal.captive_login || '—'}</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr] gap-1 sm:gap-3 px-3 py-2 border-b border-border/50"><span className="text-muted-foreground">Gateway callback</span><span className="font-mono break-all">{loading && !info ? '…' : portal.callback || '—'}</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr] gap-1 sm:gap-3 px-3 py-2 border-b border-border/50"><span className="text-muted-foreground">Walled-garden portal</span><span className="font-mono break-all">{loading && !info ? '…' : portal.login_url || '—'}</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr] gap-1 sm:gap-3 px-3 py-2 border-b border-border/50"><span className="text-muted-foreground">Package profile</span><span className="font-mono">{loading && !info ? '…' : portal.package_profile || '—'}</span></div>
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr] gap-1 sm:gap-3 px-3 py-2"><span className="text-muted-foreground">Template fetch base</span><span className="font-mono break-all">{info?.gateway?.fetch_base || '—'} <span className="text-muted-foreground">(via WireGuard hub → izandesk-web)</span></span></div>
          </div>
          <a href="/hotspot-login" target="_blank" rel="noreferrer" className="btn btn-outline btn-sm mt-1"><ExternalLink className="w-3.5 h-3.5" /> Open sign-in page</a>
          {portal.packages_error && <div className="alert alert-warning text-xs" role="alert">{portal.packages_error}</div>}
          {(portal.packages || []).length > 0 && (
            <div className="pt-2">
              <div className="text-xs font-semibold text-muted-foreground mb-1">Sellable packages (Buy tab)</div>
              <div className="flex flex-wrap gap-1.5">
                {portal.packages.map((p: any) => <span key={p.id} className="badge badge-info">{formatMoney(p.price, currency)} · {p.name} · {p.validity}</span>)}
              </div>
            </div>
          )}
        </div>

        <div className="card p-4 space-y-2">
          <h2 className="font-bold flex items-center gap-2">Template files
            {tplErr ? null : outOfSync > 0 ? <span className="badge badge-warning">{outOfSync} out of sync</span> : files.length ? <span className="badge badge-success">in sync</span> : null}
          </h2>
          {tplErr && <div className="alert alert-danger text-xs" role="alert">{tplErr}</div>}
          <div className="text-xs text-muted-foreground">
            Router dir: <span className="font-mono">{tpl?.router_dir || '—'}</span> · server: <span className="font-mono">{tpl?.server || '—'}</span>
            {tpl?.router_error ? <span className="text-danger"> · router read error: {tpl.router_error}</span> : null}
          </div>
          <div className="table-wrap overflow-auto max-h-[420px]" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover text-[11px] mobile-card-table">
              <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground"><tr><th className="text-left px-3 py-2">File</th><th className="text-right px-3 py-2">Local</th><th className="text-right px-3 py-2">Router</th><th className="text-left px-3 py-2">State</th></tr></thead>
              <tbody>
                {loading && !tpl && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted-foreground">Loading template files…</td></tr>}
                {files.map((f) => (
                  <tr key={f.name} className="border-b border-border/50">
                    <td data-label="File" className="px-3 py-1.5 font-mono">{f.name}</td>
                    <td data-label="Local" className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{f.local_size}B</td>
                    <td data-label="Router" className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{f.router_size === null ? '—' : f.router_size + 'B'}</td>
                    <td data-label="State" className="px-3 py-1.5">{f.in_sync ? <span className="badge badge-success">ok</span> : <span className="badge badge-warning">{f.router_size === null ? 'missing' : 'stale'}</span>}</td>
                  </tr>
                ))}
                {!loading && !files.length && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted-foreground">No template files found on the izandesk server.</td></tr>}
              </tbody>
            </table>
          </div>
          {canManage && (
            <button type="button" onClick={() => void sync(true)} disabled={syncBusy} className="btn btn-outline btn-sm">
              <CloudDownload className="w-3.5 h-3.5" /> {syncBusy ? 'Syncing…' : 'Force re-push all'}
            </button>
          )}
          <div className="text-xs text-muted-foreground pt-1">If the router is reset or a new hotspot server is added, press “Sync template” — izandesk pushes the full page set (rlogin.html triggers the phone sign-in popup, plus css/, img/ and xml/ assets) over WireGuard automatically.</div>
        </div>
      </div>
    </div>
  );
}
