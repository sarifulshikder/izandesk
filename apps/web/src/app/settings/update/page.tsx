'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';

export default function SystemUpdatePage() {
  const { token } = useAuth();
  const [status, setStatus] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    try {
      const s = await apiFetch<any>('/api/system/update', {}, token);
      setStatus(s);
      if (s?.bundle_url_default) setUrl(current => current.trim() ? current : String(s.bundle_url_default));
    }
    catch (e: any) { setErr(e?.message || 'Failed to load update status'); }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const apply = async () => {
    if (!token || !url.trim()) { setErr('Bundle URL is required'); return; }
    if (!confirm('Apply this update bundle and restart services?')) return;
    setApplying(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/system/update/apply', { method: 'POST', body: JSON.stringify({ url: url.trim() }) }, token);
      setMsg(r?.message || 'Update applied. Services restarting...');
    } catch (e: any) { setErr(e?.message || 'Update failed'); }
    finally { setApplying(false); }
  };

  return (
    <div className="p-4 max-w-3xl space-y-4 text-foreground">
      <div>
        <h1 className="text-xl font-semibold">System Update</h1>
        <p className="text-sm text-muted-foreground">Router appliance self-update (app bundle). Image/base updates remain manual.</p>
      </div>

      {err && <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300 text-sm">{err}</div>}
      {msg && <div className="p-3 rounded-lg border border-green-200 bg-green-50 text-green-700 dark:border-green-900/50 dark:bg-green-950/30 dark:text-green-300 text-sm">{msg}</div>}

      <div className="card p-4 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div className="font-medium">Current version</div>
          <button className="btn btn-outline" onClick={load} disabled={loading}>{loading ? 'Checking...' : 'Refresh'}</button>
        </div>
        {status ? (
          <div className="text-sm space-y-1">
            <div><span className="text-muted-foreground">Status:</span> {status.update_state === 'latest' ? <span className="text-green-600 dark:text-green-400 font-medium">Latest version</span> : status.update_state === 'update_available' ? <span className="text-amber-600 dark:text-amber-400 font-medium">Update available (bundle ready)</span> : status.update_state === 'bundle_building' ? <span className="text-amber-600 dark:text-amber-400 font-medium">New commit pushed — bundle is building (~1-2 min)</span> : <span className="text-muted-foreground">Version unknown</span>}</div>
            <div><span className="text-muted-foreground">Version:</span> {status.version || '-'}</div>
            <div><span className="text-muted-foreground">Current commit:</span> <span className="font-mono text-xs break-all">{status.current_commit || '-'}</span></div>
            <div><span className="text-muted-foreground">Repo:</span> {status.repo}</div>
            <div><span className="text-muted-foreground">Self-update available:</span> {status.can_self_update ? 'Yes (router appliance)' : 'No (not appliance mode)'}</div>
            <div className="pt-2">
              <div className="text-muted-foreground">Latest GitHub commit ({status.latest?.sha ? 'master' : 'unknown'}):</div>
              {status.latest ? (
                <div className="font-mono text-xs break-all text-foreground/90">{status.latest.sha} — {status.latest.message} ({status.latest.date || ''})</div>
              ) : (
                <div className="text-xs text-amber-600 dark:text-amber-400">{status.latest_error || 'Not available'}</div>
              )}
            </div>
            <div className="pt-2">
              <div className="text-muted-foreground">Latest built bundle:</div>
              {status.bundle_release?.bundle_commit ? (
                <div className="font-mono text-xs break-all text-foreground/90">
                  {status.bundle_release.bundle_commit} {status.bundle_matches_latest ? <span className="text-green-600 dark:text-green-400">(matches latest commit)</span> : <span className="text-amber-600 dark:text-amber-400">(building / not ready yet)</span>}
                  {status.bundle_release.published_at ? <span className="text-muted-foreground"> — {status.bundle_release.published_at}</span> : null}
                </div>
              ) : (
                <div className="text-xs text-amber-600 dark:text-amber-400">{status.bundle_release_error || 'Not available'}</div>
              )}
            </div>
          </div>
        ) : <div className="text-sm text-muted-foreground">Loading...</div>}
      </div>

      <div className="card p-4 space-y-3">
        <div className="font-medium">Apply update bundle</div>
        <p className="text-sm text-muted-foreground">Paste a prebuilt app bundle <code className="px-1 py-0.5 rounded bg-muted text-foreground">.tar.gz</code> URL (contains the IzanDesk app tree). The bundle is extracted over <code className="px-1 py-0.5 rounded bg-muted text-foreground">/app</code> (node_modules preserved), then <code className="px-1 py-0.5 rounded bg-muted text-foreground">api/web/caddy</code> restart.</p>
        <input className="form-control w-full" placeholder="https://.../izandesk-app-bundle.tar.gz" value={url} onChange={e => setUrl(e.target.value)} />
        <button className="btn btn-primary" onClick={apply} disabled={applying || !url.trim()}>{applying ? 'Applying...' : 'Apply Update'}</button>
      </div>
    </div>
  );
}
