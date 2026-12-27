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
    <div className="space-y-3 max-w-3xl text-foreground">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Platform · Appliance lifecycle</span>
          <h1 className="page-title">System Update</h1>
          <p className="page-subtitle">Self-update the application bundle. Container base images remain manually controlled.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-outline btn-sm" onClick={load} disabled={loading}>{loading ? 'Checking…' : 'Check again'}</button>
        </div>
      </div>

      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="card overflow-hidden">
        <div className="card-header">
          <div className="card-title">Current version</div>
          {status?.update_state === 'latest' && <span className="badge badge-success">Up to date</span>}
          {status?.update_state === 'update_available' && <span className="badge badge-warning">Update ready</span>}
          {status?.update_state === 'bundle_building' && <span className="badge badge-info">Building bundle</span>}
        </div>
        <div className="card-body">
        {status ? (
          <div className="text-xs space-y-2">
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2"><span className="text-muted-foreground">Status</span><span className="font-semibold">{status.update_state === 'latest' ? <span className="text-success">Latest version</span> : status.update_state === 'update_available' ? <span className="text-warning">Update available (bundle ready)</span> : status.update_state === 'bundle_building' ? <span className="text-warning">New commit pushed — bundle building (~1–2 min)</span> : <span className="text-muted-foreground">Version unknown</span>}</span></div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2"><span className="text-muted-foreground">Version</span><span className="font-mono font-semibold">{status.version || '-'}</span></div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2"><span className="text-muted-foreground">Current commit</span><span className="font-mono break-all text-right">{status.current_commit || '-'}</span></div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2"><span className="text-muted-foreground">Repository</span><span className="font-mono">{status.repo}</span></div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2"><span className="text-muted-foreground">Self-update</span><span className="font-semibold">{status.can_self_update ? 'Enabled (appliance mode)' : 'Disabled'}</span></div>
            <div className="pt-1">
              <div className="text-muted-foreground mb-1">Latest GitHub commit ({status.latest?.sha ? 'master' : 'unknown'})</div>
              {status.latest ? (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-[11px] break-all">{status.latest.sha} — {status.latest.message} ({status.latest.date || ''})</div>
              ) : (
                <div className="text-[11px] text-warning">{status.latest_error || 'Not available'}</div>
              )}
            </div>
            <div className="pt-1">
              <div className="text-muted-foreground mb-1">Latest built bundle</div>
              {status.bundle_release?.bundle_commit ? (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-[11px] break-all">
                  {status.bundle_release.bundle_commit} {status.bundle_matches_latest ? <span className="text-success">(matches latest)</span> : <span className="text-warning">(building / pending)</span>}
                  {status.bundle_release.published_at ? <span className="text-muted-foreground"> — {status.bundle_release.published_at}</span> : null}
                </div>
              ) : (
                <div className="text-[11px] text-warning">{status.bundle_release_error || 'Not available'}</div>
              )}
            </div>
          </div>
        ) : <div className="text-xs text-muted-foreground">Loading…</div>}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="card-header"><div className="card-title">Apply update bundle</div></div>
        <div className="card-body space-y-3">
          <p className="text-xs text-muted-foreground leading-relaxed">Paste a prebuilt app bundle <code className="px-1 py-0.5 rounded bg-muted font-mono text-[11px] text-foreground">.tar.gz</code> URL. Files are extracted over <code className="px-1 py-0.5 rounded bg-muted font-mono text-[11px] text-foreground">/app</code> with dependencies preserved, then <code className="px-1 py-0.5 rounded bg-muted font-mono text-[11px] text-foreground">api/web/caddy</code> restart.</p>
          <input className="form-control w-full" placeholder="https://.../izandesk-app-bundle.tar.gz" value={url} onChange={e => setUrl(e.target.value)} />
          <button className="btn btn-primary" onClick={apply} disabled={applying || !url.trim()}>{applying ? 'Applying…' : 'Apply Update'}</button>
        </div>
      </div>
    </div>
  );
}
