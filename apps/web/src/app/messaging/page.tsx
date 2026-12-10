'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Send, MessageSquare, Bot, Smartphone, FileText, Megaphone, Trash2, PlusCircle } from 'lucide-react';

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
  const [annForm, setAnnForm] = useState<any>({ title:'', body:'', is_active: true, starts_at:'', ends_at:'' });
  const [annSaving, setAnnSaving] = useState(false);
  const [editingAnn, setEditingAnn] = useState<AnyObj|null>(null);

  const canManage = ['SUPER_ADMIN','BILLING_OPERATOR','NOC_ENGINEER'].includes(String(user?.role));

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    try {
      const [c,t,l,an] = await Promise.all([
        apiFetch<any>('/api/messaging/channels', {}, token),
        apiFetch<any>('/api/messaging/templates', {}, token),
        apiFetch<any>('/api/messaging/logs?limit=100', {}, token),
        apiFetch<any>('/api/messaging/announcements', {}, token),
      ]);
      setChannels(c.data || []); setTemplates(t.data || []); setLogs(l.data || []); setAnnouncements(an.data || []);
      if (!test.channel_id && (c.data||[]).length) setTest((v:any)=>({...v, channel_id: c.data[0].id}));
    } catch(e:any){ setErr(e.message); } finally { setLoading(false); }
  }, [token, test.channel_id]);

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
      setAnnForm({ title:'', body:'', is_active: true, starts_at:'', ends_at:'' });
      setEditingAnn(null);
      await load();
    } catch(e:any){ setErr(e.message); } finally { setAnnSaving(false); }
  };

  const deleteAnnouncement = async (id: string) => {
    if (!token || !confirm('Delete this announcement?')) return;
    try {
      await apiFetch(`/api/messaging/announcements/${id}`, { method: 'DELETE' }, token);
      setMsg('Announcement deleted.');
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const startEditAnn = (ann: AnyObj) => {
    setEditingAnn(ann);
    setAnnForm({
      title: ann.title || '',
      body: ann.body || '',
      is_active: ann.is_active !== false,
      starts_at: ann.starts_at ? ann.starts_at.slice(0,16) : '',
      ends_at: ann.ends_at ? ann.ends_at.slice(0,16) : '',
    });
  };

  return (
    <div className="space-y-5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Communications · Omnichannel delivery</span>
          <h1 className="page-title"><span className="page-title-icon"><MessageSquare /></span>Omnichannel Messaging</h1>
          <p className="page-subtitle">SMS (Local BD &amp; Twilio), WhatsApp Business API (invoice delivery), Telegram Bot (NOC alerts &amp; daily revenue summaries), templates, and gateway tester.</p>
        </div>
        <div className="page-actions"><button onClick={load} className="btn btn-outline"><RefreshCw className="w-4 h-4"/>Refresh</button></div>
      </div>
      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 space-y-5">
          <div className="card p-4">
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

          <div className="card p-4">
            <h2 className="card-title mb-3 flex items-center gap-2"><FileText className="w-4 h-4 text-primary"/>Message Templates</h2>
            <div className="table-wrap overflow-auto max-h-[320px]">
              <table className="table table-hover min-w-[720px]"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-3 py-2.5">Name</th><th className="px-3 py-2.5">Channel</th><th className="px-3 py-2.5">Purpose</th><th className="px-3 py-2.5">Preview</th></tr></thead>
                <tbody>{templates.map(t=>(
                  <tr key={t.id} className="border-b border-border/50 align-top"><td className="px-3 py-2.5 text-[11px] font-medium">{t.name}</td><td className="px-3 py-2.5 text-[11px]">{t.channel_type}</td><td className="px-3 py-2.5 text-[11px]">{t.purpose||'-'}</td><td className="px-3 py-2.5 text-[11px] text-muted-foreground max-w-[420px] truncate">{t.subject ? `[${t.subject}] ` : ''}{t.body}</td></tr>
                ))}{!templates.length && <tr><td colSpan={4} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No templates.</td></tr>}</tbody>
              </table>
            </div>
          </div>

          <div className="card p-4">
            <h2 className="card-title mb-3 flex items-center gap-2"><MessageSquare className="w-4 h-4 text-primary"/>Delivery Logs</h2>
            <div className="table-wrap overflow-auto max-h-[320px]">
              <table className="table table-hover min-w-[720px]"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-3 py-2.5">Time</th><th className="px-3 py-2.5">Channel</th><th className="px-3 py-2.5">Recipient</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5">Message</th></tr></thead>
                <tbody>{logs.map(l=>(
                  <tr key={l.id} className="border-b border-border/50 align-top"><td className="px-3 py-2.5 text-[11px] text-muted-foreground whitespace-nowrap">{l.created_at ? new Date(l.created_at).toLocaleString() : '-'}</td><td className="px-3 py-2.5 text-[11px]">{l.channel_type}<div className="text-muted-foreground">{l.provider}</div></td><td className="px-3 py-2.5 text-[11px]">{l.recipient || '-'}</td><td className="px-3 py-2.5 text-[11px]"><span className={`badge ${['SENT','SIMULATED'].includes(String(l.status))?'badge-success':String(l.status)==='FAILED'?'badge-danger':'badge-secondary'}`}>{l.status}</span></td><td className="px-3 py-2.5 text-[11px] text-muted-foreground max-w-[360px] truncate" title={l.body||''}>{l.body}</td></tr>
                ))}{!logs.length && <tr><td colSpan={5} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No messages sent yet.</td></tr>}</tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="space-y-5">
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
            <button onClick={sendTest} disabled={sending || (!test.channel_id)} className="btn btn-primary w-full"><Send className="w-4 h-4"/>{sending?'Sending...':'Dispatch Test Message'}</button>
            <div className="text-[11px] text-muted-foreground">Tip: pick a BD Local SMS channel (GreenWeb) or Twilio SMS channel to test SMS dispatch as per verification milestone.</div>
          </div>

          <div className="card p-4 space-y-2 text-sm">
            <h2 className="card-title"><Bot className="w-4 h-4 text-primary"/>Automation Channels</h2>
            <div className="text-xs text-muted-foreground space-y-2">
              <p><b>WhatsApp Business API:</b> template/message delivery supported; invoice delivery can include invoice PDF links (configure access token & phone number id).</p>
              <p><b>Telegram Bot:</b> NOC alerts and daily executive revenue summaries supported (configure bot token and chat id).</p>
              <p><b>SMS:</b> Local Bangladesh gateways (GreenWeb) and Twilio international SMS.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Portal Announcements */}
      <div className="card p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="card-title flex items-center gap-2"><Megaphone className="w-4 h-4 text-primary"/>Portal Announcements</h2>
          <span className="text-xs text-muted-foreground">Shown to subscribers in the Self-Care Portal</span>
        </div>

        {/* Table of existing announcements */}
        <div className="table-wrap overflow-auto max-h-[280px]">
          <table className="table table-hover min-w-[640px]">
            <thead className="sticky top-0 z-10">
              <tr className="border-b border-border">
                <th className="px-3 py-2.5">Title</th>
                <th className="px-3 py-2.5">Active</th>
                <th className="px-3 py-2.5">From</th>
                <th className="px-3 py-2.5">Until</th>
                <th className="px-3 py-2.5">Created</th>
                <th className="px-3 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {announcements.map(a => (
                <tr key={a.id} className="border-b border-border/50 align-middle">
                  <td className="px-3 py-2.5 text-[12px] font-medium max-w-[220px]">
                    <div className="truncate">{a.title}</div>
                    <div className="text-muted-foreground text-[11px] truncate">{a.body}</div>
                  </td>
                  <td className="px-3 py-2.5 text-[11px]">
                    <span className={`badge ${a.is_active ? 'badge-success' : 'badge-secondary'}`}>{a.is_active ? 'Active' : 'Inactive'}</span>
                  </td>
                  <td className="px-3 py-2.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.starts_at ? new Date(a.starts_at).toLocaleString() : '—'}</td>
                  <td className="px-3 py-2.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.ends_at ? new Date(a.ends_at).toLocaleString() : '—'}</td>
                  <td className="px-3 py-2.5 text-[11px] text-muted-foreground whitespace-nowrap">{a.created_at ? new Date(a.created_at).toLocaleString() : '—'}</td>
                  <td className="px-3 py-2.5">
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
            </div>
            <div className="flex items-center gap-2">
              <button onClick={saveAnnouncement} disabled={annSaving} className="btn btn-primary">
                <Megaphone className="w-4 h-4"/>{annSaving ? 'Saving…' : editingAnn ? 'Update Announcement' : 'Create Announcement'}
              </button>
              {editingAnn && (
                <button onClick={()=>{ setEditingAnn(null); setAnnForm({ title:'', body:'', is_active: true, starts_at:'', ends_at:'' }); }} className="btn btn-outline">Cancel</button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
