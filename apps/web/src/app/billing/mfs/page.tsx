'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { apiFetch } from '@/lib/api';
import {
  AlertTriangle, CheckCircle2, CreditCard, Link2, RefreshCw, Search, ShieldCheck, Smartphone, XCircle,
} from 'lucide-react';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

type AnyObj = Record<string, any>;
const money = (v: any) => `৳${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dt = (v: any) => v ? new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';

function Status({ value }: { value: any }) {
  const v = String(value || '').toUpperCase();
  const cls = v === 'MATCHED' ? 'badge-success'
    : v === 'MATCH_FOUND' || v === 'RECEIVED' ? 'badge-warning'
      : v === 'IGNORED' ? 'badge-secondary' : 'badge-danger';
  return <span className={`badge ${cls}`}>{value || '-'}</span>;
}

const FILTERS = [
  { key: '', label: 'All' },
  { key: 'UNMATCHED', label: 'Unmatched' },
  { key: 'MATCH_FOUND', label: 'Found' },
  { key: 'MATCHED', label: 'Matched' },
  { key: 'IGNORED', label: 'Ignored' },
] as const;

export default function MfsReconciliationPage() {
  const { token } = useAuth();
  const t = useT();
  const [events, setEvents] = useState<AnyObj[]>([]);
  const [summary, setSummary] = useState<AnyObj[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [matching, setMatching] = useState<any | null>(null);
  const [candidateQ, setCandidateQ] = useState('');
  const [candidates, setCandidates] = useState<AnyObj[]>([]);
  const [candidateBusy, setCandidateBusy] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState('');
  const [note, setNote] = useState('');
  const [ignoreTarget, setIgnoreTarget] = useState<AnyObj | null>(null);
  const [polling, setPolling] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  useEffect(() => {
    const tmr = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(tmr);
  }, [q]);

  useEffect(() => {
    if (!matching) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMatching(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [matching]);

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (debouncedQ) params.set('q', debouncedQ);
      const r = await apiFetch<any>(`/api/billing/payments/sms${params.toString() ? `?${params}` : ''}`, {}, token);
      setEvents(r.data || []);
      setSummary(r.summary || []);
      setLastUpdatedAt(new Date());
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); setRefreshing(false); }
  }, [token, status, debouncedQ]);

  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 30000, enabled: !!token && polling && !busy && !matching });

  const counts = useMemo(() => {
    const out: Record<string, { count: number; amount: number }> = {};
    for (const row of summary) out[String(row.status || '').toUpperCase()] = { count: Number(row.count || 0), amount: Number(row.amount || 0) };
    return out;
  }, [summary]);

  const searchCandidates = useCallback(async (amount?: string, query?: string, target?: AnyObj | null) => {
    const active = target !== undefined ? target : matching;
    if (!token || !active) return;
    setCandidateBusy(true); setError(null);
    try {
      const params = new URLSearchParams();
      const a = amount !== undefined ? amount : String(active.amount || '');
      if (Number(a) > 0) params.set('amount', a);
      const qq = query !== undefined ? query : candidateQ;
      if (qq) params.set('q', qq);
      const r = await apiFetch<any>(`/api/billing/payments/sms/candidates?${params}`, {}, token);
      setCandidates(r.data || []);
    } catch (e: any) { setError(e.message); }
    finally { setCandidateBusy(false); }
  }, [token, matching, candidateQ]);

  const openMatch = async (ev: AnyObj) => {
    setMatching(ev); setSelectedInvoice(''); setNote(''); setCandidates([]); setCandidateQ('');
    await searchCandidates(String(ev.amount || ''), '', ev);
  };

  const confirmMatch = async () => {
    if (!token || !matching || !selectedInvoice) return;
    setBusy('match'); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/billing/payments/sms/${matching.id}/match`, { method: 'POST', body: JSON.stringify({ invoice_id: selectedInvoice, note }) }, token);
      setMsg(`SMS ${matching.trx_id || matching.id} matched. Applied ${money(r.applied)} to the invoice.`);
      setMatching(null);
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const ignore = async (ev: AnyObj, reason?: string) => {
    setBusy('ignore-' + ev.id); setError(null); setMsg(null);
    try {
      await apiFetch<any>(`/api/billing/payments/sms/${ev.id}/ignore`, { method: 'POST', body: JSON.stringify({ note: reason || 'Not a customer payment' }) }, token);
      setMsg('SMS event ignored.');
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const rematch = async (ev: AnyObj) => {
    setBusy('rematch-' + ev.id); setError(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/billing/payments/sms/${ev.id}/rematch`, { method: 'POST', body: JSON.stringify({}) }, token);
      setMsg(r.match ? 'Automatic match found.' : `Still unmatched${r.reason ? `: ${r.reason}` : '.'}`);
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const unmatched = counts.UNMATCHED?.count || 0;
  const matched = counts.MATCHED?.count || 0;
  const found = counts.MATCH_FOUND?.count || 0;

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow={t('Collections · MFS reconciliation')}
        icon={<Smartphone />}
        title={t('MFS Reconciliation Inbox')}
        subtitle="Match bKash, Nagad and Rocket SMS receipts to open invoices, ignore non-customer transfers, and keep the ledger clean. Auto-refreshes every 30 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={() => setPolling(p=>!p)} onRefresh={() => void load(true)} refreshing={refreshing} staleAfterMs={90000} />
            <AutomationShortcut compact label="Automation" category="billing" />
            <Link href="/billing" className="btn btn-outline">{t('Billing overview')}</Link>
            <button onClick={async()=>{ for (const ev of events.filter((x:any)=>['UNMATCHED','MATCH_FOUND','RECEIVED'].includes(String(x.status||'').toUpperCase())).slice(0,20)) { await rematch(ev); } }} className="btn btn-outline">Auto-match</button>
            <button onClick={() => void load(true)} disabled={loading || refreshing} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />{t('Refresh')}</button>
          </>
        )}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="dash-stat dash-stat-warning"><span className="dash-stat-icon"><AlertTriangle /></span><span className="dash-stat-body"><span className="dash-stat-label">{t('Unmatched')}</span><span className="dash-stat-value">{unmatched}</span><span className="dash-stat-hint">{money(counts.UNMATCHED?.amount)} awaiting reconciliation</span></span></div>
        <div className="dash-stat dash-stat-info"><span className="dash-stat-icon"><Link2 /></span><span className="dash-stat-body"><span className="dash-stat-label">{t('Match found')}</span><span className="dash-stat-value">{found}</span><span className="dash-stat-hint">pending settlement</span></span></div>
        <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><ShieldCheck /></span><span className="dash-stat-body"><span className="dash-stat-label">{t('Matched')}</span><span className="dash-stat-value">{matched}</span><span className="dash-stat-hint">{money(counts.MATCHED?.amount)} applied</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-icon"><Smartphone /></span><span className="dash-stat-body"><span className="dash-stat-label">{t('Ignored')}</span><span className="dash-stat-value">{counts.IGNORED?.count || 0}</span><span className="dash-stat-hint">non-customer / duplicate</span></span></div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => setStatus(f.key)} className={`filter-chip ${status === f.key ? 'active' : ''}`}>{t(f.label)}</button>
        ))}
        <div className="relative ml-auto">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input className="form-control !pl-8 max-w-[260px]" placeholder="Search trx, payer, message…" value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover text-sm w-full min-w-[1000px] mobile-card-table">
            <thead><tr><th>{t('Received')}</th><th>{t('Gateway')}</th><th>{t('Transaction')}</th><th>{t('Payer')}</th><th>{t('Amount')}</th><th>{t('Status')}</th><th>{t('Match')}</th><th>{t('Actions')}</th></tr></thead>
            <tbody>{events.map(ev => (
              <tr key={ev.id}>
                <td data-label={t('Received')} className="whitespace-nowrap text-muted-foreground">{dt(ev.created_at)}</td>
                <td data-label={t('Gateway')} className="uppercase font-semibold text-xs">{ev.gateway}</td>
                <td data-label={t('Transaction')}><div className="font-mono text-xs">{ev.trx_id || '-'}</div><div className="text-[10px] text-muted-foreground max-w-[260px] truncate" title={ev.message || ''}>{ev.message || ''}</div></td>
                <td data-label={t('Payer')} className="font-mono text-xs">{ev.payer_number || ev.sender || '-'}</td>
                <td data-label={t('Amount')} className="font-semibold">{money(ev.amount)}</td>
                <td data-label={t('Status')}><Status value={ev.status} /></td>
                <td data-label={t('Match')} className="text-xs text-muted-foreground">
                  {ev.matched_invoice_id ? <div>Invoice <span className="font-mono">{String(ev.matched_invoice_id).slice(0, 8)}…</span></div> : null}
                  {ev.match_note ? <div className="max-w-[220px] truncate" title={ev.match_note}>{ev.match_note}</div> : null}
                  {ev.matched_by ? <div>by {ev.matched_by}</div> : null}
                </td>
                <td data-label={t('Actions')} className="whitespace-nowrap">
                  {['UNMATCHED', 'MATCH_FOUND', 'RECEIVED'].includes(String(ev.status)) && (
                    <button onClick={() => openMatch(ev)} disabled={!!busy} className="btn btn-primary btn-sm"><Link2 className="w-3.5 h-3.5" />{t('Match')}</button>
                  )}
                  {['UNMATCHED', 'MATCH_FOUND', 'IGNORED', 'RECEIVED'].includes(String(ev.status)) && (
                    <button onClick={() => rematch(ev)} disabled={!!busy} className="btn btn-outline btn-sm ml-1">{busy === 'rematch-' + ev.id ? '…' : 'Auto'}</button>
                  )}
                  {String(ev.status) !== 'MATCHED' && String(ev.status) !== 'IGNORED' && (
                    <button onClick={() => setIgnoreTarget(ev)} disabled={!!busy} className="btn btn-ghost btn-sm ml-1 text-muted-foreground"><XCircle className="w-3.5 h-3.5" />Ignore</button>
                  )}
                  {String(ev.status) === 'MATCHED' && <span className="text-success inline-flex items-center gap-1 text-xs"><CheckCircle2 className="w-3.5 h-3.5" />{t('Reconciled')}</span>}
                </td>
              </tr>
            ))}{!events.length && <tr><td colSpan={8} className="text-center text-muted-foreground py-10">{loading ? 'Loading SMS events…' : 'No MFS SMS events match this filter. Configure an SMS forwarder on the payment gateway page.'}</td></tr>}</tbody>
          </table>
        </div>
      </div>

      {matching && (
        <div className="card p-4 space-y-3 border-primary/40">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="card-title"><CreditCard className="w-4 h-4 text-primary" />Match SMS to an open invoice</div>
              <div className="text-xs text-muted-foreground mt-1">{matching.gateway} · {money(matching.amount)} · <span className="font-mono">{matching.trx_id || 'no trx id'}</span> · {matching.payer_number || matching.sender || 'unknown payer'}</div>
            </div>
            <button onClick={() => setMatching(null)} className="btn btn-ghost btn-sm">Close</button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input className="form-control max-w-[320px]" placeholder="Search subscriber name, code, phone, invoice…" value={candidateQ} onChange={e => setCandidateQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') searchCandidates(undefined, candidateQ); }} />
            <button onClick={() => searchCandidates(undefined, candidateQ)} disabled={candidateBusy} className="btn btn-outline"><Search className="w-4 h-4" />Search</button>
            <span className="text-[11px] text-muted-foreground">Showing open invoices sorted with exact amount matches first.</span>
          </div>

          <div className="table-wrap overflow-auto max-h-[340px]" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="table text-sm w-full min-w-[720px] mobile-card-table">
              <thead><tr><th></th><th>Invoice</th><th>Subscriber</th><th>Due date</th><th>Total</th><th>Due</th><th>Status</th></tr></thead>
              <tbody>{candidates.map(c => (
                <tr key={c.id} className={selectedInvoice === c.id ? 'bg-primary/5' : ''} onClick={() => setSelectedInvoice(c.id)} style={{ cursor: 'pointer' }}>
                  <td data-label="Select"><input type="radio" checked={selectedInvoice === c.id} onChange={() => setSelectedInvoice(c.id)} /></td>
                  <td data-label="Invoice" className="font-mono text-xs">{c.invoice_no}</td>
                  <td data-label="Subscriber"><div className="font-medium">{c.full_name}</div><div className="text-[11px] text-muted-foreground">{c.client_code || c.username} · {c.phone || ''}</div></td>
                  <td data-label="Due date">{dt(c.due_date)}</td><td data-label="Total">{money(c.total_amount)}</td><td data-label="Due" className="font-semibold text-warning">{money(c.due_amount)}</td>
                  <td data-label="Status"><Status value={c.status} /></td>
                </tr>
              ))}{!candidates.length && <tr><td colSpan={7} className="text-center text-muted-foreground py-8">{candidateBusy ? 'Searching…' : 'No open invoice matches. Try a broader search or a different SMS amount.'}</td></tr>}</tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="block flex-1 min-w-[240px]"><span className="form-label">Reconciliation note</span><input className="form-control" value={note} onChange={e => setNote(e.target.value)} placeholder="Optional note for the audit trail" /></label>
            <button onClick={confirmMatch} disabled={!selectedInvoice || busy === 'match'} className="btn btn-success"><CheckCircle2 className="w-4 h-4" />{busy === 'match' ? 'Matching…' : 'Confirm match'}</button>
          </div>
        </div>
      )}
      <PromptDialog
        open={!!ignoreTarget}
        title="Ignore MFS SMS"
        label="Reason for ignoring this MFS SMS"
        defaultValue="Not a customer payment"
        confirmLabel="Ignore SMS"
        onConfirm={(v) => { const t = ignoreTarget; setIgnoreTarget(null); if (t) void ignore(t, String(v || '')); }}
        onCancel={() => setIgnoreTarget(null)}
      />
    </div>
  );
}
