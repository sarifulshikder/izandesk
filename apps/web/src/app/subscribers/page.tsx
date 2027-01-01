'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { todayYmd, displayDate, displayDateTime, APP_TIMEZONE } from '@/lib/timezone';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { SubscriberFormWizard } from '@/components/subscribers/subscriber-form-wizard';
import { ErrorState, EmptyState, TableSkeleton } from '@/components/ui/state-panels';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PromptDialog } from '@/components/ui/prompt-dialog';
import { SlideOver } from '@/components/ui/slide-over';
import { SavedViewsBar } from '@/components/ui/saved-views-bar';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useToast } from '@/components/ui/toast';
import { useLiveRefresh } from '@/lib/use-live-refresh';
import { Search, Plus, Pencil, Trash2, X, Upload, FileText, User, RefreshCw, MapPin, Download, Upload as UploadIcon, History, FileSpreadsheet, AlertCircle, CheckCircle, Package, MessageSquare, MessageCircle, Smartphone, Phone, Mail, Activity, Users, UserCheck, UserX, Clock3, ExternalLink, CreditCard, CalendarPlus, CalendarX, Inbox, BookOpen, RotateCcw, LogOut, ChevronLeft, ChevronRight, Copy, ArrowUpDown } from 'lucide-react';

const EMPTY_EQUIP_FORM = {
  equipment_type: 'CPE', serial_number: '', mac_address: '', inventory_serial_id: '', onu_id: '',
  status: 'ASSIGNED', location_details: '', firmware_version: '', config_backup: '', notes: '',
};

export default function SubscribersPage() {
  const { token, user } = useAuth();
  const canReviewKyc = ['SUPER_ADMIN', 'BILLING_OPERATOR', 'TECHNICIAN'].includes(String(user?.role));
  const canRenew = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [summary, setSummary] = useState<{ total: number; active: number; expired_validity: number; suspended: number; pending: number } | null>(null);
  const loadReqRef = useRef(0);
  const detailReqRef = useRef(0);
  // MikroTik session axis (Online=connected in MikroTik /ppp/active, Offline=not connected), independent of package validity.
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [connectionType, setConnectionType] = useState('NOT_HOTSPOT');
  const [areaFilter, setAreaFilter] = useState('');
  const [zoneFilter, setZoneFilter] = useState('');
  const [areas, setAreas] = useState<any[]>([]);
  const [zones, setZones] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [resellers, setResellers] = useState<any[]>([]);
  const [dueOnly, setDueOnly] = useState(false);
  const [trashOnly, setTrashOnly] = useState(false);
  const [expiringDays, setExpiringDays] = useState<number | null>(null);
  const [expiringTomorrow, setExpiringTomorrow] = useState(false);
  const [validityExpired, setValidityExpired] = useState(false);
  // Auto-found review queue: router-discovered accounts awaiting confirmation.
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [confirmBusyId, setConfirmBusyId] = useState<string | null>(null);
  const [clientView, setClientView] = useState<'compact' | 'detailed'>('compact');

  useEffect(() => {
    const s = (searchParams?.get('status') || '').toUpperCase();
    const due = searchParams?.get('due') || searchParams?.get('overdue') || '';
    const expTomorrow = searchParams?.get('expiring_tomorrow') || '';
    const exp = searchParams?.get('expiring') || searchParams?.get('expiring_days') || searchParams?.get('expiring_soon') || '';
    const valExp = searchParams?.get('validity_expired') || searchParams?.get('expired_validity') || '';
    const isTomorrow = expTomorrow === '1' || expTomorrow === 'true' || exp.toLowerCase() === 'tomorrow';
    const isValExp = valExp === '1' || valExp === 'true' || valExp === 'yes';

    if (isValExp) {
      setStatus('');
      setDueOnly(false);
      setExpiringTomorrow(false);
      setExpiringDays(null);
      setValidityExpired(true);
    } else {
      setValidityExpired(false);
      if (s === 'EXPIRING' || s === 'EXPIRING_SOON') {
        setStatus('');
        setExpiringDays(7);
        setExpiringTomorrow(false);
      } else if (s === 'DUE' || s === 'OVERDUE' || s === 'HAS_DUE') {
        setStatus('');
        setDueOnly(true);
        setExpiringTomorrow(false);
        setExpiringDays(null);
      } else {
        setStatus(s);
        setDueOnly(due === '1' || due === 'true' || due === 'yes');
        if (isTomorrow) {
          setExpiringTomorrow(true);
          setExpiringDays(null);
        } else if (exp) {
          setExpiringTomorrow(false);
          const days = parseInt(exp === '1' || exp === 'true' || exp === 'soon' ? '7' : exp, 10);
          setExpiringDays(Number.isFinite(days) && days > 0 ? Math.min(days, 365) : 7);
        } else {
          setExpiringTomorrow(false);
          setExpiringDays(null);
        }
      }
    }
    const trashParam = searchParams?.get('trash') || '';
    setTrashOnly(trashParam === '1' || trashParam === 'true');
    const autoFound = searchParams?.get('auto_discovered') || searchParams?.get('needs_confirmation') || '';
    setNeedsConfirmation(autoFound === '1' || autoFound === 'true' || autoFound === 'yes');
    const v = String(searchParams?.get('view') || '').toLowerCase();
    setClientView(v === 'all-info' || v === 'detailed' || v === 'all' ? 'detailed' : 'compact');
    setAreaFilter(searchParams?.get('area_id') || '');
    setZoneFilter(searchParams?.get('zone_id') || '');
    setPage(1);
  }, [searchParams]);
  const [loading, setLoading] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [polling, setPolling] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [routers, setRouters] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [kycUploading, setKycUploading] = useState(false);
  const [kycDocType, setKycDocType] = useState('NID');
  const [kycBusyId, setKycBusyId] = useState<string | null>(null);
  const [kycProfile, setKycProfile] = useState<any>(null);
  const [fupBusy, setFupBusy] = useState(false);
  const [fupLogs, setFupLogs] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [showImport, setShowImport] = useState(false);
  const [importPreview, setImportPreview] = useState<any | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importLoading, setImportLoading] = useState(false);
  // MikroTik import (subscribers/users)
  const [importMode, setImportMode] = useState<'file' | 'mikrotik'>('file');
  const [mtImportRouterId, setMtImportRouterId] = useState<string>('');
  const [mtImportType, setMtImportType] = useState<'ppp-secrets' | 'hotspot-users'>('ppp-secrets');
  const [mtImportItems, setMtImportItems] = useState<any[]>([]);
  const [mtImportSelected, setMtImportSelected] = useState<Record<string, boolean>>({});
  const [mtImportMsg, setMtImportMsg] = useState<string | null>(null);
  const [batchAction, setBatchAction] = useState<string>('');
  const [batchPackage, setBatchPackage] = useState<string>('');
  const [batchResellerId, setBatchResellerId] = useState<string>('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailTab, setDetailTab] = useState<'profile' | 'equipment' | 'communications' | 'history' | 'ledger'>('profile');
  const [ledger, setLedger] = useState<any>(null);
  const [equipment, setEquipment] = useState<any[]>([]);
  const [communications, setCommunications] = useState<any[]>([]);
  const [, setEquipLoading] = useState(false);
  const [showEquipModal, setShowEquipModal] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const toast = useToast();
  const [sortBy, setSortBy] = useState<'full_name' | 'package_name' | 'monthly_bill' | 'current_due' | 'expiry_date' | 'status' | ''>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [preview, setPreview] = useState<any | null>(null);
  const [confirmState, setConfirmState] = useState<{ open: boolean; title: string; message?: string; tone?: 'danger'|'primary'; confirmLabel?: string; requireReason?: boolean; onConfirm?: (reason?: string) => void }>({ open: false, title: '' });
  const [promptState, setPromptState] = useState<{ open: boolean; title: string; label?: string; placeholder?: string; defaultValue?: string; multiline?: boolean; confirmLabel?: string; onConfirm?: (value: string | Record<string,string>) => void }>({ open: false, title: '' });

  const confirmResolver = useRef<((v: string | undefined) => void) | null>(null);
  const promptResolver = useRef<((v: string | null) => void) | null>(null);
  const askConfirm = (opts: { title: string; message?: string; tone?: 'danger'|'primary'; confirmLabel?: string; requireReason?: boolean }) =>
    new Promise<string | undefined>((resolve) => {
      confirmResolver.current = resolve;
      setConfirmState({
        open: true, ...opts,
        onConfirm: (reason?: string) => { setConfirmState((s) => ({ ...s, open: false })); confirmResolver.current = null; resolve(reason ?? '__confirmed__'); },
      });
    });
  const closeConfirm = () => { setConfirmState((s) => ({ ...s, open: false })); confirmResolver.current?.(undefined); confirmResolver.current = null; };
  const askPrompt = (opts: { title: string; label?: string; placeholder?: string; defaultValue?: string; multiline?: boolean; confirmLabel?: string }) =>
    new Promise<string | null>((resolve) => {
      promptResolver.current = resolve;
      setPromptState({
        open: true, ...opts,
        onConfirm: (value) => { setPromptState((s) => ({ ...s, open: false })); promptResolver.current = null; resolve(String(value ?? '')); },
      });
    });
  const closePrompt = () => { setPromptState((s) => ({ ...s, open: false })); promptResolver.current?.(null); promptResolver.current = null; };
  const [driftRows, setDriftRows] = useState<any[] | null>(null);
  const [driftBusy, setDriftBusy] = useState(false);
  // One-click renew ("recharge") modal state
  const [renewTarget, setRenewTarget] = useState<any | null>(null);
  const [renewDetail, setRenewDetail] = useState<any | null>(null);
  const [renewForm, setRenewForm] = useState({ amount: '', method: 'CASH', extendDays: '', noCharge: false, note: '' });
  const [renewBusy, setRenewBusy] = useState(false);
  const [renewErr, setRenewErr] = useState<string | null>(null);
  const [editEquip, setEditEquip] = useState<any | null>(null);
  const [equipForm, setEquipForm] = useState<any>({ ...EMPTY_EQUIP_FORM });

  const loadSummary = useCallback(async () => {
    if (!token) return;
    try {
      const r = await apiFetch<{ summary: any }>('/api/subscribers/summary', {}, token);
      if (r?.summary) setSummary(r.summary);
    } catch { /* non-fatal */ }
  }, [token]);

  const loadRefs = useCallback(async () => {
    if (!token) return;
    const isReseller = String(user?.role || '') === 'RESELLER';
    const [r, a, z, p, rs] = await Promise.all([
      apiFetch<{data:any[]}>('/api/network/routers', {}, token).catch(()=>({data:[]})),
      apiFetch<{data:any[]}>('/api/topology/areas', {}, token).catch(()=>({data:[]})),
      apiFetch<{data:any[]}>('/api/topology/zones', {}, token).catch(()=>({data:[]})),
      apiFetch<{data:any[]}>('/api/subscribers/packages/catalog', {}, token).catch(()=>({data:[]})),
      isReseller ? Promise.resolve({ data: [] as any[] }) : apiFetch<{data:any[]}>('/api/resellers', {}, token).catch(()=>({data:[]})),
    ]);
    setRouters(r.data || []);
    setAreas(a.data || []);
    setZones(z.data || []);
    setPackages(p.data || []);
    setResellers(rs.data || []);
  }, [token, user?.role]);

  const buildFilterParams = useCallback(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    if (type) params.set('type', type);
    if (connectionType) params.set('connection_type', connectionType);
    if (areaFilter) params.set('area_id', areaFilter);
    if (zoneFilter) params.set('zone_id', zoneFilter);
    if (dueOnly) params.set('due', '1');
    if (trashOnly) params.set('trash', '1');
    if (validityExpired) params.set('validity_expired', '1');
    if (needsConfirmation) params.set('auto_discovered', '1');
    if (expiringTomorrow) params.set('expiring_tomorrow', '1');
    else if (expiringDays) params.set('expiring', String(expiringDays));
    return params;
  }, [q, status, type, connectionType, areaFilter, zoneFilter, dueOnly, trashOnly, validityExpired, expiringDays, expiringTomorrow, needsConfirmation]);

  const load = useCallback(async () => {
    if (!token) return;
    const reqId = ++loadReqRef.current;
    setLoading(true); setError(null);
    try {
      const params = buildFilterParams();
      params.set('page', String(page));
      params.set('limit', String(pageSize));
      const res = await apiFetch<{data:any[], total:number}>(`/api/subscribers?${params.toString()}`, {}, token);
      if (reqId !== loadReqRef.current) return;
      const list = res.data || [];
      setRows(list); setTotal(res.total || 0);
      // Use nopoll=1 so search/filter typing never hammers live MikroTik routers.
      try {
        const sess = await apiFetch<{data:any[]}>('/api/network/sessions?nopoll=1', {}, token);
        if (reqId !== loadReqRef.current) return;
        const ids = new Set<string>();
        for (const s of (sess?.data || [])) {
          if (String(s.status || '').toUpperCase() === 'ONLINE' && s.subscriber_id) ids.add(String(s.subscriber_id));
        }
        setOnlineIds(ids);
      } catch {
        if (reqId !== loadReqRef.current) return;
        const fallbackIds = new Set<string>();
        for (const r of list) {
          if (String(r.live_status || '').toUpperCase() === 'ONLINE') fallbackIds.add(String(r.id));
        }
        setOnlineIds(fallbackIds);
      }
      if (reqId === loadReqRef.current) setLastUpdatedAt(new Date());
    } catch (e: any) {
      if (reqId === loadReqRef.current) setError(e.message);
    } finally {
      if (reqId === loadReqRef.current) setLoading(false);
    }
  }, [token, buildFilterParams, page, pageSize]);

  useEffect(() => { void loadRefs(); void loadSummary(); }, [loadRefs, loadSummary]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 250); return () => clearTimeout(t); }, [load]);
  useLiveRefresh(() => { void load(); void loadSummary(); }, { intervalMs: 15000, enabled: !!token && polling });

  const openCreate = () => { setEditing(null); setShowForm(true); };
  useEffect(() => {
    const wantsNew = searchParams?.get('new') === '1' || searchParams?.get('action') === 'new' || searchParams?.get('add') === '1';
    if (wantsNew) openCreate();
     
  }, [searchParams]);
  const openEdit = (row: any) => { setEditing(row); setShowForm(true); };

  const remove = async (id: string) => {
    if (!token) return;
    const ok = await askConfirm({ title: 'Delete subscriber?', message: 'This will remove the subscriber record. This action cannot be undone from the UI.', tone: 'danger', confirmLabel: 'Delete' });
    if (!ok) return;
    setError(null);
    try {
      await apiFetch(`/api/subscribers/${id}`, { method: 'DELETE' }, token);
      if (detail?.id === id) setDetail(null);
      await Promise.all([load(), loadSummary()]);
    } catch (e: any) { setError(e.message); }
  };

  const confirmAutoFound = async (row: any) => {
    if (!token || !canRenew || confirmBusyId) return;
    const label = row.full_name || row.username || row.client_code || 'this subscriber';
    const ok = await askConfirm({ title: `Confirm ${label}?`, message: 'This account was found automatically on a router (it is not billed yet). Confirming means you have verified it is a real customer — normal monthly billing and expiry rules will start applying to this account.', tone: 'primary', confirmLabel: 'Confirm subscriber' });
    if (!ok) return;
    setConfirmBusyId(String(row.id));
    setError(null);
    try {
      await apiFetch(`/api/subscribers/${row.id}/confirm-auto-discovered`, { method: 'POST', body: JSON.stringify({}) }, token);
      setNotice(`${label} confirmed — normal billing now applies to this account.`);
      await load();
      if (detail?.id === row.id) await openDetail(detail.id);
    } catch (e: any) { setError(e.message); }
    finally { setConfirmBusyId(null); }
  };

  const openDetail = async (id: string) => {
    if (!token) return;
    const reqId = ++detailReqRef.current;
    let d: any;
    try { d = await apiFetch<any>(`/api/subscribers/${id}`, {}, token); }
    catch (e: any) { if (reqId === detailReqRef.current) setError(e.message || 'Could not load subscriber details'); return; }
    if (reqId !== detailReqRef.current) return;
    setDetail(d);
    try {
      const [fl, hist, eq, comm, kyc] = await Promise.all([
        apiFetch<any>(`/api/billing/fup/logs?subscriber_id=${id}`, {}, token),
        apiFetch<any>(`/api/subscribers/${id}/history`, {}, token),
        apiFetch<any>(`/api/subscriber-equipment/subscriber/${id}`, {}, token),
        apiFetch<any>(`/api/subscriber-communications/subscriber/${id}?limit=50`, {}, token),
        apiFetch<any>(`/api/kyc/profiles/${id}`, {}, token).catch(() => ({ data: null })),
      ]);
      if (reqId !== detailReqRef.current) return;
      setFupLogs(fl?.data || []);
      setHistory(hist?.data?.status_changes || []);
      setEquipment(eq?.data || []);
      setCommunications(comm?.data || []);
      setKycProfile(kyc?.data || null);
    } catch {
      if (reqId === detailReqRef.current) { setFupLogs([]); setHistory([]); setEquipment([]); setCommunications([]); setKycProfile(null); }
    }
    try {
      const lg = await apiFetch<any>(`/api/subscribers/${id}/ledger`, {}, token);
      if (reqId === detailReqRef.current) setLedger(lg?.data || null);
    } catch {
      if (reqId === detailReqRef.current) setLedger(null);
    }
  };

  const downloadCaf = async (id: string) => {
    if (!token) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${id}/caf`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Failed to generate CAF');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CAF-${detail?.client_code || id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (e: any) { setError(e.message); }
  };

  const viewKyc = async (docId: string) => {
    if (!token || !detail) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${detail.id}/kyc/${docId}/file`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Unable to open document');
      const url = window.URL.createObjectURL(await res.blob());
      window.open(url, '_blank', 'noopener');
      setTimeout(() => window.URL.revokeObjectURL(url), 60_000);
    } catch (e: any) { setError(e.message); }
  };

  const uploadKyc = async (file: File, docType: string) => {
    if (!token || !detail) return;
    setKycUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('doc_type', docType);
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${detail.id}/kyc`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Upload failed');
      await openDetail(detail.id);
    } catch (e: any) { setError(e.message); }
    finally { setKycUploading(false); }
  };

  const decideKyc = async (docId: string, decision: 'APPROVE' | 'REJECT' | 'REQUEST_RESUBMISSION') => {
    if (!token || !detail || !canReviewKyc || kycBusyId) return;
    let reason = '';
    if (decision !== 'APPROVE') {
      const answer = await askPrompt({ title: decision === 'REJECT' ? 'Reject KYC document' : 'Request resubmission', label: 'Reason (stored in review trail and shown to subscriber)', placeholder: 'Enter reason...', multiline: true, confirmLabel: 'Continue' });
      if (answer === null || !answer.trim()) return;
      reason = answer.trim();
    }
    setKycBusyId(docId);
    try {
      await apiFetch(`/api/kyc/documents/${docId}/decision`, {
        method: 'POST', body: JSON.stringify({ decision, reason: reason || null }),
      }, token);
      await openDetail(detail.id);
    } catch (e: any) { setError(e.message); }
    finally { setKycBusyId(null); }
  };

  const handleImportPreview = async (file: File) => {
    if (!token) return;
    setImportLoading(true); setImportPreview(null); setImportFile(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/import/preview`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Preview failed');
      setImportPreview(data);
      setImportFile(file);
    } catch (e: any) { setError(e.message); }
    finally { setImportLoading(false); }
  };

  const handleImportExecute = async () => {
    if (!token || !importPreview || !importFile) return;
    setImportLoading(true);
    try {
      const formData = new FormData();
      formData.append('file', importFile);
      formData.append('force', 'false');
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/import/execute`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.message || 'Import failed');
      setShowImport(false);
      setImportPreview(null);
      await Promise.all([load(), loadSummary()]);
      setNotice(`Import complete: ${data.created} created, ${data.failed} failed.`);
    } catch (e: any) { setError(e.message); }
    finally { setImportLoading(false); }
  };

  const resetMtImport = () => {
    setMtImportItems([]);
    setMtImportSelected({});
    setMtImportMsg(null);
  };
  const fetchMtImportPreview = async () => {
    if (!token || !mtImportRouterId) { setError('Select a router first'); return; }
    setImportLoading(true); setError(null); setMtImportMsg(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${mtImportRouterId}/mikrotik/import-preview?type=${encodeURIComponent(mtImportType)}`, {}, token);
      const items = r.items || [];
      setMtImportItems(items);
      const sel: Record<string, boolean> = {};
      for (const it of items) { if (!it.exists) sel[it.name] = true; }
      setMtImportSelected(sel);
      setMtImportMsg(`Fetched ${items.length} user(s). ${items.filter((x:any)=>x.exists).length} already exist in IzanDesk (unchecked by default).`);
    } catch (e: any) { setError(e.message); }
    finally { setImportLoading(false); }
  };
  const runMtImport = async () => {
    if (!token || !mtImportRouterId) return;
    const selected = mtImportItems.map(i => i.name).filter(n => mtImportSelected[n]);
    if (!selected.length) { setError('Select at least one user to import'); return; }
    const ok = await askConfirm({ title: 'Import MikroTik users?', message: `Import ${selected.length} selected user(s) from MikroTik as subscribers?`, tone: 'primary', confirmLabel: 'Import' });
    if (!ok) return;
    setImportLoading(true); setError(null); setMtImportMsg(null);
    try {
      const r = await apiFetch<any>(`/api/network/routers/${mtImportRouterId}/mikrotik/import`, { method: 'POST', body: JSON.stringify({ type: mtImportType, selected, options: { skip_existing: true } }) }, token);
      setMtImportMsg(`Import complete: ${r.imported || 0} imported, ${r.skipped || 0} skipped, ${r.failed || 0} failed.${r.note ? ' ' + r.note : ''}`);
      await fetchMtImportPreview();
      await Promise.all([load(), loadSummary()]);
    } catch (e: any) { setError(e.message); }
    finally { setImportLoading(false); }
  };

  const handleBatchAction = async () => {
    if (!token || !batchAction || selectedIds.length === 0 || batchBusy) return;
    const params: Record<string, any> = {};
    if (batchAction === 'set_package') {
      if (!batchPackage) { setError('Select a package for bulk change'); return; }
      params.package_name = batchPackage;
    } else if (batchAction === 'set_reseller') {
      if (!batchResellerId) { setError('Select a reseller for bulk assignment'); return; }
      params.reseller_id = batchResellerId;
    } else if (batchAction === 'renew') {
      const amtRaw = await askPrompt({ title: `Renew ${selectedIds.length} subscriber(s)`, label: 'Optional charge amount per subscriber (leave blank for package price)', placeholder: 'Package price', defaultValue: '' });
      if (amtRaw === null) return;
      if (amtRaw.trim() !== '') {
        const n = Number(amtRaw);
        if (!Number.isFinite(n) || n < 0) { setError('Invalid renew amount'); return; }
        params.amount = n;
      }
      params.method = 'CASH';
    } else {
      const answer = await askPrompt({ title: `Bulk action: ${batchAction}`, label: `Reason for ${batchAction} (${selectedIds.length} subscriber(s))`, placeholder: 'Optional reason', defaultValue: '' });
      if (answer === null) return;
      if (answer.trim()) params.reason = answer.trim();
    }
    setBatchBusy(true); setError(null); setNotice(null);
    try {
      const r = await apiFetch<{ results?: any[] }>('/api/subscribers/batch', { method: 'POST', body: JSON.stringify({ action: batchAction, ids: selectedIds, params }) }, token);
      const resList = Array.isArray(r?.results) ? r.results : [];
      const ok = resList.filter((x) => x.ok).length;
      const skipped = resList.filter((x) => x.skipped).length;
      const failed = resList.length - ok - skipped;
      const firstErr = resList.find((x) => !x.ok)?.message || resList.find((x) => !x.ok)?.error;
      if (failed > 0 || (ok === 0 && skipped > 0)) {
        setError(`Batch ${batchAction}: ${ok} succeeded, ${skipped} skipped, ${failed} failed.${firstErr ? ` First issue: ${firstErr}` : ''}`);
      } else {
        setNotice(`Batch ${batchAction}: ${ok} succeeded${skipped ? `, ${skipped} skipped` : ''}.`);
      }
      setBatchAction('');
      setBatchPackage('');
      setBatchResellerId('');
      setSelectedIds([]);
      await Promise.all([load(), loadSummary()]);
      if (detail && selectedIds.includes(detail.id)) setDetail(null);
    } catch (e: any) { setError(e.message); }
    finally { setBatchBusy(false); }
  };

  // One-click renew ("recharge"): open the confirm modal for a subscriber row.
  const openRenew = async (row: any) => {
    if (!token || !canRenew) return;
    setRenewErr(null);
    setRenewTarget(row);
    setRenewDetail(null);
    const eff = Number(row.price_override ?? row.monthly_bill ?? 0);
    setRenewForm({ amount: eff > 0 ? String(eff) : '', method: 'CASH', extendDays: '', noCharge: false, note: '' });
    try {
      const d = await apiFetch<any>(`/api/subscribers/${row.id}`, {}, token);
      setRenewDetail(d);
      const pkgPrice = Number(d?.package_info?.price || 0);
      const amt = Number(row.price_override ?? row.monthly_bill ?? pkgPrice ?? 0);
      if (amt > 0) setRenewForm(f => ({ ...f, amount: String(amt) }));
    } catch { /* list row data is enough for the preview */ }
  };

  // Preview of the new expiry, mirroring the server-side exact-time validity rule in APP_TIMEZONE.
  const renewPreview = (() => {
    if (!renewTarget) return null;
    const pkg = renewDetail?.package_info || null;
    const unit = String(pkg?.validity_unit || 'CALENDAR_MONTH').toUpperCase();
    const val = Math.max(1, Number(pkg?.validity_value || 1));
    const toUtcDay = (s: string) => { const m = String(s||'').slice(0,10).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(Date.UTC(+m[1], +m[2]-1, +m[3])) : null; };
    const addMonthsClamped = (d: Date, months: number) => {
      const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
      const idx = m + months, ty = y + Math.floor(idx / 12), tm = ((idx % 12) + 12) % 12;
      const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
      return new Date(Date.UTC(ty, tm, Math.min(day, last)));
    };
    const now = new Date();
    const todayStr = todayYmd(now);
    const today = toUtcDay(todayStr)!;
    const curAtRaw = renewTarget.expiry_at ? new Date(renewTarget.expiry_at) : null;
    const curAt = (curAtRaw && !Number.isNaN(curAtRaw.getTime())) ? curAtRaw : null;
    const cur = toUtcDay(String(renewTarget.expiry_date || ''));
    const isStillValid = curAt ? curAt.getTime() > now.getTime() : !!(cur && cur.getTime() > today.getTime());
    const base = isStillValid ? (curAt ? toUtcDay(todayYmd(curAt))! : cur!) : today;
    const timeRef = isStillValid && curAt ? curAt : now;
    const timeLabel = new Intl.DateTimeFormat('en-GB', { timeZone: APP_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(timeRef);
    const days = Math.floor(Number(renewForm.extendDays || 0));
    let exp: Date;
    let label: string;
    if (days > 0) { exp = new Date(base); exp.setUTCDate(exp.getUTCDate() + days); label = `+${days} day(s)`; }
    else if (unit === 'DAYS') { exp = new Date(base); exp.setUTCDate(exp.getUTCDate() + val); label = `+${val} day(s)`; }
    else if (unit === 'MONTHS') { exp = addMonthsClamped(base, val); label = `+${val} month(s)`; }
    else { exp = addMonthsClamped(base, 1); label = '+1 calendar month'; }
    const ddmmyyyy = `${String(exp.getUTCDate()).padStart(2,'0')}-${String(exp.getUTCMonth()+1).padStart(2,'0')}-${exp.getUTCFullYear()}`;
    return { newExpiry: `${ddmmyyyy}, ${timeLabel}`, label };
  })();

  const submitRenew = async () => {
    if (!token || !renewTarget) return;
    setRenewBusy(true); setRenewErr(null);
    try {
      const amount = (renewForm.noCharge && String(renewTarget.status || '').toUpperCase() !== 'EXPIRED' && String(renewTarget.suspension_source || '').toUpperCase() !== 'CREATION') ? 0 : Number(renewForm.amount || 0);
      if (amount === 0 && (String(renewTarget.status || '').toUpperCase() === 'EXPIRED' || String(renewTarget.suspension_source || '').toUpperCase() === 'CREATION')) {
        throw new Error('A payment amount greater than 0 is required to reactivate an expired subscriber');
      }
      if (!renewForm.noCharge && !(amount > 0)) throw new Error('Enter a charge amount, or tick "extend without charging"');
      const r = await apiFetch<any>(`/api/subscribers/${renewTarget.id}/renew`, {
        method: 'POST',
        body: JSON.stringify({
          amount,
          method: renewForm.method,
          extend_days: renewForm.extendDays ? Number(renewForm.extendDays) : undefined,
          note: renewForm.note || undefined,
        }),
      }, token);
      const prov = r.reactivation?.results || r.results || null;
      const provBits = prov ? [prov.router_disconnect?.ok ? 'session disconnected' : (prov.router_disconnect ? 'session disconnect failed' : ''), prov.router?.ok ? 'router synced' : '', prov.radius_sync?.ok ? 'radius synced' : '', prov.coa?.ok ? 'CoA sent' : ''].filter(Boolean).join(', ') : '';
      let routerBits = '';
      try {
        const rs = await apiFetch<any>(`/api/subscribers/${renewTarget.id}/router-state`, {}, token);
        const st = rs?.state || {};
        const prof = String(st?.secret?.profile || st?.active?.profile || '-');
        const q = st?.queue?.['max-limit'] || st?.queue?.max_limit || '-';
        const active = st?.active?.name ? `online (${st?.active?.address || '-'})` : 'offline';
        if (rs?.ok) routerBits = ` Router check: profile ${prof}, queue ${q}, session ${active}.`;
      } catch {}
      setNotice(`Renewed ${renewTarget.full_name || renewTarget.client_code}: charged ৳${Number(r.amount || 0).toLocaleString()} via ${r.method}, expiry ${displayDateTime(r.old_expiry_at || r.old_expiry_date)} → ${displayDateTime(r.expiry_at || r.expiry_date)} (${r.extend}). Due now ৳${Number(r.due || 0).toLocaleString()}${r.subscriber?.status ? `, status ${r.subscriber.status}` : ''}.${provBits ? ` Provisioning: ${provBits}.` : ''}${routerBits}`);
      setRenewTarget(null);
      await Promise.all([load(), loadSummary()]);
      if (detail?.id === renewTarget.id) await openDetail(detail.id);
    } catch (e: any) { setRenewErr(e.message); }
    finally { setRenewBusy(false); }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const selectAll = () => {
    setSelectedIds(rows.map(r => r.id));
  };

  const clearSelection = () => {
    setSelectedIds([]);
  };

  const exportCsv = async () => {
    if (!token) return;
    try {
      const params = buildFilterParams();
      const res = await fetch(`${getApiBaseUrl()}/api/subscribers/export?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'subscribers.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (e: any) { setError(e.message); }
  };

  // Equipment functions
  const loadEquipment = useCallback(async () => {
    if (!token || !detail) return;
    setEquipLoading(true);
    try {
      const eq = await apiFetch<any>(`/api/subscriber-equipment/subscriber/${detail.id}`, {}, token);
      setEquipment(eq?.data || []);
    } catch { setEquipment([]); }
    finally { setEquipLoading(false); }
  }, [token, detail]);

  const saveEquip = async () => {
    if (!token || !detail) return;
    setError(null);
    try {
      const payload = { ...equipForm, subscriber_id: detail.id };
      Object.keys(payload).forEach(k => { if (payload[k] === '') payload[k] = null; });
      if (editEquip) {
        await apiFetch(`/api/subscriber-equipment/${editEquip.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      } else {
        await apiFetch('/api/subscriber-equipment', { method: 'POST', body: JSON.stringify(payload) }, token);
      }
      setShowEquipModal(false);
      setEditEquip(null);
      setEquipForm({ ...EMPTY_EQUIP_FORM });
      await loadEquipment();
    } catch (e: any) { setError(e.message); }
  };

  const removeEquip = async (id: string) => {
    if (!token) return;
    const ok = await askConfirm({ title: 'Remove equipment assignment?', message: 'This will remove the equipment assignment record.', tone: 'danger', confirmLabel: 'Remove' });
    if (!ok) return;
    setError(null);
    try {
      await apiFetch(`/api/subscriber-equipment/${id}`, { method: 'DELETE' }, token);
      await loadEquipment();
    } catch (e: any) { setError(e.message); }
  };

  const logComm = async (channel: string) => {
    if (!token || !detail) return;
    const subject = await askPrompt({ title: `Log ${channel} communication`, label: 'Subject (optional)', placeholder: 'Subject' });
    if (subject === null) return;
    const body = await askPrompt({ title: `Log ${channel} communication`, label: 'Details', placeholder: 'What was discussed?', multiline: true });
    if (body === null) return;
    if (!body && !subject) return;
    try {
      await apiFetch('/api/subscriber-communications/log-' + channel.toLowerCase(), { method: 'POST', body: JSON.stringify({ subscriber_id: detail.id, subject: subject || undefined, body: body || undefined }) }, token);
      const comm = await apiFetch<any>(`/api/subscriber-communications/subscriber/${detail.id}?limit=50`, {}, token);
      setCommunications(comm?.data || []);
    } catch (e: any) { setError(e.message); }
  };

  const fupAction = async (action: 'evaluate'|'clear'|'apply') => {
    if (!token || !detail) return;
    const answer = await askPrompt({ title: `FUP ${action}`, label: 'Optional reason (leave blank to skip)', placeholder: 'Reason', multiline: true });
    if (answer === null) return;
    const reason = answer.trim() || undefined;
    setFupBusy(true); setError(null);
    try {
      await apiFetch(`/api/billing/fup/subscribers/${detail.id}/${action}`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }, token);
      await openDetail(detail.id);
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setFupBusy(false); }
  };
  const expireFromDetail = async () => {
    if (!token || !detail) return;
    const answer = await askPrompt({ title: 'Expire subscriber', label: 'Reason for expiry (customer will stay connectable and see expired portal)', defaultValue: 'Manual expiry', multiline: true, confirmLabel: 'Expire' });
    if (answer === null) return;
    const reason = answer.trim() || 'Manual expiry';
    setError(null);
    try {
      const r = await apiFetch<any>(`/api/billing/subscribers/${detail.id}/expire`, { method:'POST', body: JSON.stringify({ reason }) }, token);
      const rr = r?.applied?.results?.router;
      setNotice(`Expired ${detail.full_name || detail.client_code} (portal mode). Customer can connect and sees expired/pay page. Router: ${rr?.action || rr?.mode || (rr?.ok ? 'ok' : (rr?.error || 'n/a'))}.`);
      await openDetail(detail.id);
      await Promise.all([load(), loadSummary()]);
    } catch(e:any){ setError(e.message); }
  };

  const markLeftFromDetail = async () => {
    if (!token || !detail) return;
    const ok = await askConfirm({ title: `Mark ${detail.full_name || detail.client_code} as LEFT?`, message: 'Provisioning will be removed and invoicing/enforcement stop.', tone: 'danger', confirmLabel: 'Mark Left', requireReason: false });
    if (!ok) return;
    setError(null);
    try {
      await apiFetch(`/api/subscribers/${detail.id}/mark-left`, { method:'POST' }, token);
      setNotice(`Marked left: ${detail.full_name || detail.client_code}.`);
      await openDetail(detail.id);
      await Promise.all([load(), loadSummary()]);
    } catch(e:any){ setError(e.message); }
  };

  const toggleFupExempt = async () => {
    if (!token || !detail) return;
    const next = !detail.fup_exempt;
    const answer = await askPrompt({ title: next ? 'Mark FUP exempt' : 'Remove FUP exemption', label: 'Optional reason', defaultValue: next ? 'Marked FUP exempt by admin' : 'FUP exemption removed by admin', multiline: true });
    if (answer === null) return;
    const reason = answer.trim() || undefined;
    setFupBusy(true); setError(null);
    try {
      await apiFetch(`/api/billing/fup/subscribers/${detail.id}/exempt`, { method: 'POST', body: JSON.stringify({ exempt: next, ...(reason ? { reason } : {}) }) }, token);
      await openDetail(detail.id);
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setFupBusy(false); }
  };

  const todayStr = todayYmd();
  const counts = {
    total: summary?.total ?? total,
    active: summary?.active ?? rows.filter(r => String(r.status).toUpperCase() === 'ACTIVE').length,
    expiredValidity: summary?.expired_validity ?? rows.filter(r => { const d = String(r.expiry_date || '').slice(0, 10); return d && d < todayStr && String(r.status).toUpperCase() !== 'TERMINATED'; }).length,
    suspended: summary?.suspended ?? rows.filter(r => String(r.status).toUpperCase() === 'SUSPENDED').length,
    pending: summary?.pending ?? rows.filter(r => ['PENDING','INACTIVE'].includes(String(r.status).toUpperCase())).length,
  };

  const sortedRows = [...rows].sort((a: any, b: any) => {
    if (!sortBy) return 0;
    const av = a?.[sortBy] ?? '';
    const bv = b?.[sortBy] ?? '';
    const an = typeof av === 'number' ? av : Number(av);
    const bn = typeof bv === 'number' ? bv : Number(bv);
    let cmp = 0;
    if (!Number.isNaN(an) && !Number.isNaN(bn) && String(av).trim() !== '' && String(bv).trim() !== '' && /^-?\d+(\.\d+)?$/.test(String(av)) && /^-?\d+(\.\d+)?$/.test(String(bv))) cmp = an - bn;
    else cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
    return sortDir === 'asc' ? cmp : -cmp;
  });
  const toggleSort = (key: typeof sortBy) => {
    if (sortBy === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(key); setSortDir('asc'); }
  };
  const copyText = async (label: string, value?: string | null) => {
    const v = String(value || '').trim();
    if (!v) { toast.error(`${label} not available`); return; }
    try { await navigator.clipboard.writeText(v); toast.success(`${label} copied`); } catch { toast.error(`Failed to copy ${label}`); }
  };
  const waLink = (phone?: string | null) => {
    const digits = String(phone || '').replace(/[^0-9]/g, '');
    if (!digits) return null;
    const norm = digits.startsWith('880') ? digits : digits.startsWith('0') ? `880${digits.slice(1)}` : digits.length === 10 ? `880${digits}` : digits;
    return `https://wa.me/${norm}`;
  };
  const openQuickPreview = async (row: any) => {
    setPreview(row);
    // load richer detail in background
    if (token) {
      try {
        const r = await apiFetch<any>(`/api/subscribers/${row.id}`, {}, token);
        setPreview((p: any) => (p?.id === row.id ? { ...p, ...(r.data || r || {}) } : p));
      } catch {}
    }
  };
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const statusBadge = (s: string) => {
    const v = String(s || '').toUpperCase();
    if (v === 'ACTIVE') return 'badge-success';
    if (v === 'EXPIRED') return 'badge-warning';
    if (v === 'SUSPENDED') return 'badge-danger';
    if (v === 'PENDING') return 'badge-info';
    return 'badge-secondary';
  };
  const openEditEquip = (eq: any) => {
    setEditEquip(eq);
    const cfg = eq.config_backup && typeof eq.config_backup === 'object'
      ? (Object.keys(eq.config_backup).length ? JSON.stringify(eq.config_backup) : '')
      : String(eq.config_backup || '');
    setEquipForm({
      equipment_type: eq.equipment_type || 'CPE',
      serial_number: eq.serial_number || '',
      mac_address: eq.mac_address || '',
      inventory_serial_id: eq.inventory_serial_id || '',
      onu_id: eq.onu_id || '',
      status: eq.status || 'ASSIGNED',
      location_details: eq.location_details || '',
      firmware_version: eq.firmware_version || '',
      config_backup: cfg,
      notes: eq.notes || '',
    });
    setShowEquipModal(true);
  };
  const closeEquipModal = () => {
    setShowEquipModal(false);
    setEditEquip(null);
    setEquipForm({ ...EMPTY_EQUIP_FORM });
  };

  const closeImportModal = () => {
    setShowImport(false);
    setImportPreview(null);
    setImportFile(null);
    setImportMode('file');
    resetMtImport();
  };

  useEffect(() => {
    if (!showImport && !renewTarget && !showEquipModal && !driftRows) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showEquipModal) closeEquipModal();
      else if (renewTarget && !renewBusy) setRenewTarget(null);
      else if (showImport && !importLoading) closeImportModal();
      else if (driftRows) setDriftRows(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showImport, renewTarget, showEquipModal, driftRows, renewBusy, importLoading]);

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Client operations · BSS Core</span>
          <h1 className="page-title"><span className="page-title-icon"><Users /></span>Subscribers</h1>
          <p className="page-subtitle">Onboarding, PPPoE profiles, KYC, topology and billing in one client record · {total} total</p>
        </div>
        <div className="page-actions">
          <LiveIndicator updatedAt={lastUpdatedAt} polling={polling} onToggle={() => setPolling((p) => !p)} onRefresh={() => { void load(); void loadSummary(); }} />
          <AutomationShortcut compact category="subscribers" label="Automation" />
          <button onClick={() => void load()} className="btn btn-outline" disabled={loading}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}/>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <button onClick={exportCsv} className="btn btn-outline"><Download className="w-4 h-4"/>Export CSV</button>
          <button onClick={()=>{ setShowImport(true); setImportMode('file'); resetMtImport(); }} className="btn btn-outline btn-icon" title="Import subscribers" aria-label="Import subscribers"><UploadIcon className="w-4 h-4"/></button>
          <button onClick={openCreate} className="btn btn-primary"><Plus className="w-4 h-4"/>Add Subscriber</button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {notice && <div className="alert alert-success flex items-center justify-between gap-2">{notice}<button onClick={()=>setNotice(null)} className="p-1 rounded hover:bg-success/10"><X className="w-3.5 h-3.5"/></button></div>}

      {selectedIds.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(980px,calc(100vw-2rem))] rounded-2xl border border-border bg-card/95 backdrop-blur shadow-xl p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-foreground">{selectedIds.length} subscriber(s) selected</div>
              <div className="text-[11px] text-muted-foreground">Monthly bill: ৳{rows.filter((r:any)=>selectedIds.includes(r.id)).reduce((s:number,r:any)=>s+Number(r.monthly_bill||0),0).toLocaleString()} · Due: ৳{rows.filter((r:any)=>selectedIds.includes(r.id)).reduce((s:number,r:any)=>s+Number(r.current_due||0),0).toLocaleString()}</div>
            </div>
            <div className="flex-1" />
            <select value={batchAction} onChange={e=>setBatchAction(e.target.value)} className="form-select !h-9 !w-auto !text-[12px]" aria-label="Bulk action">
              <option value="">Bulk action…</option>
              <option value="activate">Activate</option>
              <option value="suspend">Suspend</option>
              <option value="walled_garden">Walled Garden</option>
              {user?.role === 'SUPER_ADMIN' || user?.role === 'NOC_ENGINEER' ? <option value="provision">Re-provision</option> : null}
              {canRenew && <option value="set_package">Set Package</option>}
              {canRenew && <option value="set_reseller">Set Reseller</option>}
              {canRenew && <option value="renew">Renew (extend validity)</option>}
              {canRenew && <option value="delete">Move to Trash</option>}
            </select>
            {batchAction === 'set_package' && (
              <select value={batchPackage} onChange={e => setBatchPackage(e.target.value)} className="form-select !h-9 !w-auto !text-[12px]" aria-label="Select package">
                <option value="">Select package…</option>
                {packages.map((p: any) => <option key={p.id || p.name} value={p.name}>{p.name}</option>)}
              </select>
            )}
            {batchAction === 'set_reseller' && (
              <select value={batchResellerId} onChange={e => setBatchResellerId(e.target.value)} className="form-select !h-9 !w-auto !text-[12px]" aria-label="Select reseller">
                <option value="">Select reseller…</option>
                {resellers.map((rs: any) => <option key={rs.id} value={rs.id}>{rs.name}</option>)}
              </select>
            )}
            <button onClick={() => void handleBatchAction()} disabled={!batchAction || batchBusy || (batchAction === 'set_package' && !batchPackage) || (batchAction === 'set_reseller' && !batchResellerId)} className="btn btn-primary btn-sm">{batchBusy ? 'Applying…' : 'Apply action'}</button>
            <button onClick={clearSelection} className="btn btn-outline btn-sm">Clear</button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        tone={confirmState.tone}
        confirmLabel={confirmState.confirmLabel}
        requireReason={confirmState.requireReason}
        onConfirm={(reason) => confirmState.onConfirm?.(reason)}
        onCancel={closeConfirm}
      />
      <PromptDialog
        open={promptState.open}
        title={promptState.title}
        label={promptState.label}
        placeholder={promptState.placeholder}
        defaultValue={promptState.defaultValue}
        multiline={promptState.multiline}
        confirmLabel={promptState.confirmLabel}
        onConfirm={(v) => promptState.onConfirm?.(v)}
        onCancel={closePrompt}
      />
      <SlideOver open={!!preview} title={preview?.full_name || preview?.client_code || 'Subscriber preview'} description={preview ? `${preview.client_code || ''} · ${preview.username || ''} · ${preview.status || ''}` : ''} onClose={() => setPreview(null)}>
        {preview && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <div><div className="text-muted-foreground text-xs">Phone</div><div className="font-medium">{preview.phone || '—'}</div></div>
              <div><div className="text-muted-foreground text-xs">Package</div><div className="font-medium">{preview.package_name || '—'}</div></div>
              <div><div className="text-muted-foreground text-xs">Monthly bill</div><div className="font-medium">৳{Number(preview.monthly_bill || 0).toLocaleString()}</div></div>
              <div><div className="text-muted-foreground text-xs">Due</div><div className="font-medium">৳{Number(preview.current_due || 0).toLocaleString()}</div></div>
              <div><div className="text-muted-foreground text-xs">Expiry</div><div className="font-medium">{preview.expiry_at ? displayDateTime(preview.expiry_at) : displayDate(preview.expiry_date)}</div></div>
              <div><div className="text-muted-foreground text-xs">IP</div><div className="font-medium">{preview.ip_address || '—'}</div></div>
            </div>
            <div className="flex flex-wrap gap-2 pt-2 border-t border-border">
              <Link href={`/subscribers/${preview.id}`} className="btn btn-primary btn-sm">Open 360°</Link>
              <Link href={`/subscribers/${preview.id}/live`} className="btn btn-outline btn-sm">Live diagnostics</Link>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => { void navigator.clipboard?.writeText(String(preview.client_code || '')); toast.success('Copied client code'); }}>Copy code</button>
            </div>
          </div>
        )}
      </SlideOver>

      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2">
        <button onClick={()=>{ setStatus(''); setDueOnly(false); setValidityExpired(false); setExpiringDays(null); setExpiringTomorrow(false); setNeedsConfirmation(false); setPage(1); }} className={`dash-stat dash-stat-primary compact ${status === '' && !dueOnly && !validityExpired && !expiringDays && !expiringTomorrow && !needsConfirmation ? '!border-primary/50' : ''}`}>
          <span className="dash-stat-icon"><Users /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Total Clients</span><span className="dash-stat-value">{counts.total}</span><span className="dash-stat-hint">{total !== counts.total ? `${total} matching` : 'all records'}</span></span>
        </button>
        <div className="dash-stat dash-stat-teal compact">
          <span className="dash-stat-icon"><Activity /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Online Now</span><span className="dash-stat-value">{onlineIds.size}</span><span className="dash-stat-hint">connected in MikroTik</span></span>
        </div>
        <button onClick={()=>{ setStatus('ACTIVE'); setValidityExpired(false); setPage(1); }} className={`dash-stat dash-stat-success compact ${status === 'ACTIVE' && !validityExpired ? '!border-primary/50' : ''}`}>
          <span className="dash-stat-icon"><UserCheck /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Active</span><span className="dash-stat-value">{counts.active}</span><span className="dash-stat-hint">account total</span></span>
        </button>
        <button onClick={()=>{ setStatus(''); setDueOnly(false); setExpiringTomorrow(false); setExpiringDays(null); setValidityExpired(true); setPage(1); }} className={`dash-stat dash-stat-warning compact ${validityExpired ? '!border-primary/50' : ''}`}>
          <span className="dash-stat-icon"><Clock3 /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Expired Validity</span><span className="dash-stat-value">{counts.expiredValidity}</span><span className="dash-stat-hint">past expiry date</span></span>
        </button>
        <button onClick={()=>{ setStatus('SUSPENDED'); setValidityExpired(false); setPage(1); }} className={`dash-stat dash-stat-danger compact ${status === 'SUSPENDED' && !validityExpired ? '!border-primary/50' : ''}`}>
          <span className="dash-stat-icon"><UserX /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Suspended</span><span className="dash-stat-value">{counts.suspended}</span><span className="dash-stat-hint">access restricted</span></span>
        </button>
        <button onClick={()=>{ setStatus('PENDING'); setValidityExpired(false); setPage(1); }} className={`dash-stat dash-stat-info compact ${status === 'PENDING' && !validityExpired ? '!border-primary/50' : ''}`}>
          <span className="dash-stat-icon"><FileSpreadsheet /></span>
          <span className="dash-stat-body"><span className="dash-stat-label">Pending</span><span className="dash-stat-value">{counts.pending}</span><span className="dash-stat-hint">awaiting activation</span></span>
        </button>
      </div>

      <div className="toolbar-strip !gap-1.5 !py-1.5">
        {[
          ['', 'All'],
          ['ACTIVE', 'Active'],
          ['SUSPENDED', 'Suspended'],
          ['PENDING', 'Pending'],
        ].map(([k, label]) => (
          <button key={k || 'all'} onClick={() => { setStatus(k); setValidityExpired(false); setPage(1); if (k === '') { setDueOnly(false); setExpiringDays(null); setExpiringTomorrow(false); } }} className={`filter-chip !px-2.5 !text-[11px] ${status === k && !validityExpired ? 'active' : ''}`}>{label}</button>
        ))}
        <button onClick={() => { setStatus(''); setDueOnly(false); setExpiringTomorrow(false); setExpiringDays(null); setValidityExpired(v => !v); setPage(1); }} className={`filter-chip !px-2.5 !text-[11px] ${validityExpired ? 'active' : ''}`}>Expired</button>
        <button onClick={() => { setNeedsConfirmation(v => !v); setPage(1); }} className={`filter-chip !px-2.5 !text-[11px] ${needsConfirmation ? 'active' : ''}`} title="Accounts found automatically on a router, waiting for a human to confirm them">Unconfirmed</button>
        <span className="toolbar-divider" />
        <Link href="/gis" className="btn btn-ghost btn-sm !px-2" title="Client Locations"><MapPin className="w-3.5 h-3.5"/>Map</Link>
        <select value={areaFilter} onChange={e => { setAreaFilter(e.target.value); setZoneFilter(''); setPage(1); }} className="form-select !h-[28px] !w-auto !text-[11px] !pl-2 !pr-7" aria-label="Filter by area">
          <option value="">All areas</option>
          {areas.map((a:any) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select value={zoneFilter} onChange={e => { setZoneFilter(e.target.value); setPage(1); }} className="form-select !h-[28px] !w-auto !text-[11px] !pl-2 !pr-7" aria-label="Filter by zone">
          <option value="">All zones</option>
          {(areaFilter ? zones.filter((z:any) => z.area_id === areaFilter) : zones).map((z:any) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
        <button onClick={() => setClientView(v => v === 'detailed' ? 'compact' : 'detailed')} className={`filter-chip !px-2.5 !text-[11px] ${clientView === 'detailed' ? 'active' : ''}`}>All Info</button>
        <button onClick={() => { setTrashOnly(v => !v); setPage(1); }} className={`filter-chip !px-2.5 !text-[11px] inline-flex items-center gap-1 ${trashOnly ? 'active !bg-danger/15 !text-danger !border-danger/35' : ''}`} title="Show soft-deleted subscribers">
          <Trash2 className="w-3 h-3" /> Trash {trashOnly && <X className="w-3 h-3" />}
        </button>
        {(dueOnly || expiringDays || expiringTomorrow) && <span className="toolbar-divider" />}
        {dueOnly && (
          <button onClick={() => { setDueOnly(false); setPage(1); }} className="filter-chip active !bg-warning/10 !text-warning !border-warning/30 inline-flex items-center gap-1">
            <AlertCircle className="w-3 h-3" /> With Due <X className="w-3 h-3" />
          </button>
        )}
        {expiringTomorrow && (
          <button onClick={() => { setExpiringTomorrow(false); setPage(1); }} className="filter-chip active !bg-warning/10 !text-warning !border-warning/30 inline-flex items-center gap-1">
            <Clock3 className="w-3 h-3" /> Expiring Tomorrow <X className="w-3 h-3" />
          </button>
        )}
        {expiringDays && (
          <button onClick={() => { setExpiringDays(null); setPage(1); }} className="filter-chip active !bg-warning/10 !text-warning !border-warning/30 inline-flex items-center gap-1">
            <Clock3 className="w-3 h-3" /> Expiring in {expiringDays} days <X className="w-3 h-3" />
          </button>
        )}
        <button onClick={async()=>{ try{ setDriftBusy(true); const r=await apiFetch<any>('/api/reports/expired-online-pppoe',{},token!); setDriftRows(Array.isArray(r.data)?r.data:[]); }catch(e:any){ setError(String((e as any)?.message||e)); } finally { setDriftBusy(false);} }} className="filter-chip !px-2.5 !text-[11px] inline-flex items-center gap-1" title="Audit: expired PPPoE users currently online">
          <Clock3 className="w-3 h-3" /> {driftBusy ? 'Checking...' : 'Expired Online'}
        </button>
        {selectedIds.length > 0 && (
          <>
            <span className="toolbar-divider" />
            <span className="text-[11px] font-semibold text-warning">{selectedIds.length} selected · use action dock below</span>
            <button onClick={clearSelection} className="topbar-icon-btn !w-[28px] !h-[28px]" title="Clear selection" aria-label="Clear selection"><X className="w-3.5 h-3.5"/></button>
          </>
        )}
      </div>

      <SavedViewsBar
        scope="subscribers"
        currentFilters={{ q, status, type, connectionType, areaFilter, zoneFilter, dueOnly, validityExpired, expiringDays, expiringTomorrow, needsConfirmation, trashOnly }}
        onApply={(f) => {
          setQ(String(f.q || '')); setStatus(String(f.status || '')); setType(String(f.type || ''));
          setConnectionType(String(f.connectionType || 'NOT_HOTSPOT')); setAreaFilter(String(f.areaFilter || '')); setZoneFilter(String(f.zoneFilter || ''));
          setDueOnly(!!f.dueOnly); setValidityExpired(!!f.validityExpired); setExpiringDays(f.expiringDays ?? null); setExpiringTomorrow(!!f.expiringTomorrow);
          setNeedsConfirmation(!!f.needsConfirmation); setTrashOnly(!!f.trashOnly); setPage(1);
        }}
      />

      <div className="card p-2.5 grid grid-cols-1 md:grid-cols-5 gap-2">
        <div className="md:col-span-2 input-icon">
          <Search />
          <input value={q} onChange={e=>{ setQ(e.target.value); setPage(1); }} placeholder="Search name, client code, username, phone, email, MAC or IP…" className="form-control w-full"/>
        </div>
        <select value={status} onChange={e=>{ setStatus(e.target.value); setPage(1); }} className="form-select" aria-label="Filter by status">
          <option value="">All Statuses</option>
          {['PENDING','ACTIVE','SUSPENDED','EXPIRED','TERMINATED','LEFT'].map(s=><option key={s} value={s}>{s}</option>)}
        </select>
        <select value={type} onChange={e=>{ setType(e.target.value); setPage(1); }} className="form-select" aria-label="Filter by type">
          <option value="">All Types</option>
          {['HOME','CORPORATE'].map(s=><option key={s} value={s}>{s}</option>)}
        </select>
        <select value={connectionType} onChange={e=>{ setConnectionType(e.target.value); setPage(1); }} className="form-select" aria-label="Filter by connection">
          <option value="NOT_HOTSPOT">All Connections</option>
          <option value="PPPOE">PPPoE</option>
          <option value="STATIC_IP">Static IP</option>
          <option value="DHCP">DHCP</option>
        </select>
      </div>

      <div className={`grid grid-cols-1 ${clientView === 'detailed' ? '' : 'xl:grid-cols-3'} gap-3`}>
        <div className={`${clientView === 'detailed' ? '' : 'xl:col-span-2'} card overflow-hidden`}>
          <div className="table-wrap">
            <table className="table table-hover text-[12px] min-w-[780px] mobile-card-table">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="text-center px-2 py-2 w-9"><input type="checkbox" aria-label="Select all subscribers on this page" checked={selectedIds.length === rows.length && rows.length > 0} onChange={selectedIds.length === rows.length ? clearSelection : selectAll} className="w-4 h-4"/></th>
                  <th className="text-left px-2 py-2"><button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => toggleSort('full_name')}>Client <ArrowUpDown className="w-3 h-3 opacity-60"/></button></th>
                  {clientView === 'detailed' && <th className="text-left px-2 py-2">Contact</th>}
                  {clientView === 'detailed' && <th className="text-left px-2 py-2">Address</th>}
                  <th className="text-left px-2 py-2">Connection</th>
                  <th className="text-left px-2 py-2"><button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => toggleSort('package_name')}>Package <ArrowUpDown className="w-3 h-3 opacity-60"/></button></th>
                  {clientView === 'detailed' && <th className="text-left px-2 py-2"><button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => toggleSort('current_due')}>Billing <ArrowUpDown className="w-3 h-3 opacity-60"/></button></th>}
                  <th className="text-left px-2 py-2">Location / Topology</th>
                  <th className="text-left px-2 py-2"><button type="button" className="inline-flex items-center gap-1 hover:text-primary" onClick={() => toggleSort('status')}>Status <ArrowUpDown className="w-3 h-3 opacity-60"/></button></th>
                  <th className="text-right px-2 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={clientView === 'detailed' ? 10 : 7} className="p-0"><TableSkeleton rows={6} cols={clientView === 'detailed' ? 8 : 5} /></td></tr>
                ) : sortedRows.length === 0 ? (
                  <tr><td colSpan={clientView === 'detailed' ? 10 : 7} className="p-0">
                    <EmptyState icon={<Inbox className="w-4 h-4" />} title="No subscribers found" description={q || status || type || connectionType !== 'NOT_HOTSPOT' || areaFilter || zoneFilter || dueOnly || validityExpired || needsConfirmation ? 'Try adjusting your filters or search.' : 'Add a subscriber to start managing clients, billing, and provisioning.'} action={!q && !status && !type && connectionType === 'NOT_HOTSPOT' && !areaFilter && !zoneFilter && !dueOnly && !validityExpired && !needsConfirmation ? { label: 'Add Subscriber', onClick: openCreate } : { label: 'Clear filters', onClick: () => { setQ(''); setStatus(''); setType(''); setConnectionType('NOT_HOTSPOT'); setAreaFilter(''); setZoneFilter(''); setDueOnly(false); setExpiringDays(null); setExpiringTomorrow(false); setValidityExpired(false); setNeedsConfirmation(false); }, variant: 'outline' }} />
                  </td></tr>
                ) : sortedRows.map(r => (
                  <tr
                    key={r.id}
                    className="border-t border-border/70 hover:bg-muted/30 cursor-pointer"
                    onClick={(e)=>{ if(!(e.target as HTMLElement).closest('button,input,a')) { void openQuickPreview(r); void openDetail(r.id); } }}
                  >
                    <td data-label="Select" className="px-2 py-1.5 text-center"><input type="checkbox" checked={selectedIds.includes(r.id)} onChange={(e)=>{ e.stopPropagation(); toggleSelect(r.id); }} aria-label={`Select ${r.full_name || r.client_code || 'subscriber'}`} className="w-4 h-4"/></td>
                    <td data-label="Client" className="px-2 py-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="avatar avatar-sm avatar-primary">{String(r.full_name || '?').charAt(0).toUpperCase()}</span>
                        <div className="min-w-0">
                          <Link href={`/subscribers/${r.id}`} onClick={(e)=>e.stopPropagation()} className="font-semibold text-foreground text-[12px] truncate max-w-[150px] hover:text-primary block">{r.full_name}</Link>
                          <div className="text-[10px] text-primary font-mono truncate max-w-[140px]">{r.client_code}</div>
                          {clientView !== 'detailed' && <div className="text-[10px] text-muted-foreground truncate max-w-[150px]">{r.phone || r.email || '-'}</div>}
                        </div>
                      </div>
                    </td>
                    {clientView === 'detailed' && <td data-label="Contact" className="px-2 py-1.5">
                      <div className="text-xs">{r.phone || '-'}</div>
                      <div className="text-xs text-muted-foreground truncate max-w-[150px]" title={r.email || ''}>{r.email || '-'}</div>
                    </td>}
                    {clientView === 'detailed' && (
                      <td data-label="Address" className="px-2 py-1.5">
                        <div className="text-xs max-w-[180px] truncate" title={r.address || ''}>{r.address || '-'}</div>
                        <div className="text-[10px] text-muted-foreground truncate max-w-[180px]">{[r.village, r.thana || r.upazila, r.district].filter(Boolean).join(', ') || '-'}</div>
                      </td>
                    )}
                    <td data-label="Connection" className="px-2 py-1.5">
                      <div className="text-xs font-medium">{r.connection_type}</div>
                      <div className="text-[10px] text-muted-foreground truncate max-w-[140px]" title={r.username || ''}>{r.username ? `PPPoE: ${r.username}` : (r.subscriber_type || 'HOME')}</div>
                      <div className="text-[9.5px] mt-0.5 truncate max-w-[140px]">{r.provisioning_mode === 'ROUTER' ? <span className="text-teal">Router: {r.router_name || 'selected'}</span> : <span className="text-purple">RADIUS pool</span>}</div>
                    </td>
                    <td data-label="Package" className="px-2 py-1.5">
                      <div className="text-xs truncate max-w-[140px]">{r.package_name || '-'}</div>
                      <div className="text-[10px] text-muted-foreground tabular-nums">{r.bandwidth_mbps ? `${r.bandwidth_mbps} Mbps` : ''} {r.monthly_bill ? `• ৳${r.monthly_bill}` : ''}</div>
                    </td>
                    {clientView === 'detailed' && (
                      <td data-label="Billing" className="px-2 py-1.5">
                        <div className="text-xs tabular-nums">Bill: {r.monthly_bill != null ? `৳${Number(r.monthly_bill).toLocaleString()}` : '-'}</div>
                        <div className={`text-[10px] font-medium tabular-nums ${Number(r.current_due || 0) > 0 ? 'text-warning' : 'text-muted-foreground'}`}>Due: ৳{Number(r.current_due || 0).toLocaleString()}</div>
                        <div className={`text-[10px] tabular-nums ${Number(r.current_due || 0) - Number(r.excess_amount || 0) < 0 ? 'text-success' : 'text-muted-foreground'}`}>Balance: ৳{(Number(r.current_due || 0) - Number(r.excess_amount || 0)).toLocaleString()}{Number(r.excess_amount || 0) > 0 ? ` (adv ৳${Number(r.excess_amount).toLocaleString()})` : ''}</div>
                        {r.deleted_at && <div className="text-[10px] font-semibold text-danger">IN TRASH</div>}
                        {String(r.status || '').toUpperCase() === 'LEFT' && <div className="text-[10px] font-semibold text-warning">LEFT</div>}
                      </td>
                    )}
                    <td data-label="Location / Topology" className="px-2 py-1.5">
                      <div className="text-[11px] truncate max-w-[175px]" title={[r.area_name, r.village, r.thana || r.upazila, r.district].filter(Boolean).join(', ')}>{[r.area_name, r.village, r.thana || r.upazila, r.district].filter(Boolean).join(', ') || `${r.area_name_db || r.area_name || '-'}`}</div>
                      <div className="text-[9.5px] text-muted-foreground truncate max-w-[175px]">{r.distribution_box_name || r.distribution_box_code || '-'} {r.latitude ? '• 📍' : ''}</div>
                    </td>
                    <td data-label="Status" className="px-2 py-1.5"><div className="flex flex-col gap-1 items-start">
                      <span className={`badge ${statusBadge(r.status)}`}>{r.status}</span>
                      {onlineIds.has(String(r.id)) ? <span className="badge badge-success" title="Connected in MikroTik (/ppp/active)">Online</span> : <span className="badge badge-secondary" title="Not connected in MikroTik">Offline</span>}
                      {(r.walled_garden || String(r.suspension_stage || '').toUpperCase() === 'WALLED_GARDEN') && <span className="badge badge-warning" title="Restricted: portal-only; pay online to restore">Walled</span>}
                      {r.drift_state === 'EXPIRED_ONLINE_UNRESTRICTED' && <span className="badge badge-danger" title="Expired but online without walled-garden restriction (real leak)">Leak</span>}
                      {r.drift_state === 'EXPIRED_ONLINE_WALLED' && <span className="badge badge-warning" title="Expired and online, but restricted to walled garden (expected)">Expired+Walled</span>}
                      {r.drift_state === 'ACTIVE_ONLINE_WALLED' && <span className="badge badge-warning" title="Active but still in walled garden/profile drift">Active+Walled</span>}
                      {r.fup_exceeded && <span className="badge badge-warning">FUP Throttled</span>}
                      {r.auto_discovered && <span className="badge badge-warning" title="Found automatically on a router — confirm before normal billing applies">Auto-found</span>}
                    </div></td>
                    <td data-label="Actions" className="px-2 py-1.5 text-right" onClick={e=>e.stopPropagation()}>
                      <div className="inline-flex items-center gap-0.5">
                        <button onClick={(e)=>{e.stopPropagation(); void copyText('Client code', r.client_code);}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg" title="Copy client code"><Copy className="w-3.5 h-3.5"/></button>
                        <button onClick={(e)=>{e.stopPropagation(); void copyText('Username', r.username);}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg" title="Copy PPPoE username"><User className="w-3.5 h-3.5"/></button>
                        {r.phone && waLink(r.phone) && <a href={waLink(r.phone) as string} target="_blank" rel="noreferrer" onClick={e=>e.stopPropagation()} className="topbar-icon-btn !w-7 !h-7 !rounded-lg hover:!text-success" title="WhatsApp"><MessageCircle className="w-3.5 h-3.5"/></a>}
                        <Link href={`/subscribers/${r.id}`} onClick={e=>e.stopPropagation()} className="topbar-icon-btn !w-7 !h-7 !rounded-lg" title="Open 360° View"><ExternalLink className="w-3.5 h-3.5"/></Link>
                        <Link href={`/subscribers/${r.id}/live`} onClick={e=>e.stopPropagation()} className="topbar-icon-btn !w-7 !h-7 !rounded-lg" title="Open Live Dashboard"><Activity className="w-3.5 h-3.5"/></Link>
                        {canRenew && <button onClick={(e)=>{e.stopPropagation();openRenew(r)}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg hover:!text-success" title="Renew / extend validity"><CreditCard className="w-3.5 h-3.5"/></button>}
                        {canRenew && r.auto_discovered && <button disabled={confirmBusyId===String(r.id)} onClick={(e)=>{e.stopPropagation();confirmAutoFound(r)}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg hover:!text-success" title="Confirm auto-found subscriber (start normal billing)"><UserCheck className="w-3.5 h-3.5"/></button>}
                        <button onClick={(e)=>{e.stopPropagation();openEdit(r)}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg" title="Edit"><Pencil className="w-3.5 h-3.5"/></button>
                        <button onClick={(e)=>{e.stopPropagation();remove(r.id)}} className="topbar-icon-btn !w-7 !h-7 !rounded-lg hover:!text-danger" title="Delete"><Trash2 className="w-3.5 h-3.5"/></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-border bg-card-cap/50 text-xs text-muted-foreground">
              <span className="tabular-nums">
                Showing {Math.min((page - 1) * pageSize + 1, total)}–{Math.min(page * pageSize, total)} of {total}
              </span>
              <div className="flex items-center gap-2">
                <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} className="form-select !h-7 !w-auto !text-[11px] !pl-2 !pr-7" aria-label="Rows per page">
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
                </select>
                <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading} className="btn btn-outline btn-sm !h-7 !px-2" aria-label="Previous page">
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="tabular-nums font-medium text-foreground">{page} / {totalPages}</span>
                <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages || loading} className="btn btn-outline btn-sm !h-7 !px-2" aria-label="Next page">
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="card overflow-hidden">
          {!detail ? (
            <div className="p-3">
              <div className="empty-panel">
                <span className="empty-panel-icon"><Users className="w-5 h-5" /></span>
                <div>
                  <div className="text-sm font-semibold text-foreground">No client selected</div>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-[280px] leading-relaxed">Choose a subscriber from the table to open the full profile, provisioning, location and KYC record.</p>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={openCreate} className="btn btn-primary btn-sm"><Plus className="w-3.5 h-3.5" />Add client</button>
                  <Link href="/gis" className="btn btn-outline btn-sm"><MapPin className="w-3.5 h-3.5" />GIS map</Link>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-3 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-foreground flex items-center gap-2"><User className="w-4 h-4 text-primary"/><span className="truncate">{detail.full_name}</span></div>
                  <div className="text-xs font-mono text-primary mt-0.5">{detail.client_code}</div>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <span className={`badge ${statusBadge(detail.status)}`}>{detail.status}</span>{detail.fup_exceeded && <span className="badge badge-warning">FUP Throttled</span>}
                    {detail.auto_discovered && <span className="badge badge-warning" title="Found automatically on a router — not billed until confirmed">Auto-found · needs confirmation</span>}
                    <span className="badge badge-secondary">{detail.connection_type || '-'}</span>
                    <span className="badge badge-secondary">{detail.provisioning_mode === 'ROUTER' ? 'ROUTER' : 'RADIUS'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Link href={`/subscribers/${detail.id}`} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border" title="Open 360° View" aria-label="Open 360° View"><ExternalLink className="w-4 h-4"/></Link>
                  <button onClick={()=>downloadCaf(detail.id)} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border" title="Download CAF PDF" aria-label="Download CAF PDF"><FileText className="w-4 h-4"/></button>
                  {canRenew && detail.auto_discovered && <button disabled={confirmBusyId===String(detail.id)} onClick={()=>confirmAutoFound(detail)} className="btn btn-warning btn-sm inline-flex items-center gap-1" title="Confirm this auto-found subscriber so normal billing applies"><UserCheck className="w-3.5 h-3.5"/>Confirm</button>}
                  {canRenew && <button onClick={()=>openRenew(detail)} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border text-success" title="Renew / extend validity" aria-label="Renew subscriber"><CreditCard className="w-4 h-4"/></button>}
                  {canRenew && <button onClick={() => void expireFromDetail()} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border text-warning" title="Expire (portal) — keep connectable, redirect to expired/pay page" aria-label="Expire subscriber"><CalendarX className="w-4 h-4"/></button>}
                  {canRenew && String(detail.status || '').toUpperCase() !== 'LEFT' && !detail.deleted_at && <button onClick={() => void markLeftFromDetail()} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border text-warning" title="Mark Left" aria-label="Mark subscriber left"><LogOut className="w-4 h-4"/></button>}
                  {canRenew && String(detail.status || '').toUpperCase() === 'LEFT' && <button onClick={async ()=>{ if (!token || !detail) return; setError(null); try { await apiFetch(`/api/subscribers/${detail.id}/undo-left`, { method:'POST' }, token); setNotice(`Undo left: ${detail.full_name || detail.client_code} is PENDING again — recharge to activate.`); await openDetail(detail.id); await Promise.all([load(), loadSummary()]); } catch(e:any){ setError(e.message); } }} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border text-success" title="Undo Left" aria-label="Undo left status"><RotateCcw className="w-4 h-4"/></button>}
                  {canRenew && detail.deleted_at && <button onClick={async ()=>{ if (!token || !detail) return; setError(null); try { await apiFetch(`/api/subscribers/${detail.id}/restore`, { method:'POST' }, token); setNotice(`Restored from Trash: ${detail.full_name || detail.client_code}.`); await openDetail(detail.id); await Promise.all([load(), loadSummary()]); } catch(e:any){ setError(e.message); } }} className="btn btn-success btn-sm inline-flex items-center gap-1" title="Restore from Trash"><RotateCcw className="w-3.5 h-3.5"/>Restore</button>}
                  <button onClick={()=>openEdit(detail)} className="p-1.5 rounded-lg hover:bg-muted border border-transparent hover:border-border" title="Edit" aria-label="Edit subscriber"><Pencil className="w-4 h-4"/></button>
                  <button onClick={()=>setDetail(null)} className="p-1.5 rounded-lg hover:bg-muted" title="Close" aria-label="Close detail panel"><X className="w-4 h-4"/></button>
                </div>
              </div>

              {detail.deleted_at && <div className="alert alert-danger text-xs !mb-0" role="alert">This subscriber is in Trash (deleted {detail.deleted_at ? new Date(detail.deleted_at).toLocaleString() : ''}{detail.deleted_by ? ` by ${detail.deleted_by}` : ''}). Restore it to use it again.</div>}

              {/* Detail Tabs */}
              <div className="border-b border-border">
                <nav className="flex gap-1 overflow-x-auto pb-1" role="tablist">
                  {[
                    { id: 'profile', label: 'Profile', icon: User },
                    { id: 'equipment', label: 'Equipment', icon: Package },
                    { id: 'communications', label: 'Communications', icon: MessageSquare },
                    { id: 'history', label: 'History', icon: History },
                    { id: 'ledger', label: 'Ledger', icon: BookOpen },
                  ].map(tab => (
                    <button
                      key={tab.id}
                      role="tab"
                      aria-selected={detailTab === tab.id}
                      onClick={() => setDetailTab(tab.id as any)}
                      className={`flex items-center gap-1.5 px-3 py-2 rounded-t-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        detailTab === tab.id
                          ? 'bg-primary/10 text-primary border-b-2 border-primary'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/30'
                      }`}
                    >
                      <tab.icon className="w-3.5 h-3.5" />
                      {tab.label}
                    </button>
                  ))}
                </nav>
              </div>

              {detailTab === 'profile' && (
                <>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <Info label="Type" value={detail.subscriber_type} /><Info label="Connection" value={detail.connection_type} />
                    <Info label="Ownership" value={detail.reseller_name ? `Reseller: ${detail.reseller_name}` : 'Own Subscriber (ISP)'} />
                    <Info label="Provisioning" value={detail.provisioning_mode === 'ROUTER' ? `Router (API/REST): ${detail.router_name || detail.router_id || '-'}` : 'RADIUS (all RADIUS-enabled routers)'} />
                    <Info label="PPPoE User" value={detail.username || '-'} /><Info label="Phone" value={detail.phone || '-'} />
                    <Info label="Package" value={detail.package_name || '-'} />
                    <Info label="Monthly Bill" value={detail.monthly_bill ? `৳${detail.monthly_bill}` : '-'} /><Info label="Current Due" value={detail.current_due != null ? `৳${detail.current_due}` : '-'} />
                    <Info label="District" value={detail.district || '-'} /><Info label="Thana/Upazila" value={detail.thana || detail.upazila || '-'} />
                    <Info label="Post Office" value={detail.post_office || '-'} /><Info label="Village/Area" value={detail.village || detail.area_name || '-'} />
                    <Info label="Ward/Road" value={[detail.ward_no, detail.road_no].filter(Boolean).join(' / ') || '-'} /><Info label="Geo" value={detail.latitude ? `${Number(detail.latitude).toFixed(5)}, ${Number(detail.longitude).toFixed(5)}` : '-'} />
                    <div className="col-span-2"><Info label="Address" value={detail.address || '-'} /></div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Link href={`/subscribers/${detail.id}/live`} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-success/30 text-success bg-success/5 hover:bg-success/10 inline-flex items-center gap-1"><Activity className="w-3.5 h-3.5"/>Open Live Dashboard</Link>
                    <a href={`/subscribers/live`} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted/50">All Live Sessions</a>
                    <a href={`/billing`} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted/50">Billing</a>
                  </div>
                  <div className="pt-2 border-t border-border">
                    <div className="font-semibold text-sm mb-2">FUP / Quota Enforcement</div>
                    <div className="text-xs text-muted-foreground mb-2 space-y-1">
                      <div className="flex flex-wrap items-center gap-2"><span>Status: {detail.fup_exceeded ? <span className="text-warning font-semibold">Throttled (FUP enforced)</span> : <span className="text-success">Not throttled</span>}{detail.fup_applied_at ? ` • applied ${new Date(detail.fup_applied_at).toLocaleString()}` : ''}</span>{detail.fup_exempt && <span className="badge badge-purple">EXEMPT</span>}</div>
                      {detail.quota ? (
                        <div>
                          <div>Monthly usage: {Number(detail.quota.used_bytes||0) > 1e9 ? (Number(detail.quota.used_bytes)/1e9).toFixed(2)+' GB' : Number(detail.quota.used_bytes||0) > 1e6 ? (Number(detail.quota.used_bytes)/1e6).toFixed(2)+' MB' : `${Number(detail.quota.used_bytes||0)} B`} of {Number(detail.quota.cap_gb)} GB ({Number(detail.quota.percent||0).toFixed(2)}%) • {detail.quota.over_cap ? <span className="text-danger">Over cap</span> : <span className="text-success">Within cap</span>}{detail.quota.fup_speed_mbps ? ` • FUP ${detail.quota.fup_speed_mbps} Mbps` : ''}</div>
                          <div className="mt-1 h-1.5 rounded-full bg-muted overflow-hidden"><div className={`${detail.quota.over_cap?'bg-danger':'bg-teal'} h-full`} style={{width:`${Math.min(100,Number(detail.quota.percent||0))}%`}}/></div>
                        </div>
                      ) : <div>Quota: not configured for this package.</div>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button disabled={fupBusy} onClick={()=>fupAction('evaluate')} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted/50 disabled:opacity-50">Evaluate</button>
                      <button disabled={fupBusy} onClick={()=>fupAction('clear')} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-success/30 text-success hover:bg-success/10 disabled:opacity-50">Clear FUP</button>
                      <button disabled={fupBusy} onClick={()=>fupAction('apply')} className="text-[11px] px-2.5 py-1.5 rounded-lg border border-warning/30 text-warning hover:bg-warning/10 disabled:opacity-50">Force Apply</button>
                      <button disabled={fupBusy} onClick={toggleFupExempt} className={`text-[11px] px-2.5 py-1.5 rounded-lg border disabled:opacity-50 ${detail.fup_exempt ? 'border-purple/30 text-purple hover:bg-purple/10' : 'border-border hover:bg-muted/50'}`}>{detail.fup_exempt ? 'Remove Exemption' : 'Mark Exempt'}</button>
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-2">Best-effort: RADIUS/CoA and direct PPPoE profile throttling (ROUTER mode) with session refresh. Billing restrictions take precedence.</div>
                    <div className="mt-3">
                      <div className="text-xs font-semibold mb-1">Recent FUP actions</div>
                      <div className="space-y-1.5 max-h-[140px] overflow-auto">
                        {fupLogs.slice(0,6).map((l:any)=>(
                          <div key={l.id} className="text-[11px] p-2 rounded-lg border border-border bg-muted/20 flex items-center justify-between gap-2">
                            <div className="min-w-0"><div><span className={`font-semibold ${l.action==='APPLIED'?'text-warning':'text-success'}`}>{l.action}</span> • {Number(l.used_bytes||0)>1e9?(Number(l.used_bytes)/1e9).toFixed(2)+' GB':Number(l.used_bytes||0)>1e6?(Number(l.used_bytes)/1e6).toFixed(2)+' MB':`${Number(l.used_bytes||0)} B`} / {l.cap_gb!=null?Number(l.cap_gb)+' GB':'-'} {l.fup_speed_mbps?`• FUP ${l.fup_speed_mbps} Mbps`:''}</div>{l.details?.reason && <div className="text-muted-foreground truncate">Reason: {String(l.details.reason)}</div>}</div>
                            <div className="text-muted-foreground whitespace-nowrap">{l.created_at ? new Date(l.created_at).toLocaleString() : ''}</div>
                          </div>
                        ))}
                        {!fupLogs.length && <div className="text-[11px] text-muted-foreground">No FUP enforcement history for this subscriber.</div>}
                      </div>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-border">
                    <div className="font-semibold text-sm flex items-center gap-2 mb-2"><FileText className="w-4 h-4 text-primary"/>KYC Documents
                      <Link href="/kyc-review" className="text-[11px] font-normal text-primary hover:underline ml-auto">Review queue →</Link>
                    </div>
                    {kycProfile && <div className="text-[11px] text-muted-foreground mb-2">Profile: <span className="font-semibold text-foreground">{String(kycProfile.overall_status || 'INCOMPLETE').replaceAll('_', ' ')}</span> · {kycProfile.service_type || 'FIXED_BROADBAND'} · lawful basis {kycProfile.lawful_basis || 'CONTRACT'}</div>}
                    <div className="space-y-2">
                      {(detail.kyc_documents || []).length === 0 ? <div className="text-xs text-muted-foreground">No KYC documents uploaded.</div> :
                        detail.kyc_documents.map((d: any) => {
                          const tone = d.status === 'APPROVED' ? 'badge-success' : d.status === 'REJECTED' ? 'badge-danger' : d.status === 'EXPIRED' ? 'badge-secondary' : d.status === 'UNDER_REVIEW' ? 'badge-info' : 'badge-warning';
                          return (
                            <div key={d.id} className="p-2 rounded-lg border border-border" data-testid={`subscriber-kyc-${d.id}`}>
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <button onClick={() => viewKyc(d.id)} className="text-left hover:text-primary"><span className="font-medium">{d.doc_type}</span> — {d.file_name}</button>
                                <span className={`badge ${tone}`}>{String(d.status || 'PENDING').replaceAll('_', ' ')}</span>
                              </div>
                              <div className="text-[11px] text-muted-foreground mt-1">
                                Uploaded {d.uploaded_at ? new Date(d.uploaded_at).toLocaleString() : '—'} · Expires {d.expires_at ? new Date(d.expires_at).toLocaleDateString() : '—'}
                                {d.reviewed_by_name ? ` · Reviewed by ${d.reviewed_by_name}` : ''}
                              </div>
                              {d.rejection_reason && <div className="text-[11px] text-danger mt-1">Reason: {d.rejection_reason}</div>}
                              {d.checksum && <div className="text-[10px] mono text-muted-foreground truncate" title={d.checksum}>SHA-256 {String(d.checksum).slice(0, 16)}…</div>}
                              {canReviewKyc && <div className="flex gap-1 mt-2 flex-wrap">
                                <button className="btn btn-outline btn-sm" disabled={d.status === 'APPROVED' || kycBusyId === d.id} onClick={() => void decideKyc(d.id, 'APPROVE')}>Approve</button>
                                <button className="btn btn-outline btn-sm" disabled={kycBusyId === d.id} onClick={() => void decideKyc(d.id, 'REQUEST_RESUBMISSION')}>Resubmit</button>
                                <button className="btn btn-outline btn-sm" disabled={kycBusyId === d.id} onClick={() => void decideKyc(d.id, 'REJECT')}>Reject</button>
                              </div>}
                            </div>
                          );
                        })}
                    </div>
                    <div className="mt-3 p-3 rounded-xl bg-muted/30 border border-border space-y-2">
                      <div className="text-xs font-semibold flex items-center gap-2"><Upload className="w-3.5 h-3.5"/>Upload KYC</div>
                      <div className="flex gap-2">
                        <select value={kycDocType} onChange={e => setKycDocType(e.target.value)} aria-label="KYC document type" className="form-select !w-auto min-w-[92px] !h-8 !text-[11px]">{['NID','PASSPORT','CONTRACT','PHOTO','UTILITY_BILL','TRADE_LICENSE','OTHER'].map(t=><option key={t} value={t}>{t}</option>)}</select>
                        <input type="file" className="text-xs flex-1" onChange={e=>{ const f=e.target.files?.[0]; if(f){ void uploadKyc(f, kycDocType); e.currentTarget.value=''; } }} disabled={kycUploading} />
                      </div>
                      {kycUploading && <div className="text-xs text-muted-foreground">Uploading...</div>}
                      <div className="text-[10px] text-muted-foreground">PNG, JPEG, WebP, GIF or PDF only. Files are content-checked, checksummed and access-controlled. Identity numbers are masked.</div>
                    </div>
                  </div>
                </>
              )}

              {detailTab === 'equipment' && (
                <div className="pt-2 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-sm flex items-center gap-2"><Package className="w-4 h-4 text-primary"/>Assigned Equipment</div>
                    <button onClick={() => setShowEquipModal(true)} className="btn btn-primary btn-sm inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5"/>Assign Equipment</button>
                  </div>
                  <div className="space-y-2">
                    {equipment.length === 0 ? <div className="text-xs text-muted-foreground py-8 text-center border border-dashed border-border rounded-xl">No equipment assigned. Click "Assign Equipment" to add.</div> :
                      equipment.map((eq: any) => (
                        <div key={eq.id} className="p-3 rounded-lg border border-border bg-muted/20 flex items-center justify-between gap-2">
                          <div className="min-w-0 flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center"><Package className="w-5 h-5 text-primary"/></div>
                            <div>
                              <div className="font-medium text-foreground">{eq.equipment_type}</div>
                              <div className="text-xs text-primary font-mono">{eq.serial_number}</div>
                              {eq.mac_address && <div className="text-xs text-muted-foreground">MAC: {eq.mac_address}</div>}
                              {eq.firmware_version && <div className="text-xs text-muted-foreground">FW: {eq.firmware_version}</div>}
                              {eq.location_details && <div className="text-xs text-muted-foreground">Loc: {eq.location_details}</div>}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`badge ${
                              eq.status === 'INSTALLED' ? 'badge-success' :
                              eq.status === 'ASSIGNED' ? 'badge-info' :
                              eq.status === 'FAULTY' ? 'badge-danger' :
                              eq.status === 'RMA' ? 'badge-warning' :
                              'badge-secondary'
                            }`}>{eq.status}</span>
                            <button onClick={() => openEditEquip(eq)} className="p-1.5 rounded hover:bg-muted" title="Edit equipment" aria-label="Edit equipment"><Pencil className="w-3.5 h-3.5"/></button>
                            <button onClick={() => removeEquip(eq.id)} className="p-1.5 rounded hover:bg-danger/10 text-danger" title="Remove equipment" aria-label="Remove equipment"><Trash2 className="w-3.5 h-3.5"/></button>
                          </div>
                        </div>
                      ))
                    }
                  </div>
                </div>
              )}

              {detailTab === 'communications' && (
                <div className="pt-2 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><MessageSquare className="w-4 h-4 text-primary"/>Communication Log</div>
                    <div className="flex gap-1">
                      <button onClick={() => logComm('CALL')} className="px-2 py-1 rounded-lg border border-border text-xs hover:bg-muted" title="Log phone call" aria-label="Log phone call"><Phone className="w-3.5 h-3.5"/></button>
                      <button onClick={() => logComm('WHATSAPP')} className="px-2 py-1 rounded-lg border border-border text-xs hover:bg-muted" title="Log WhatsApp message" aria-label="Log WhatsApp message"><MessageCircle className="w-3.5 h-3.5"/></button>
                      <button onClick={() => logComm('EMAIL')} className="px-2 py-1 rounded-lg border border-border text-xs hover:bg-muted" title="Log email" aria-label="Log email"><Mail className="w-3.5 h-3.5"/></button>
                      <button onClick={() => logComm('SMS')} className="px-2 py-1 rounded-lg border border-border text-xs hover:bg-muted" title="Log SMS" aria-label="Log SMS"><Smartphone className="w-3.5 h-3.5"/></button>
                      <button onClick={() => logComm('NOTE')} className="px-2 py-1 rounded-lg border border-border text-xs hover:bg-muted" title="Log internal note" aria-label="Log internal note"><FileText className="w-3.5 h-3.5"/></button>
                    </div>
                  </div>
                  <div className="space-y-2 max-h-[300px] overflow-auto">
                    {communications.length === 0 ? <div className="text-xs text-muted-foreground py-8 text-center border border-dashed border-border rounded-xl">No communications logged. Use the buttons above to log calls, WhatsApp, emails, etc.</div> :
                      communications.map((c: any) => (
                        <div key={c.id} className="p-3 rounded-lg border border-border bg-muted/20">
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <div className="flex items-center gap-2">
                              <span className={`badge ${
                                c.channel === 'CALL' ? 'badge-success' :
                                c.channel === 'WHATSAPP' ? 'badge-success' :
                                c.channel === 'EMAIL' ? 'badge-info' :
                                c.channel === 'SMS' ? 'badge-purple' :
                                'badge-secondary'
                              }`}>{c.channel}</span>
                              <span className={`badge ${
                                c.direction === 'INBOUND' ? 'badge-info' :
                                'badge-success'
                              }`}>{c.direction}</span>
                              {c.subject && <span className="font-medium text-xs">{c.subject}</span>}
                            </div>
                            <div className="text-[10px] text-muted-foreground whitespace-nowrap">{c.created_at ? new Date(c.created_at).toLocaleString() : ''}</div>
                          </div>
                          {c.body && <div className="text-xs text-muted-foreground line-clamp-2">{c.body}</div>}
                          {c.contact_person && <div className="text-[10px] text-muted-foreground">Contact: {c.contact_person} {c.contact_phone ? `(${c.contact_phone})` : ''}{c.contact_email ? ` ${c.contact_email}` : ''}</div>}
                        </div>
                      ))
                    }
                  </div>
                </div>
              )}

              {detailTab === 'history' && (
                <div className="pt-2 space-y-2 max-h-[300px] overflow-auto">
                  {history.length === 0 ? <div className="text-xs text-muted-foreground py-8 text-center border border-dashed border-border rounded-xl">No status history available.</div> :
                    history.slice(0, 50).map((h: any) => (
                      <div key={h.action + h.created_at} className="text-[11px] p-2 rounded-lg border border-border bg-muted/20 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2"><span className="font-semibold text-primary">{h.action}</span><span className="text-muted-foreground">by {h.actor_name} ({h.actor_role})</span></div>
                          {h.details?.changes && <div className="text-muted-foreground truncate">Changes: {Object.keys(h.details.changes).join(', ')}</div>}
                        </div>
                        <div className="text-muted-foreground whitespace-nowrap">{h.created_at ? new Date(h.created_at).toLocaleString() : ''}</div>
                      </div>
                    ))
                  }
                </div>
              )}

              {detailTab === 'ledger' && (
                <div className="pt-2 space-y-2">
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span className={`badge ${Number(ledger?.balance || 0) > 0 ? 'badge-warning' : 'badge-success'}`}>Ledger balance: ৳{Number(ledger?.balance || 0).toLocaleString()}</span>
                    <span className="badge badge-secondary">Current due: ৳{Number(ledger?.current_due ?? detail.current_due ?? 0).toLocaleString()}</span>
                    <span className="badge badge-secondary">Advance credit: ৳{Number(ledger?.excess_amount ?? detail.excess_amount ?? 0).toLocaleString()}</span>
                  </div>
                  <div className="max-h-[320px] overflow-auto">
                    <table className="table table-hover min-w-[520px] mobile-card-table">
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
              )}
            </div>
          )}
        </div>
      </div>

      {showForm && (
        <SubscriberFormWizard
          initial={editing}
          token={token}
          onCancel={() => setShowForm(false)}
          onRefresh={() => { void load(); void loadSummary(); }}
          onSaved={() => { setShowForm(false); void load(); void loadSummary(); }}
        />
      )}

      {/* Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !importLoading) closeImportModal(); }}>
          <div className="w-full max-w-4xl card max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold text-lg">Import Subscribers</h2>
                <p className="text-xs text-muted-foreground">Upload an XLSX/CSV file or import PPPoE users directly from a MikroTik router</p>
              </div>
              <button onClick={closeImportModal} className="p-2 rounded-lg hover:bg-muted" aria-label="Close import modal"><X className="w-4 h-4"/></button>
            </div>

            <div className="p-5 space-y-4 overflow-auto">
              <div className="flex gap-2">
                <button onClick={()=>{ setImportMode('file'); setImportPreview(null); resetMtImport(); }} className={`px-3 py-2 rounded-xl text-sm border ${importMode==='file' ? 'bg-primary/10 text-primary border-primary/30' : 'border-border bg-card'}`}>Upload File (XLSX/CSV)</button>
                <button onClick={()=>{ setImportMode('mikrotik'); setImportPreview(null); resetMtImport(); }} className={`px-3 py-2 rounded-xl text-sm border ${importMode==='mikrotik' ? 'bg-primary/10 text-primary border-primary/30' : 'border-border bg-card'}`}>From MikroTik (PPPoE Users)</button>
              </div>

              {importMode === 'file' ? (
                !importPreview ? (
                  <div className="space-y-4">
                    <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-2">
                      <div className="font-semibold text-sm flex items-center gap-2"><UploadIcon className="w-4 h-4"/>Upload File</div>
                      <input type="file" accept=".xlsx,.csv" className="text-xs" onChange={e=>{ const f=e.target.files?.[0]; if(f) handleImportPreview(f); }} disabled={importLoading} />
                      {importLoading && <div className="text-xs text-primary">Processing preview...</div>}
                    </div>
                    <div className="text-xs text-muted-foreground space-y-1">
                      <div>Supported formats: XLSX, CSV</div>
                      <div>Required columns: full_name</div>
                      <div>Optional columns include username, password, package_name, provisioning_mode, router_id, status, connection_type, etc. (case-insensitive / snake_case or Title Case).</div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className={`p-2 rounded-lg ${importPreview.valid > 0 ? 'bg-success/10 border-success/20' : 'bg-danger/10 border-danger/20'} border`}>
                          <div className="text-xs text-muted-foreground">Total Rows</div>
                          <div className="text-xl font-black">{importPreview.total}</div>
                        </div>
                        <div className="p-2 rounded-lg bg-success/10 border border-success/20">
                          <div className="text-xs text-muted-foreground">Valid</div>
                          <div className="text-xl font-black text-success">{importPreview.valid}</div>
                        </div>
                        <div className="p-2 rounded-lg bg-danger/10 border border-danger/20">
                          <div className="text-xs text-muted-foreground">Invalid</div>
                          <div className="text-xl font-black text-danger">{importPreview.invalid}</div>
                        </div>
                      </div>
                      <button onClick={()=>{ setImportPreview(null); setImportFile(null); }} className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted">Change File</button>
                    </div>

                    {importPreview.errors?.length > 0 && (
                      <div className="p-3 rounded-xl border border-danger/30 bg-danger/10">
                        <div className="text-xs font-semibold text-danger mb-2">Validation Errors (first 50)</div>
                        <div className="space-y-1 max-h-40 overflow-auto text-[11px] text-danger">
                          {importPreview.errors.slice(0, 50).map((e: string, i: number) => <div key={i} className="truncate">{e}</div>)}
                        </div>
                      </div>
                    )}

                    <div className="p-3 rounded-xl border border-border bg-muted/20">
                      <div className="text-xs font-semibold mb-2">Preview (first 100 rows)</div>
                      <div className="table-wrap max-h-80 overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                        <table className="table table-hover text-xs mobile-card-table">
                          <thead className="bg-muted/40 text-muted-foreground">
                            <tr>
                              <th className="text-left px-2 py-1">Row</th>
                              <th className="text-left px-2 py-1">Status</th>
                              <th className="text-left px-2 py-1">Name</th>
                              <th className="text-left px-2 py-1">Username</th>
                              <th className="text-left px-2 py-1">Package</th>
                              <th className="text-left px-2 py-1">Area</th>
                              <th className="text-left px-2 py-1">Provisioning</th>
                              <th className="text-left px-2 py-1">Errors</th>
                            </tr>
                          </thead>
                          <tbody>
                            {importPreview.preview.map((p: any) => (
                              <tr key={p.row} className="border-t border-border/50">
                                <td data-label="Row" className="px-2 py-1">{p.row}</td>
                                <td data-label="Status" className="px-2 py-1">{p.valid ? <CheckCircle className="w-4 h-4 text-success"/> : <AlertCircle className="w-4 h-4 text-danger"/>}</td>
                                <td data-label="Name" className="px-2 py-1">{p.data?.full_name || '-'}</td>
                                <td data-label="Username" className="px-2 py-1">{p.data?.username || '-'}</td>
                                <td data-label="Package" className="px-2 py-1">{p.data?.package_name || '-'}</td>
                                <td data-label="Area" className="px-2 py-1">{p.data?.area_id || '-'}</td>
                                <td data-label="Provisioning" className="px-2 py-1">{p.data?.provisioning_mode || '-'}</td>
                                <td data-label="Errors" className="px-2 py-1 text-danger truncate max-w-xs">{p.errors?.join('; ') || '-'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-2">
                      <button onClick={()=>{ setImportPreview(null); setImportFile(null); }} className="px-4 py-2 rounded-xl border border-border">Back</button>
                      <button onClick={handleImportExecute} disabled={importLoading || !importFile} className="btn btn-primary disabled:opacity-50">
                        {importLoading ? 'Importing...' : 'Execute Import'}
                      </button>
                    </div>
                  </div>
                )
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">Router (API/REST)</div>
                      <select className="form-control w-full" value={mtImportRouterId} onChange={e=>{ setMtImportRouterId(e.target.value); resetMtImport(); }}>
                        <option value="">Select router</option>
                        {routers.filter((r:any)=>['API','REST'].includes(String(r.integration_mode||'').toUpperCase())).map((r:any)=> <option key={r.id} value={r.id}>{r.name} ({r.host})</option>)}
                      </select>
                    </label>
                    <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">User Type</div>
                      <select className="form-control w-full" value={mtImportType} onChange={e=>{ setMtImportType(e.target.value as any); resetMtImport(); }}>
                        <option value="ppp-secrets">PPPoE Users (PPP Secrets)</option>
                      </select>
                    </label>
                    <div className="flex items-end gap-2">
                      <button onClick={fetchMtImportPreview} disabled={importLoading || !mtImportRouterId} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${importLoading?'animate-spin':''}`}/>{importLoading?'Fetching...':'Fetch Users'}</button>
                      <button onClick={runMtImport} disabled={importLoading || !mtImportItems.length} className="btn btn-primary"><Download className="w-4 h-4"/>Import Selected</button>
                    </div>
                  </div>
                  {mtImportMsg && <div className="p-3 rounded-xl border border-success/30 bg-success/10 text-success text-sm">{mtImportMsg}</div>}
                  <div className="text-xs text-muted-foreground">Imports selected MikroTik users as IzanDesk subscribers (auto client code, assigned to this router as ROUTER provisioning). PPP profile names are matched to existing bandwidth package names/profile names when possible. Existing usernames are detected and unchecked by default.</div>

                  <div className="rounded-xl border border-border overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-2 bg-muted/30 border-b border-border text-xs">
                      <label className="inline-flex items-center gap-2"><input type="checkbox" checked={mtImportItems.length>0 && mtImportItems.every(i=>mtImportSelected[i.name])} onChange={e=>{ const checked=e.target.checked; const sel:Record<string,boolean>={}; for(const it of mtImportItems) sel[it.name]=checked; setMtImportSelected(sel); }} /> Select all</label>
                      <span className="text-muted-foreground">{Object.values(mtImportSelected).filter(Boolean).length} selected / {mtImportItems.length} fetched</span>
                    </div>
                    <div className="max-h-[360px] overflow-auto">
                      <table className="table table-hover text-xs mobile-card-table">
                        <thead className="sticky top-0 bg-card text-muted-foreground uppercase border-b border-border"><tr>
                          <th className="text-left py-2 px-3 w-10"></th>
                          <th className="text-left py-2 px-3">Username</th>
                          <th className="text-left py-2 px-3">Profile / Service</th>
                          <th className="text-left py-2 px-3">Details</th>
                          <th className="text-left py-2 px-3">State</th>
                        </tr></thead>
                        <tbody>
                          {mtImportItems.map((it:any)=> (
                            <tr key={it.name} className="border-b border-border/50 hover:bg-muted/20">
                              <td data-label="Select" className="py-2 px-3"><input type="checkbox" checked={!!mtImportSelected[it.name]} onChange={()=>setMtImportSelected(s=>({...s,[it.name]:!s[it.name]}))} /></td>
                              <td data-label="Username" className="py-2 px-3"><div className="font-mono font-medium text-foreground">{it.name}</div>{it.comment ? <div className="text-muted-foreground truncate max-w-[220px]">{it.comment}</div> : null}</td>
                              <td data-label="Profile / Service" className="py-2 px-3">{it.profile || '-'} {it.service ? <span className="text-muted-foreground">({it.service})</span> : null}</td>
                              <td data-label="Details" className="py-2 px-3 text-muted-foreground">
                                {it.remote_address ? <div>remote: {it.remote_address}</div> : null}
                                {it.caller_id || it.mac_address ? <div>mac/caller: {it.caller_id || it.mac_address}</div> : null}
                                {it.limit_uptime || it.limit_bytes_total ? <div>limits: {it.limit_uptime||''} {it.limit_bytes_total||''}</div> : null}
                              </td>
                              <td data-label="State" className="py-2 px-3"><div className="flex flex-wrap gap-1">
                                {it.disabled ? <span className="badge badge-warning">disabled</span> : <span className="badge badge-success">enabled</span>}
                                {it.exists ? <span className="badge badge-info">exists</span> : <span className="badge badge-secondary">new</span>}
                              </div></td>
                            </tr>
                          ))}
                          {!mtImportItems.length && <tr><td colSpan={5} className="py-10 text-center text-muted-foreground">{importLoading ? 'Fetching from MikroTik...' : 'Select a router and click "Fetch Users".'}</td></tr>}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Renew ("recharge") Modal */}
      {driftRows && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" onClick={() => setDriftRows(null)}>
          <div className="card w-full max-w-3xl p-4 max-h-[85vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="font-semibold">Expired PPPoE users currently online</h3>
                <p className="text-xs text-muted-foreground">Walled-garden users are expected (restricted). “Leak” means unrestricted.</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setDriftRows(null)}><X className="w-4 h-4" /></button>
            </div>
            {!driftRows.length ? <div className="text-sm text-muted-foreground">No expired PPPoE users currently online.</div> : (
              <div className="space-y-2">
                {driftRows.map((r: any) => {
                  const leak = !r.walled_garden && String(r.suspension_stage || '').toUpperCase() !== 'WALLED_GARDEN';
                  return (
                    <div key={r.id} className="rounded-lg border border-border p-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium text-sm">{r.full_name} <span className="text-muted-foreground font-mono text-xs">{r.username}</span></div>
                        <div className="text-[11px] text-muted-foreground">{r.client_code} · {r.router_name || '-'} · {r.session_ip || '-'} · {r.suspension_stage || 'EXPIRED'}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`badge ${leak ? 'badge-danger' : 'badge-warning'}`}>{leak ? 'Leak' : 'Walled'}</span>
                        <Link href={`/subscribers/${r.id}`} className="btn btn-outline btn-sm">Open</Link>
                        {canRenew && <button className="btn btn-outline btn-sm" onClick={async()=>{ try { await apiFetch(`/api/subscribers/${r.id}/fix-drift`, {method:'POST', body: JSON.stringify({})}, token!); const rr=await apiFetch<any>('/api/reports/expired-online-pppoe',{},token!); setDriftRows(Array.isArray(rr.data)?rr.data:[]); await load(); } catch(e:any){ setError(String(e?.message||e)); } }}>Fix</button>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {renewTarget && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !renewBusy) setRenewTarget(null); }}>
          <div className="w-full max-w-lg card">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold text-lg flex items-center gap-2"><CreditCard className="w-5 h-5 text-success"/>Renew Subscriber</h2>
                <p className="text-xs text-muted-foreground">One-click recharge: record payment &amp; extend validity</p>
              </div>
              <button onClick={()=>setRenewTarget(null)} className="p-2 rounded-lg hover:bg-muted" aria-label="Close renew modal"><X className="w-4 h-4"/></button>
            </div>

            <div className="p-5 space-y-4">
              {renewErr && <div className="alert alert-danger" role="alert">{renewErr}</div>}

              <div className="grid grid-cols-2 gap-2 text-xs p-3 rounded-xl bg-muted/30 border border-border">
                <Info label="Name" value={renewTarget.full_name} />
                <Info label="Client Code" value={renewTarget.client_code} />
                <Info label="Username" value={renewTarget.username || '-'} />
                <Info label="Phone" value={renewTarget.phone || '-'} />
                <Info label="Package" value={renewTarget.package_name || '-'} />
                <Info label="Plan Price" value={renewTarget.monthly_bill != null ? `৳${Number(renewTarget.monthly_bill).toLocaleString()}` : '-'} />
                <Info label="Current Due" value={<span className={Number(renewTarget.current_due||0)>0?'text-warning font-semibold':''}>৳{Number(renewTarget.current_due||0).toLocaleString()}</span>} />
                <Info label="Current Expiry" value={renewTarget.expiry_at ? displayDateTime(renewTarget.expiry_at) : displayDate(renewTarget.expiry_date)} />
                <Info label="Status" value={renewTarget.status} />
                <Info label="Validity" value={(() => { const p = renewDetail?.package_info; const u = String(p?.validity_unit||'CALENDAR_MONTH').toUpperCase(); const v = Math.max(1, Number(p?.validity_value||1)); return u==='DAYS' ? `${v} day(s)` : u==='MONTHS' ? `${v} month(s)` : '1 calendar month'; })()} />
                <Info label="New Expiry" value={<span className="text-success font-semibold flex items-center gap-1"><CalendarPlus className="w-3.5 h-3.5"/>{renewPreview?.newExpiry} <span className="text-muted-foreground font-normal">({renewPreview?.label})</span></span>} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <div className="text-xs font-semibold text-muted-foreground mb-1">Charge Amount (৳)</div>
                  <input type="number" min="0" step="0.01" value={renewForm.amount} disabled={renewForm.noCharge} onChange={e=>setRenewForm({...renewForm, amount: e.target.value})} className="form-control w-full text-foreground outline-none focus:border-primary/50 disabled:opacity-50" placeholder="0" />
                </label>
                <Select label="Payment Via" value={renewForm.method} onChange={v=>setRenewForm({...renewForm, method: v})} options={['CASH','BANK','BKASH','NAGAD','ROCKET','OTHER']} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input label="Extend by days (blank = package validity)" type="number" value={renewForm.extendDays} onChange={v=>setRenewForm({...renewForm, extendDays: v})} placeholder="e.g. 30" />
                <Input label="Note (optional)" value={renewForm.note} onChange={v=>setRenewForm({...renewForm, note: v})} placeholder="e.g. paid in cash at office" />
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={renewForm.noCharge && String(renewTarget.status || '').toUpperCase() !== 'EXPIRED' && String(renewTarget.suspension_source || '').toUpperCase() !== 'CREATION'}
                  disabled={String(renewTarget.status || '').toUpperCase() === 'EXPIRED' || String(renewTarget.suspension_source || '').toUpperCase() === 'CREATION'}
                  onChange={e=>setRenewForm({...renewForm, noCharge: e.target.checked})}
                  className="w-4 h-4 disabled:opacity-50"
                />
                {String(renewTarget.status || '').toUpperCase() === 'EXPIRED' || String(renewTarget.suspension_source || '').toUpperCase() === 'CREATION'
                  ? 'Payment required to reactivate an expired subscriber'
                  : 'Extend validity without charging (no payment recorded)'}
              </label>

              <div className="flex items-center justify-between p-3 rounded-xl border border-border bg-muted/20 text-sm">
                <span className="text-muted-foreground">Total to collect</span>
                <span className="font-bold text-lg tabular-nums">{renewForm.noCharge ? '৳0' : `৳${Number(renewForm.amount||0).toLocaleString(undefined,{minimumFractionDigits:2, maximumFractionDigits:2})}`}</span>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button onClick={()=>setRenewTarget(null)} className="px-4 py-2 rounded-xl border border-border">Cancel</button>
                <button onClick={submitRenew} disabled={renewBusy} className="btn btn-success">{renewBusy ? 'Renewing…' : <><CreditCard className="w-4 h-4"/>Renew</>}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Equipment Modal */}
      {showEquipModal && (
        <div className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) closeEquipModal(); }}>
          <div className="w-full max-w-md card max-h-[90vh] overflow-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h2 className="font-bold text-lg">{editEquip ? 'Edit Equipment' : 'Assign Equipment'}</h2>
                <p className="text-xs text-muted-foreground">Add or update CPE/ONU/Router assignment</p>
              </div>
              <button onClick={closeEquipModal} className="p-2 rounded-lg hover:bg-muted" aria-label="Close equipment modal"><X className="w-4 h-4"/></button>
            </div>

            <div className="p-5 space-y-4">
              <Select label="Equipment Type" value={equipForm.equipment_type} onChange={v=>setEquipForm({...equipForm, equipment_type:v})} options={['ONU','ROUTER','SWITCH','AP','CPE','MODEM','SPLITTER','OTHER']} />
              <Input label="Serial Number *" value={equipForm.serial_number} onChange={v=>setEquipForm({...equipForm, serial_number:v})} />
              <Input label="MAC Address" value={equipForm.mac_address} onChange={v=>setEquipForm({...equipForm, mac_address:v})} />
              <Input label="Inventory Serial ID" value={equipForm.inventory_serial_id} onChange={v=>setEquipForm({...equipForm, inventory_serial_id:v})} />
              <Input label="ONU ID" value={equipForm.onu_id} onChange={v=>setEquipForm({...equipForm, onu_id:v})} />
              <Select label="Status" value={equipForm.status} onChange={v=>setEquipForm({...equipForm, status:v})} options={['ASSIGNED','INSTALLED','FAULTY','RMA','RETURNED','RETIRED']} />
              <Input label="Location Details" value={equipForm.location_details} onChange={v=>setEquipForm({...equipForm, location_details:v})} placeholder="e.g., Living room, wall mount" />
              <Input label="Firmware Version" value={equipForm.firmware_version} onChange={v=>setEquipForm({...equipForm, firmware_version:v})} />
              <Input label="Config Backup (JSON)" value={equipForm.config_backup} onChange={v=>setEquipForm({...equipForm, config_backup:v})} />
              <Input label="Notes" value={equipForm.notes} onChange={v=>setEquipForm({...equipForm, notes:v})} />

              <div className="flex justify-end gap-2 pt-2">
                <button onClick={closeEquipModal} className="px-4 py-2 rounded-xl border border-border">Cancel</button>
                <button onClick={saveEquip} className="btn btn-primary">{editEquip ? 'Save Changes' : 'Assign Equipment'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Info({ label, value }: { label: string; value: any }) {
  // Values may be strings, JSX (renew modal spans), or plain API objects.
  // Render elements as-is; stringify plain objects circular-safely — a raw
  // JSON.stringify here crashed on React element values (circular Provider).
  let shown: React.ReactNode;
  if (value == null || value === '') shown = '-';
  else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') shown = String(value);
  else if (React.isValidElement(value)) shown = value;
  else {
    const seen = new WeakSet<object>();
    try { shown = JSON.stringify(value, (_k, v) => (typeof v === 'object' && v !== null ? (seen.has(v) ? '[circular]' : (seen.add(v), v)) : v)); }
    catch { shown = '[unprintable value]'; }
  }
  return <div><div className="text-muted-foreground">{label}</div><div className="font-medium text-foreground break-words">{shown}</div></div>;
}
function Input({ label, value, onChange, type='text', placeholder='' }: { label: string; value: any; onChange: (v: string) => void; type?: string; placeholder?: string }) {
  return (
    <label className="block">
      <div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div>
      <input type={type} value={value} placeholder={placeholder} onChange={e=>onChange(e.target.value)} className="form-control w-full text-foreground outline-none focus:border-primary/50" />
    </label>
  );
}
function Select({ label, value, onChange, options }: { label: string; value: any; onChange: (v: string) => void; options: any[] }) {
  const opts = options.map((o: any) => typeof o === 'string' ? {v:o,l:o} : o);
  return (
    <label className="block">
      <div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div>
      <select value={value} onChange={e=>onChange(e.target.value)} className="form-control w-full text-foreground outline-none focus:border-primary/50">
        {opts.map((o: any) => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </label>
  );
}
