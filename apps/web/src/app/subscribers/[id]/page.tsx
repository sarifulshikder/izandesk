'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, downloadAuthenticatedFile, getApiBaseUrl } from '@/lib/api';
import { displayDate, displayDateTime, formatDateTimeLocalInput } from '@/lib/timezone';
import {
  ArrowLeft, RefreshCw, User, Activity, Package, MessageSquare, History, Wifi, ShieldCheck, CreditCard,
  Pencil, Ban, Play, Unplug, Signal, Download, Ticket, Copy, Phone, MessageCircle, MapPin, UserCheck,
  LogOut, RotateCcw, Trash2, CalendarX, Gauge, Upload, FileText, CheckCircle2, XCircle, Send, ExternalLink,
} from 'lucide-react';
import { TelemetryChart } from '@/components/charts/telemetry-chart';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { useToast } from '@/components/ui/toast';
import { SubscriberFormWizard } from '@/components/subscribers/subscriber-form-wizard';
import { SubscriberRenewModal } from '@/components/subscribers/subscriber-renew-modal';
import { ErrorState } from '@/components/ui/state-panels';

function badge(status: string) {
  const s = String(status || '').toUpperCase();
  if (['ACTIVE','ONLINE','COMPLETED','VERIFIED','PAID'].includes(s)) return 'badge-success';
  if (['SUSPENDED','EXPIRED','FAILED','REJECTED','OVERDUE'].includes(s)) return 'badge-danger';
  if (['PENDING','DUE','PARTIAL'].includes(s)) return 'badge-warning';
  return 'badge-secondary';
}
function fmtDate(d: any) { return displayDateTime(d); }
function money(v: any) { return `৳${Number(v || 0).toLocaleString()}`; }
function waLink(phone?: string | null) {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  const norm = digits.startsWith('880') ? digits : digits.startsWith('0') ? `880${digits.slice(1)}` : digits.length === 10 ? `880${digits}` : digits;
  return `https://wa.me/${norm}`;
}
function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-1.5 border-b border-border/50 last:border-0 text-sm"><span className="text-muted-foreground">{k}</span><span className="font-medium text-right break-all">{v ?? '-'}</span></div>;
}
function CopyBtn({ value, label, onCopy }: { value: any; label: string; onCopy: (label: string, value: any) => void }) {
  const txt = String(value || '').trim();
  if (!txt || txt === '-') return null;
  return (
    <button
      type="button"
      onClick={() => onCopy(label, txt)}
      className="inline-flex items-center justify-center p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
    >
      <Copy className="w-3 h-3" />
    </button>
  );
}

export default function Subscriber360Page() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || '');
  const { token, user } = useAuth();
  const toast = useToast();
  const [d, setD] = useState<any>(null);
  const [fupLogs, setFupLogs] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [equipment, setEquipment] = useState<any[]>([]);
  const [comms, setComms] = useState<any[]>([]);
  const [kyc, setKyc] = useState<any>(null);
  const [telemetryHist, setTelemetryHist] = useState<any[]>([]);
  const [ledger, setLedger] = useState<any>(null);
  const [onuRows, setOnuRows] = useState<any[]>([]);
  const [diag, setDiag] = useState<any>(null);
  const [routerState, setRouterState] = useState<any>(null);
  const [routerStateBusy, setRouterStateBusy] = useState(false);
  const [fixBusy, setFixBusy] = useState(false);
  const [ipamPools, setIpamPools] = useState<any[]>([]);
  const [ipamRows, setIpamRows] = useState<any[]>([]);
  const [ipamBusy, setIpamBusy] = useState(false);
  const [ipamAssign, setIpamAssign] = useState({ pool_id: '', ip: '' });
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [probeResults, setProbeResults] = useState<any[] | null>(null);
  const [kycDocType, setKycDocType] = useState('NID');
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message?: React.ReactNode;
    tone?: 'danger' | 'primary';
    confirmLabel?: string;
    requireReason?: boolean;
    reasonLabel?: string;
    reasonPlaceholder?: string;
    onConfirm?: (reason?: string) => void;
  }>({ open: false, title: '' });
  const [promptState, setPromptState] = useState<{
    open: boolean;
    title: string;
    description?: React.ReactNode;
    label?: string;
    placeholder?: string;
    defaultValue?: string;
    multiline?: boolean;
    confirmLabel?: string;
    fields?: Array<{ name: string; label: string; placeholder?: string; defaultValue?: string; type?: 'text' | 'textarea' | 'number'; required?: boolean }>;
    onConfirm?: (val: string | Record<string, string>) => void;
  }>({ open: false, title: '' });
  // recharge & activate (created-EXPIRED / expired)
  const [rechargeBusy, setRechargeBusy] = useState(false);
  const [rechargeMsg, setRechargeMsg] = useState<string | null>(null);
  const [rechargeMethod, setRechargeMethod] = useState('CASH');
  const [graceDays, setGraceDays] = useState('2');
  const [graceBusy, setGraceBusy] = useState(false);
  const [expiryEdit, setExpiryEdit] = useState('');
  const [expiryBusy, setExpiryBusy] = useState(false);
  const role = String(user?.role || '');
  const canRechargeAdmin = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(role);
  const canViewBilling = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(role);
  const canEditSubscriber = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER', 'TECHNICIAN', 'RESELLER'].includes(role);
  const canSuspendSubscriber = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER', 'RESELLER'].includes(role);
  const canDisconnectSubscriber = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER', 'RESELLER'].includes(role);
  const canDeleteSubscriber = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'RESELLER'].includes(role);
  const canReviewKyc = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'TECHNICIAN'].includes(role);
  const canUploadKyc = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'TECHNICIAN', 'RESELLER'].includes(role);
  const canMessagingSend = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'NOC_ENGINEER'].includes(role);

  const load = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true); setErr(null);
    try {
      const [sub, fl, hist, eq, cm, kp, th, dg] = await Promise.all([
        apiFetch<any>(`/api/subscribers/${id}`, {}, token),
        apiFetch<any>(`/api/billing/fup/logs?subscriber_id=${id}`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/subscribers/${id}/history`, {}, token).catch(()=>({data:{status_changes:[]}})),
        apiFetch<any>(`/api/subscriber-equipment/subscriber/${id}`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/subscriber-communications/subscriber/${id}?limit=50`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/kyc/profiles/${id}`, {}, token).catch(()=>({data:null})),
        apiFetch<any>(`/api/subscribers/${id}/telemetry-history?hours=24`, {}, token).catch(()=>({data:[]})),
        apiFetch<any>(`/api/subscribers/${id}/diagnostics?fresh=1`, {}, token).catch(()=>null),
      ]);
      const eqRows = eq?.data||[];
      setD(sub); setFupLogs(fl?.data||[]); setHistory(hist?.data?.status_changes||[]); setEquipment(eqRows); setComms(cm?.data||[]); setKyc(kp?.data||null); setTelemetryHist(th?.data||[]); setDiag(dg);
      const local = formatDateTimeLocalInput(sub?.expiry_at);
      if (local) {
        setExpiryEdit((prev) => prev || local);
      } else if (sub?.expiry_date) {
        setExpiryEdit((prev) => prev || `${String(sub.expiry_date).slice(0, 10)}T23:59`);
      }
      try { const lg = await apiFetch<any>(`/api/subscribers/${id}/ledger`, {}, token); setLedger(lg?.data || null); } catch { setLedger(null); }
      // Use subscriber-scoped live payload (ping=0) instead of downloading the full /api/olt/onus catalog.
      try {
        const live = await apiFetch<any>(`/api/subscribers/${id}/live?ping=0`, {}, token).catch(()=>null);
        setOnuRows(Array.isArray(live?.onu?.linked) ? live.onu.linked : []);
      } catch { setOnuRows([]); }
    } catch (e: any) { setErr(e.message || 'Failed to load subscriber'); }
    finally { setLoading(false); }
  }, [token, id]);
  const loadIpamPools = useCallback(async () => {
    if (!token) return;
    try { const r = await apiFetch<any>('/api/ipam/pools', {}, token); setIpamPools(r.data || []); } catch {}
    if (id) { try { const r = await apiFetch<any>(`/api/ipam/subscriber/${id}`, {}, token); setIpamRows(r.data || []); } catch {} }
  }, [token, id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadIpamPools(); }, [loadIpamPools]);
  useEffect(() => {
    if (!d?.id) return;
    if (String(d.connection_type || '').toUpperCase() !== 'PPPOE') return;
    if (!d.router_id || !d.username) return;
    void loadRouterState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.id, d?.connection_type, d?.router_id, d?.username]);

  const releaseIpamIp = async () => {
    if (!token || !id) return;
    setIpamBusy(true); setActionErr(null); setRechargeMsg(null);
    try {
      const r = await apiFetch<any>(`/api/ipam/subscriber/${id}/release`, { method:'POST', body: JSON.stringify({}) }, token);
      setRechargeMsg(`Released ${r?.released || 0} IPAM allocation(s).`);
      await Promise.all([load(), loadIpamPools(), loadRouterState()]);
    } catch(e:any){ setActionErr(e?.message || 'Release failed'); }
    finally { setIpamBusy(false); }
  };

  const allocateIpamIp = async () => {
    if (!token || !id) return;
    setIpamBusy(true); setActionErr(null); setRechargeMsg(null);
    try {
      const r = await apiFetch<any>('/api/ipam/addresses/allocate', { method:'POST', body: JSON.stringify({ subscriber_id: id, pool_id: ipamAssign.pool_id || undefined, ip: ipamAssign.ip || undefined }) }, token);
      setRechargeMsg(`IP ${r?.address?.ip || ipamAssign.ip || ''} allocated to subscriber and synced.`);
      setIpamAssign({ pool_id:'', ip:'' });
      await Promise.all([load(), loadIpamPools(), loadRouterState()]);
    } catch(e:any){ setActionErr(e?.message || 'IP allocation failed'); }
    finally { setIpamBusy(false); }
  };

  const loadRouterState = async () => {
    if (!token || !id) return null;
    setRouterStateBusy(true);
    try {
      const r = await apiFetch<any>(`/api/subscribers/${id}/router-state`, {}, token);
      setRouterState(r);
      return r;
    } catch (e: any) {
      const errRes = { ok: false, error: e?.message || String(e) };
      setRouterState(errRes);
      return errRes;
    } finally {
      setRouterStateBusy(false);
    }
  };

  const fixDrift = async () => {
    if (!token || !id) return;
    setFixBusy(true); setRechargeMsg(null); setActionErr(null);
    try {
      const r = await apiFetch<any>(`/api/subscribers/${id}/fix-drift`, { method: 'POST', body: JSON.stringify({}) }, token);
      const prov = r?.result?.results || {};
      const bits = [prov.router?.ok ? 'router synced' : '', prov.router_disconnect?.ok ? 'session disconnected' : '', prov.radius_sync?.ok ? 'radius synced' : '', prov.coa?.ok ? 'CoA sent' : ''].filter(Boolean).join(', ');
      setRechargeMsg(`Drift fix applied.${bits ? ` ${bits}.` : ''} Verifying router state...`);
      await load();
      const rs = await loadRouterState();
      const st = rs?.state || {};
      const prof = String(st?.secret?.profile || st?.active?.profile || '-');
      const q = st?.queue?.['max-limit'] || st?.queue?.max_limit || '-';
      const active = st?.active?.name ? `online (${st?.active?.address || '-'})` : 'offline';
      if (rs?.ok) setRechargeMsg(`Drift fix applied.${bits ? ` ${bits}.` : ''} Router check: profile ${prof}, queue ${q}, session ${active}.`);
    } catch (e: any) {
      setActionErr(e?.message || 'Failed to fix drift');
    } finally {
      setFixBusy(false);
    }
  };

  const recharge = async () => {
    if (!token || !id) return;
    setRechargeBusy(true); setRechargeMsg(null); setActionErr(null);
    try {
      const r = await apiFetch<any>(`/api/subscribers/${id}/renew`, { method: 'POST', body: JSON.stringify({ method: rechargeMethod }) }, token);
      setRechargeMsg(`Recharged ${money(r.amount)} (${r.method}). Subscriber ACTIVE; new expiry ${displayDateTime(r.expiry_at || r.expiry_date)}. Payment recorded. Verifying router state...`);
      await load();
      try {
        const rs = await apiFetch<any>(`/api/subscribers/${id}/router-state`, {}, token);
        setRouterState(rs);
        const st = rs?.state || {};
        const prof = String(st?.secret?.profile || st?.active?.profile || '-');
        const q = st?.queue?.['max-limit'] || st?.queue?.max_limit || '-';
        const active = st?.active?.name ? `online (${st?.active?.address || '-'})` : 'offline';
        setRechargeMsg(`Recharged ${money(r.amount)} (${r.method}). Subscriber ACTIVE; new expiry ${displayDateTime(r.expiry_at || r.expiry_date)}. Router check: profile ${prof}, queue ${q}, session ${active}.`);
      } catch {
        setRechargeMsg(`Recharged ${money(r.amount)} (${r.method}). Subscriber ACTIVE; new expiry ${displayDateTime(r.expiry_at || r.expiry_date)}. Router check unavailable.`);
      }
    } catch (e: any) { setActionErr(e.message || 'Recharge failed'); }
    finally { setRechargeBusy(false); }
  };

  const grantGrace = async () => {
    if (!token || !id) return;
    const days = Number(graceDays);
    if (!Number.isFinite(days) || days < 1 || days > 90) { setActionErr('Grace days must be between 1 and 90.'); return; }
    setGraceBusy(true); setRechargeMsg(null); setActionErr(null);
    try {
      const r = await apiFetch<any>(`/api/billing/subscribers/${id}/grant-grace`, { method: 'POST', body: JSON.stringify({ days }) }, token);
      setRechargeMsg(`Grace granted for ${r.days} day(s). Grace until ${r.grace_until}. Subscriber stays in restricted/walled-garden access until then.`);
      await load();
    } catch (e: any) { setActionErr(e.message || 'Failed to grant grace'); }
    finally { setGraceBusy(false); }
  };

  const saveExpiry = async () => {
    if (!token || !id) return;
    if (!expiryEdit) { setActionErr('Pick an expiry date and time.'); return; }
    setExpiryBusy(true); setRechargeMsg(null); setActionErr(null);
    try {
      const r = await apiFetch<any>(`/api/billing/subscribers/${id}/set-expiry`, { method: 'POST', body: JSON.stringify({ expiry_at: expiryEdit }) }, token);
      setRechargeMsg(`Validity updated. Expiry: ${displayDateTime(r.expiry_at || r.expiry_date)} (${r.is_future ? 'ACTIVE' : 'EXPIRED'}).`);
      await load();
    } catch (e: any) { setActionErr(e.message || 'Failed to update expiry'); }
    finally { setExpiryBusy(false); }
  };

  const copyToClipboard = useCallback(async (label: string, val: any) => {
    const txt = String(val || '').trim();
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      toast.success(`${label} copied: ${txt}`);
    } catch {
      toast.error('Clipboard access unavailable');
    }
  }, [toast]);

  const runAction = async (key: string, fn: () => Promise<string | void>, opts?: { refreshRouter?: boolean }) => {
    if (!token || !id) return;
    setBusyAction(key);
    setActionErr(null);
    setRechargeMsg(null);
    try {
      const msg = await fn();
      if (msg) {
        setRechargeMsg(msg);
        toast.success(msg);
      }
      await load();
      if (opts?.refreshRouter) await loadRouterState();
    } catch (e: any) {
      const m = e?.message || 'Action failed';
      setActionErr(m);
      toast.error(m);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = () => {
    setConfirmState({
      open: true,
      title: `Disconnect active session?`,
      message: `Kicks active session for ${d?.username || d?.full_name || id} on the router/NAS so they reconnect fresh.`,
      tone: 'danger',
      confirmLabel: 'Disconnect',
      onConfirm: () => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('disconnect', async () => {
          const r = await apiFetch<any>(`/api/subscribers/${id}/disconnect`, { method: 'POST', body: JSON.stringify({}) }, token);
          return r?.message || 'Disconnect requested';
        }, { refreshRouter: true });
      },
    });
  };

  const handleSuspend = () => {
    setConfirmState({
      open: true,
      title: `Suspend ${d?.full_name || d?.client_code}?`,
      message: 'Service access will be isolated until reactivated or recharged.',
      tone: 'danger',
      confirmLabel: 'Suspend',
      requireReason: true,
      reasonLabel: 'Suspension reason',
      reasonPlaceholder: 'e.g. Manual suspension / customer request',
      onConfirm: (reason) => {
        setConfirmState((s) => ({ ...s, open: false }));
        const finalReason = reason || 'Manual suspension';
        void runAction('suspend', async () => {
          if (canRechargeAdmin) {
            await apiFetch(`/api/billing/subscribers/${id}/suspend`, { method: 'POST', body: JSON.stringify({ reason: finalReason }) }, token);
          } else {
            const r = await apiFetch<any>('/api/subscribers/batch', { method: 'POST', body: JSON.stringify({ action: 'suspend', ids: [id], params: { reason: finalReason } }) }, token);
            if (r?.results?.[0]?.ok === false) throw new Error(r.results[0].error || r.results[0].message || 'Suspend failed');
          }
          return `Suspended ${d?.full_name || d?.client_code}.`;
        }, { refreshRouter: true });
      },
    });
  };

  const handleReactivate = () => {
    setConfirmState({
      open: true,
      title: `Reactivate ${d?.full_name || d?.client_code}?`,
      message: 'Restores normal service profile and clears walled garden / manual suspension.',
      tone: 'primary',
      confirmLabel: 'Reactivate',
      requireReason: true,
      reasonLabel: 'Reactivation reason',
      reasonPlaceholder: 'e.g. Payment verified / issue resolved',
      onConfirm: (reason) => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('reactivate', async () => {
          await apiFetch(`/api/billing/subscribers/${id}/reactivate`, { method: 'POST', body: JSON.stringify({ reason: reason || 'Manual reactivation from 360°' }) }, token);
          return `Reactivated ${d?.full_name || d?.client_code}.`;
        }, { refreshRouter: true });
      },
    });
  };

  const handleExpirePortal = () => {
    setConfirmState({
      open: true,
      title: `Expire ${d?.full_name || d?.client_code} to portal?`,
      message: 'Marks subscriber EXPIRED and redirects PPPoE traffic to the captive pay/expired portal.',
      tone: 'danger',
      confirmLabel: 'Expire to portal',
      requireReason: true,
      reasonLabel: 'Expiry reason',
      reasonPlaceholder: 'Manual expiry',
      onConfirm: (reason) => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('expire', async () => {
          const r = await apiFetch<any>(`/api/billing/subscribers/${id}/expire`, { method: 'POST', body: JSON.stringify({ reason: reason || 'Manual expiry' }) }, token);
          return `Expired ${d?.full_name || d?.client_code} (${r?.mode || 'portal'} mode).`;
        }, { refreshRouter: true });
      },
    });
  };

  const handleProbe = () => {
    void runAction('probe', async () => {
      const r = await apiFetch<any>(`/api/subscribers/${id}/diagnostics/probe`, { method: 'POST', body: JSON.stringify({}) }, token);
      const list = Array.isArray(r?.results) ? r.results : [];
      setProbeResults(list);
      const first = list[0];
      return first
        ? `Probe ${first.target}: ${first.rtt_avg_ms ?? '-'} ms avg, ${Number(first.loss_pct || 0).toFixed(0)}% loss`
        : 'Diagnostics probe completed.';
    });
  };

  const handleDownloadCaf = () => {
    if (!token || !id) return;
    setBusyAction('caf');
    void downloadAuthenticatedFile(`/api/subscribers/${id}/caf`, `CAF-${d?.client_code || id}.pdf`, token)
      .then(() => toast.success('CAF PDF downloaded'))
      .catch((e: any) => { const m = e?.message || 'CAF download failed'; setActionErr(m); toast.error(m); })
      .finally(() => setBusyAction(null));
  };

  // Invoice PDF endpoints only accept a signed ?token= (the auth middleware is
  // intentionally bypassed for them), so obtain a signed link with the staff
  // Bearer token first, then download the relative API path.
  const handleDownloadInvoice = (inv: any) => {
    if (!token || !inv?.id) return;
    setBusyAction(`invoice-${inv.id}`);
    void (async () => {
      try {
        const share = await apiFetch<any>(`/api/billing/invoices/${inv.id}/share`, {}, token);
        const raw = String(share?.pdf_url || '');
        if (!raw) throw new Error('Invoice share link unavailable');
        let path = raw;
        try {
          const u = new URL(raw, window.location.origin);
          path = `${u.pathname}${u.search}`;
        } catch { /* already a relative path */ }
        await downloadAuthenticatedFile(path, `INV-${inv.invoice_number || inv.id}.pdf`, token);
        toast.success('Invoice PDF downloaded');
      } catch (e: any) {
        const m = e?.message || 'PDF download failed';
        setActionErr(m);
        toast.error(m);
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const handleCreateTicket = () => {
    setPromptState({
      open: true,
      title: `New support ticket — ${d?.full_name || d?.client_code}`,
      description: 'Creates a ticket linked to this subscriber with automatic site coordinates/address.',
      confirmLabel: 'Create Ticket',
      fields: [
        { name: 'subject', label: 'Subject', required: true, placeholder: 'e.g. Link down / slow speed', defaultValue: `Support request — ${d?.client_code || d?.full_name || ''}`.trim() },
        { name: 'priority', label: 'Priority (LOW / MEDIUM / HIGH / CRITICAL)', defaultValue: 'MEDIUM' },
        { name: 'description', label: 'Description', type: 'textarea', placeholder: 'Describe issue, LOS/SNR check, customer complaint...' },
      ],
      onConfirm: (val) => {
        const obj = typeof val === 'object' ? val : { subject: val };
        const rawPriority = String(obj.priority || 'MEDIUM').trim().toUpperCase();
        const priority = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(rawPriority) ? rawPriority : 'MEDIUM';
        setPromptState((s) => ({ ...s, open: false }));
        void runAction('ticket', async () => {
          const r = await apiFetch<any>('/api/tickets', {
            method: 'POST',
            body: JSON.stringify({
              subscriber_id: id,
              subject: String(obj.subject || '').trim(),
              description: String(obj.description || '').trim() || undefined,
              priority,
              category: 'SUPPORT',
              source: 'SUBSCRIBER_360',
            }),
          }, token);
          return r?.data?.ticket_no ? `Ticket ${r.data.ticket_no} created.` : 'Support ticket created.';
        });
      },
    });
  };

  const handleMarkLeft = () => {
    setConfirmState({
      open: true,
      title: `Mark ${d?.full_name || d?.client_code} as LEFT?`,
      message: 'Provisioning will be removed from the router/RADIUS and invoicing/enforcement will stop until Undo Left.',
      tone: 'danger',
      confirmLabel: 'Mark Left',
      onConfirm: () => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('mark-left', async () => {
          await apiFetch(`/api/subscribers/${id}/mark-left`, { method: 'POST', body: JSON.stringify({}) }, token);
          return `Marked ${d?.full_name || d?.client_code} as LEFT.`;
        }, { refreshRouter: true });
      },
    });
  };

  const handleTrash = () => {
    setConfirmState({
      open: true,
      title: `Move ${d?.full_name || d?.client_code} to Trash?`,
      message: 'Provisioning is torn down while invoices, payments, and tickets remain recoverable from Trash.',
      tone: 'danger',
      confirmLabel: 'Move to Trash',
      onConfirm: () => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('trash', async () => {
          await apiFetch(`/api/subscribers/${id}`, { method: 'DELETE' }, token);
          return `Moved ${d?.full_name || d?.client_code} to Trash.`;
        });
      },
    });
  };

  const handleFup = (action: 'evaluate' | 'clear' | 'apply') => {
    setPromptState({
      open: true,
      title: `FUP ${action.toUpperCase()}`,
      label: 'Optional reason',
      placeholder: 'Leave blank to use default reason',
      multiline: true,
      confirmLabel: `Run FUP ${action}`,
      onConfirm: (val) => {
        const reason = String(val || '').trim() || undefined;
        setPromptState((s) => ({ ...s, open: false }));
        void runAction('fup', async () => {
          await apiFetch(`/api/billing/fup/subscribers/${id}/${action}`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }, token);
          return `FUP ${action} completed.`;
        }, { refreshRouter: true });
      },
    });
  };

  const handleToggleFupExempt = () => {
    const next = !d?.fup_exempt;
    setPromptState({
      open: true,
      title: next ? 'Mark subscriber FUP exempt' : 'Remove FUP exemption',
      label: 'Reason',
      defaultValue: next ? 'Marked FUP exempt from 360° view' : 'FUP exemption removed from 360° view',
      multiline: true,
      confirmLabel: next ? 'Grant exemption' : 'Remove exemption',
      onConfirm: (val) => {
        const reason = String(val || '').trim() || undefined;
        setPromptState((s) => ({ ...s, open: false }));
        void runAction('fup', async () => {
          await apiFetch(`/api/billing/fup/subscribers/${id}/exempt`, { method: 'POST', body: JSON.stringify({ exempt: next, ...(reason ? { reason } : {}) }) }, token);
          return next ? 'Subscriber exempted from FUP.' : 'FUP exemption removed.';
        }, { refreshRouter: true });
      },
    });
  };

  const handleLogComm = (channel: 'CALL' | 'WHATSAPP' | 'NOTE') => {
    setPromptState({
      open: true,
      title: `Log ${channel}`,
      fields: [
        { name: 'subject', label: 'Subject (optional)', placeholder: `e.g. Follow-up ${channel.toLowerCase()}` },
        { name: 'body', label: 'Details *', type: 'textarea', required: true, placeholder: 'Summary of interaction...' },
      ],
      confirmLabel: 'Save log',
      onConfirm: (val) => {
        const obj = typeof val === 'object' ? val : { body: val };
        setPromptState((s) => ({ ...s, open: false }));
        void runAction('comm', async () => {
          await apiFetch(`/api/subscriber-communications/log-${channel.toLowerCase()}`, {
            method: 'POST',
            body: JSON.stringify({
              subscriber_id: id,
              subject: String(obj.subject || '').trim() || undefined,
              body: String(obj.body || '').trim(),
              contact_person: d?.full_name || undefined,
              contact_phone: d?.phone || undefined,
            }),
          }, token);
          return `${channel} logged.`;
        });
      },
    });
  };

  const handleSendSms = () => {
    if (!d?.phone) return;
    setPromptState({
      open: true,
      title: `Send SMS to ${d.phone}`,
      description: 'Dispatches through your configured messaging SMS provider.',
      label: 'Message *',
      multiline: true,
      placeholder: `Hello ${d.full_name || ''}, ...`,
      confirmLabel: 'Send SMS',
      onConfirm: (val) => {
        const text = String(val || '').trim();
        if (!text) return;
        setPromptState((s) => ({ ...s, open: false }));
        void runAction('sms', async () => {
          const res = await apiFetch<any>('/api/messaging/send', {
            method: 'POST',
            body: JSON.stringify({ channel_type: 'SMS', to: d.phone, body: text, related_type: 'SUBSCRIBER', related_id: id, requireEnabled: true }),
          }, token);
          if (!res?.ok) {
            throw new Error(
              res?.result?.error || res?.result?.note || res?.log?.error_message || res?.message || 'SMS provider rejected the message',
            );
          }
          const status = String(res?.result?.status || res?.log?.status || '').toUpperCase();
          const simulated = status === 'SIMULATED' || String(res?.result?.mode || '').toLowerCase() === 'simulated';
          if (simulated) {
            return `SMS simulated to ${d.phone} — provider is not configured, nothing was sent.`;
          }
          await apiFetch('/api/subscriber-communications/log-sms', {
            method: 'POST',
            body: JSON.stringify({ subscriber_id: id, subject: 'SMS sent', body: text, contact_person: d.full_name, contact_phone: d.phone }),
          }, token).catch(() => {});
          return `SMS sent to ${d.phone}.`;
        });
      },
    });
  };

  const viewKycDoc = async (docId: string) => {
    if (!token || !id) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${id}/kyc/${docId}/file`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Unable to open document');
      const url = window.URL.createObjectURL(await res.blob());
      window.open(url, '_blank', 'noopener');
      setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
    } catch (e: any) {
      const m = e?.message || 'Unable to open KYC document';
      setActionErr(m);
      toast.error(m);
    }
  };

  const uploadKycDoc = async (file: File) => {
    if (!token || !id) return;
    await runAction('kyc', async () => {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('doc_type', kycDocType);
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${id}/kyc`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: formData });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || 'KYC upload failed');
      return `${kycDocType} uploaded.`;
    });
  };

  const decideKycDoc = (docId: string, decision: 'APPROVE' | 'REJECT') => {
    if (decision === 'APPROVE') {
      void runAction('kyc', async () => {
        await apiFetch(`/api/kyc/documents/${docId}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVE' }) }, token);
        return 'KYC document approved.';
      });
      return;
    }
    setConfirmState({
      open: true,
      title: 'Reject KYC document?',
      tone: 'danger',
      confirmLabel: 'Reject',
      requireReason: true,
      reasonLabel: 'Rejection reason',
      reasonPlaceholder: 'e.g. Blurry NID image',
      onConfirm: (reason) => {
        setConfirmState((s) => ({ ...s, open: false }));
        void runAction('kyc', async () => {
          await apiFetch(`/api/kyc/documents/${docId}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'REJECT', reason: reason || 'Rejected by reviewer' }) }, token);
          return 'KYC document rejected.';
        });
      },
    });
  };

  if (loading) return <div className="card p-6"><div className="flex items-center gap-2.5 text-xs text-muted-foreground" role="status"><span className="w-4 h-4 rounded-full border-2 border-primary/25 border-t-primary animate-spin" />Loading subscriber profile…</div></div>;
  if (err) return <div className="space-y-3"><ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" /><Link href="/subscribers" className="btn btn-outline btn-sm"><ArrowLeft className="w-3.5 h-3.5"/>Back to subscribers</Link></div>;
  if (!d) return <div className="empty-state">Subscriber not found.</div>;

  const liveSession = diag?.session || null;
  const liveIp = d.ip_address || liveSession?.ip_address || liveSession?.address || diag?.ip_address || '-';
  const liveMac = d.mac_address || liveSession?.mac_address || liveSession?.caller_id || diag?.mac_address || '-';
  const hasTraffic = telemetryHist.some((p:any) => Number(p.rx_bps||0) > 0 || Number(p.tx_bps||0) > 0 || Number(p.rx_bytes||0) > 0 || Number(p.tx_bytes||0) > 0);
  const onuDisplay = onuRows.length > 0 ? onuRows : [];
  const status = String(d.status || '').toUpperCase();
  const isHotspot = String(d.connection_type || '').toUpperCase() === 'HOTSPOT';
  const isCreationBlocked = String(d.suspension_source || '').toUpperCase() === 'CREATION';
  const isWalledOrSuspended = status === 'SUSPENDED' || (status === 'ACTIVE' && (!!d.walled_garden || String(d.suspension_stage || '').toUpperCase() === 'WALLED_GARDEN'));
  const phoneWa = waLink(d.phone);
  const mapUrl = d.latitude != null && d.longitude != null && d.latitude !== '' && d.longitude !== ''
    ? `https://www.google.com/maps?q=${encodeURIComponent(`${d.latitude},${d.longitude}`)}`
    : null;
  const kycDocs = Array.isArray(d.kyc_documents) ? d.kyc_documents : (Array.isArray(kyc?.documents) ? kyc.documents : []);
  const recentInvoices = Array.isArray(d.invoices) ? d.invoices : [];
  const hasFupContext = d.package_info?.data_cap_gb != null || !!d.fup_exceeded || fupLogs.length > 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
        <div>
          <Link href="/subscribers" className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"><ArrowLeft className="w-3 h-3"/>Back to subscribers</Link>
          <h1 className="page-title mt-1"><span className="page-title-icon"><User /></span>{d.full_name} <span className="text-sm font-semibold text-muted-foreground">360° View</span></h1>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <span className="badge badge-secondary font-mono inline-flex items-center gap-1">{d.client_code}<CopyBtn value={d.client_code} label="Client code" onCopy={copyToClipboard} /></span>
            <span className={`badge ${badge(d.status)}`}>{d.status}</span>
            {d.walled_garden && <span className="badge badge-warning">Walled Garden</span>}
            {d.fup_exceeded && <span className="badge badge-warning">FUP Throttled</span>}
            {d.fup_exempt && <span className="badge badge-secondary">FUP Exempt</span>}
            {d.auto_discovered && <span className="badge badge-warning">Auto-Found</span>}
            <span className="badge badge-secondary">{d.connection_type || '-'}</span>
            <span className="badge badge-secondary">{d.provisioning_mode || 'RADIUS'}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canRechargeAdmin && !d.deleted_at && !['LEFT', 'TERMINATED'].includes(status) && (
            <button type="button" onClick={() => setRenewOpen(true)} disabled={!!busyAction} className="btn btn-success btn-sm" title="Renew subscription / record payment">
              <CreditCard className="w-3.5 h-3.5" />Renew
            </button>
          )}
          {canEditSubscriber && !d.deleted_at && (
            <button type="button" onClick={() => setEditOpen(true)} disabled={!!busyAction} className="btn btn-outline btn-sm" title="Edit subscriber details">
              <Pencil className="w-3.5 h-3.5" />Edit
            </button>
          )}
          {canRechargeAdmin && !d.deleted_at && isWalledOrSuspended && !isCreationBlocked && (
            <button type="button" onClick={handleReactivate} disabled={!!busyAction} className="btn btn-primary btn-sm" title="Restore full active service">
              <Play className="w-3.5 h-3.5" />{busyAction === 'reactivate' ? 'Working…' : 'Reactivate'}
            </button>
          )}
          {canSuspendSubscriber && !d.deleted_at && status === 'ACTIVE' && (
            <button type="button" onClick={handleSuspend} disabled={!!busyAction} className="btn btn-outline btn-sm" title="Suspend subscriber access">
              <Ban className="w-3.5 h-3.5" />{busyAction === 'suspend' ? 'Working…' : 'Suspend'}
            </button>
          )}
          {canRechargeAdmin && !d.deleted_at && status === 'ACTIVE' && !isHotspot && (
            <button type="button" onClick={handleExpirePortal} disabled={!!busyAction} className="btn btn-outline btn-sm text-warning" title="Expire into captive payment portal">
              <CalendarX className="w-3.5 h-3.5" />{busyAction === 'expire' ? 'Working…' : 'Expire'}
            </button>
          )}
          {canDisconnectSubscriber && !d.deleted_at && (d.username || isHotspot) && (
            <button type="button" onClick={handleDisconnect} disabled={!!busyAction} className="btn btn-outline btn-sm" title="Kick active PPPoE/Hotspot session">
              <Unplug className="w-3.5 h-3.5" />{busyAction === 'disconnect' ? 'Kicking…' : 'Disconnect'}
            </button>
          )}
          {!d.deleted_at && (d.router_id || liveSession?.router_id) && (
            <button type="button" onClick={handleProbe} disabled={!!busyAction} className="btn btn-outline btn-sm" title="Run NAS ping/latency probe">
              <Signal className="w-3.5 h-3.5" />{busyAction === 'probe' ? 'Probing…' : 'Ping'}
            </button>
          )}
          <button type="button" onClick={handleCreateTicket} disabled={!!busyAction} className="btn btn-outline btn-sm" title="Create support ticket">
            <Ticket className="w-3.5 h-3.5" />Ticket
          </button>
          <button type="button" onClick={handleDownloadCaf} disabled={busyAction === 'caf'} className="btn btn-outline btn-sm" title="Download Customer Application Form PDF">
            <Download className="w-3.5 h-3.5" />{busyAction === 'caf' ? 'PDF…' : 'CAF'}
          </button>
          {canRechargeAdmin && d.auto_discovered && !d.deleted_at && (
            <button
              type="button"
              onClick={() => void runAction('confirm-auto', async () => {
                await apiFetch(`/api/subscribers/${id}/confirm-auto-discovered`, { method: 'POST', body: JSON.stringify({}) }, token);
                return `Confirmed ${d.full_name || d.client_code}; normal billing enabled.`;
              })}
              disabled={!!busyAction}
              className="btn btn-warning btn-sm"
              title="Confirm auto-discovered subscriber"
            >
              <UserCheck className="w-3.5 h-3.5" />{busyAction === 'confirm-auto' ? 'Confirming…' : 'Confirm'}
            </button>
          )}
          {canRechargeAdmin && !d.deleted_at && !['LEFT', 'TERMINATED'].includes(status) && (
            <button type="button" onClick={handleMarkLeft} disabled={!!busyAction} className="btn btn-outline btn-sm text-warning" title="Mark customer as left service">
              <LogOut className="w-3.5 h-3.5" />Mark Left
            </button>
          )}
          {canRechargeAdmin && !d.deleted_at && status === 'LEFT' && (
            <button
              type="button"
              onClick={() => void runAction('undo-left', async () => {
                await apiFetch(`/api/subscribers/${id}/undo-left`, { method: 'POST', body: JSON.stringify({}) }, token);
                return `Restored ${d.full_name || d.client_code} to PENDING — recharge to activate.`;
              })}
              disabled={!!busyAction}
              className="btn btn-success btn-sm"
              title="Undo LEFT status"
            >
              <RotateCcw className="w-3.5 h-3.5" />Undo Left
            </button>
          )}
          {canDeleteSubscriber && !d.deleted_at && (
            <button type="button" onClick={handleTrash} disabled={!!busyAction} className="btn btn-outline btn-sm text-danger" title="Move subscriber to Trash">
              <Trash2 className="w-3.5 h-3.5" />Trash
            </button>
          )}
          {canRechargeAdmin && d.deleted_at && (
            <button
              type="button"
              onClick={() => void runAction('restore', async () => {
                await apiFetch(`/api/subscribers/${id}/restore`, { method: 'POST', body: JSON.stringify({}) }, token);
                return `Restored ${d.full_name || d.client_code} from Trash.`;
              })}
              disabled={!!busyAction}
              className="btn btn-success btn-sm"
              title="Restore subscriber from Trash"
            >
              <RotateCcw className="w-3.5 h-3.5" />Restore
            </button>
          )}
          <Link href={`/subscribers/${id}/live`} className="btn btn-outline btn-sm"><Activity className="w-3.5 h-3.5"/>Live</Link>
          <button type="button" onClick={() => void Promise.all([load(), loadRouterState()])} className="btn btn-outline btn-sm" title="Refresh all panels">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}/>Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-body"><span className="dash-stat-label">Monthly Bill</span><span className="dash-stat-value text-base">{money(d.monthly_bill)}</span></span></div>
        <div className={`dash-stat ${Number(d.current_due||0)>0?'dash-stat-warning':'dash-stat-success'}`}><span className="dash-stat-body"><span className="dash-stat-label">Current Due</span><span className="dash-stat-value text-base">{money(d.current_due)}</span></span></div>
        <div className="dash-stat dash-stat-info"><span className="dash-stat-body"><span className="dash-stat-label">Package</span><span className="dash-stat-value text-base">{d.package_name || '-'}</span><span className="dash-stat-hint">{d.bandwidth_mbps ? `${d.bandwidth_mbps} Mbps` : ''}</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-body"><span className="dash-stat-label">Expiry</span><span className="dash-stat-value text-base">{d.expiry_at ? displayDateTime(d.expiry_at) : displayDate(d.expiry_date)}</span></span></div>
      </div>
      {(() => {
        const expAt = d.expiry_at ? new Date(d.expiry_at) : null;
        const exp = (expAt && !Number.isNaN(expAt.getTime())) ? expAt : (d.expiry_date ? new Date(d.expiry_date) : null);
        const now = new Date();
        const diffMs = exp ? exp.getTime() - now.getTime() : null;
        const daysLeft = diffMs == null ? null : (expAt ? Math.floor(diffMs / 86400000) : Math.ceil(diffMs / 86400000));
        const totalWindow = 30;
        const pct = diffMs == null ? 0 : Math.max(0, Math.min(100, ((diffMs / 86400000) / totalWindow) * 100));
        const tone = diffMs == null ? 'bg-muted' : diffMs <= 0 ? 'bg-danger' : diffMs <= 3 * 86400000 ? 'bg-warning' : 'bg-success';
        const countdownLabel = (() => {
          if (diffMs == null) return '—';
          if (diffMs <= 0) return 'Expired';
          const totalMin = Math.floor(diffMs / 60000);
          const dLeft = Math.floor(totalMin / 1440);
          const hLeft = Math.floor((totalMin % 1440) / 60);
          const mLeft = totalMin % 60;
          if (expAt && dLeft === 0) return hLeft > 0 ? `${hLeft}h ${mLeft}m left` : `${Math.max(1, mLeft)}m left`;
          if (expAt && dLeft <= 3) return `${dLeft}d ${hLeft}h left`;
          return `${daysLeft} day(s) left`;
        })();
        const onu = onuRows?.[0];
        const rx = onu?.rx_power_dbm ?? onu?.rx_power ?? null;
        const rxNum = rx == null ? null : Number(rx);
        const rxTone = rxNum == null ? 'text-muted-foreground' : rxNum >= -25 ? 'text-success' : rxNum >= -28 ? 'text-warning' : 'text-danger';
        const rxPct = rxNum == null ? 0 : Math.max(0, Math.min(100, ((rxNum + 35) / 20) * 100));
        return (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="card p-3">
              <div className="flex items-center justify-between text-sm mb-2"><span className="font-semibold">Expiry countdown</span><span className={diffMs != null && diffMs <= 3 * 86400000 ? 'text-warning font-semibold' : 'text-muted-foreground'}>{countdownLabel}</span></div>
              <div className="h-2 rounded-full bg-muted overflow-hidden"><div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} /></div>
              <div className="text-[11px] text-muted-foreground mt-2">Expiry: {d.expiry_at ? displayDateTime(d.expiry_at) : displayDate(d.expiry_date)} · Status: {d.status || '—'}</div>
            </div>
            <div className="card p-3">
              <div className="flex items-center justify-between text-sm mb-2"><span className="font-semibold">Optical health (RX)</span><span className={`font-mono font-semibold ${rxTone}`}>{rxNum == null ? 'No ONU data' : `${rxNum.toFixed(2)} dBm`}</span></div>
              <div className="h-2 rounded-full bg-muted overflow-hidden"><div className={`h-full rounded-full ${rxNum == null ? 'bg-muted-foreground/30' : rxNum >= -25 ? 'bg-success' : rxNum >= -28 ? 'bg-warning' : 'bg-danger'}`} style={{ width: `${rxPct}%` }} /></div>
              <div className="text-[11px] text-muted-foreground mt-2">Good: -8 to -25 dBm · Warn: -25 to -28 dBm · Critical: below -28 dBm</div>
            </div>
          </div>
        );
      })()}

      {String(d.status).toUpperCase() === 'EXPIRED' && (
        <div className="card p-4 border border-warning/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-warning"/>Recharge &amp; activate</h2>
              <div className="text-xs text-muted-foreground mt-1">
                {String(d.suspension_source || '').toUpperCase() === 'CREATION'
                  ? <>This subscriber was created <b>EXPIRED</b> (payment-gated). Recharge records a payment of <b>exactly the package price ({money(d.monthly_bill)})</b> — no invoice at activation — extends validity by the package term, clears suspension, and restores provisioning.</>
                  : <>EXPIRED subscriber. Recharge records a payment, clears dues, extends validity by the package term, restores provisioning.</>}
              </div>
            </div>
            {canRechargeAdmin ? (
              <div className="flex items-center gap-2">
                <select className="form-control" value={rechargeMethod} onChange={e=>setRechargeMethod(e.target.value)}>
                  <option value="CASH">Cash</option><option value="BANK">Bank</option><option value="BKASH">bKash</option><option value="NAGAD">Nagad</option><option value="ROCKET">Rocket</option><option value="CARD">Card</option><option value="ADJUSTMENT">Adjustment</option>
                </select>
                <button onClick={recharge} disabled={rechargeBusy} className="btn btn-primary"><CreditCard className="w-4 h-4"/>{rechargeBusy ? 'Recharging…' : `Recharge ${money(d.monthly_bill)} & activate`}</button>
              </div>
            ) : (
              <div className="text-xs text-muted-foreground">Reseller subscribers activate from <b>wallet balance</b> in the reseller portal (Pay from wallet).</div>
            )}
          </div>
          {canRechargeAdmin && (
            <div className="mt-3 pt-3 border-t flex flex-wrap items-end gap-2">
              <div>
                <div className="text-xs text-muted-foreground mb-1">Promise grace (days)</div>
                <input className="form-control w-28" type="number" min={1} max={90} value={graceDays} onChange={e=>setGraceDays(e.target.value)} />
              </div>
              <button onClick={grantGrace} disabled={graceBusy} className="btn btn-outline">{graceBusy ? 'Saving…' : 'Grant grace'}</button>
              <div className="text-xs text-muted-foreground">Gives temporary walled-garden/captive-portal access until the grace date. If unpaid after grace, auto-expiry applies. If paid within grace, renewal keeps the original validity period.</div>
            </div>
          )}
        </div>
      )}

      {canRechargeAdmin && (
        <div className="card p-4 border">
          <h2 className="font-bold">Adjust validity</h2>
          <div className="text-xs text-muted-foreground mt-1">Manually set expiry date &amp; time (works even if the subscriber already has a valid package/expiry).</div>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div>
              <div className="text-xs text-muted-foreground mb-1">Expiry (date &amp; time)</div>
              <input className="form-control" type="datetime-local" value={expiryEdit} onChange={e=>setExpiryEdit(e.target.value)} />
            </div>
            <button onClick={saveExpiry} disabled={expiryBusy} className="btn btn-primary">{expiryBusy ? 'Saving…' : 'Set expiry'}</button>
            <div className="text-xs text-muted-foreground">Future time = activates subscriber. Past time = expires subscriber.</div>
          </div>
        </div>
      )}
      {actionErr && <div className="alert alert-danger text-xs" role="alert">{actionErr}</div>}
      {rechargeMsg && <div className="alert alert-success text-xs" role="status">{rechargeMsg}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        <div className="card p-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="font-semibold text-sm flex items-center gap-2"><User className="w-4 h-4 text-primary"/>Profile</h2>
            <div className="flex items-center gap-1">
              {d.phone && (
                <a href={`tel:${d.phone}`} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]" title="Call subscriber"><Phone className="w-3 h-3"/>Call</a>
              )}
              {phoneWa && (
                <a href={phoneWa} target="_blank" rel="noreferrer" className="btn btn-outline btn-sm !h-7 !px-2 text-[11px] text-success" title="Open WhatsApp chat"><MessageCircle className="w-3 h-3"/>WhatsApp</a>
              )}
            </div>
          </div>
          <KV k="Username" v={<span className="inline-flex items-center gap-1 font-mono text-xs">{d.username || '-'}<CopyBtn value={d.username} label="Username" onCopy={copyToClipboard} /></span>} />
          <KV k="Phone" v={<span className="inline-flex items-center gap-1">{d.phone || '-'}<CopyBtn value={d.phone} label="Phone" onCopy={copyToClipboard} /></span>} />
          <KV k="Email" v={d.email || '-'} />
          <KV k="Address" v={d.address || '-'} /><KV k="Area/District" v={[d.area_name, d.thana||d.upazila, d.district].filter(Boolean).join(', ') || '-'} />
          <KV k="NID" v={d.nid_number || '-'} /><KV k="Created" v={fmtDate(d.created_at)} />
        </div>
        <div className="card p-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="font-semibold text-sm flex items-center gap-2"><Wifi className="w-4 h-4 text-primary"/>Connection</h2>
            <div className="flex items-center gap-1">
              {mapUrl && (
                <a href={mapUrl} target="_blank" rel="noreferrer" className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]" title="Open location on Google Maps"><MapPin className="w-3 h-3"/>Map</a>
              )}
              {!d.deleted_at && (d.router_id || liveSession?.router_id) && (
                <button type="button" onClick={handleProbe} disabled={!!busyAction} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]" title="Ping subscriber from NAS">
                  <Signal className="w-3 h-3"/>{busyAction === 'probe' ? 'Probing…' : 'Probe'}
                </button>
              )}
            </div>
          </div>
          <KV k="Type" v={d.connection_type || '-'} /><KV k="Provisioning" v={d.provisioning_mode || 'RADIUS'} />
          <KV k="IP" v={<span className="inline-flex items-center gap-1 font-mono text-xs">{liveIp}<CopyBtn value={liveIp} label="IP" onCopy={copyToClipboard} /></span>} />
          <KV k="MAC" v={<span className="inline-flex items-center gap-1 font-mono text-xs">{liveMac}<CopyBtn value={liveMac} label="MAC" onCopy={copyToClipboard} /></span>} />
          <KV k="Router" v={d.router_name || d.router_id || '-'} /><KV k="Interface / Port" v={d.interface_port || liveSession?.interface || '-'} />
          <KV k="Distribution Box" v={d.distribution_box_name || d.distribution_box_code || '-'} />
          <KV k="Coordinates" v={d.latitude && d.longitude ? `${d.latitude}, ${d.longitude}` : '-'} />
          <KV k="Uptime" v={liveSession?.uptime_sec ? `${Math.floor(Number(liveSession.uptime_sec)/3600)}h ${Math.floor((Number(liveSession.uptime_sec)%3600)/60)}m` : '-'} />
          {probeResults && probeResults.length > 0 && (
            <div className="mt-2 pt-2 border-t border-border/50 space-y-1">
              <div className="text-[11px] font-semibold text-muted-foreground">Latest Probe Results</div>
              {probeResults.map((p: any, idx: number) => (
                <div key={`${p.target}-${idx}`} className="flex items-center justify-between text-[11px] font-mono">
                  <span>{p.target}</span>
                  <span className={Number(p.loss_pct || 0) === 0 ? 'text-success' : 'text-danger'}>
                    {p.rtt_avg_ms != null ? `${p.rtt_avg_ms} ms` : 'timeout'} · {Number(p.loss_pct || 0).toFixed(0)}% loss
                  </span>
                </div>
              ))}
            </div>
          )}
          {hasFupContext && (
            <div className="mt-2 pt-2 border-t border-border/50 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold flex items-center gap-1"><Gauge className="w-3 h-3 text-warning"/>FUP / Data Cap</span>
                {d.quota && <span className="text-muted-foreground font-mono">{Number(d.quota.used_gb || 0).toFixed(1)} / {d.quota.cap_gb} GB</span>}
              </div>
              {canRechargeAdmin && !d.deleted_at && (
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => handleFup('evaluate')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-2 text-[11px]">Evaluate</button>
                  {d.fup_exceeded
                    ? <button type="button" onClick={() => handleFup('clear')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-2 text-[11px] text-success">Clear FUP</button>
                    : <button type="button" onClick={() => handleFup('apply')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-2 text-[11px] text-warning">Throttle FUP</button>}
                  <button type="button" onClick={handleToggleFupExempt} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-2 text-[11px]">{d.fup_exempt ? 'Unexempt' : 'Exempt'}</button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="card p-3"><h2 className="font-semibold text-sm mb-2 flex items-center gap-2"><CreditCard className="w-4 h-4 text-primary"/>Billing Settings</h2>
          <KV k="Mode" v={d.billing_settings?.billing_mode || d.billing_mode || 'POSTPAID'} />
          <KV k="Permanent discount" v={Number(d.billing_settings?.permanent_discount || 0) ? money(d.billing_settings.permanent_discount) : '-'} />
          <KV k="Invoice due day" v={d.billing_settings?.invoice_due_day || 'Default (7 days)'} />
          <KV k="Grace override" v={d.billing_settings?.grace_days ?? 'Policy default'} />
          <KV k="Tax profile" v={d.billing_settings?.tax_profile_name ? `${d.billing_settings.tax_profile_name} (${d.billing_settings.tax_profile_rate}%)` : '-'} />
          <KV k="Per-subscriber tax" v={d.tax_percent != null ? `${Number(d.tax_percent)}%` : '-'} />
          <KV k="Auto renew" v={d.billing_settings?.auto_renew ? 'Yes' : 'No'} />
        </div>
        <div className="card p-3"><h2 className="font-semibold text-sm mb-2 flex items-center gap-2"><Wifi className="w-4 h-4 text-primary"/>IPAM / Static IP</h2>
          <KV k="Current IP" v={<span className="font-mono text-xs">{d.ip_address || liveIp || '-'}</span>} />
          {ipamRows.length > 0 && <div className="mt-2 space-y-1">{ipamRows.slice(0,3).map((r:any)=><div key={r.id} className="text-[11px] flex justify-between gap-2"><span className="font-mono">{r.ip}</span><span className="text-muted-foreground">{r.status} · {r.pool_name}</span></div>)}</div>}
          <div className="mt-2 space-y-2">
            <select className="form-control text-xs" value={ipamAssign.pool_id} onChange={e=>setIpamAssign(s=>({...s,pool_id:e.target.value}))}>
              <option value="">Auto pool</option>
              {ipamPools.map((p:any)=><option key={p.id} value={p.id}>{p.name} ({p.cidr})</option>)}
            </select>
            <input className="form-control font-mono text-xs" placeholder="Specific IP (optional)" value={ipamAssign.ip} onChange={e=>setIpamAssign(s=>({...s,ip:e.target.value}))} />
            <div className="flex gap-2 flex-wrap">
              <button onClick={allocateIpamIp} disabled={ipamBusy || !canRechargeAdmin} className="btn btn-outline btn-sm">{ipamBusy ? 'Assigning...' : 'Assign IP'}</button>
              <button onClick={() => setConfirmState({ open: true, title: 'Release allocated IPAM/static IP?', message: 'This will release the allocated IPAM/static IP for this subscriber.', onConfirm: () => { setConfirmState(s => ({...s, open:false})); void releaseIpamIp(); } })} disabled={ipamBusy || !canRechargeAdmin} className="btn btn-outline btn-sm">Release IP</button>
              <Link href="/ipam" className="btn btn-ghost btn-sm">Open IPAM</Link>
            </div>
            <div className="text-[10px] text-muted-foreground">Assign/release updates subscriber IP + IPAM allocation and syncs MikroTik PPP secret (ROUTER mode).</div>
          </div>
        </div>
        <div className="card p-3"><h2 className="font-semibold text-sm mb-2 flex items-center gap-2"><Package className="w-4 h-4 text-primary"/>Equipment ({equipment.length})</h2>
          <div className="space-y-1.5 max-h-[220px] overflow-auto">{equipment.map((e:any)=><div key={e.id} className="p-2 rounded-md border border-border bg-muted/20 text-[11px] leading-5"><div className="font-medium">{e.equipment_type || 'Equipment'} {e.serial_number ? `• ${e.serial_number}` : ''}</div><div className="text-muted-foreground">{e.mac_address || '-'} {e.status ? `• ${e.status}` : ''}{e.onu_id ? ` • ONU linked` : ''}</div></div>)}{!equipment.length && <div className="text-xs text-muted-foreground">No equipment.</div>}</div>
        </div>
        <div className="card p-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="font-semibold text-sm flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary"/>KYC</h2>
            {canReviewKyc && <Link href="/kyc-review" className="btn btn-ghost btn-sm !h-7 !px-2 text-[11px]">KYC Queue</Link>}
          </div>
          <KV k="Profile status" v={kyc?.overall_status || kyc?.status || '-'} />
          <KV k="Service type" v={kyc?.service_type || '-'} /><KV k="Identity type" v={kyc?.identity_type || '-'} />
          <KV k="Documents" v={String(kycDocs.length)} />
          {canUploadKyc && !d.deleted_at && (
            <div className="mt-2 pt-2 border-t border-border/50 flex items-center gap-1.5 flex-wrap">
              <select className="form-control !h-7 text-[11px] w-auto" value={kycDocType} onChange={(e) => setKycDocType(e.target.value)} aria-label="KYC document type">
                <option value="NID">NID</option><option value="PASSPORT">Passport</option><option value="CONTRACT">Contract</option><option value="UTILITY_BILL">Utility Bill</option><option value="OTHER">Other</option>
              </select>
              <label className="btn btn-outline btn-sm !h-7 !px-2 text-[11px] cursor-pointer">
                <Upload className="w-3 h-3"/>{busyAction === 'kyc' ? 'Uploading…' : 'Upload KYC'}
                <input type="file" className="sr-only" accept="image/*,application/pdf" disabled={!!busyAction} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadKycDoc(f); }} />
              </label>
            </div>
          )}
          {kycDocs.length > 0 && (
            <div className="mt-2 space-y-1.5 max-h-[140px] overflow-auto">
              {kycDocs.map((doc: any) => (
                <div key={doc.id} className="p-1.5 rounded border border-border/60 bg-muted/20 flex items-center justify-between gap-2 text-[11px]">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{doc.doc_type || 'DOC'} · {doc.file_name || 'file'}</div>
                    <span className={`badge !text-[10px] ${badge(doc.status)}`}>{doc.status || 'PENDING'}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" onClick={() => void viewKycDoc(doc.id)} className="btn btn-outline btn-sm !h-6 !px-1.5 text-[10px]" title="View document"><FileText className="w-3 h-3"/>View</button>
                    {canReviewKyc && String(doc.status || 'PENDING').toUpperCase() !== 'APPROVED' && (
                      <button type="button" onClick={() => decideKycDoc(doc.id, 'APPROVE')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-1.5 text-[10px] text-success" title="Approve document"><CheckCircle2 className="w-3 h-3"/></button>
                    )}
                    {canReviewKyc && String(doc.status || 'PENDING').toUpperCase() === 'PENDING' && (
                      <button type="button" onClick={() => decideKycDoc(doc.id, 'REJECT')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-6 !px-1.5 text-[10px] text-danger" title="Reject document"><XCircle className="w-3 h-3"/></button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card p-3">
        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
          <h2 className="font-semibold text-sm flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary"/>Router Truth (PPPoE)</h2>
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={loadRouterState} disabled={routerStateBusy} className="btn btn-outline btn-sm">{routerStateBusy ? 'Checking...' : 'Check router'}</button>
            {canDisconnectSubscriber && !d.deleted_at && (d.username || isHotspot) && (
              <button type="button" onClick={handleDisconnect} disabled={!!busyAction} className="btn btn-outline btn-sm"><Unplug className="w-3.5 h-3.5"/>{busyAction === 'disconnect' ? 'Kicking...' : 'Disconnect session'}</button>
            )}
            {canRechargeAdmin && <button onClick={() => setConfirmState({ open: true, title: 'Fix provisioning drift?', message: 'Re-apply provisioning for this subscriber based on current IzanDesk state.', tone: 'primary', confirmLabel: 'Fix drift', onConfirm: () => { setConfirmState(s => ({...s, open:false})); void fixDrift(); } })} disabled={fixBusy} className="btn btn-outline btn-sm">{fixBusy ? 'Fixing...' : 'Fix drift'}</button>}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-border bg-muted/10 p-3 space-y-1.5">
            <div className="font-semibold text-foreground">Expected (IzanDesk)</div>
            <KV k="Status" v={<span className={`badge ${badge(d.status)}`}>{d.status || '-'}</span>} />
            <KV k="Suspension stage" v={d.suspension_stage || 'NONE'} />
            <KV k="Walled garden" v={d.walled_garden ? 'Yes' : 'No'} />
            <KV k="Provisioning" v={d.provisioning_mode || '-'} />
            <KV k="Router" v={d.router_name || d.router_id || '-'} />
            <KV k="Username" v={<span className="font-mono">{d.username || '-'}</span>} />
          </div>
          <div className="rounded-lg border border-border bg-muted/10 p-3 space-y-1.5">
            <div className="font-semibold text-foreground">Live (MikroTik)</div>
            {!routerState && <div className="text-muted-foreground">Click “Check router” to compare live MikroTik state.</div>}
            {routerState && !routerState.ok && <div className="text-danger">{String(routerState.error || routerState.message || 'Could not read router state')}</div>}
            {routerState?.ok && (() => {
              const st = routerState.state || {};
              const secret = st.secret || {};
              const active = st.active || {};
              const profile = st.profile || {};
              const lists = Array.isArray(st.address_lists) ? st.address_lists : [];
              const queue = st.queue || null;
              const expectedWalled = !!d.walled_garden || String(d.suspension_stage||'').toUpperCase()==='WALLED_GARDEN' || String(d.status||'').toUpperCase()==='EXPIRED';
              const actualProfile = String(secret.profile || active.profile || '-');
              const actualLists = lists.map((x:any)=>x.list).filter(Boolean).join(', ') || '-';
              const drift = (expectedWalled && actualProfile !== 'izn-walled-garden') || (!expectedWalled && String(d.status||'').toUpperCase()==='ACTIVE' && actualProfile === 'izn-walled-garden');
              return <>
                <KV k="Secret profile" v={<span className={drift ? 'text-danger font-semibold' : ''}>{actualProfile}</span>} />
                <KV k="Secret disabled" v={String(secret.disabled ?? '-')} />
                <KV k="Active session" v={active?.name ? <span className="text-success font-medium">ONLINE ({active.address || '-'})</span> : <span className="text-muted-foreground">Offline</span>} />
                <KV k="Active uptime" v={active?.uptime || '-'} />
                <KV k="Address lists" v={<span className="font-mono">{actualLists}</span>} />
                <KV k="Queue" v={queue?.['max-limit'] || queue?.max_limit || (queue?.name ? 'present' : '-')} />
                <KV k="Profile rate" v={profile?.['rate-limit'] || profile?.rate_limit || '-'} />
                <KV k="Drift" v={drift ? <span className="badge badge-danger">Mismatch</span> : <span className="badge badge-success">Looks aligned</span>} />
              </>;
            })()}
          </div>
        </div>
      </div>

      <div className="card p-3">
        <h2 className="font-semibold text-sm mb-2 flex items-center gap-2"><Activity className="w-4 h-4 text-primary"/>ONU / OLT Details {onuDisplay.length ? <span className="text-muted-foreground font-normal">({onuDisplay.length})</span> : null}</h2>
        {onuDisplay.length ? (
          <div className="space-y-2">
            {onuDisplay.map((o:any) => (
              <div key={o.id} className="rounded-lg border border-border bg-muted/10 p-3">
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <span className="font-semibold text-sm">{o.name || o.serial_number || o.id}</span>
                  <span className={`badge ${badge(o.status)}`}>{o.status || 'UNKNOWN'}</span>
                  {o.olt_name && <span className="text-xs text-muted-foreground">OLT: {o.olt_name}</span>}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-x-4 gap-y-1 text-xs">
                  <div><span className="text-muted-foreground">PON / ONU ID</span><div className="font-medium font-mono">{o.pon_port || '-'} / {o.onu_id || '-'}</div></div>
                  <div><span className="text-muted-foreground">Serial / MAC</span><div className="font-medium font-mono break-all">{o.serial_number || '-'}{o.mac_address ? ` / ${o.mac_address}` : ''}</div></div>
                  <div><span className="text-muted-foreground">RX / TX Power</span><div className="font-medium">{o.rx_power_dbm ?? '-'} / {o.tx_power_dbm ?? '-'} dBm</div></div>
                  <div><span className="text-muted-foreground">Distance</span><div className="font-medium">{o.distance_m != null ? `${(Number(o.distance_m)/1000).toFixed(3)} km (${o.distance_m} m)` : '-'}</div></div>
                  <div><span className="text-muted-foreground">Temp / Bias</span><div className="font-medium">{o.temperature_c ?? '-'} °C / {o.tx_bias_ma ?? '-'} mA</div></div>
                  <div><span className="text-muted-foreground">Voltage</span><div className="font-medium">{o.voltage_v ?? '-'} V</div></div>
                  <div><span className="text-muted-foreground">Vendor / Model</span><div className="font-medium">{[o.vendor, o.model].filter(Boolean).join(' / ') || '-'}</div></div>
                  <div><span className="text-muted-foreground">Firmware / HW</span><div className="font-medium">{[o.firmware_version, o.hardware_version].filter(Boolean).join(' / ') || '-'}</div></div>
                  <div><span className="text-muted-foreground">Last Seen</span><div className="font-medium">{fmtDate(o.last_seen_at)}</div></div>
                  <div><span className="text-muted-foreground">Authorized</span><div className="font-medium">{fmtDate(o.authorized_at)}</div></div>
                  <div className="md:col-span-2"><span className="text-muted-foreground">Last Down Cause</span><div className="font-medium break-words">{o.last_down_cause || o.offline_reason || '-'}</div></div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">No linked OLT/ONU record found for this subscriber.</div>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="card p-3">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <h2 className="font-semibold text-sm flex items-center gap-2"><MessageSquare className="w-4 h-4 text-primary"/>Communications ({comms.length})</h2>
            <div className="flex items-center gap-1 flex-wrap">
              <button type="button" onClick={() => handleLogComm('CALL')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]"><Phone className="w-3 h-3"/>Log Call</button>
              <button type="button" onClick={() => handleLogComm('WHATSAPP')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]"><MessageCircle className="w-3 h-3"/>Log WA</button>
              <button type="button" onClick={() => handleLogComm('NOTE')} disabled={!!busyAction} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px]"><MessageSquare className="w-3 h-3"/>Note</button>
              {canMessagingSend && d.phone && (
                <button type="button" onClick={handleSendSms} disabled={!!busyAction} className="btn btn-outline btn-sm !h-7 !px-2 text-[11px] text-primary"><Send className="w-3 h-3"/>Send SMS</button>
              )}
            </div>
          </div>
          <div className="space-y-1.5 max-h-[220px] overflow-auto">{comms.map((c:any,i:number)=><div key={c.id||i} className="p-2 rounded-md border border-border bg-muted/20 text-[11px]"><div className="flex justify-between gap-2"><span className="font-medium">{c.channel_type || c.channel || c.type || 'MSG'}</span><span className="text-muted-foreground">{fmtDate(c.created_at)}</span></div><div className="text-muted-foreground truncate">{c.body || c.subject || c.message || '-'}</div></div>)}{!comms.length && <div className="text-xs text-muted-foreground">No communications.</div>}</div>
        </div>
        <div className="card p-3"><h2 className="font-semibold text-sm mb-2 flex items-center gap-2"><History className="w-4 h-4 text-primary"/>History ({history.length})</h2>
          <div className="space-y-1.5 max-h-[220px] overflow-auto">{history.map((h:any,i:number)=><div key={h.id||i} className="p-2 rounded-md border border-border bg-muted/20 text-[11px]"><div className="flex justify-between gap-2"><span className="font-medium">{h.action || h.status || 'Event'}</span><span className="text-muted-foreground">{fmtDate(h.created_at)}</span></div><div className="text-muted-foreground truncate">{typeof h.details === 'string' ? h.details : JSON.stringify(h.details || h.note || '')}</div></div>)}{!history.length && <div className="text-xs text-muted-foreground">No history.</div>}</div>
        </div>
      </div>

      <TelemetryChart
        title="Bandwidth History (Last 24h)"
        subtitle={hasTraffic ? "Collected from active MikroTik / RADIUS sessions" : (telemetryHist.length ? "Samples exist but traffic counters were zero in this window." : "No bandwidth samples found for the last 24 hours.")}
        labels={telemetryHist.map((p: any) => new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}
        series={[
          { label: 'Download', color: 'var(--glass-teal)', values: telemetryHist.map((p: any) => +(Number(p.rx_bps || 0) / 1e6).toFixed(2)) },
          { label: 'Upload', color: 'var(--glass-blue)', values: telemetryHist.map((p: any) => +(Number(p.tx_bps || 0) / 1e6).toFixed(2)) },
        ]}
        unit=" Mbps"
        emptyText="No bandwidth samples found for the last 24 hours."
      />

      {d.deleted_at && <div className="alert alert-danger text-xs" role="alert">This subscriber is in Trash{ d.deleted_by ? ` (by ${d.deleted_by})` : '' }. Restore it from the subscribers list to use it again.</div>}
      {String(d.status || '').toUpperCase() === 'LEFT' && <div className="alert alert-warning text-xs">This subscriber is marked LEFT (left the service) — excluded from invoicing and enforcement until undo-left.</div>}

      <div className="card p-3">
        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
          <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-primary"/>Ledger</h2>
          <div className="flex items-center gap-1.5 flex-wrap">
            {canRechargeAdmin && !d.deleted_at && !['LEFT', 'TERMINATED'].includes(status) && (
              <button type="button" onClick={() => setRenewOpen(true)} className="btn btn-success btn-sm"><CreditCard className="w-3.5 h-3.5"/>Renew / Pay</button>
            )}
            {canViewBilling && <Link href="/billing" className="btn btn-outline btn-sm"><ExternalLink className="w-3.5 h-3.5"/>Open Billing</Link>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 text-[11px] mb-2">
          <span className={`badge ${Number(ledger?.balance || 0) > 0 ? 'badge-warning' : 'badge-success'}`}>Balance: ৳{Number(ledger?.balance || 0).toLocaleString()}</span>
          <span className="badge badge-secondary">Current due: ৳{Number(ledger?.current_due ?? d.current_due ?? 0).toLocaleString()}</span>
          <span className="badge badge-secondary">Advance credit: ৳{Number(ledger?.excess_amount ?? d.excess_amount ?? 0).toLocaleString()}</span>
        </div>
        {canViewBilling && recentInvoices.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {recentInvoices.slice(0, 5).map((inv: any) => (
              <button
                key={inv.id}
                type="button"
                onClick={() => handleDownloadInvoice(inv)}
                disabled={busyAction === `invoice-${inv.id}`}
                className="btn btn-outline btn-sm !h-7 !px-2 text-[11px] font-mono"
                title={`Download invoice ${inv.invoice_number} (${inv.status})`}
              >
                <Download className="w-3 h-3"/>{inv.invoice_number || inv.bill_month} · ৳{Number(inv.total_amount || 0).toLocaleString()}
              </button>
            ))}
          </div>
        )}
        <div className="max-h-[300px] overflow-auto">
          <table className="table table-hover min-w-[620px] mobile-card-table">
            <thead className="sticky top-0 z-10"><tr><th className="px-2 py-1.5 text-left">Date</th><th className="px-2 py-1.5 text-left">Description</th><th className="px-2 py-1.5 text-right">Debit</th><th className="px-2 py-1.5 text-right">Credit</th><th className="px-2 py-1.5 text-right">Balance</th></tr></thead>
            <tbody>
              {(ledger?.entries || []).slice().reverse().map((e: any, i: number) => (
                <tr key={i} className="border-b border-border/50 text-[11px]">
                  <td data-label="Date" className="px-2 py-1.5 whitespace-nowrap">{e.date ? new Date(e.date).toLocaleDateString() : '-'}</td>
                  <td data-label="Description" className="px-2 py-1.5">{e.description}<div className="text-muted-foreground font-mono text-[10px]">{e.ref}</div></td>
                  <td data-label="Debit" className="px-2 py-1.5 text-right tabular-nums">{Number(e.debit) ? `৳${Number(e.debit).toLocaleString()}` : '-'}</td>
                  <td data-label="Credit" className="px-2 py-1.5 text-right tabular-nums text-success">{Number(e.credit) ? `৳${Number(e.credit).toLocaleString()}` : '-'}</td>
                  <td data-label="Balance" className="px-2 py-1.5 text-right tabular-nums font-medium">{`৳${Number(e.balance).toLocaleString()}`}</td>
                </tr>
              ))}
              {(!ledger?.entries || ledger.entries.length === 0) && <tr><td colSpan={5} className="px-2 py-6 text-center text-muted-foreground text-[11px]">No ledger entries yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {fupLogs.length > 0 && <div className="card p-3"><h2 className="font-bold mb-2">FUP Logs</h2><div className="space-y-2 max-h-[220px] overflow-auto">{fupLogs.map((f:any,i:number)=><div key={f.id||i} className="text-xs p-2 rounded border border-border bg-muted/20 flex justify-between gap-2"><span>{f.action || 'FUP'} {f.details?.reason ? `- ${f.details.reason}` : ''}</span><span className="text-muted-foreground">{fmtDate(f.created_at)}</span></div>)}</div></div>}

      {editOpen && d && (
        <SubscriberFormWizard
          initial={d}
          token={token}
          onCancel={() => setEditOpen(false)}
          onSaved={async () => {
            setEditOpen(false);
            toast.success(`Updated ${d.full_name || d.client_code}`);
            await Promise.all([load(), loadRouterState()]);
          }}
        />
      )}

      {renewOpen && d && (
        <SubscriberRenewModal
          subscriber={d}
          token={token}
          onClose={() => setRenewOpen(false)}
          onRenewed={async (_r, summary) => {
            setRenewOpen(false);
            setRechargeMsg(summary);
            toast.success('Subscriber renewed');
            await Promise.all([load(), loadRouterState()]);
          }}
        />
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        tone={confirmState.tone || 'primary'}
        confirmLabel={confirmState.confirmLabel || 'Confirm'}
        requireReason={confirmState.requireReason}
        reasonLabel={confirmState.reasonLabel}
        reasonPlaceholder={confirmState.reasonPlaceholder}
        busy={!!busyAction}
        onConfirm={(reason) => confirmState.onConfirm?.(reason)}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      <PromptDialog
        open={promptState.open}
        title={promptState.title}
        description={promptState.description}
        label={promptState.label}
        placeholder={promptState.placeholder}
        defaultValue={promptState.defaultValue}
        multiline={promptState.multiline}
        fields={promptState.fields}
        confirmLabel={promptState.confirmLabel}
        busy={!!busyAction}
        onConfirm={(val) => promptState.onConfirm?.(val)}
        onCancel={() => setPromptState((s) => ({ ...s, open: false }))}
      />
    </div>
  );
}
