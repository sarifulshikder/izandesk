'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { AlertTriangle, ArrowRight, Database, FileSpreadsheet, Play, RefreshCw, RotateCcw, Upload, XCircle } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

type AnyObj = Record<string, any>;

const actionBadge: Record<string, string> = {
  CREATE: 'badge badge-success',
  UPDATE: 'badge badge-info',
  SKIP: 'badge badge-secondary',
  ERROR: 'badge badge-danger',
  PENDING: 'badge badge-secondary',
};

/**
 * Migration workbench: upload a competitor export, map it with a preset,
 * dry-run it, then commit or roll back a persisted batch.
 */
export default function MigrationPage() {
  const { token } = useAuth();
  const [sources, setSources] = useState<AnyObj[]>([]);
  const [packages, setPackages] = useState<AnyObj[]>([]);
  const [areas, setAreas] = useState<AnyObj[]>([]);
  const [resellers, setResellers] = useState<AnyObj[]>([]);
  const [batches, setBatches] = useState<AnyObj[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState('GENERIC');
  const [options, setOptions] = useState<AnyObj>({ update_existing: false, strict_refs: false, default_package: '', default_area: '', default_reseller: '' });
  const [detected, setDetected] = useState<AnyObj | null>(null);
  const [preview, setPreview] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);

  const loadRefs = useCallback(async () => {
    if (!token) return;
    const [s, p, a, r] = await Promise.allSettled([
      apiFetch<any>('/api/migration/sources', {}, token),
      apiFetch<any>('/api/subscribers/packages/catalog', {}, token),
      apiFetch<any>('/api/topology/areas', {}, token),
      apiFetch<any>('/api/resellers', {}, token),
    ]);
    if (s.status === 'fulfilled') setSources(s.value.sources || []);
    if (p.status === 'fulfilled') setPackages(p.value.data || []);
    if (a.status === 'fulfilled') setAreas(a.value.data || []);
    if (r.status === 'fulfilled') setResellers(r.value.data || []);
  }, [token]);

  const loadBatches = useCallback(async () => {
    if (!token) return;
    try { const r = await apiFetch<any>('/api/migration/batches', {}, token); setBatches(r.data || []); }
    catch (e: any) { setError(e.message); }
  }, [token]);

  useEffect(() => { loadRefs(); loadBatches(); }, [loadRefs, loadBatches]);

  const upload = async (kind: 'detect' | 'preview') => {
    if (!token || !file) { setError('Choose a CSV/XLSX file first.'); return; }
    setBusy(kind); setError(null); setMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('source', source);
      for (const [k, v] of Object.entries(options)) fd.append(k, String(v ?? ''));
      const res = await fetch(`${getApiBaseUrl()}/api/migration/${kind}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || `Request failed: ${res.status}`);
      if (kind === 'detect') { setDetected(body); setPreview(null); setMsg(`Detected layout: ${body.detected_source} (${body.rows} rows, ${body.headers?.length || 0} columns).`); }
      else { setPreview(body); setMsg(`Dry run stored as batch ${String(body.batch?.id || '').slice(0, 8)}… Nothing has been written to subscribers yet.`); await loadBatches(); }
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const openBatch = async (id: string) => {
    if (!token) return;
    setBusy('open-' + id); setError(null);
    try {
      const r = await apiFetch<any>(`/api/migration/batches/${id}`, {}, token);
      setPreview({ batch: r.batch, rows: r.rows, summary: r.batch.summary });
      setDetected(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const commit = async (id: string) => {
    if (!token) return;
    setConfirmAction({ title:'Commit migration batch?', message:'Commit this batch? Subscribers will be created/updated.', onConfirm: () => { void (async () => {
      setBusy('commit-' + id); setError(null); setMsg(null);
      try {
        const r = await apiFetch<any>(`/api/migration/batches/${id}/commit`, { method: 'POST', body: JSON.stringify({}) }, token);
        setMsg(`Commit ${r.status}: ${r.created} created, ${r.updated} updated, ${r.failed} failed.`);
        await loadBatches();
        await openBatch(id);
      } catch (e: any) { setError(e.message); } finally { setBusy(null); }
    })(); } });
  };

  const rollback = async (id: string) => {
    if (!token) return;
    setConfirmAction({ title:'Rollback migration batch?', message:'Roll back subscribers created by this batch? Rows with invoices/payments/etc. are kept.', onConfirm: () => { void (async () => {
      setBusy('rollback-' + id); setError(null); setMsg(null);
      try {
        const r = await apiFetch<any>(`/api/migration/batches/${id}/rollback`, { method: 'POST', body: JSON.stringify({}) }, token);
        setMsg(`Rollback ${r.status}: ${r.deleted} deleted, ${r.skipped} kept (dependent records).`);
        await loadBatches();
        await openBatch(id);
      } catch (e: any) { setError(e.message); } finally { setBusy(null); }
    })(); } });
  };

  const summary = preview?.summary || {};
  const rows: AnyObj[] = preview?.rows || [];
  const canCommit = preview?.batch?.status === 'PREVIEWED';
  const canRollback = ['COMMITTED', 'PARTIAL', 'ROLLBACK_PARTIAL'].includes(String(preview?.batch?.status || ''));

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Data · Migration</span>
          <h1 className="page-title"><span className="page-title-icon"><Database /></span>Subscriber Migration</h1>
          <p className="page-subtitle">Import subscribers from another ISP platform with a dry-run first. Previews are stored so you commit exactly what you reviewed, and created records can be rolled back.</p>
        </div>
        <div className="page-actions">
          <AutomationShortcut compact category="subscribers" label="Automation" />
          <button onClick={loadBatches} className="btn btn-outline"><RefreshCw className="w-4 h-4" />Refresh batches</button>
        </div>
      </div>

      <div className="card p-3">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
          {[
            { n: 1, label: 'Upload file', ok: !!file || !!detected },
            { n: 2, label: 'Map & defaults', ok: !!detected || !!preview },
            { n: 3, label: 'Dry-run validation', ok: !!preview },
            { n: 4, label: 'Commit / Rollback', ok: ['COMMITTED','ROLLED_BACK','PARTIAL'].includes(String(preview?.batch?.status || '').toUpperCase()) },
          ].map((st) => (
            <div key={st.n} className={`rounded-lg border p-2 ${st.ok ? 'border-success/40 bg-success/5' : 'border-border bg-muted/20'}`}>
              <div className="font-semibold">Step {st.n}</div>
              <div className="text-muted-foreground">{st.label}</div>
            </div>
          ))}
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => { void loadBatches(); void loadRefs(); }} retryLabel="Retry" />}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="card p-4 space-y-4">
        <h2 className="font-bold flex items-center gap-2"><Upload className="w-4 h-4 text-primary" />1. Upload &amp; map</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="form-label">Export file (CSV / XLSX)</label>
            <input type="file" accept=".csv,.xls,.xlsx" onChange={e => { setFile(e.target.files?.[0] || null); setDetected(null); setPreview(null); }} className="form-control" />
          </div>
          <div>
            <label className="form-label">Source preset</label>
            <select className="form-control" value={source} onChange={e => setSource(e.target.value)}>
              {sources.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label">Default package (fallback)</label>
            <select className="form-control" value={options.default_package} onChange={e => setOptions((o: AnyObj) => ({ ...o, default_package: e.target.value }))}>
              <option value="">None (missing package = row error)</option>
              {packages.map((p: AnyObj) => <option key={p.id} value={p.name}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label">Default area</label>
            <select className="form-control" value={options.default_area} onChange={e => setOptions((o: AnyObj) => ({ ...o, default_area: e.target.value }))}>
              <option value="">Leave unassigned</option>
              {areas.map((a: AnyObj) => <option key={a.id} value={a.name}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label">Default reseller</label>
            <select className="form-control" value={options.default_reseller} onChange={e => setOptions((o: AnyObj) => ({ ...o, default_reseller: e.target.value }))}>
              <option value="">Leave unassigned</option>
              {resellers.map((r: AnyObj) => <option key={r.id} value={r.name}>{r.name}</option>)}
            </select>
          </div>
          <div className="space-y-2 pt-5 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!options.update_existing} onChange={e => setOptions((o: AnyObj) => ({ ...o, update_existing: e.target.checked }))} />Update existing subscribers (by username/client code)</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!options.strict_refs} onChange={e => setOptions((o: AnyObj) => ({ ...o, strict_refs: e.target.checked }))} />Strict references (unknown area/zone/router is an error)</label>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => upload('detect')} disabled={!file || busy === 'detect'} className="btn btn-outline"><FileSpreadsheet className="w-4 h-4" />{busy === 'detect' ? 'Detecting…' : 'Detect columns'}</button>
          <button onClick={() => upload('preview')} disabled={!file || busy === 'preview'} className="btn btn-primary"><Play className="w-4 h-4" />{busy === 'preview' ? 'Building dry run…' : 'Preview (dry run)'}</button>
        </div>
        {detected && (
          <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs space-y-2">
            <div><b>{detected.file_name}</b> · {detected.rows} rows · detected <b>{detected.detected_source}</b></div>
            <div className="text-muted-foreground">Columns: {(detected.headers || []).join(', ')}</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {(detected.sample || []).map((s: AnyObj, i: number) => (
                <div key={i} className="rounded border border-border p-2">
                  <div className="text-muted-foreground mb-1">Row {i + 2}</div>
                  {Object.entries(s.mapped || {}).map(([k, v]) => <div key={k}><span className="text-muted-foreground">{k}:</span> {String(v)}</div>)}
                  {!!(s.unmappedColumns || []).length && <div className="text-warning mt-1">unmapped: {s.unmappedColumns.join(', ')}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {preview && (
        <div className="card overflow-hidden">
          <div className="p-4 flex flex-wrap items-center gap-2 border-b border-border">
            <h2 className="font-bold flex items-center gap-2 mr-2"><Database className="w-4 h-4 text-primary" />2. Review dry run</h2>
            <span className="badge badge-secondary">batch {String(preview.batch?.id || '').slice(0, 8)}…</span>
            <span className="badge badge-info">{preview.batch?.source}</span>
            <span className="badge badge-secondary">{summary.total ?? rows.length} rows</span>
            <span className="badge badge-success">{summary.CREATE ?? 0} create</span>
            <span className="badge badge-info">{summary.UPDATE ?? 0} update</span>
            <span className="badge badge-secondary">{summary.SKIP ?? 0} skip</span>
            <span className={`badge ${summary.ERROR ? 'badge-danger' : 'badge-success'}`}>{summary.ERROR ?? 0} error</span>
            <span className="badge badge-warning">{summary.warnings ?? 0} with warnings</span>
            <span className={`badge ${preview.batch?.status === 'COMMITTED' ? 'badge-success' : preview.batch?.status === 'PARTIAL' || preview.batch?.status === 'ROLLBACK_PARTIAL' ? 'badge-warning' : preview.batch?.status === 'ROLLED_BACK' ? 'badge-secondary' : 'badge-info'}`}>{preview.batch?.status}</span>
            <div className="ml-auto flex gap-2">
              {canCommit && <button onClick={() => commit(preview.batch.id)} disabled={!!busy} className="btn btn-primary"><ArrowRight className="w-4 h-4" />{busy === 'commit-' + preview.batch.id ? 'Committing…' : 'Commit batch'}</button>}
              {canRollback && <button onClick={() => rollback(preview.batch.id)} disabled={!!busy} className="btn btn-outline text-danger"><RotateCcw className="w-4 h-4" />{busy === 'rollback-' + preview.batch.id ? 'Rolling back…' : 'Rollback created'}</button>}
            </div>
          </div>
          <div className="table-wrap overflow-auto max-h-[560px]" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table table-hover text-xs w-full min-w-[980px] mobile-card-table">
              <thead className="sticky top-0 z-10"><tr><th>Row</th><th>Username</th><th>Name</th><th>Package</th><th>Status / Expiry</th><th>Action</th><th>Issues</th><th>Rollback</th></tr></thead>
              <tbody>
                {rows.map((r: AnyObj, i: number) => {
                  const m = r.mapped || {};
                  return (
                    <tr key={r.id || `${r.row || r.row_no}-${i}`}>
                      <td data-label="Row" className="tabular-nums">{r.row_no ?? r.row}</td>
                      <td data-label="Username" className="font-mono">{m.username || r.username || '-'}</td>
                      <td data-label="Name">{m.full_name || '-'}</td>
                      <td data-label="Package">{m.package_name || '-'}</td>
                      <td data-label="Status / Expiry"><div>{m.status || '-'}</div><div className="text-muted-foreground">{m.expiry_date || '-'}</div></td>
                      <td data-label="Action"><span className={actionBadge[r.action] || 'badge badge-secondary'}>{r.action}</span></td>
                      <td data-label="Issues" className="max-w-[320px]">
                        {(r.errors || []).map((e: string, j: number) => <div key={j} className="text-danger flex items-start gap-1"><XCircle className="w-3 h-3 mt-0.5 shrink-0" />{e}</div>)}
                        {(r.warnings || []).map((w: string, j: number) => <div key={j} className="text-warning flex items-start gap-1"><AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />{w}</div>)}
                      </td>
                      <td data-label="Rollback">{r.rollback_status ? <span className={r.rollback_status === 'DELETED' ? 'badge badge-secondary' : 'badge badge-warning'}>{r.rollback_status}</span> : '-'}{r.rollback_reason && <div className="text-muted-foreground">{r.rollback_reason}</div>}</td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={8} className="text-center text-muted-foreground py-10">No rows in this batch.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="p-4 border-b border-border"><h2 className="font-bold flex items-center gap-2"><Database className="w-4 h-4 text-primary" />Batches</h2></div>
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-sm w-full min-w-[860px] mobile-card-table">
            <thead><tr><th>Batch</th><th>Source</th><th>File</th><th>Status</th><th>Rows</th><th>Summary</th><th>Created</th><th>Actions</th></tr></thead>
            <tbody>
              {batches.map(b => (
                <tr key={b.id}>
                  <td data-label="Batch" className="font-mono text-xs">{String(b.id).slice(0, 8)}…</td>
                  <td data-label="Source">{b.source}</td>
                  <td data-label="File" className="text-muted-foreground">{b.file_name || '-'}</td>
                  <td data-label="Status"><span className={`badge ${b.status === 'COMMITTED' ? 'badge-success' : b.status === 'PREVIEWED' ? 'badge-info' : b.status === 'ROLLED_BACK' ? 'badge-secondary' : 'badge-warning'}`}>{b.status}</span></td>
                  <td data-label="Rows" className="tabular-nums">{b.applied_count}/{b.row_count}</td>
                  <td data-label="Summary" className="text-xs text-muted-foreground">{typeof b.summary === 'string' ? b.summary : JSON.stringify(b.summary)}</td>
                  <td data-label="Created" className="text-xs text-muted-foreground">{b.created_at ? new Date(b.created_at).toLocaleString() : '-'}</td>
                  <td data-label="Actions"><button onClick={() => openBatch(b.id)} disabled={busy === 'open-' + b.id} className="btn btn-outline btn-sm">Open</button></td>
                </tr>
              ))}
              {!batches.length && <tr><td colSpan={8} className="text-center text-muted-foreground py-10">No migration batches yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
