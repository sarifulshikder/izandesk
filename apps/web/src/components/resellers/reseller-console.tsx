'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { displayDateTime } from '@/lib/timezone';
import { RefreshCw, Wallet, Users, ArrowUpRight, ArrowDownLeft, Building2, CreditCard, BadgePercent, Globe, ArrowLeftRight, ScrollText } from 'lucide-react';

type AnyObj = Record<string, any>;
const money = (v:any) => `৳${Number(v||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;

export function ResellerConsole({ mode }: { mode: 'wallet' | 'renew' }) {
  const { token, user } = useAuth();
  const [resellers, setResellers] = useState<AnyObj[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [detail, setDetail] = useState<AnyObj|null>(null);
  const [wallet, setWallet] = useState<AnyObj|null>(null);
  const [subs, setSubs] = useState<AnyObj[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string|null>(null);
  const [err, setErr] = useState<string|null>(null);
  const [rechargeAmount, setRechargeAmount] = useState('');
  const [renewSubId, setRenewSubId] = useState('');
  const [renewMsg, setRenewMsg] = useState<string|null>(null);
  const [statement, setStatement] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [transferForm, setTransferForm] = useState({ to_reseller_id:'', amount:'', note:'' });

  const isReseller = user?.role === 'RESELLER';

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true); setErr(null);
    try {
      const r = await apiFetch<any>('/api/resellers', {}, token);
      const list = r.data || [];
      setResellers(list);
      const id = selectedId || list[0]?.id || '';
      if (id) {
        setSelectedId(id);
        const [d, w, s] = await Promise.all([
          apiFetch<any>(`/api/resellers/${id}`, {}, token).catch(()=>({data:null})),
          apiFetch<any>(`/api/resellers/${id}/wallet`, {}, token).catch(()=>({data:null})),
          apiFetch<any>(`/api/resellers/${id}/subscribers`, {}, token).catch(()=>({data:[]})),
        ]);
        setDetail(d.data); setWallet(w.data); setSubs(s.data || []);
        if (mode === 'wallet') {
          const [st, tr] = await Promise.all([
            apiFetch<any>(`/api/resellers/${id}/wallet/statement`, {}, token).catch(()=>({data:[]})),
            apiFetch<any>(`/api/resellers/wallet-transfers`, {}, token).catch(()=>({data:[]})),
          ]);
          setStatement(st.data || []);
          setTransfers((tr.data || []).filter((t:any)=> t.from_reseller_id===id || t.to_reseller_id===id));
        }
      } else { setDetail(null); setWallet(null); setSubs([]); setStatement([]); setTransfers([]); }
    } catch(e:any){ setErr(e.message); } finally { setLoading(false); }
  }, [token, selectedId, mode]);

  useEffect(()=>{ load(); }, [load]);

  const recharge = async () => {
    if (!token || !selectedId) return;
    const amount = Number(rechargeAmount);
    if (!(amount > 0)) { setErr('Enter a valid recharge amount'); return; }
    setErr(null); setMsg(null);
    try {
      const r = await apiFetch<any>(`/api/resellers/${selectedId}/wallet/recharge`, { method:'POST', body: JSON.stringify({ amount, description: 'Manual wallet recharge' }) }, token);
      setMsg(`Wallet recharged ${money(amount)}. New balance: ${money(r.balance)}`);
      setRechargeAmount('');
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const renew = async () => {
    if (!token || !selectedId || !renewSubId) return;
    setErr(null); setRenewMsg(null);
    try {
      const r = await apiFetch<any>(`/api/resellers/${selectedId}/renew-subscriber`, { method:'POST', body: JSON.stringify({ subscriber_id: renewSubId }) }, token);
      setRenewMsg(`Renewed subscriber using reseller credit. Charged ${money(r.charged)} (retail ${money(r.retail)}, margin ${r.margin_percent}%). Wallet balance: ${money(r.balance)}. New expiry: ${displayDateTime(r.subscriber?.expiry_at || r.subscriber?.expiry_date)}.`);
      setRenewSubId('');
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const submitTransfer = async () => {
    if (!token || !selectedId || !transferForm.to_reseller_id) { setErr('Select the recipient reseller'); return; }
    const amount = Number(transferForm.amount);
    if (!(amount > 0)) { setErr('Enter a valid transfer amount'); return; }
    setErr(null); setMsg(null);
    try {
      await apiFetch<any>('/api/resellers/wallet-transfers', { method:'POST', body: JSON.stringify({ from_reseller_id: selectedId, to_reseller_id: transferForm.to_reseller_id, amount, note: transferForm.note || null }) }, token);
      setMsg(`Transfer of ${money(amount)} requested. It moves only after admin approval.`);
      setTransferForm({ to_reseller_id:'', amount:'', note:'' });
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const decideTransfer = async (tid: string, approve: boolean) => {
    if (!token) return;
    setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/resellers/wallet-transfers/${tid}/${approve ? 'approve' : 'reject'}`, { method:'POST' }, token);
      setMsg(approve ? 'Transfer approved and wallet balances updated.' : 'Transfer rejected.');
      await load();
    } catch(e:any){ setErr(e.message); }
  };

  const isAdminLike = ['SUPER_ADMIN','BILLING_OPERATOR'].includes(String(user?.role || ''));

  const selected = detail || resellers.find(r=>r.id===selectedId) || null;
  const title = mode === 'wallet' ? 'Wallet & Recharge' : 'Renew Subscriber';
  const subtitle = mode === 'wallet'
    ? 'Manage prepaid reseller wallet balance, recharge, and transaction ledger.'
    : 'Renew subscribers using reseller wallet credit with wholesale margin auto-deduction.';

  return (
    <div className="space-y-3.5">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Partner network · {mode === 'wallet' ? 'Wallet operations' : 'Renewals'}</span>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        <div className="page-actions">
          <button onClick={load} className="btn btn-outline"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}/>Refresh</button>
        </div>
      </div>
      {err && <div className="alert alert-danger">{err}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}
      {renewMsg && <div className="alert alert-primary">{renewMsg}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="space-y-4">
          {!isReseller && <div className="card p-4">
            <h2 className="font-bold mb-3 flex items-center gap-2"><Building2 className="w-4 h-4 text-primary"/>Resellers</h2>
            <div className="space-y-2 max-h-[420px] overflow-auto">
              {resellers.map(r => (
                <button key={r.id} onClick={()=>setSelectedId(r.id)} className={`w-full text-left p-3 rounded-xl border ${selectedId===r.id?'border-primary bg-primary/10':'border-border bg-muted/20 hover:bg-muted/40'}`}>
                  <div className="flex items-center justify-between gap-2"><div className="font-semibold text-sm">{r.name}</div><span className="text-[10px] px-2 py-0.5 rounded-full border border-border">{r.tier}</span></div>
                  <div className="text-xs text-muted-foreground mt-1">{r.company_name || r.code} • {r.subdomain ? `${r.subdomain}.` : 'no subdomain'} • {r.subscriber_count || 0} subs</div>
                  <div className="text-xs mt-1 font-semibold text-success">Wallet: {money(r.wallet_balance)}</div>
                </button>
              ))}
              {!resellers.length && <div className="text-sm text-muted-foreground">No resellers found.</div>}
            </div>
          </div>}
        </div>

        <div className="xl:col-span-2 space-y-4">
          {selected ? <>
            <div className="stat-grid">
              <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><Wallet /></span><span className="dash-stat-body"><span className="dash-stat-label">Wallet Balance</span><span className="dash-stat-value">{money(selected.wallet_balance ?? wallet?.balance)}</span></span></div>
              <div className="dash-stat dash-stat-primary"><span className="dash-stat-icon"><Users /></span><span className="dash-stat-body"><span className="dash-stat-label">Subscribers</span><span className="dash-stat-value">{selected.subscriber_count ?? subs.length}</span></span></div>
              <div className="dash-stat dash-stat-purple"><span className="dash-stat-icon"><BadgePercent /></span><span className="dash-stat-body"><span className="dash-stat-label">Buying Margin</span><span className="dash-stat-value">{Number(selected.buying_margin_percent||0)}%</span></span></div>
              <div className="dash-stat dash-stat-info"><span className="dash-stat-icon"><Globe /></span><span className="dash-stat-body"><span className="dash-stat-label">Portal</span><span className="dash-stat-value !text-[13px] truncate">{selected.subdomain ? `${selected.subdomain}.` : (selected.custom_domain || 'Not configured')}</span></span></div>
            </div>

            {mode === 'wallet' && !isReseller && (
              <div className="grid grid-cols-1 gap-4">
                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><ArrowUpRight className="w-4 h-4 text-success"/>Wallet Recharge</h2>
                  <p className="text-xs text-muted-foreground">Recharge prepaid reseller wallet balance (manual/admin or reseller self-recharge flow).</p>
                  <div className="flex gap-2">
                    <input className="form-control flex-1" type="number" placeholder="Amount (BDT)" value={rechargeAmount} onChange={e=>setRechargeAmount(e.target.value)} />
                    <button onClick={recharge} className="btn btn-primary">Recharge</button>
                  </div>
                </div>
                <div className="card p-4">
                  <h2 className="font-bold mb-3 flex items-center gap-2"><ArrowDownLeft className="w-4 h-4 text-primary"/>Wallet Transactions</h2>
                  <div className="overflow-auto max-h-[360px]">
                    <table className="table table-hover text-xs"><thead className="text-muted-foreground uppercase sticky top-0 bg-card"><tr className="border-b border-border"><th className="text-left py-2 px-2">Time</th><th className="text-left py-2 px-2">Type</th><th className="text-left py-2 px-2">Amount</th><th className="text-left py-2 px-2">Balance</th></tr></thead>
                      <tbody>{(wallet?.transactions||[]).map((t:any)=>(
                        <tr key={t.id} className="border-b border-border/50"><td className="py-2 px-2 text-muted-foreground">{t.created_at ? new Date(t.created_at).toLocaleString() : '-'}</td><td className="py-2 px-2"><div className="font-medium">{t.type}</div><div className="text-muted-foreground truncate max-w-[260px]">{t.description}</div></td><td className={`py-2 px-2 font-semibold ${t.direction==='CREDIT'?'text-success':'text-danger'}`}>{t.direction==='CREDIT'?'+':'-'}{money(t.amount)}</td><td className="py-2 px-2">{money(t.balance_after)}</td></tr>
                      ))}{!(wallet?.transactions||[]).length && <tr><td colSpan={4} className="py-6 text-center text-muted-foreground">No wallet transactions yet.</td></tr>}</tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {mode === 'wallet' && (
              <>
                <div className="card p-4">
                  <h2 className="font-bold mb-3 flex items-center gap-2"><ScrollText className="w-4 h-4 text-primary"/>Wallet Statement</h2>
                  <div className="overflow-auto max-h-[300px]">
                    <table className="table table-hover text-xs"><thead className="text-muted-foreground uppercase sticky top-0 bg-card"><tr className="border-b border-border"><th className="text-left py-2 px-2">Date</th><th className="text-left py-2 px-2">Type</th><th className="text-left py-2 px-2">Description</th><th className="text-right py-2 px-2">Amount</th><th className="text-right py-2 px-2">Balance</th></tr></thead>
                      <tbody>{[...statement].reverse().map((t:any)=>(
                        <tr key={t.id} className="border-b border-border/50"><td className="py-2 px-2 text-muted-foreground whitespace-nowrap">{t.created_at ? new Date(t.created_at).toLocaleString() : '-'}</td><td className="py-2 px-2 font-medium">{t.type}</td><td className="py-2 px-2 text-muted-foreground max-w-[300px] truncate" title={t.description||''}>{t.description || '-'}</td><td className={`py-2 px-2 text-right font-semibold ${t.direction==='CREDIT'?'text-success':'text-danger'}`}>{t.direction==='CREDIT'?'+':'-'}{money(t.amount)}</td><td className="py-2 px-2 text-right">{money(t.balance_after)}</td></tr>
                      ))}{!statement.length && <tr><td colSpan={5} className="py-6 text-center text-muted-foreground">No statement entries yet.</td></tr>}</tbody>
                    </table>
                  </div>
                </div>

                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><ArrowLeftRight className="w-4 h-4 text-primary"/>Wallet Transfers (Settlement)</h2>
                  <p className="text-xs text-muted-foreground">Move wallet balance to another reseller. The transfer is created PENDING and money moves only when a Super Admin / Billing Operator approves it.{selected?.auto_renew_enabled ? ` Auto-renew is ON for this reseller (within ${Number(selected.auto_renew_days_before || 0)} day(s) of expiry${Number(selected.allowed_renew_days || 0) > 0 ? `, max ${Number(selected.allowed_renew_days)}d` : ''}).` : ''}{selected?.sms_balance_enabled ? ` SMS balance: ${money(selected.sms_balance)} at ${money(selected.sms_unit_price)}/SMS.` : ''}</p>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-end">
                    <label className="block"><div className="form-label">To reseller</div>
                      <select className="form-select w-full" value={transferForm.to_reseller_id} onChange={e=>setTransferForm({...transferForm,to_reseller_id:e.target.value})}>
                        <option value="">Select recipient…</option>
                        {resellers.filter(r=>r.id!==selectedId).map(r=><option key={r.id} value={r.id}>{r.name} ({r.code})</option>)}
                      </select>
                    </label>
                    <label className="block"><div className="form-label">Amount (BDT)</div><input className="form-control" type="number" value={transferForm.amount} onChange={e=>setTransferForm({...transferForm,amount:e.target.value})} /></label>
                    <label className="block"><div className="form-label">Note</div><input className="form-control" value={transferForm.note} onChange={e=>setTransferForm({...transferForm,note:e.target.value})} placeholder="Optional" /></label>
                    <button onClick={submitTransfer} disabled={!transferForm.to_reseller_id || !(Number(transferForm.amount) > 0)} className="btn btn-primary w-full">Request Transfer</button>
                  </div>
                  <div className="overflow-auto max-h-[260px]">
                    <table className="table table-hover text-xs"><thead className="text-muted-foreground uppercase sticky top-0 bg-card"><tr className="border-b border-border"><th className="text-left py-2 px-2">Date</th><th className="text-left py-2 px-2">From → To</th><th className="text-right py-2 px-2">Amount</th><th className="text-left py-2 px-2">Status</th><th className="text-left py-2 px-2"></th></tr></thead>
                      <tbody>{transfers.map((t:any)=>(
                        <tr key={t.id} className="border-b border-border/50"><td className="py-2 px-2 text-muted-foreground whitespace-nowrap">{t.created_at ? new Date(t.created_at).toLocaleString() : '-'}</td><td className="py-2 px-2">{t.from_name} → {t.to_name}<div className="text-muted-foreground">{t.note || ''}</div></td><td className="py-2 px-2 text-right font-semibold">{money(t.amount)}</td><td className="py-2 px-2"><span className={`badge ${t.status==='APPROVED'?'badge-success':t.status==='REJECTED'?'badge-danger':'badge-warning'}`}>{t.status}</span></td><td className="py-2 px-2">{isAdminLike && t.status==='PENDING' && <span className="flex gap-1"><button onClick={()=>decideTransfer(t.id,true)} className="btn btn-success btn-sm">Approve</button><button onClick={()=>decideTransfer(t.id,false)} className="btn btn-outline btn-sm">Reject</button></span>}</td></tr>
                      ))}{!transfers.length && <tr><td colSpan={5} className="py-6 text-center text-muted-foreground">No transfers yet.</td></tr>}</tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {mode === 'renew' && (
              <>
                <div className="card p-4 space-y-3">
                  <h2 className="font-bold flex items-center gap-2"><CreditCard className="w-4 h-4 text-primary"/>Renew Subscriber (Auto-deduct Wallet)</h2>
                  <p className="text-xs text-muted-foreground">Renew a subscriber using reseller credit. Wholesale charge = retail monthly bill minus buying margin; deducted from wallet and recorded as payment/transaction.</p>
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-end">
                    <label className="block lg:col-span-2">
                      <div className="text-xs text-muted-foreground mb-1">Subscriber</div>
                      <select className="form-select w-full" value={renewSubId} onChange={e=>setRenewSubId(e.target.value)}>
                        <option value="">Select subscriber...</option>
                        {subs.map(s => <option key={s.id} value={s.id}>{s.client_code || s.username} — {s.full_name} (Due {money(s.current_due)} • Bill {money(s.monthly_bill)})</option>)}
                      </select>
                    </label>
                    <button onClick={renew} disabled={!renewSubId} className="btn btn-primary w-full">Renew with Reseller Credit</button>
                  </div>
                  {renewSubId && (() => {
                    const s = subs.find(x=>x.id===renewSubId);
                    if (!s) return null;
                    const retail = Number(s.monthly_bill||0);
                    const margin = Number(selected.buying_margin_percent||0);
                    const wholesale = +(retail * (1 - margin/100)).toFixed(2);
                    return <div className="text-xs p-3 rounded-xl border border-border bg-muted/20">Estimated charge: <b>{money(wholesale || retail)}</b> (retail {money(retail)}, margin {margin}%). Wallet after: <b>{money(Number(selected.wallet_balance ?? wallet?.balance ?? 0) - (wholesale || retail))}</b></div>;
                  })()}
                </div>
                <div className="card p-4">
                  <h2 className="font-bold mb-3 flex items-center gap-2"><Users className="w-4 h-4 text-primary"/>Reseller Subscribers</h2>
                  <div className="overflow-auto max-h-[360px]">
                    <table className="table table-hover text-xs"><thead className="text-muted-foreground uppercase sticky top-0 bg-card"><tr className="border-b border-border"><th className="text-left py-2 px-2">Subscriber</th><th className="text-left py-2 px-2">Package</th><th className="text-left py-2 px-2">Due</th><th className="text-left py-2 px-2">Status</th></tr></thead>
                      <tbody>{subs.map(s=>(
                        <tr key={s.id} className="border-b border-border/50 cursor-pointer hover:bg-muted/30" onClick={()=> setRenewSubId(s.id)}><td className="py-2 px-2"><div className="font-medium">{s.full_name}</div><div className="text-muted-foreground font-mono">{s.client_code||s.username}</div></td><td className="py-2 px-2">{s.package_name||'-'}<div className="text-muted-foreground">{money(s.monthly_bill)}</div></td><td className="py-2 px-2 font-semibold text-warning">{money(s.current_due)}</td><td className="py-2 px-2"><span className="px-2 py-0.5 rounded-full border border-border">{s.status}</span></td></tr>
                      ))}{!subs.length && <tr><td colSpan={4} className="py-6 text-center text-muted-foreground">No subscribers assigned to this reseller yet.</td></tr>}</tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </> : <div className="p-4"><div className="empty-panel">
            <span className="empty-panel-icon"><Building2 className="w-5 h-5" /></span>
            <div>
              <div className="text-sm font-semibold text-foreground">No reseller selected</div>
              <p className="text-[11px] text-muted-foreground mt-1 max-w-[260px]">Choose a reseller from the list to view their wallet, subscribers and renewal options.</p>
            </div>
          </div></div>}
        </div>
      </div>
    </div>
  );
}
