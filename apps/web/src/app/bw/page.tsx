'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  Activity, Building2, CheckCircle2, CreditCard, Gauge, Globe2,
  Plus, Receipt, RefreshCw, Save, Server, Trash2, Wallet, X, Globe } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';

type AnyObj = Record<string, any>;
const money = (v: any) => `৳${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dt = (v: any) => v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
const thisMonth = () => new Date().toISOString().slice(0, 7);

type TabKey = 'overview' | 'clients' | 'invoices' | 'upstream' | 'sources';

const TABS: Array<{ key: TabKey; label: string; icon: any }> = [
  { key: 'overview', label: 'Overview', icon: Gauge },
  { key: 'clients', label: 'BW Clients', icon: Building2 },
  { key: 'invoices', label: 'BW Invoices', icon: Receipt },
  { key: 'upstream', label: 'Upstream / IIG', icon: Globe2 },
  { key: 'sources', label: 'Bandwidth Sources', icon: Server },
];

function Stat({ label, value, hint, icon: Icon, tone = 'primary' }: { label: string; value: any; hint?: string; icon: any; tone?: string }) {
  return (
    <div className={`dash-stat dash-stat-${tone}`}>
      <span className="dash-stat-icon"><Icon /></span>
      <span className="dash-stat-body">
        <span className="dash-stat-label">{label}</span>
        <span className="dash-stat-value">{value}</span>
        {hint && <span className="dash-stat-hint">{hint}</span>}
      </span>
    </div>
  );
}

function Status({ value }: { value: any }) {
  const v = String(value || '').toUpperCase();
  const cls = v === 'PAID' || v === 'ACTIVE' || v === 'MATCHED' ? 'badge-success'
    : v === 'PARTIAL' || v === 'UNPAID' || v === 'PENDING' || v === 'MATCH_FOUND' ? 'badge-warning'
      : v === 'CANCELLED' || v === 'OVERDUE' || v === 'INACTIVE' ? 'badge-danger' : 'badge-secondary';
  return <span className={`badge ${cls}`}>{value || '-'}</span>;
}

export default function BwPage() {
  const { token, user } = useAuth();
  const canWrite = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role || ''));
  const [tab, setTab] = useState<TabKey>('overview');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [summary, setSummary] = useState<AnyObj | null>(null);
  const [clients, setClients] = useState<AnyObj[]>([]);
  const [sources, setSources] = useState<AnyObj[]>([]);
  const [invoices, setInvoices] = useState<AnyObj[]>([]);
  const [providers, setProviders] = useState<AnyObj[]>([]);
  const [bills, setBills] = useState<AnyObj[]>([]);
  const [upSummary, setUpSummary] = useState<AnyObj | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ title: string; message?: string; onConfirm: () => void } | null>(null);

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedClient, setSelectedClient] = useState<string | null>(null);
  const [detail, setDetail] = useState<AnyObj | null>(null);

  const [clientForm, setClientForm] = useState({ company_name: '', contact_name: '', phone: '', email: '', address: '', billing_day: '1', tax_percent: '0' });
  const [itemForm, setItemForm] = useState({ source_id: '', label: '', mbps: '', price_per_mbps: '', discount: '0' });
  const [invoiceForm, setInvoiceForm] = useState({ period: thisMonth(), due_date: '' });
  const [payForm, setPayForm] = useState({ amount: '', method: 'CASH', reference: '', notes: '' });
  const [sourceForm, setSourceForm] = useState({ name: '', kind: 'INTERNET', price_per_mbps: '' });
  const [sourceEdit, setSourceEdit] = useState<Record<string, string>>({});
  const [providerForm, setProviderForm] = useState({ name: '', kind: 'IIG', contact_name: '', phone: '', email: '', billing_day: '1' });
  const [billForm, setBillForm] = useState({ provider_id: '', period: thisMonth(), mbps: '', price_per_mbps: '', amount: '', due_date: '', notes: '' });
  const [upPayForm, setUpPayForm] = useState<{ billId: string; amount: string; method: string; reference: string }>({ billId: '', amount: '', method: 'BANK', reference: '' });

  const load = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const [s, c, src, inv, prov, bl, us] = await Promise.all([
        apiFetch<any>('/api/bw/summary', {}, token),
        apiFetch<any>(`/api/bw/clients${q ? `?q=${encodeURIComponent(q)}` : ''}${statusFilter ? `${q ? '&' : '?'}status=${statusFilter}` : ''}`, {}, token),
        apiFetch<any>('/api/bw/sources', {}, token),
        apiFetch<any>('/api/bw/invoices', {}, token),
        apiFetch<any>('/api/bw/upstream/providers', {}, token),
        apiFetch<any>('/api/bw/upstream/bills', {}, token),
        apiFetch<any>('/api/bw/upstream/summary', {}, token),
      ]);
      setSummary(s.summary || null);
      setClients(c.data || []);
      setSources(src.data || []);
      setInvoices(inv.data || []);
      setProviders(prov.data || []);
      setBills(bl.data || []);
      setUpSummary(us.summary || null);
      if (!billForm.provider_id && (prov.data || []).length) setBillForm(f => ({ ...f, provider_id: prov.data[0].id }));
    } catch (e: any) { setError(e.message); }
  }, [token, q, statusFilter, billForm.provider_id]);

  useEffect(() => { load(); }, [load]);

  const openClient = useCallback(async (id: string) => {
    if (!token) return;
    setSelectedClient(id); setBusy('client-' + id); setError(null);
    try {
      const r = await apiFetch<any>(`/api/bw/clients/${id}`, {}, token);
      setDetail(r.data);
      setPayForm({ amount: '', method: 'CASH', reference: '', notes: '' });
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  }, [token]);

  const closeClient = () => { setSelectedClient(null); setDetail(null); };

  const run = async (key: string, fn: () => Promise<void>, success?: string) => {
    setBusy(key); setError(null); setMsg(null);
    try { await fn(); if (success) setMsg(success); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const createClient = () => run('client-create', async () => {
    if (!token) return;
    await apiFetch<any>('/api/bw/clients', { method: 'POST', body: JSON.stringify({
      ...clientForm,
      billing_day: Number(clientForm.billing_day || 1),
      tax_percent: Number(clientForm.tax_percent || 0),
    }) }, token);
    setClientForm({ company_name: '', contact_name: '', phone: '', email: '', address: '', billing_day: '1', tax_percent: '0' });
    await load();
  }, 'BW client created.');

  const deleteClient = (id: string) => {
    setConfirmAction({ title: 'Delete BW client?', message: 'Clients with invoices cannot be deleted.', onConfirm: () => run('client-delete-' + id, async () => {
      if (!token) return;
      await apiFetch<any>(`/api/bw/clients/${id}`, { method: 'DELETE' }, token);
      if (selectedClient === id) closeClient();
      await load();
    }, 'BW client deleted.') });
  };

  const addItem = () => run('item-create', async () => {
    if (!token || !selectedClient) return;
    await apiFetch<any>(`/api/bw/clients/${selectedClient}/items`, { method: 'POST', body: JSON.stringify({
      ...itemForm,
      mbps: Number(itemForm.mbps || 0),
      price_per_mbps: Number(itemForm.price_per_mbps || 0),
      discount: Number(itemForm.discount || 0),
      source_id: itemForm.source_id || null,
    }) }, token);
    setItemForm({ source_id: '', label: '', mbps: '', price_per_mbps: '', discount: '0' });
    await openClient(selectedClient);
  }, 'Bandwidth line added.');

  const deleteItem = (id: string) => {
    setConfirmAction({ title: 'Remove bandwidth line?', message: 'This will remove the bandwidth line from the client.', onConfirm: () => run('item-delete-' + id, async () => {
      if (!token) return;
      await apiFetch<any>(`/api/bw/items/${id}`, { method: 'DELETE' }, token);
      if (selectedClient) await openClient(selectedClient);
    }) });
  };

  const generateInvoice = () => run('invoice-generate', async () => {
    if (!token || !selectedClient) return;
    const r = await apiFetch<any>(`/api/bw/clients/${selectedClient}/invoices/generate`, { method: 'POST', body: JSON.stringify({
      period: invoiceForm.period, due_date: invoiceForm.due_date || undefined,
    }) }, token);
    setMsg(`Invoice ${r.data?.invoice_no || ''} generated for ${money(r.data?.total)}.`);
    await openClient(selectedClient);
    await load();
  });

  const payInvoice = (invoiceId: string) => run('invoice-pay-' + invoiceId, async () => {
    if (!token) return;
    const inv = (detail?.invoices || []).find((i: any) => i.id === invoiceId) || invoices.find(i => i.id === invoiceId);
    const amount = Number(payForm.amount || inv?.due_amount || 0);
    if (!(amount > 0)) throw new Error('Enter a payment amount');
    const reference = payForm.reference.trim();
    if (!reference) throw new Error('Enter the payment reference (bank/trx/cheque no.) — required so a retried submission cannot double-post');
    await apiFetch<any>(`/api/bw/invoices/${invoiceId}/payments`, { method: 'POST', body: JSON.stringify({
      amount, method: payForm.method, reference, notes: payForm.notes || undefined,
    }) }, token);
    setPayForm({ amount: '', method: 'CASH', reference: '', notes: '' });
    if (selectedClient) await openClient(selectedClient);
    await load();
  }, 'Invoice payment recorded.');

  const cancelInvoice = (id: string) => {
    setConfirmAction({ title: 'Cancel BW invoice?', message: 'This will cancel the selected BW invoice.', onConfirm: () => run('invoice-cancel-' + id, async () => {
      if (!token) return;
      await apiFetch<any>(`/api/bw/invoices/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) }, token);
      if (selectedClient) await openClient(selectedClient);
      await load();
    }, 'Invoice cancelled.') });
  };

  const createSource = () => run('source-create', async () => {
    if (!token) return;
    await apiFetch<any>('/api/bw/sources', { method: 'POST', body: JSON.stringify({ ...sourceForm, price_per_mbps: Number(sourceForm.price_per_mbps || 0) }) }, token);
    setSourceForm({ name: '', kind: 'INTERNET', price_per_mbps: '' });
    await load();
  }, 'Bandwidth source created.');

  const saveSource = (s: AnyObj) => run('source-save-' + s.id, async () => {
    if (!token) return;
    const price = sourceEdit[s.id] !== undefined ? Number(sourceEdit[s.id]) : Number(s.price_per_mbps || 0);
    await apiFetch<any>(`/api/bw/sources/${s.id}`, { method: 'PUT', body: JSON.stringify({ price_per_mbps: price }) }, token);
    setSourceEdit(prev => { const next = { ...prev }; delete next[s.id]; return next; });
    await load();
  }, 'Source price updated.');

  const createProvider = () => run('provider-create', async () => {
    if (!token) return;
    await apiFetch<any>('/api/bw/upstream/providers', { method: 'POST', body: JSON.stringify({ ...providerForm, billing_day: Number(providerForm.billing_day || 1) }) }, token);
    setProviderForm({ name: '', kind: 'IIG', contact_name: '', phone: '', email: '', billing_day: '1' });
    await load();
  }, 'Upstream provider created.');

  const createBill = () => run('bill-create', async () => {
    if (!token) return;
    if (!billForm.provider_id) throw new Error('Select a provider');
    await apiFetch<any>('/api/bw/upstream/bills', { method: 'POST', body: JSON.stringify({
      ...billForm,
      mbps: Number(billForm.mbps || 0),
      price_per_mbps: Number(billForm.price_per_mbps || 0),
      amount: billForm.amount === '' ? undefined : Number(billForm.amount),
    }) }, token);
    setBillForm(f => ({ ...f, mbps: '', price_per_mbps: '', amount: '', notes: '' }));
    await load();
  }, 'Upstream bill recorded.');

  const payBill = (billId: string) => run('bill-pay-' + billId, async () => {
    if (!token) return;
    const bill = bills.find(b => b.id === billId);
    const amount = Number(upPayForm.amount || bill?.due_amount || 0);
    if (!(amount > 0)) throw new Error('Enter a payment amount');
    const reference = upPayForm.reference.trim();
    if (!reference) throw new Error('Enter the payment reference (bank/trx/cheque no.) — required so a retried submission cannot double-post');
    await apiFetch<any>(`/api/bw/upstream/bills/${billId}/payments`, { method: 'POST', body: JSON.stringify({
      amount, method: upPayForm.method, reference,
    }) }, token);
    setUpPayForm({ billId: '', amount: '', method: 'BANK', reference: '' });
    await load();
  }, 'Upstream payment recorded.');

  const filteredInvoices = useMemo(() => invoices.filter(i => {
    if (!statusFilter) return true;
    return String(i.status || '').toUpperCase() === statusFilter;
  }), [invoices, statusFilter]);
  const openInvoices = useMemo(() => (detail?.invoices || []).filter((i: any) => ['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(i.status))), [detail]);

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Dedicated bandwidth · Corporate & upstream billing</span>
          <h1 className="page-title"><span className="page-title-icon"><Globe /></span>BW &amp; Upstream Billing</h1>
          <p className="page-subtitle">Bill corporate/dedicated bandwidth clients per Mbps and track IIG/NTTN transit costs for true gross margin.</p>
        </div>
        <div className="page-actions">
          <button onClick={load} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${busy === 'load' ? 'animate-spin' : ''}`} />Refresh</button>
        </div>
      </div>

      <div className="page-tabbar">
        {TABS.map(t => {
          const Icon = t.icon;
          return <button key={t.key} onClick={() => setTab(t.key)} className={`page-tab ${tab === t.key ? 'active' : ''}`}><Icon className="w-3.5 h-3.5" />{t.label}</button>;
        })}
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success">{msg}</div>}

      {!canWrite && <div className="alert alert-info">You have read-only access to dedicated bandwidth billing.</div>}

      {tab === 'overview' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <Stat label="BW Clients" value={summary?.clients ?? 0} hint={`${summary?.active_clients ?? 0} active`} icon={Building2} />
            <Stat label="Monthly BW Revenue" value={money(summary?.monthly_revenue)} hint="active lines" icon={Wallet} tone="success" />
            <Stat label="Upstream Cost" value={money(summary?.monthly_upstream_cost)} hint="this month" icon={Globe2} tone="warning" />
            <Stat label="Gross Margin" value={money(summary?.gross_margin)} hint="revenue − transit" icon={Activity} tone={Number(summary?.gross_margin || 0) >= 0 ? 'success' : 'danger'} />
            <Stat label="Outstanding" value={money(summary?.outstanding)} hint="BW receivables" icon={Receipt} tone="warning" />
            <Stat label="Collected" value={money(summary?.collected)} hint="all time" icon={CreditCard} tone="teal" />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
            <div className="card overflow-hidden">
              <div className="card-header"><div className="card-title"><Building2 className="w-4 h-4 text-primary" />Top BW clients</div></div>
              <div className="table-wrap overflow-auto max-h-[340px]" tabIndex={0} role="region" aria-label="Scrollable table">
                <table className="table table-hover text-sm w-full min-w-[520px] mobile-card-table">
                  <thead><tr><th>Client</th><th>Lines</th><th>Monthly</th><th>Due</th></tr></thead>
                  <tbody>{clients.slice(0, 8).map((c: any) => (
                    <tr key={c.id} className="cursor-pointer" onClick={() => { setTab('clients'); openClient(c.id); }}>
                      <td data-label="Client"><div className="font-medium">{c.company_name}</div><div className="text-[11px] text-muted-foreground font-mono">{c.client_code}</div></td>
                      <td data-label="Lines">{c.line_count}</td><td data-label="Monthly" className="font-semibold">{money(c.monthly_value)}</td><td data-label="Due" className={Number(c.open_due || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(c.open_due)}</td>
                    </tr>
                  ))}{!clients.length && <tr><td colSpan={4} className="text-center text-muted-foreground py-8">No BW clients yet.</td></tr>}</tbody>
                </table>
              </div>
            </div>

            <div className="card overflow-hidden">
              <div className="card-header"><div className="card-title"><Globe2 className="w-4 h-4 text-primary" />Upstream bills</div><div className="text-xs text-muted-foreground">Outstanding {money(upSummary?.outstanding)}</div></div>
              <div className="table-wrap overflow-auto max-h-[340px]" tabIndex={0} role="region" aria-label="Scrollable table">
                <table className="table table-hover text-sm w-full min-w-[520px] mobile-card-table">
                  <thead><tr><th>Bill</th><th>Provider</th><th>Period</th><th>Amount</th><th>Status</th></tr></thead>
                  <tbody>{bills.slice(0, 8).map((b: any) => (
                    <tr key={b.id}>
                      <td data-label="Bill" className="font-mono text-xs">{b.bill_no}</td><td data-label="Provider">{b.provider_name}</td><td data-label="Period">{dt(b.period_start)}</td><td data-label="Amount">{money(b.amount)}</td><td data-label="Status"><Status value={b.status} /></td>
                    </tr>
                  ))}{!bills.length && <tr><td colSpan={5} className="text-center text-muted-foreground py-8">No upstream bills yet.</td></tr>}</tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'clients' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input className="form-control max-w-[280px]" placeholder="Search company, code, phone…" value={q} onChange={e => setQ(e.target.value)} />
            <select className="form-control max-w-[160px]" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option><option>ACTIVE</option><option>INACTIVE</option><option>SUSPENDED</option>
            </select>
          </div>

          {canWrite && (
            <div className="card p-4 space-y-3">
              <div className="card-title"><Plus className="w-4 h-4 text-primary" />Add BW client</div>
              <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <label className="block xl:col-span-2"><span className="form-label">Company *</span><input className="form-control" value={clientForm.company_name} onChange={e => setClientForm({ ...clientForm, company_name: e.target.value })} /></label>
                <label className="block"><span className="form-label">Contact</span><input className="form-control" value={clientForm.contact_name} onChange={e => setClientForm({ ...clientForm, contact_name: e.target.value })} /></label>
                <label className="block"><span className="form-label">Phone</span><input className="form-control" value={clientForm.phone} onChange={e => setClientForm({ ...clientForm, phone: e.target.value })} /></label>
                <label className="block"><span className="form-label">Email</span><input className="form-control" value={clientForm.email} onChange={e => setClientForm({ ...clientForm, email: e.target.value })} /></label>
                <label className="block"><span className="form-label">Billing day</span><input type="number" min={1} max={28} className="form-control" value={clientForm.billing_day} onChange={e => setClientForm({ ...clientForm, billing_day: e.target.value })} /></label>
                <label className="block xl:col-span-2"><span className="form-label">Address</span><input className="form-control" value={clientForm.address} onChange={e => setClientForm({ ...clientForm, address: e.target.value })} /></label>
                <label className="block"><span className="form-label">Tax %</span><input type="number" min={0} max={100} className="form-control" value={clientForm.tax_percent} onChange={e => setClientForm({ ...clientForm, tax_percent: e.target.value })} /></label>
                <div className="flex items-end"><button onClick={createClient} disabled={busy === 'client-create'} className="btn btn-primary w-full"><Plus className="w-4 h-4" />{busy === 'client-create' ? 'Saving…' : 'Add client'}</button></div>
              </div>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover text-sm w-full min-w-[820px] mobile-card-table">
                <thead><tr><th>Client</th><th>Contact</th><th>Lines</th><th>Monthly value</th><th>Open due</th><th>Status</th><th></th></tr></thead>
                <tbody>{clients.map((c: any) => (
                  <tr key={c.id}>
                    <td data-label="Client"><div className="font-semibold">{c.company_name}</div><div className="text-[11px] text-muted-foreground font-mono">{c.client_code}</div></td>
                    <td data-label="Contact"><div>{c.contact_name || '-'}</div><div className="text-[11px] text-muted-foreground">{c.phone || c.email || ''}</div></td>
                    <td data-label="Lines">{c.line_count}</td><td data-label="Monthly value" className="font-semibold">{money(c.monthly_value)}</td>
                    <td data-label="Open due" className={Number(c.open_due || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(c.open_due)}</td>
                    <td data-label="Status"><Status value={c.status} /></td>
                    <td data-label="Actions" className="whitespace-nowrap">
                      <button onClick={() => openClient(c.id)} className="btn btn-outline btn-sm">{busy === 'client-' + c.id ? '…' : 'Open'}</button>
                      {canWrite && <button onClick={() => deleteClient(c.id)} className="btn btn-ghost btn-sm ml-1 text-danger"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </td>
                  </tr>
                ))}{!clients.length && <tr><td colSpan={7} className="text-center text-muted-foreground py-10">No BW clients match this filter.</td></tr>}</tbody>
              </table>
            </div>
          </div>

          {detail && (
            <div className="card p-4 space-y-4 border-primary/30">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-lg font-bold flex items-center gap-2"><Building2 className="w-4 h-4 text-primary" />{detail.company_name} <Status value={detail.status} /></div>
                  <div className="text-xs text-muted-foreground mt-1">{detail.client_code} · {detail.contact_name || 'No contact'} · {detail.phone || detail.email || 'No phone/email'} · Tax {Number(detail.tax_percent || 0)}%</div>
                </div>
                <button onClick={closeClient} className="btn btn-ghost btn-sm"><X className="w-4 h-4" />Close</button>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
                <div className="xl:col-span-2 space-y-3">
                  <div className="font-semibold text-sm flex items-center gap-2"><Gauge className="w-4 h-4 text-primary" />Bandwidth lines</div>
                  <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                    <table className="table text-xs w-full min-w-[600px] mobile-card-table">
                      <thead><tr><th>Source</th><th>Mbps</th><th>Rate</th><th>Discount</th><th>Monthly</th><th>Validity</th><th></th></tr></thead>
                      <tbody>{(detail.items || []).map((i: any) => (
                        <tr key={i.id}>
                          <td data-label="Source"><div className="font-medium">{i.source_name || i.label || 'BW'}</div><div className="text-muted-foreground">{i.label || i.source_kind || ''}</div></td>
                          <td data-label="Mbps">{Number(i.mbps)}</td><td data-label="Rate">{money(i.price_per_mbps)}</td><td data-label="Discount">{money(i.discount)}</td>
                          <td data-label="Monthly" className="font-semibold">{money(Number(i.mbps) * Number(i.price_per_mbps) - Number(i.discount || 0))}</td>
                          <td data-label="Validity">{dt(i.effective_from)} → {i.effective_to ? dt(i.effective_to) : 'open'}</td>
                          <td data-label="Delete">{canWrite && <button onClick={() => deleteItem(i.id)} className="text-danger"><Trash2 className="w-3.5 h-3.5" /></button>}</td>
                        </tr>
                      ))}{!(detail.items || []).length && <tr><td colSpan={7} className="text-center text-muted-foreground py-6">No bandwidth lines. Add one below.</td></tr>}</tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
                      <label className="block md:col-span-2"><span className="form-label">Source</span><select className="form-control" value={itemForm.source_id} onChange={e => setItemForm({ ...itemForm, source_id: e.target.value })}><option value="">—</option>{sources.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                      <label className="block"><span className="form-label">Label</span><input className="form-control" value={itemForm.label} onChange={e => setItemForm({ ...itemForm, label: e.target.value })} /></label>
                      <label className="block"><span className="form-label">Mbps</span><input type="number" className="form-control" value={itemForm.mbps} onChange={e => setItemForm({ ...itemForm, mbps: e.target.value })} /></label>
                      <label className="block"><span className="form-label">৳/Mbps</span><input type="number" className="form-control" value={itemForm.price_per_mbps} onChange={e => setItemForm({ ...itemForm, price_per_mbps: e.target.value })} /></label>
                      <button onClick={addItem} disabled={busy === 'item-create'} className="btn btn-primary"><Plus className="w-4 h-4" />Add</button>
                    </div>
                  )}

                  <div className="font-semibold text-sm flex items-center gap-2 pt-2"><Receipt className="w-4 h-4 text-primary" />Invoices</div>
                  <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
                    <table className="table text-xs w-full min-w-[620px] mobile-card-table">
                      <thead><tr><th>Invoice</th><th>Period</th><th>Total</th><th>Paid</th><th>Due</th><th>Status</th><th></th></tr></thead>
                      <tbody>{(detail.invoices || []).map((i: any) => (
                        <tr key={i.id}>
                          <td data-label="Invoice" className="font-mono">{i.invoice_no}</td><td data-label="Period">{dt(i.period_start)} → {dt(i.period_end)}</td>
                          <td data-label="Total">{money(i.total)}</td><td data-label="Paid" className="text-success">{money(i.paid_amount)}</td><td data-label="Due" className={Number(i.due_amount || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(i.due_amount)}</td>
                          <td data-label="Status"><Status value={i.status} /></td>
                          <td data-label="Actions" className="whitespace-nowrap">
                            {canWrite && ['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(i.status)) && (
                              <button onClick={() => { setPayForm(f => ({ ...f, amount: String(i.due_amount || '') })); }} className="btn btn-outline btn-sm">Pay</button>
                            )}
                            {canWrite && String(i.status) !== 'PAID' && String(i.status) !== 'CANCELLED' && <button onClick={() => cancelInvoice(i.id)} className="btn btn-ghost btn-sm text-danger ml-1">Cancel</button>}
                          </td>
                        </tr>
                      ))}{!(detail.invoices || []).length && <tr><td colSpan={7} className="text-center text-muted-foreground py-6">No invoices yet.</td></tr>}</tbody>
                    </table>
                  </div>

                  {canWrite && (
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="block"><span className="form-label">Bill period</span><input type="month" className="form-control" value={invoiceForm.period} onChange={e => setInvoiceForm({ ...invoiceForm, period: e.target.value })} /></label>
                      <label className="block"><span className="form-label">Due date</span><input type="date" className="form-control" value={invoiceForm.due_date} onChange={e => setInvoiceForm({ ...invoiceForm, due_date: e.target.value })} /></label>
                      <button onClick={generateInvoice} disabled={busy === 'invoice-generate'} className="btn btn-primary"><Receipt className="w-4 h-4" />{busy === 'invoice-generate' ? 'Generating…' : 'Generate invoice'}</button>
                    </div>
                  )}

                  {canWrite && !!openInvoices.length && (
                    <div className="rounded-xl border border-border p-3 space-y-2 bg-muted/20">
                      <div className="text-xs font-semibold">Record payment</div>
                      <div className="text-[11px] text-muted-foreground">Payment is applied to the oldest open invoice. Amount defaults to its due.</div>
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
                        <label className="block"><span className="form-label">Amount</span><input type="number" className="form-control" value={payForm.amount} onChange={e => setPayForm({ ...payForm, amount: e.target.value })} placeholder={String(openInvoices[0]?.due_amount || '')} /></label>
                        <label className="block"><span className="form-label">Method</span><select className="form-control" value={payForm.method} onChange={e => setPayForm({ ...payForm, method: e.target.value })}>{['CASH', 'BANK', 'BKASH', 'NAGAD', 'ROCKET', 'CHEQUE'].map(m => <option key={m}>{m}</option>)}</select></label>
                        <label className="block"><span className="form-label">Reference *</span><input className="form-control" value={payForm.reference} onChange={e => setPayForm({ ...payForm, reference: e.target.value })} placeholder="Bank/trx/cheque no. (required)" /></label>
                        <button onClick={() => payInvoice(openInvoices[0].id)} disabled={busy === 'invoice-pay-' + openInvoices[0].id} className="btn btn-success"><Wallet className="w-4 h-4" />Record</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="font-semibold text-sm flex items-center gap-2"><Wallet className="w-4 h-4 text-primary" />Recent payments</div>
                  <div className="table-wrap overflow-auto max-h-[320px]" tabIndex={0} role="region" aria-label="Scrollable table">
                    <table className="table text-xs w-full min-w-[280px] mobile-card-table">
                      <thead><tr><th>Date</th><th>Method</th><th>Amount</th></tr></thead>
                      <tbody>{(detail.payments || []).map((p: any) => (
                        <tr key={p.id}><td data-label="Date">{dt(p.paid_at)}</td><td data-label="Method">{p.method}{p.reference ? <div className="text-muted-foreground font-mono">{p.reference}</div> : null}</td><td data-label="Amount" className="font-semibold text-success">{money(p.amount)}</td></tr>
                      ))}{!(detail.payments || []).length && <tr><td colSpan={3} className="text-center text-muted-foreground py-6">No payments.</td></tr>}</tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'invoices' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select className="form-control max-w-[180px]" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>{['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED'].map(s => <option key={s}>{s}</option>)}
            </select>
            <div className="text-xs text-muted-foreground">Showing {filteredInvoices.length} of {invoices.length}</div>
          </div>
          <div className="card overflow-hidden">
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover text-sm w-full min-w-[900px] mobile-card-table">
                <thead><tr><th>Invoice</th><th>Client</th><th>Period</th><th>Subtotal</th><th>Tax</th><th>Total</th><th>Due</th><th>Status</th><th></th></tr></thead>
                <tbody>{filteredInvoices.map((i: any) => (
                  <tr key={i.id}>
                    <td data-label="Invoice" className="font-mono text-xs">{i.invoice_no}</td><td data-label="Client"><div className="font-medium">{i.company_name}</div><div className="text-[11px] text-muted-foreground font-mono">{i.client_code}</div></td>
                    <td data-label="Period">{dt(i.period_start)} → {dt(i.period_end)}</td><td data-label="Subtotal">{money(i.subtotal)}</td><td data-label="Tax">{money(i.tax)}</td><td data-label="Total" className="font-semibold">{money(i.total)}</td>
                    <td data-label="Due" className={Number(i.due_amount || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(i.due_amount)}</td>
                    <td data-label="Status"><Status value={i.status} /></td>
                    <td data-label="Actions"><button onClick={() => { setTab('clients'); openClient(i.bw_client_id); }} className="btn btn-outline btn-sm">Open client</button></td>
                  </tr>
                ))}{!filteredInvoices.length && <tr><td colSpan={9} className="text-center text-muted-foreground py-10">No BW invoices.</td></tr>}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'upstream' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Stat label="Month cost" value={money(upSummary?.month_cost)} icon={Globe2} tone="warning" />
            <Stat label="Outstanding" value={money(upSummary?.outstanding)} icon={Receipt} tone="danger" />
            <Stat label="Paid" value={money(upSummary?.paid)} icon={CheckCircle2} tone="success" />
          </div>

          {canWrite && (
            <div className="card p-4 space-y-3">
              <div className="card-title"><Plus className="w-4 h-4 text-primary" />Add upstream provider / IIG</div>
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                <label className="block"><span className="form-label">Name *</span><input className="form-control" value={providerForm.name} onChange={e => setProviderForm({ ...providerForm, name: e.target.value })} /></label>
                <label className="block"><span className="form-label">Kind</span><select className="form-control" value={providerForm.kind} onChange={e => setProviderForm({ ...providerForm, kind: e.target.value })}>{['IIG', 'NTTN', 'IX', 'OTHER'].map(k => <option key={k}>{k}</option>)}</select></label>
                <label className="block"><span className="form-label">Contact</span><input className="form-control" value={providerForm.contact_name} onChange={e => setProviderForm({ ...providerForm, contact_name: e.target.value })} /></label>
                <label className="block"><span className="form-label">Phone</span><input className="form-control" value={providerForm.phone} onChange={e => setProviderForm({ ...providerForm, phone: e.target.value })} /></label>
                <label className="block"><span className="form-label">Billing day</span><input type="number" min={1} max={28} className="form-control" value={providerForm.billing_day} onChange={e => setProviderForm({ ...providerForm, billing_day: e.target.value })} /></label>
                <div className="flex items-end"><button onClick={createProvider} disabled={busy === 'provider-create'} className="btn btn-primary w-full"><Plus className="w-4 h-4" />Add</button></div>
              </div>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="card-header"><div className="card-title"><Globe2 className="w-4 h-4 text-primary" />Providers</div></div>
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table text-sm w-full min-w-[640px] mobile-card-table">
                <thead><tr><th>Provider</th><th>Kind</th><th>Contact</th><th>Open due</th><th>Bills</th><th>Status</th></tr></thead>
                <tbody>{providers.map((p: any) => (
                  <tr key={p.id}><td data-label="Provider" className="font-medium">{p.name}</td><td data-label="Kind">{p.kind}</td><td data-label="Contact">{p.contact_name || p.phone || '-'}</td><td data-label="Open due" className={Number(p.open_due || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(p.open_due)}</td><td data-label="Bills">{p.bill_count}</td><td data-label="Status"><Status value={p.status} /></td></tr>
                ))}{!providers.length && <tr><td colSpan={6} className="text-center text-muted-foreground py-8">No upstream providers.</td></tr>}</tbody>
              </table>
            </div>
          </div>

          {canWrite && (
            <div className="card p-4 space-y-3">
              <div className="card-title"><Receipt className="w-4 h-4 text-primary" />Record upstream bill</div>
              <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
                <label className="block"><span className="form-label">Provider</span><select className="form-control" value={billForm.provider_id} onChange={e => setBillForm({ ...billForm, provider_id: e.target.value })}><option value="">Select…</option>{providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
                <label className="block"><span className="form-label">Period</span><input type="month" className="form-control" value={billForm.period} onChange={e => setBillForm({ ...billForm, period: e.target.value })} /></label>
                <label className="block"><span className="form-label">Mbps</span><input type="number" className="form-control" value={billForm.mbps} onChange={e => setBillForm({ ...billForm, mbps: e.target.value })} /></label>
                <label className="block"><span className="form-label">৳/Mbps</span><input type="number" className="form-control" value={billForm.price_per_mbps} onChange={e => setBillForm({ ...billForm, price_per_mbps: e.target.value })} /></label>
                <label className="block"><span className="form-label">Amount override</span><input type="number" className="form-control" value={billForm.amount} onChange={e => setBillForm({ ...billForm, amount: e.target.value })} placeholder="auto" /></label>
                <label className="block"><span className="form-label">Due date</span><input type="date" className="form-control" value={billForm.due_date} onChange={e => setBillForm({ ...billForm, due_date: e.target.value })} /></label>
                <div className="flex items-end"><button onClick={createBill} disabled={busy === 'bill-create'} className="btn btn-primary w-full"><Plus className="w-4 h-4" />Record bill</button></div>
              </div>
            </div>
          )}

          <div className="card overflow-hidden">
            <div className="card-header"><div className="card-title"><Receipt className="w-4 h-4 text-primary" />Upstream bills</div></div>
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table table-hover text-sm w-full min-w-[900px] mobile-card-table">
                <thead><tr><th>Bill</th><th>Provider</th><th>Period</th><th>Mbps</th><th>Amount</th><th>Paid</th><th>Due</th><th>Status</th><th>Payment</th></tr></thead>
                <tbody>{bills.map((b: any) => (
                  <tr key={b.id}>
                    <td data-label="Bill" className="font-mono text-xs">{b.bill_no}</td><td data-label="Provider">{b.provider_name}</td><td data-label="Period">{dt(b.period_start)} → {dt(b.period_end)}</td>
                    <td data-label="Mbps">{Number(b.mbps)}</td><td data-label="Amount">{money(b.amount)}</td><td data-label="Paid" className="text-success">{money(b.paid_amount)}</td><td data-label="Due" className={Number(b.due_amount || 0) > 0 ? 'text-warning font-semibold' : ''}>{money(b.due_amount)}</td>
                    <td data-label="Status"><Status value={b.status} /></td>
                    <td data-label="Payment">
                      {canWrite && Number(b.due_amount || 0) > 0 && (
                        <div className="flex items-center gap-1">
                          <input type="number" className="form-control !h-8 !w-[100px]" placeholder={String(b.due_amount)} value={upPayForm.billId === b.id ? upPayForm.amount : ''} onChange={e => setUpPayForm({ billId: b.id, amount: e.target.value, method: upPayForm.method, reference: upPayForm.billId === b.id ? upPayForm.reference : '' })} />
                          <input className="form-control !h-8 !w-[150px]" placeholder="Reference *" value={upPayForm.billId === b.id ? upPayForm.reference : ''} onChange={e => setUpPayForm({ billId: b.id, amount: upPayForm.billId === b.id ? upPayForm.amount : '', method: upPayForm.method, reference: e.target.value })} />
                          <button onClick={() => payBill(b.id)} disabled={busy === 'bill-pay-' + b.id} className="btn btn-outline btn-sm">{busy === 'bill-pay-' + b.id ? '…' : 'Pay'}</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}{!bills.length && <tr><td colSpan={9} className="text-center text-muted-foreground py-10">No upstream bills recorded.</td></tr>}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div className="space-y-4">
          <div className="text-xs text-muted-foreground">Bandwidth sources model Internet, FNA, GGC, Baishan, CDN and BDIX lines. Set a default ৳/Mbps rate to speed up client line entry.</div>
          {canWrite && (
            <div className="card p-4 space-y-3">
              <div className="card-title"><Plus className="w-4 h-4 text-primary" />Add source</div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <label className="block"><span className="form-label">Name *</span><input className="form-control" value={sourceForm.name} onChange={e => setSourceForm({ ...sourceForm, name: e.target.value })} /></label>
                <label className="block"><span className="form-label">Kind</span><select className="form-control" value={sourceForm.kind} onChange={e => setSourceForm({ ...sourceForm, kind: e.target.value })}>{['INTERNET', 'FNA', 'GGC', 'BAISHAN', 'CDN', 'BDIX', 'OTHER'].map(k => <option key={k}>{k}</option>)}</select></label>
                <label className="block"><span className="form-label">Default ৳/Mbps</span><input type="number" className="form-control" value={sourceForm.price_per_mbps} onChange={e => setSourceForm({ ...sourceForm, price_per_mbps: e.target.value })} /></label>
                <div className="flex items-end"><button onClick={createSource} disabled={busy === 'source-create'} className="btn btn-primary w-full"><Plus className="w-4 h-4" />Add source</button></div>
              </div>
            </div>
          )}
          <div className="card overflow-hidden">
            <div className="table-wrap overflow-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="table text-sm w-full min-w-[620px] mobile-card-table">
                <thead><tr><th>Source</th><th>Kind</th><th>Default rate</th><th>Status</th><th></th></tr></thead>
                <tbody>{sources.map((s: any) => (
                  <tr key={s.id}>
                    <td data-label="Source" className="font-medium">{s.name}</td><td data-label="Kind">{s.kind}</td>
                    <td data-label="Default rate">
                      {canWrite ? (
                        <div className="flex items-center gap-1">
                          <input type="number" className="form-control !h-8 !w-[120px]" value={sourceEdit[s.id] ?? String(s.price_per_mbps ?? '')} onChange={e => setSourceEdit(prev => ({ ...prev, [s.id]: e.target.value }))} />
                          <button onClick={() => saveSource(s)} disabled={busy === 'source-save-' + s.id || sourceEdit[s.id] === undefined} className="btn btn-outline btn-sm"><Save className="w-3.5 h-3.5" />Save</button>
                        </div>
                      ) : money(s.price_per_mbps)}
                    </td>
                    <td data-label="Status"><Status value={s.is_active ? 'ACTIVE' : 'INACTIVE'} /></td>
                    <td data-label="Actions">{canWrite && <button onClick={() => run('source-toggle-' + s.id, async () => { if (!token) return; await apiFetch<any>(`/api/bw/sources/${s.id}`, { method: 'PUT', body: JSON.stringify({ is_active: !s.is_active }) }, token); await load(); })} className="btn btn-ghost btn-sm">{s.is_active ? 'Disable' : 'Enable'}</button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a = confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}
