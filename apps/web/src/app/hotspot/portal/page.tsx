'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { Settings, RefreshCw, CloudDownload, Globe2, ExternalLink } from 'lucide-react';

/** Captive-portal info + hotspot template provisioning.
 *  The template files (login/rlogin/status/...) live in izandesk and are pushed
 *  to the router over WireGuard; the router serves them to joining phones. */
export default function HotspotPortal() {
  const { token, user } = useAuth();
  const [info, setInfo] = useState<any>(null);
  const [tpl, setTpl] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setErr(null);
    try {
      const [i, t] = await Promise.all([
        apiFetch<any>('/api/hotspot/portal-info', {}, token).catch(() => null),
        apiFetch<any>('/api/hotspot/template-status', {}, token).catch(() => null),
      ]);
      setInfo(i); setTpl(t);
    } catch (e: any) { setErr(e.message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const sync = async (force = false) => {
    if (!token || syncing) return;
    setSyncing(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/hotspot/template-sync', { method: 'POST', body: JSON.stringify({ force }) }, token);
      const fetched = (r.results || []).filter((x: any) => x.status === 'fetched').length;
      const skipped = (r.results || []).filter((x: any) => x.status === 'skipped').length;
      const failed = (r.results || []).filter((x: any) => x.status === 'failed' || x.status === 'aborted').length;
      setMsg(`Template sync: ${fetched} fetched, ${skipped} up-to-date, ${failed} failed.`);
      await load();
    } catch (e: any) { setErr(e.message); } finally { setSyncing(false); }
  };

  const portal = info?.portal || {};
  const files: any[] = tpl?.files || [];
  const outOfSync = files.filter((f) => !f.in_sync).length;

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Hotspot</span>
          <h1 className="page-title"><span className="page-title-icon"><Settings /></span>Portal &amp; Template</h1>
          <p className="page-subtitle">Captive-portal endpoints, sellable packages and the MikroTik hotspot template provisioning (login pages served to joining phones).</p>
        </div>
        <div className="page-actions">
          {canManage && <button onClick={() => sync(false)} disabled={syncing} className="btn btn-primary">{syncing ? <><RefreshCw className="w-4 h-4 animate-spin" /> Syncing…</> : <><CloudDownload className="w-4 h-4" /> Sync template</>}</button>}
          <button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4" /> Refresh</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <div className="card p-4 space-y-2">
          <h2 className="font-bold flex items-center gap-2"><Globe2 className="w-4 h-4 text-primary" /> Portal endpoints</h2>
          <table className="table text-[11px]">
            <tbody>
              <tr className="border-b border-border/50"><td className="px-3 py-2 text-muted-foreground">Sign-in page</td><td className="px-3 py-2 font-mono break-all">{portal.captive_login || '—'}</td></tr>
              <tr className="border-b border-border/50"><td className="px-3 py-2 text-muted-foreground">Gateway callback</td><td className="px-3 py-2 font-mono break-all">{portal.callback || '—'}</td></tr>
              <tr className="border-b border-border/50"><td className="px-3 py-2 text-muted-foreground">Walled-garden portal</td><td className="px-3 py-2 font-mono break-all">{portal.login_url || '—'}</td></tr>
              <tr className="border-b border-border/50"><td className="px-3 py-2 text-muted-foreground">Package profile</td><td className="px-3 py-2 font-mono">{portal.package_profile || '—'}</td></tr>
              <tr><td className="px-3 py-2 text-muted-foreground">Template fetch base</td><td className="px-3 py-2 font-mono break-all">{info?.gateway?.fetch_base || '—'} <span className="text-muted-foreground">(via WireGuard hub → izandesk-web)</span></td></tr>
            </tbody>
          </table>
          <a href="/hotspot-login" target="_blank" rel="noreferrer" className="btn btn-outline btn-sm mt-1"><ExternalLink className="w-3.5 h-3.5" /> Open sign-in page</a>
          {(portal.packages || []).length > 0 && (
            <div className="pt-2">
              <div className="text-xs font-semibold text-muted-foreground mb-1">Sellable packages (Buy tab)</div>
              <div className="flex flex-wrap gap-1.5">
                {portal.packages.map((p: any) => <span key={p.id} className="badge badge-info">৳{p.price} · {p.name} · {p.validity}</span>)}
              </div>
            </div>
          )}
        </div>

        <div className="card p-4 space-y-2">
          <h2 className="font-bold flex items-center gap-2">Template files
            {outOfSync > 0 ? <span className="badge badge-warning">{outOfSync} out of sync</span> : <span className="badge badge-success">in sync</span>}
          </h2>
          <div className="text-xs text-muted-foreground">
            Router dir: <span className="font-mono">{tpl?.router_dir || '—'}</span> · server: <span className="font-mono">{tpl?.server || '—'}</span>
            {tpl?.router_error ? <span className="text-red-500"> · router read error: {tpl.router_error}</span> : null}
          </div>
          <div className="table-wrap overflow-auto max-h-[420px]">
            <table className="table table-hover text-[11px]">
              <thead className="sticky top-0 z-10 bg-muted/40 uppercase text-muted-foreground"><tr><th className="text-left px-3 py-2">File</th><th className="text-right px-3 py-2">Local</th><th className="text-right px-3 py-2">Router</th><th className="text-left px-3 py-2">State</th></tr></thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.name} className="border-b border-border/50">
                    <td className="px-3 py-1.5 font-mono">{f.name}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{f.local_size}B</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{f.router_size === null ? '—' : f.router_size + 'B'}</td>
                    <td className="px-3 py-1.5">{f.in_sync ? <span className="badge badge-success">ok</span> : <span className="badge badge-warning">{f.router_size === null ? 'missing' : 'stale'}</span>}</td>
                  </tr>
                ))}
                {!files.length && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted-foreground">No template files found on the izandesk server.</td></tr>}
              </tbody>
            </table>
          </div>
          {canManage && outOfSync > 0 && (
            <button onClick={() => sync(true)} disabled={syncing} className="btn btn-outline btn-sm"><CloudDownload className="w-3.5 h-3.5" /> Force re-push all</button>
          )}
          <div className="text-xs text-muted-foreground pt-1">If the router is reset or a new hotspot server is added, press “Sync template” — izandesk pushes the full page set (rlogin.html triggers the phone sign-in popup) over WireGuard automatically.</div>
        </div>
      </div>
    </div>
  );
}
