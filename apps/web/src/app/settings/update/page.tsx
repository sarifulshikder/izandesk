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
    <div className="p-4 max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">System Update</h1>
        <p className="text-sm text-gray-500">Router appliance self-update (app bundle). Image/base updates remain manual.</p>
      </div>

      {err && <div className="p-3 rounded bg-red-50 text-red-700 text-sm">{err}</div>}
      {msg && <div className="p-3 rounded bg-green-50 text-green-700 text-sm">{msg}</div>}

      <div className="border rounded p-4 space-y-2 bg-white">
        <div className="flex items-center justify-between">
          <div className="font-medium">Current version</div>
          <button className="btn" onClick={load} disabled={loading}>{loading ? 'Checking...' : 'Refresh'}</button>
        </div>
        {status ? (
          <div className="text-sm space-y-1">
            <div><span className="text-gray-500">Status:</span> {status.update_state === 'latest' ? <span className="text-green-700 font-medium">Latest version</span> : status.update_state === 'update_available' ? <span className="text-amber-700 font-medium">Update available</span> : <span className="text-gray-600">Version unknown</span>}</div>
            <div><span className="text-gray-500">Version:</span> {status.version || '-'}</div>
            <div><span className="text-gray-500">Current commit:</span> <span className="font-mono text-xs">{status.current_commit || '-'}</span></div>
            <div><span className="text-gray-500">Repo:</span> {status.repo}</div>
            <div><span className="text-gray-500">Self-update available:</span> {status.can_self_update ? 'Yes (router appliance)' : 'No (not appliance mode)'}</div>
            <div className="pt-2">
              <div className="text-gray-500">Latest GitHub commit ({status.latest?.sha ? 'master' : 'unknown'}):</div>
              {status.latest ? (
                <div className="font-mono text-xs break-all">{status.latest.sha} — {status.latest.message} ({status.latest.date || ''})</div>
              ) : (
                <div className="text-xs text-amber-700">{status.latest_error || 'Not available'}</div>
              )}
            </div>
          </div>
        ) : <div className="text-sm text-gray-500">Loading...</div>}
      </div>

      <div className="border rounded p-4 space-y-3 bg-white">
        <div className="font-medium">Apply update bundle</div>
        <p className="text-sm text-gray-500">Paste a prebuilt app bundle <code>.tar.gz</code> URL (contains the IzanDesk app tree). The bundle is extracted over <code>/app</code> (node_modules preserved), then <code>api/web/caddy</code> restart.</p>
        <input className="input w-full" placeholder="https://.../izandesk-app-bundle.tar.gz" value={url} onChange={e => setUrl(e.target.value)} />
        <button className="btn btn-primary" onClick={apply} disabled={applying || !url.trim()}>{applying ? 'Applying...' : 'Apply Update'}</button>
      </div>
    </div>
  );
}
