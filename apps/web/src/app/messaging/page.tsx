'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Send, MessageSquare, Bot, Smartphone, FileText, Megaphone, Trash2, PlusCircle, Clapperboard, UsersRound, History, BarChart3, Settings2 } from 'lucide-react';
import { useToast } from '@/components/ui/toast';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

type AnyObj = Record<string, any>;

export default function MessagingPage() {
  const { token, user } = useAuth();
  const [channels, setChannels] = useState<AnyObj[]>([]);
  const [templates, setTemplates] = useState<AnyObj[]>([]);
  const [logs, setLogs] = useState<AnyObj[]>([]);
  const [announcements, setAnnouncements] = useState<AnyObj[]>([]);
  const [, setLoading] = useState(false);
  const [err, setErr] = useState<string|null>(null);
  const [msg, setMsg] = useState<string|null>(null);
  const [test, setTest] = useState<any>({ channel_id:'', to:'', body:'Test SMS from IzanDesk Gateway Tester.', variables:'{}' });
  const [sending, setSending] = useState(false);
  const [annForm, setAnnForm] = useState<any>({ title:'', body:'', is_active: true, is_marquee: false, starts_at:'', ends_at:'' });
  const [queueStats, setQueueStats] = useState<any>({ SENT:0, FAILED:0, QUEUED:0, SIMULATED:0 });
  const [queueStatus, setQueueStatus] = useState('');
  const [movies, setMovies] = useState<AnyObj[]>([]);
  const [movieForm, setMovieForm] = useState<any>({ name:'', url:'', category:'General', sort_order: 0 });
  const [bulk, setBulk] = useState<any>({ template_name:'', channel_id:'', body:'Dear {{name}}, your due is {{due}} Taka. Please pay.', status:'', area_id:'', zone_id:'', package_name:'', due_only:false, expiring_days:'' });
  const [bulkPreview, setBulkPreview] = useState<number|null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [annSaving, setAnnSaving] = useState(false);
  const [editingAnn, setEditingAnn] = useState<AnyObj|null>(null);
  const [tab, setTab] = useState<'channels'|'templates'|'campaigns'|'logs'|'automation'>('channels');
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    if (requested && ['channels','campaigns','logs','automation'].includes(requested)) setTab(requested as any);
  }, []);
  const selectTab = (next: 'channels'|'templates'|'campaigns'|'logs'|'automation') => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      if (next === 'channels') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch { /* ignore */ }
  };
  const [automationRules, setAutomationRules] = useState<AnyObj[]>([]);
  const toast = useToast();

  const canManage = ['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    try {
      const [c,t,l,an,qs,mv,ar] = await Promise.all([
        apiFetch<any>('/api/messaging/channels', {}, token),
        apiFetch<any>('/api/messaging/templates', {}, token),
        apiFetch<any>(queueStatus ? `/api/messaging/logs?limit=100&status=${queueStatus}` : '/api/messaging/logs?limit=100', {}, token),
        apiFetch<any>('/api/messaging/announcements', {}, token),
        apiFetch<any>('/api/messaging/queue/stats', {}, token).catch(()=>({data:{}})),
        apiFetch<any>('/api/messaging/movie-servers', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/system/automation-rules', {}, token).catch(()=>({data:[]})),
      ]);
      setChannels(c.data || []); setTemplates(t.data || []); setLogs(l.data || []); setAnnouncements(an.data || []); setQueueStats(qs.data || {}); setMovies(mv.data || []);
      setAutomationRules((ar?.data || []).filter((r: any) => ['messaging','billing','network'].includes(String(r.category||'')) || String(r.rule_key||'').includes('dunning') || String(r.rule_key||'').includes('reminder')));
      if (!test.channel_id && (c.data||[]).length) setTest((v:any)=>({...v, channel_id: c.data[0].id}));
    } catch(e:any){ setErr(e.message); } finally { setLoading(false); }
  }, [token, test.channel_id, queueStatus]);

  useEffect(()=>{ load(); }, [load]);

  const sendTest = async () => {
    if (!token) return;
    setSending(true); setErr(null); setMsg(null);
    try {
      let variables: any = {};
      try { variables = test.variables ? JSON.parse(test.variables) : {}; } catch { throw new Error('Variables must be valid JSON'); }
      const r = await apiFetch<any>('/api/messaging/send-test', { method:'POST', body: JSON.stringify({ channel_id: test.channel_id || undefined, to: test.to || undefined, body: test.body, variables }) }, token);
      setMsg(`${r.result?.status || 'OK'}: ${r.result?.note || 'Message dispatched.'} (log ${r.log?.status || ''})`);
      await load();
    } catch(e:any){ setErr(e.message); } finally { setSending(false); }
  };

  const requeue = async (id: string) => {
    if (!token) return;
    setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/messaging/logs/${id}/requeue`, { method:'POST' }, token);
      setMsg(r.ok ? 'Message resent.' : `Resend failed: ${r.message || ''}`);
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const bulkFilters = () => ({
    ...(bulk.status ? { status: bulk.status } : {}),
    ...(bulk.package_name ? { package_name: bulk.package_name } : {}),
    ...(bulk.due_only ? { due_only: true } : {}),
    ...(bulk.expiring_days ? { expiring_days: Number(bulk.expiring_days) } : {}),
  });

  const previewBulk = async () => {
    if (!token) return;
    setErr(null);
    try {
      const r = await apiFetch<any>('/api/messaging/bulk/preview', { method:'POST', body: JSON.stringify({ filters: bulkFilters() }) }, token);
      setBulkPreview(Number(r.data?.recipients || 0));
    } catch(e:any){ setErr(e.message); }
  };

  const sendBulk = async () => {
    if (!token) return;
    setBulkBusy(true); setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>('/api/messaging/bulk', { method:'POST', body: JSON.stringify({
        ...(bulk.template_name ? { template_name: bulk.template_name } : { body: bulk.body }),
        ...(bulk.channel_id ? { channel_id: bulk.channel_id } : {}),
        filters: bulkFilters(),
      }) }, token);
      const d = r.data || {};
      setMsg(`Bulk send complete: ${d.sent ?? 0} sent, ${d.failed ?? 0} failed, ${d.skipped_sms_balance ?? 0} skipped (SMS balance) of ${d.total ?? 0} recipients.`);
      await load();
    } catch(e:any){ setErr(e.message); } finally { setBulkBusy(false); }
  };

  const saveMovie = async () => {
    if (!token || !movieForm.name.trim() || !movieForm.url.trim()) { setErr('Movie server name and URL are required.'); return; }
    setErr(null); setMsg(null);
    try {
      await apiFetch('/api/messaging/movie-servers', { method:'POST', body: JSON.stringify({ name: movieForm.name.trim(), url: movieForm.url.trim(), category: movieForm.category || 'General', sort_order: Number(movieForm.sort_order || 0) }) }, token);
      setMsg('Movie server added.');
      setMovieForm({ name:'', url:'', category:'General', sort_order: 0 });
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const deleteMovie = async (id: string) => {
    if (!token) return;
    try { await apiFetch(`/api/messaging/movie-servers/${id}`, { method:'DELETE' }, token); setMsg('Movie server deleted.'); toast.push({tone:'success', message:'Movie server deleted.'}); await load(); }
    catch(e:any){ setErr(e.message); }
  };

  const toggleChannel = async (ch:any) => {
    if (!token) return;
    try {
      await apiFetch(`/api/messaging/channels/${ch.id}`, { method:'PUT', body: JSON.stringify({ enabled: !ch.enabled }) }, token);
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const saveAnnouncement = async () => {
    if (!token) return;
    if (!annForm.title.trim() || !annForm.body.trim()) { setErr('Title and body are required.'); return; }
    setAnnSaving(true); setErr(null); setMsg(null);
    try {
      const payload = {
        title: annForm.title.trim(),
        body: annForm.body.trim(),
        is_active: Boolean(annForm.is_active),
        is_marquee: Boolean(annForm.is_marquee),
        starts_at: annForm.starts_at || null,
        ends_at: annForm.ends_at || null,
      };
      if (editingAnn) {
        await apiFetch(`/api/messaging/announcements/${editingAnn.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
        setMsg('Announcement updated.');
      } else {
        await apiFetch('/api/messaging/announcements', { method: 'POST', body: JSON.stringify(payload) }, token);
        setMsg('Announcement created.');
      }
      setAnnForm({ title:'', body:'', is_active: true, is_marquee: false, starts_at:'', ends_at:'' });
      setEditingAnn(null);
      await load();
    } catch(e:any){ setErr(e.message); } finally { setAnnSaving(false); }
  };

  const deleteAnnouncement = async (id: string) => {
    if (!token) return;
    try {
      await apiFetch(`/api/messaging/announcements/${id}`, { method: 'DELETE' }, token);
      setMsg('Announcement deleted.'); toast.push({tone:'success', message:'Announcement deleted.'});
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const startEditAnn = (ann: AnyObj) => {
    setEditingAnn(ann);
    setAnnForm({
      title: ann.title || '',
      body: ann.body || '',
      is_active: ann.is_active !== false,
      is_marquee: !!ann.is_marquee,
      starts_at: ann.starts_at ? ann.starts_at.slice(0,16) : '',
      ends_at: ann.ends_at ? ann.ends_at.slice(0,16) : '',
    });
  };

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Communications · Omnichannel delivery"
        icon={<MessageSquare />}
        title="Omnichannel Messaging"
        subtitle="SMS (Local BD & Twilio), WhatsApp Business API (invoice delivery), Telegram Bot (NOC alerts & daily revenue summaries), templates, and gateway tester."
        actions={(
          <>
            <AutomationShortcut compact label="Notification rules" category="notifications" />
            <button onClick={() => void load()} className="btn btn-outline"><RefreshCw className="w-4 h-4"/>Refresh</button>
          </>
        )}
      />
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><Send /></span><span className="dash-stat-body"><span className="dash-stat-label">Sent</span><span className="dash-stat-value">{Number(queueStats.SENT||0)}</span></span></div>
        <div className="dash-stat dash-stat-danger"><span className="dash-stat-icon"><History /></span><span className="dash-stat-body"><span className="dash-stat-label">Failed</span><span className="dash-stat-value">{Number(queueStats.FAILED||0)}</span></span></div>
        <div className="dash-stat dash-stat-warning"><span className="dash-stat-icon"><RefreshCw /></span><span className="dash-stat-body"><span className="dash-stat-label">Queued</span><span className="dash-stat-value">{Number(queueStats.QUEUED||0)}</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-icon"><Bot /></span><span className="dash-stat-body"><span className="dash-stat-label">Simulated</span><span className="dash-stat-value">{Number(queueStats.SIMULATED||0)}</span></span></div>
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-icon"><BarChart3 /></span><span className="dash-stat-body"><span className="dash-stat-label">Channels</span><span className="dash-stat-value">{channels.filter((c:any)=>c.enabled).length}/{channels.length}</span></span></div>
      </div>

      <div className="page-tabbar" role="tablist" aria-label="Messaging sections">
        {([
          ['channels','Channels & Templates'],
          ['campaigns','Campaigns & Announcements'],
          ['logs','Delivery Logs'],
          ['automation','Automation Rules'],
        ] as const).map(([k,label]) => (
          <button key={k} role="tab" aria-selected={tab===k} onClick={()=>selectTab(k)} className={`page-tab ${tab===k?'active':''}`}>{label}</button>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-2 space-y-3.5">
          {tab === 'channels' && (<>
          <div className="card p-3">
            <h2 className="card-title mb-3 flex items-center gap-2"><Smartphone className="w-4 h-4 text-primary"/>Messaging Channels</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {channels.map(ch => (
                <div key={ch.id} className="card card-body-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-sm">{ch.name}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">{ch.channel_type} • {ch.provider} {ch.is_default ? '• default' : ''}</div>
                    </div>
                    <span className={`badge ${ch.enabled?'badge-success':'badge-secondary'}`}>{ch.enabled?'ENABLED':'DISABLED'}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-2">Credentials: {ch.has_credentials?'configured':'not set'} • Webhook secret: {ch.has_webhook_secret?'set':'not set'}</div>
                  <div className="mt-3 flex gap-2">
                    <button onClick={()=>toggleChannel(ch)} disabled={!canManage} className="btn btn-outline btn-sm">{ch.enabled?'Disable':'Enable'}</button>
                  </div>
                </div>
              ))}
              {!channels.length && <div className="md:col-span-2"><div className="empty-panel">
                <span className="empty-panel-icon"><Smartphone className="w-5 h-5" /></span>
                <div>
                  <div className="text-sm font-semibold text-foreground">No channels configured</div>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-[280px] leading-relaxed">Add an SMS, WhatsApp or Telegram channel to start delivering customer notifications.</p>
                </div>
              </div></div>}
            </div>
            <div className="mt-3 text-xs text-muted-foreground">Local BD SMS (e.g. GreenWeb) and Twilio international SMS are supported as channels. WhatsApp Business API supports invoice delivery (including invoice PDF links) and Telegram Bot supports NOC alerts and daily executive revenue summaries when provider credentials/tokens are configured.</div>
          </div>

          <div className="card p-3">
            <h2 className="card-title mb-3 flex items-center gap-2"><FileText className="w-4 h-4 text-primary"/>Message Templates</h2>
            <div className="table-wrap overflow-auto max-h-[320px]" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Channel</th><th className="px-2 py-1.5">Purpose</th><th className="px-2 py-1.5">Preview</th></tr></thead>
                <tbody>{templates.map(t=>(
                  <tr key={t.id} className="border-b border-border/50 align-top"><td data-label="Name" className="px-2 py-1.5 text-[11px] font-medium">{t.name}</td><td data-label="Channel" className="px-2 py-1.5 text-[11px]">{t.channel_type}</td><td data-label="Purpose" className="px-2 py-1.5 text-[11px]">{t.purpose||'-'}</td><td data-label="Preview" className="px-2 py-1.5 text-[11px] text-muted-foreground max-w-[420px] truncate">{t.subject ? `[${t.subject}] ` : ''}{t.body}</td></tr>
                ))}{!templates.length && <tr><td colSpan={4} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No templates.</td></tr>}</tbody>
              </table>
            </div>
          </div>

          </>)}

          {tab === 'logs' && (
          <div className="card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="card-title flex items-center gap-2"><History className="w-4 h-4 text-primary"/>Notification Queue &amp; Delivery Logs</h2>
              <select className="form-select !w-auto !h-[30px] text-[11px]" value={queueStatus} onChange={e=>setQueueStatus(e.target.value)} title="Filter by status">
                <option value="">All statuses</option><option value="SENT">Delivered (SENT)</option><option value="FAILED">Failed</option><option value="QUEUED">Queued</option><option value="SIMULATED">Simulated</option>
              </select>
            </div>
            <div className="flex flex-wrap gap-2 mb-3 text-[11px]">
              <span className="badge badge-success">Delivered: {Number(queueStats.SENT || 0)}</span>
              <span className={`badge ${Number(queueStats.FAILED || 0) > 0 ? 'badge-danger' : 'badge-secondary'}`}>Failed: {Number(queueStats.FAILED || 0)}</span>
              <span className="badge badge-warning">Queued: {Number(queueStats.QUEUED || 0)}</span>
              <span className="badge badge-secondary">Simulated: {Number(queueStats.SIMULATED || 0)}</span>
              <span className="text-muted-foreground">(last 30 days; failed messages auto-retry up to 3 attempts)</span>
            </div>
            <div className="table-wrap overflow-auto max-h-[320px]" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover min-w-[820px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Time</th><th className="px-2 py-1.5">Channel</th><th className="px-2 py-1.5">Recipient</th><th className="px-2 py-1.5">Status</th><th className="px-2 py-1.5">Attempts</th><th className="px-2 py-1.5">Message</th><th className="px-2 py-1.5"></th></tr></thead>
                <tbody>{logs.map(l=>(
                  <tr key={l.id} className="border-b border-border/50 align-top"><td data-label="Time" className="px-2 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{l.created_at ? new Date(l.created_at).toLocaleString() : '-'}</td><td data-label="Channel" className="px-2 py-1.5 text-[11px]">{l.channel_type}<div className="text-muted-foreground">{l.provider}</div></td><td data-label="Recipient" className="px-2 py-1.5 text-[11px]">{l.recipient || '-'}</td><td data-label="Status" className="px-2 py-1.5 text-[11px]"><span className={`badge ${['SENT','SIMULATED'].includes(String(l.status))?'badge-success':String(l.status)==='FAILED'?'badge-danger':'badge-secondary'}`}>{l.status}</span>{l.error_message && <div className="text-danger text-[10px] max-w-[180px] truncate" title={l.error_message}>{l.error_message}</div>}</td><td data-label="Attempts" className="px-2 py-1.5 text-[11px] tabular-nums">{Number(l.attempts || 1)}</td><td data-label="Message" className="px-2 py-1.5 text-[11px] text-muted-foreground max-w-[320px] truncate" title={l.body||''}>{l.body}</td><td data-label="Action" className="px-2 py-1.5 text-[11px]">{(String(l.status) === 'FAILED' || String(l.status) === 'QUEUED') && <button onClick={()=>requeue(l.id)} disabled={!canManage} className="btn btn-outline btn-sm">Requeue</button>}</td></tr>
                ))}{!logs.length && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No messages in this status.</td></tr>}</tbody>
              </table>
            </div>
          </div>
          )}

          {tab === 'automation' && (
          <div className="card p-3">
            <div className="card-header px-0 pt-0"><h2 className="card-title flex items-center gap-2"><Settings2 className="w-4 h-4 text-primary"/>Automation Rules Control Panel</h2><span className="badge badge-secondary">{automationRules.length} rules</span></div>
            <div className="space-y-2">
              {automationRules.map((r: any) => (
                <div key={r.rule_key || r.id} className="p-3 rounded-xl border border-border bg-muted/20 flex items-center justify-between gap-3 flex-wrap">
                  <div><div className="font-semibold text-sm">{r.name || r.rule_key}</div><div className="text-xs text-muted-foreground">{r.description || r.rule_key}</div></div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`badge ${r.enabled ? 'badge-success' : 'badge-secondary'}`}>{r.enabled ? 'Enabled' : 'Disabled'}</span>
                    <span className={`badge ${r.dry_run ? 'badge-warning' : 'badge-outline'}`}>{r.dry_run ? 'Dry run' : 'Live'}</span>
                    <span className="text-[11px] text-muted-foreground font-mono">{r.last_status || '—'}</span>
                  </div>
                </div>
              ))}
              {!automationRules.length && <div className="text-sm text-muted-foreground">No automation rules visible (admin access may be required).</div>}
              <div className="text-xs text-muted-foreground">Manage run-now/dry-run toggles in System Health → Automation &amp; Schedulers.</div>
            </div>
          </div>
          )}

          {tab === 'campaigns' && (
          <div className="card p-3">
            <h2 className="card-title mb-2">Campaign Workspace</h2>
            <p className="text-sm text-muted-foreground">Use the campaign, announcement, and movie-server panels below to manage portal-facing communications and bulk outreach.</p>
          </div>
          )}
        </div>

        <div className="space-y-3">
          {(tab === 'channels' || tab === 'campaigns') && (<>
          <div className="card p-4 space-y-3">
            <h2 className="card-title"><Send className="w-4 h-4 text-primary"/>Gateway Tester (Dispatch Test SMS)</h2>
            <p className="text-xs text-muted-foreground">Select an SMS/messaging channel and send a test message. If live provider credentials are not configured, the gateway returns a simulated dispatch and logs it for verification.</p>
            <label className="block text-sm"><div className="form-label">Channel</div>
              <select className="form-select" value={test.channel_id} onChange={e=>setTest({...test,channel_id:e.target.value})}>
                <option value="">Select channel...</option>
                {channels.map(c => <option key={c.id} value={c.id}>{c.name} ({c.channel_type}/{c.provider}){c.enabled?'':' [disabled]'}</option>)}
              </select>
            </label>
            <label className="block text-sm"><div className="form-label">Recipient / To (phone, WhatsApp number, or Telegram chat id)</div>
              <input className="form-control" value={test.to} onChange={e=>setTest({...test,to:e.target.value})} placeholder="e.g. +8801XXXXXXXXX or chat id" />
            </label>
            <label className="block text-sm"><div className="form-label">Message</div>
              <textarea className="form-control min-h-[100px]" value={test.body} onChange={e=>setTest({...test,body:e.target.value})} />
            </label>
            <label className="block text-sm"><div className="form-label">Template Variables (JSON, optional)</div>
              <textarea className="form-control min-h-[70px] font-mono" value={test.variables} onChange={e=>setTest({...test,variables:e.target.value})} />
            </label>
            <div className="text-[11px] p-2 rounded-lg bg-muted/30 border border-border">
              <div className="font-semibold mb-1">Live template preview</div>
              <div className="text-muted-foreground whitespace-pre-wrap">{(() => { try { const vars = test.variables ? JSON.parse(test.variables) : {}; return String(test.body||'').replace(/\{\{\s*(\w+)\s*\}\}/g, (_m:any,k:string)=> String((vars as any)[k] ?? ('{' + '{' + k + '}' + '}'))); } catch { return 'Invalid variables JSON'; } })()}</div>
            </div>
            <button onClick={sendTest} disabled={sending || (!test.channel_id)} className="btn btn-primary w-full"><Send className="w-4 h-4"/>{sending?'Sending...':'Dispatch Test Message'}</button>
            <div className="text-[11px] text-muted-foreground">Tip: pick a BD Local SMS channel (GreenWeb) or Twilio SMS channel to test SMS dispatch as per verification milestone.</div>
          </div>

          <div className="card p-4 space-y-3">
            <h2 className="card-title"><UsersRound className="w-4 h-4 text-primary"/>Bulk SMS Campaign</h2>
            <p className="text-xs text-muted-foreground">Send a template (per-customer variables like name/due are filled automatically) or a custom body with <span className="font-mono">{`{{name}}`}</span> placeholders. Reseller SMS balance is charged per send when enabled for that reseller.</p>
            <label className="block text-sm"><div className="form-label">Template (optional)</div>
              <select className="form-select" value={bulk.template_name} onChange={e=>setBulk({...bulk,template_name:e.target.value})}>
                <option value="">Custom message body below</option>
                {templates.map(t=><option key={t.id} value={t.name}>{t.name} ({t.channel_type})</option>)}
              </select>
            </label>
            {!bulk.template_name && (
              <label className="block text-sm"><div className="form-label">Message body</div>
                <textarea className="form-control min-h-[80px]" value={bulk.body} onChange={e=>setBulk({...bulk,body:e.target.value})} />
              </label>
            )}
            <label className="block text-sm"><div className="form-label">Channel (optional)</div>
              <select className="form-select" value={bulk.channel_id} onChange={e=>setBulk({...bulk,channel_id:e.target.value})}>
                <option value="">Default channel</option>
                {channels.map(c=><option key={c.id} value={c.id}>{c.name} ({c.channel_type}/{c.provider})</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm"><div className="form-label">Status</div>
                <select className="form-select" value={bulk.status} onChange={e=>setBulk({...bulk,status:e.target.value})}>
                  <option value="">Any status</option>{['ACTIVE','PENDING','SUSPENDED','EXPIRED'].map(s=><option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="block text-sm"><div className="form-label">Package</div>
                <input className="form-control" value={bulk.package_name} onChange={e=>setBulk({...bulk,package_name:e.target.value})} placeholder="Package name" />
              </label>
              <label className="block text-sm"><div className="form-label">Expiring within (days)</div>
                <input type="number" min="1" className="form-control" value={bulk.expiring_days} onChange={e=>setBulk({...bulk,expiring_days:e.target.value})} placeholder="e.g. 7" />
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none pt-5">
                <input type="checkbox" className="form-checkbox" checked={bulk.due_only} onChange={e=>setBulk({...bulk,due_only:e.target.checked})} />
                Only with due
              </label>
            </div>
            <div className="flex gap-2">
              <button onClick={previewBulk} disabled={!canManage} className="btn btn-outline flex-1">Preview recipients</button>
              <button onClick={sendBulk} disabled={bulkBusy || !canManage || (!bulk.template_name && !bulk.body.trim())} className="btn btn-primary flex-1"><Send className="w-4 h-4"/>{bulkBusy ? 'Sending…' : 'Send Bulk'}</button>
            </div>
            {bulkPreview !== null && <div className="text-xs text-muted-foreground">Preview: {bulkPreview} recipient(s) with a phone number match these filters (capped at 500).</div>}
          </div>

          <div className="card p-4 space-y-2 text-sm">
            <h2 className="card-title"><Bot className="w-4 h-4 text-primary"/>Automation Channels</h2>
            <div className="text-xs text-muted-foreground space-y-2">
              <p><b>WhatsApp Business API:</b> template/message delivery supported; invoice delivery can include invoice PDF links (configure access token & phone number id).</p>
              <p><b>Telegram Bot:</b> NOC alerts and daily executive revenue summaries supported (configure bot token and chat id).</p>
              <p><b>SMS:</b> Local Bangladesh gateways (GreenWeb) and Twilio international SMS.</p>
            </div>
          </div>
          </>)}
        </div>
      </div>

      {tab === 'campaigns' && (<>
      {/* Portal Announcements */}
      <div className="card p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="card-title flex items-center gap-2"><Megaphone className="w-4 h-4 text-primary"/>Portal Announcements</h2>
          <span className="text-xs text-muted-foreground">Shown to subscribers in the Self-Care Portal</span>
        </div>

        {/* Table of existing announcements */}
        <div className="table-wrap overflow-auto max-h-[280px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover min-w-[640px] mobile-card-table">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-border">
                <th className="px-2 py-1.5">Title</th>
                <th className="px-2 py-1.5">Active</th>
                <th className="px-2 py-1.5">From</th>
                <th className="px-2 py-1.5">Until</th>
                <th className="px-2 py-1.5">Created</th>
                <th className="px-2 py-1.5"></th>
              </tr>
            </thead>
            <tbody>
              {announcements.map(a => (
                <tr key={a.id} className="border-b border-border/50 align-middle">
                  <td data-label="Title" className="px-2 py-1.5 text-[12px] font-medium max-w-[220px]">
                    <div className="truncate">{a.title}</div>
                    <div className="text-muted-foreground text-[11px] truncate">{a.body}</div>
                  </td>
                  <td data-label="Active" className="px-2 py-1.5 text-[11px]">
                    <span className={`badge ${a.is_active ? 'badge-success' : 'badge-secondary'}`}>{a.is_active ? 'Active' : 'Inactive'}</span>
                  </td>
                  <td data-label="From" className="px-2 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.starts_at ? new Date(a.starts_at).toLocaleString() : '—'}</td>
                  <td data-label="Until" className="px-2 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.ends_at ? new Date(a.ends_at).toLocaleString() : '—'}</td>
                  <td data-label="Created" className="px-2 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.created_at ? new Date(a.created_at).toLocaleString() : '—'}</td>
                  <td data-label="Actions" className="px-2 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <button onClick={() => startEditAnn(a)} disabled={!canManage} className="btn btn-outline btn-sm py-0.5 px-2 text-[11px]">Edit</button>
                      <button onClick={() => deleteAnnouncement(a.id)} disabled={!canManage} className="btn btn-sm py-0.5 px-2 text-[11px] text-danger border border-danger/30 hover:bg-danger/10"><Trash2 className="w-3 h-3"/></button>
                    </div>
                  </td>
                </tr>
              ))}
              {!announcements.length && <tr><td colSpan={6} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No announcements yet. Create one below.</td></tr>}
            </tbody>
          </table>
        </div>

        {/* Create / Edit form */}
        {canManage && (
          <div className="border-t border-border pt-4 space-y-3">
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              <PlusCircle className="w-4 h-4 text-primary"/>
              {editingAnn ? `Editing: ${editingAnn.title}` : 'New Announcement'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="block text-sm md:col-span-2">
                <div className="form-label">Title <span className="text-danger">*</span></div>
                <input className="form-control" value={annForm.title} onChange={e=>setAnnForm({...annForm,title:e.target.value})} placeholder="e.g. Scheduled maintenance on Dec 1" />
              </label>
              <label className="block text-sm md:col-span-2">
                <div className="form-label">Body / Message <span className="text-danger">*</span></div>
                <textarea className="form-control min-h-[80px]" value={annForm.body} onChange={e=>setAnnForm({...annForm,body:e.target.value})} placeholder="Message shown to subscribers in the portal..." />
              </label>
              <label className="block text-sm">
                <div className="form-label">Start Date/Time (optional)</div>
                <input type="datetime-local" className="form-control" value={annForm.starts_at} onChange={e=>setAnnForm({...annForm,starts_at:e.target.value})} />
              </label>
              <label className="block text-sm">
                <div className="form-label">End Date/Time (optional)</div>
                <input type="datetime-local" className="form-control" value={annForm.ends_at} onChange={e=>setAnnForm({...annForm,ends_at:e.target.value})} />
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <input type="checkbox" className="form-checkbox" checked={annForm.is_active} onChange={e=>setAnnForm({...annForm,is_active:e.target.checked})} />
                Active (visible to subscribers immediately)
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <input type="checkbox" className="form-checkbox" checked={annForm.is_marquee} onChange={e=>setAnnForm({...annForm,is_marquee:e.target.checked})} />
                Marquee (scrolling strip on portal home)
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={saveAnnouncement} disabled={annSaving} className="btn btn-primary">
                <Megaphone className="w-4 h-4"/>{annSaving ? 'Saving…' : editingAnn ? 'Update Announcement' : 'Create Announcement'}
              </button>
              {editingAnn && (
                <button onClick={()=>{ setEditingAnn(null); setAnnForm({ title:'', body:'', is_active: true, is_marquee: false, starts_at:'', ends_at:'' }); }} className="btn btn-outline">Cancel</button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Portal Movie Servers */}
      <div className="card p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="card-title flex items-center gap-2"><Clapperboard className="w-4 h-4 text-primary"/>Portal Movie Servers</h2>
          <span className="text-xs text-muted-foreground">Streaming links shown to subscribers in the portal “Movies” tab</span>
        </div>
        <div className="table-wrap overflow-auto max-h-[220px]" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="table table-hover min-w-[640px] mobile-card-table">
            <thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Category</th><th className="px-2 py-1.5">URL</th><th className="px-2 py-1.5">Order</th><th className="px-2 py-1.5">Active</th><th className="px-2 py-1.5"></th></tr></thead>
            <tbody>
              {movies.map((m:any) => (
                <tr key={m.id} className="border-b border-border/50 align-middle">
                  <td data-label="Name" className="px-2 py-1.5 text-[12px] font-medium">{m.name}</td>
                  <td data-label="Category" className="px-2 py-1.5 text-[11px]">{m.category}</td>
                  <td data-label="URL" className="px-2 py-1.5 text-[11px] text-muted-foreground max-w-[260px] truncate">{m.url}</td>
                  <td data-label="Order" className="px-2 py-1.5 text-[11px] tabular-nums">{m.sort_order}</td>
                  <td data-label="Active" className="px-2 py-1.5 text-[11px]"><span className={`badge ${m.is_active ? 'badge-success' : 'badge-secondary'}`}>{m.is_active ? 'Active' : 'Inactive'}</span></td>
                  <td data-label="Actions" className="px-2 py-1.5"><button onClick={()=>deleteMovie(m.id)} disabled={!canManage} className="btn btn-sm py-0.5 px-2 text-[11px] text-danger border border-danger/30 hover:bg-danger/10"><Trash2 className="w-3 h-3"/></button></td>
                </tr>
              ))}
              {!movies.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground text-[11px]">No movie servers yet. Add one below.</td></tr>}
            </tbody>
          </table>
        </div>
        {canManage && (
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2 items-end">
            <label className="block text-sm md:col-span-2"><div className="form-label">Name</div><input className="form-control" value={movieForm.name} onChange={e=>setMovieForm({...movieForm,name:e.target.value})} placeholder="Server name" /></label>
            <label className="block text-sm md:col-span-2"><div className="form-label">URL</div><input className="form-control" value={movieForm.url} onChange={e=>setMovieForm({...movieForm,url:e.target.value})} placeholder="http://…" /></label>
            <label className="block text-sm"><div className="form-label">Category</div><input className="form-control" value={movieForm.category} onChange={e=>setMovieForm({...movieForm,category:e.target.value})} /></label>
            <label className="block text-sm"><div className="form-label">Sort order</div><input type="number" className="form-control" value={movieForm.sort_order} onChange={e=>setMovieForm({...movieForm,sort_order:e.target.value})} /></label>
            <button onClick={saveMovie} disabled={!movieForm.name.trim() || !movieForm.url.trim()} className="btn btn-primary"><PlusCircle className="w-4 h-4"/>Add Movie Server</button>
          </div>
        )}
      </div>
      </>)}
    </div>
  );
}