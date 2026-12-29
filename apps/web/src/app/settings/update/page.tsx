'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { RefreshCw, Download, RotateCcw, ShieldCheck, ExternalLink, AlertTriangle } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';

function fmtDateTime(v: any) {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtSize(bytes: any) {
  const n = Number(bytes || 0);
  if (!(n > 0)) return null;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

export default function SystemUpdatePage() {
  const { token } = useAuth();
  const [status, setStatus] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [waitingRestart, setWaitingRestart] = useState(false);
  const [url, setUrl] = useState('');
  const [allowStaleBundle, setAllowStaleBundle] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stepUpPending, setStepUpPending] = useState<null | 'apply' | 'rollback'>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const restartRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopRestartPoll = () => {
    if (restartRef.current) { clearInterval(restartRef.current); restartRef.current = null; }
  };

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
    stopRestartPoll();
  }, []);

  const load = useCallback(async (opts?: { force?: boolean; silent?: boolean }) => {
    if (!token) return;
    if (!opts?.silent) setLoading(true);
    if (!opts?.silent) setErr(null);
    try {
      const s = await apiFetch<any>(`/api/system/update${opts?.force ? '?force=1' : ''}`, {}, token);
      setStatus(s);
      if (s?.bundle_url_default) {
        setUrl((current) => current.trim() ? current : String(s.bundle_url_default));
      }
      return s;
    } catch (e: any) {
      if (!opts?.silent) setErr(e?.message || 'Failed to load update status');
      return null;
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  // Auto-poll every 15s while GitHub Actions is building a newer bundle.
  useEffect(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    if (status?.update_state !== 'bundle_building' || waitingRestart) return;
    pollRef.current = setInterval(() => {
      void load({ force: true, silent: true });
    }, 15_000);
    return () => {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [status?.update_state, waitingRestart, load]);

  const startRestartPolling = useCallback((targetCommit?: string | null, prevCommit?: string | null) => {
    stopRestartPoll();
    setWaitingRestart(true);
    let sawDown = false;
    let ticks = 0;
    const maxTicks = 30; // ~90 seconds
    restartRef.current = setInterval(async () => {
      ticks++;
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/health`, { cache: 'no-store' });
        if (!res.ok) { sawDown = true; return; }
        const s = await load({ force: true, silent: true });
        const cur = String(s?.current_commit || '');
        const matchedTarget = !!(targetCommit && cur && (cur === targetCommit || cur.startsWith(targetCommit) || targetCommit.startsWith(cur)));
        const changedCommit = !!(prevCommit && cur && cur !== prevCommit);
        if (matchedTarget || changedCommit || (sawDown && cur)) {
          stopRestartPoll();
          setWaitingRestart(false);
          setMsg(`Update complete — now running ${s?.version || cur.slice(0, 7) || 'updated build'}. Reloading page assets is recommended.`);
          return;
        }
      } catch {
        sawDown = true;
      }
      if (ticks >= maxTicks) {
        stopRestartPoll();
        setWaitingRestart(false);
        setMsg('Services are still restarting or took longer than expected. Click "Check again" in a moment.');
      }
    }, 3000);
  }, [load]);

  const postPrivileged = async (path: string, body: Record<string, any>, stepUpToken?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (stepUpToken) headers['x-izan-step-up'] = stepUpToken;
    const res = await fetch(`${getApiBaseUrl()}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  };

  const runApply = async (stepUpToken?: string) => {
    if (!token || !url.trim()) { setErr('Bundle URL is required'); return; }
    setApplying(true); setErr(null); setMsg(null);
    const prevCommit = status?.current_commit || null;
    try {
      const r = await postPrivileged('/api/system/update/apply', { url: url.trim() }, stepUpToken);
      if (r.status === 403 && r.data?.step_up_required) {
        setStepUpPending('apply');
        setErr(null);
        return;
      }
      if (!r.ok) throw new Error(r.data?.message || `Update failed (${r.status})`);
      setStepUpPending(null);
      setMfaCode('');
      setAllowStaleBundle(false);
      const sum = r.data?.checksum_verified ? ` (SHA-256 verified)` : '';
      setMsg(`Update applied${sum}. Waiting for services to restart…`);
      startRestartPolling(r.data?.target_commit || null, prevCommit);
    } catch (e: any) {
      setErr(e?.message || 'Update failed');
    } finally {
      setApplying(false);
    }
  };

  const apply = async () => {
    if (!token || !url.trim()) { setErr('Bundle URL is required'); return; }
    setConfirmAction({ title:'Apply update bundle?', message:'Apply this update bundle and restart services?', onConfirm: () => { void runApply(); } });
  };

  const runRollback = async (stepUpToken?: string) => {
    if (!token) return;
    setRollingBack(true); setErr(null); setMsg(null);
    const prevCommit = status?.current_commit || null;
    try {
      const r = await postPrivileged('/api/system/update/rollback', {}, stepUpToken);
      if (r.status === 403 && r.data?.step_up_required) {
        setStepUpPending('rollback');
        setErr(null);
        return;
      }
      if (!r.ok) throw new Error(r.data?.message || `Rollback failed (${r.status})`);
      setStepUpPending(null);
      setMfaCode('');
      setMsg('Rollback snapshot restored. Waiting for services to restart…');
      startRestartPolling(null, prevCommit);
    } catch (e: any) {
      setErr(e?.message || 'Rollback failed');
    } finally {
      setRollingBack(false);
    }
  };

  const rollback = async () => {
    if (!token) return;
    setConfirmAction({ title:'Restore rollback snapshot?', message:'Restore the previous pre-update snapshot and restart services?', onConfirm: () => { void runRollback(); } });
  };

  const submitStepUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !mfaCode.trim() || !stepUpPending) return;
    setMfaBusy(true); setErr(null);
    try {
      const r = await apiFetch<any>('/api/auth/mfa/step-up', { method: 'POST', body: JSON.stringify({ code: mfaCode.trim() }) }, token);
      if (!r?.step_up_token) throw new Error('MFA verification did not return a step-up token');
      const pending = stepUpPending;
      setStepUpPending(null);
      setMfaCode('');
      if (pending === 'apply') await runApply(r.step_up_token);
      else await runRollback(r.step_up_token);
    } catch (e: any) {
      setErr(e?.message || 'MFA verification failed');
    } finally {
      setMfaBusy(false);
    }
  };

  const isBuilding = status?.update_state === 'bundle_building';
  const isLatest = status?.update_state === 'latest';
  const canApply = status?.can_self_update !== false && !status?.update_in_progress && !applying && !waitingRestart && !!url.trim() && (!isBuilding || allowStaleBundle);
  const bundleSize = fmtSize(status?.bundle_release?.size_bytes);
  const releaseNotes = String(status?.bundle_release?.notes || status?.release_notes || status?.latest_release_notes || '').trim();
  const currentNotes = String(status?.current_release_notes || '').trim();
  const preflight = [
    { label: 'API / update status reachable', ok: !!status, detail: status ? 'Status loaded' : 'No status' },
    { label: 'Self-update enabled in this environment', ok: status?.can_self_update !== false, detail: status?.can_self_update === false ? 'Disabled' : 'Enabled' },
    { label: 'No update already in progress', ok: !status?.update_in_progress && !waitingRestart, detail: status?.update_in_progress ? 'Update in progress' : 'Idle' },
    { label: 'Bundle URL configured', ok: !!url.trim(), detail: url.trim() ? 'Ready' : 'Missing URL' },
    { label: 'Checksum/signature metadata available', ok: !!(status?.bundle_release?.sha256 || status?.bundle_release?.checksum || status?.checksum), detail: (status?.bundle_release?.sha256 || status?.bundle_release?.checksum || status?.checksum) ? 'Present' : 'Not exposed (server may still verify)' },
    { label: 'Rollback snapshot support', ok: status?.can_rollback !== false, detail: status?.can_rollback === false ? 'No snapshot detected' : 'Available / supported' },
  ];

  return (
    <div className="space-y-3 max-w-3xl text-foreground">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Platform · Appliance lifecycle</span>
          <h1 className="page-title">System Update</h1>
          <p className="page-subtitle">Self-update the application bundle with SHA-256 verification and automatic rollback snapshots.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-outline btn-sm" onClick={() => void load({ force: true })} disabled={loading || waitingRestart}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading || waitingRestart ? 'animate-spin' : ''}`} />
            {waitingRestart ? 'Restarting…' : loading ? 'Checking…' : 'Check again'}
          </button>
        </div>
      </div>

      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success">{msg}</div>}
      {status?.can_self_update === false && (
        <div className="alert alert-warning text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Self-update is disabled in this environment (requires the router appliance with supervisord and <code>/app</code> mount).
        </div>
      )}

      {stepUpPending && (
        <form onSubmit={submitStepUp} className="card p-4 space-y-3 border-warning/50">
          <div className="card-title flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-warning" />
            MFA step-up required
          </div>
          <p className="text-xs text-muted-foreground">Enter your 6-digit authenticator code to authorize the {stepUpPending === 'rollback' ? 'rollback' : 'system update'}.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <input
              className="form-control max-w-[180px] font-mono tracking-widest"
              placeholder="123456"
              inputMode="numeric"
              autoFocus
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={mfaBusy || !mfaCode.trim()}>
              {mfaBusy ? 'Verifying…' : 'Verify & Continue'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => { setStepUpPending(null); setMfaCode(''); }}>Cancel</button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="card overflow-hidden">
          <div className="card-header"><div className="card-title">Preflight Checklist</div><span className={`badge ${preflight.every(p=>p.ok)?'badge-success':'badge-warning'}`}>{preflight.filter(p=>p.ok).length}/{preflight.length} ready</span></div>
          <div className="card-body space-y-2">
            {preflight.map((p) => (
              <div key={p.label} className="flex items-start justify-between gap-3 text-xs border-b border-border/50 pb-2 last:border-0 last:pb-0">
                <div><div className="font-medium">{p.label}</div><div className="text-muted-foreground">{p.detail}</div></div>
                <span className={`badge ${p.ok ? 'badge-success' : 'badge-warning'}`}>{p.ok ? 'OK' : 'Check'}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="card overflow-hidden">
          <div className="card-header"><div className="card-title">Release Notes / Diff</div><span className="badge badge-secondary">Current vs latest</span></div>
          <div className="card-body space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div className="p-2 rounded-lg bg-muted/30 border border-border"><div className="text-muted-foreground mb-1">Current</div><div className="font-mono font-semibold break-all">{status?.current_commit?.slice(0, 12) || status?.version || '-'}</div></div>
              <div className="p-2 rounded-lg bg-primary/5 border border-primary/20"><div className="text-muted-foreground mb-1">Latest bundle</div><div className="font-mono font-semibold break-all">{status?.bundle_release?.bundle_commit?.slice(0, 12) || status?.latest?.sha?.slice(0, 12) || '-'}</div></div>
            </div>
            <div>
              <div className="font-semibold mb-1">Latest change</div>
              <div className="p-2 rounded-lg border border-border bg-muted/20 whitespace-pre-wrap">{status?.latest?.message || releaseNotes || 'No release notes exposed by the update API.'}</div>
            </div>
            {releaseNotes && releaseNotes !== status?.latest?.message && (
              <div>
                <div className="font-semibold mb-1">Bundle release notes</div>
                <div className="p-2 rounded-lg border border-border bg-muted/20 whitespace-pre-wrap max-h-40 overflow-auto">{releaseNotes}</div>
              </div>
            )}
            {currentNotes && <div><div className="font-semibold mb-1">Current build notes</div><div className="p-2 rounded-lg border border-border bg-muted/20 whitespace-pre-wrap max-h-32 overflow-auto">{currentNotes}</div></div>}
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="card-header">
          <div className="card-title">Current version</div>
          {status?.update_state === 'latest' && <span className="badge badge-success">Up to date</span>}
          {status?.update_state === 'update_available' && <span className="badge badge-warning">Update ready</span>}
          {status?.update_state === 'bundle_building' && <span className="badge badge-info">Building bundle (auto-checking…)</span>}
        </div>
        <div className="card-body">
        {status ? (
          <div className="text-xs space-y-2">
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2">
              <span className="text-muted-foreground">Status</span>
              <span className="font-semibold">
                {isLatest ? <span className="text-success">Latest version</span>
                  : status.update_state === 'update_available' ? <span className="text-warning">Update available (bundle ready)</span>
                  : isBuilding ? <span className="text-warning">New commit pushed — bundle building (auto-polling every 15s)</span>
                  : <span className="text-muted-foreground">Version unknown</span>}
              </span>
            </div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2">
              <span className="text-muted-foreground">Version</span>
              <span className="font-mono font-semibold text-right">
                {status.version || '-'}
                {status.built_at ? <span className="block text-[10px] font-normal text-muted-foreground">Built {fmtDateTime(status.built_at)}</span> : null}
              </span>
            </div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2">
              <span className="text-muted-foreground">Current commit</span>
              <span className="font-mono break-all text-right">{status.current_commit || '-'}</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2">
              <span className="text-muted-foreground">Repository</span>
              <span className="font-mono">{status.repo}</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-border/60 pb-2">
              <span className="text-muted-foreground">Self-update</span>
              <span className="font-semibold">{status.can_self_update ? 'Enabled (appliance mode)' : 'Disabled'}</span>
            </div>
            <div className="pt-1">
              <div className="text-muted-foreground mb-1 flex items-center justify-between gap-2">
                <span>Latest GitHub commit ({status.latest?.sha ? 'master' : 'unknown'})</span>
                {status.latest?.url && (
                  <a href={status.latest.url} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 hover:underline">
                    View commit <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              {status.latest ? (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-[11px] break-all">
                  {status.latest.sha} — {status.latest.message}
                  {status.latest.date ? <span className="text-muted-foreground"> ({fmtDateTime(status.latest.date)})</span> : null}
                </div>
              ) : (
                <div className="text-[11px] text-warning">{status.latest_error || 'Not available'}</div>
              )}
            </div>
            <div className="pt-1">
              <div className="text-muted-foreground mb-1 flex items-center justify-between gap-2">
                <span>Latest built bundle</span>
                {status.bundle_release?.release_url && (
                  <a href={status.bundle_release.release_url} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 hover:underline">
                    Release <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              {status.bundle_release?.bundle_commit ? (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-[11px] break-all">
                  {status.bundle_release.bundle_commit}{' '}
                  {status.bundle_matches_latest
                    ? <span className="text-success">(matches latest)</span>
                    : <span className="text-warning">(older commit — new bundle building)</span>}
                  {bundleSize ? <span className="text-muted-foreground"> · {bundleSize}</span> : null}
                  {status.bundle_release.published_at ? <span className="text-muted-foreground"> — {fmtDateTime(status.bundle_release.published_at)}</span> : null}
                  {status.bundle_release.sha256_url ? <span className="text-success ml-1">· SHA-256 available</span> : null}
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
          <p className="text-xs text-muted-foreground leading-relaxed">
            Uses an HTTPS prebuilt bundle <code className="px-1 py-0.5 rounded bg-muted font-mono text-[11px] text-foreground">.tar.gz</code> from an allowed host (default: GitHub release <code className="px-1 py-0.5 rounded bg-muted font-mono text-[11px] text-foreground">app-latest</code>). SHA-256 checksum is verified automatically when published, env/data/dependencies are preserved, and a rollback snapshot is saved before restart.
          </p>
          {isBuilding && (
            <div className="alert alert-warning text-xs space-y-2">
              <div>The published bundle is still on an older commit ({status?.bundle_release?.bundle_commit?.slice(0, 7)}). Wait for GitHub Actions to finish publishing {status?.latest?.sha?.slice(0, 7)} (auto-checking every 15s).</div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={allowStaleBundle} onChange={(e) => setAllowStaleBundle(e.target.checked)} />
                Allow installing the previous bundle anyway
              </label>
            </div>
          )}
          <input className="form-control w-full" placeholder="https://github.com/.../izandesk-app-bundle.tar.gz" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" onClick={() => void apply()} disabled={!canApply}>
              <Download className="w-3.5 h-3.5" />
              {applying ? 'Downloading & applying…' : waitingRestart ? 'Restarting services…' : isLatest ? 'Reinstall Bundle' : 'Apply Update'}
            </button>
            {status?.rollback_available && status?.can_self_update && (
              <button className="btn btn-outline" onClick={() => void rollback()} disabled={applying || rollingBack || waitingRestart || !!status?.update_in_progress}>
                <RotateCcw className="w-3.5 h-3.5" />
                {rollingBack ? 'Rolling back…' : 'Rollback Previous'}
              </button>
            )}
          </div>
          {status?.last_update_log && (
            <details className="pt-1 text-xs">
              <summary className="cursor-pointer font-semibold text-muted-foreground hover:text-foreground">Last restart log</summary>
              <pre className="mt-2 p-2.5 rounded-lg border border-border bg-muted/40 font-mono text-[11px] overflow-auto max-h-48 whitespace-pre-wrap">{status.last_update_log}</pre>
            </details>
          )}
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
