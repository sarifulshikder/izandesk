'use client';
import { todayYmd } from '@/lib/timezone';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, downloadAuthenticatedFile } from '@/lib/api';
import { RefreshCw, Plus, Landmark, ArrowDownCircle, ArrowUpCircle, Wallet, Download } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { LiveIndicator } from '@/components/ui/live-indicator';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';
import { useLiveRefresh } from '@/lib/use-live-refresh';

function money(v: any) { const n = Number(v || 0); return `৳${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }

export default function FinancePage() {
  const { token, user } = useAuth();
  const [summary, setSummary] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [txns, setTxns] = useState<any[]>([]);
  const [vouchers, setVouchers] = useState<any[]>([]);
  const [journals, setJournals] = useState<any[]>([]);
  const [recon, setRecon] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const canManage = ['SUPER_ADMIN', 'BILLING_OPERATOR'].includes(String(user?.role));

  const [txnForm, setTxnForm] = useState<any>({ txn_date: todayYmd(), txn_type: 'INCOME', account_id: '', counter_account_id:'', method: 'CASH', amount: '', description: '', reference_type: 'MANUAL', reference_id: '' });
  const [voucherForm, setVoucherForm] = useState<any>({ voucher_type: 'RECEIPT', date: todayYmd(), amount: '', method: 'CASH', narration: '' });
  const [acctExport, setAcctExport] = useState<any>({ from: `${todayYmd().slice(0, 7)}-01`, to: todayYmd(), format: 'csv', company: '', sources: { invoices: true, payments: true, journals: true, vouchers: false } });
  const [acctPreview, setAcctPreview] = useState<any>(null);
  const [acctBusy, setAcctBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<'overview'|'transactions'|'vouchers'|'reconciliation'|'export'>('overview');

  const load = useCallback(async (silent = false) => {
    if (!token) return;
    if (silent) setRefreshing(true); else setLoading(true);
    setErr(null);
    try {
      const [s,a,t,v,j,r] = await Promise.all([
        apiFetch<any>('/api/finance/summary', {}, token),
        apiFetch<any>('/api/finance/accounts', {}, token),
        apiFetch<any>('/api/finance/transactions', {}, token),
        apiFetch<any>('/api/finance/vouchers', {}, token),
        apiFetch<any>('/api/finance/journals', {}, token).catch(()=>({data:[]})),
        apiFetch<any>('/api/finance/reconciliation', {}, token).catch(()=>({data:null})),
      ]);
      setSummary(s); setAccounts(a.data||[]); setTxns(t.data||[]); setVouchers(v.data||[]); setJournals(j.data||[]); setRecon(r.data||null);
      setUpdatedAt(new Date());
    } catch(e:any){ setErr(e.message); } finally { setLoading(false); setRefreshing(false); }
  }, [token]);
  useEffect(()=>{ void load(); }, [load]);
  useLiveRefresh(() => load(true), { intervalMs: 60000, enabled: !!token && !livePaused });

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    if (requested && ['overview','transactions','vouchers','reconciliation','export'].includes(requested)) setTab(requested as any);
  }, []);
  const selectTab = (next: typeof tab) => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      if (next === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch { /* ignore */ }
  };

  const addTxn = async () => { if (!token) return; setErr(null); setMsg(null); try { await apiFetch('/api/finance/transactions', { method:'POST', body: JSON.stringify({ ...txnForm, amount: Number(txnForm.amount), account_id: txnForm.account_id || null, counter_account_id: txnForm.counter_account_id || null }) }, token); setMsg('Transaction recorded (journal auto-posted when debit/credit accounts provided)'); setTxnForm((f:any)=>({ ...f, amount:'', description:'', reference_id:'' })); await load(); } catch(e:any){ setErr(e.message); } };
  const addVoucher = async () => { if (!token) return; setErr(null); setMsg(null); try { await apiFetch('/api/finance/vouchers', { method:'POST', body: JSON.stringify({ ...voucherForm, amount: Number(voucherForm.amount) }) }, token); setMsg('Voucher posted (transaction + journal created)'); setVoucherForm((f:any)=>({ ...f, amount:'', narration:'' })); await load(); } catch(e:any){ setErr(e.message); } };
  const exportCsv = async (path:string, name:string) => {
    try { await downloadAuthenticatedFile(path, name, token); }
    catch (e:any) { setErr(e.message); }
  };

  const acctQuery = (format: string) => {
    const sources = Object.entries(acctExport.sources || {}).filter(([, v]) => v).map(([k]) => k).join(',');
    const qs = new URLSearchParams({ from: acctExport.from, to: acctExport.to, format, sources, company: acctExport.company || '' });
    return qs.toString();
  };
  const previewAccounting = async () => {
    setAcctBusy('preview'); setErr(null); setAcctPreview(null);
    try { const r = await apiFetch<any>(`/api/finance/accounting/export?${acctQuery('json')}`, {}, token); setAcctPreview(r); }
    catch (e:any) { setErr(e.message); } finally { setAcctBusy(null); }
  };
  const downloadAccounting = async () => {
    const fmt = String(acctExport.format || 'csv');
    const ext = fmt === 'tally' ? 'xml' : fmt === 'iif' ? 'iif' : 'csv';
    setAcctBusy('download'); setErr(null);
    try { await downloadAuthenticatedFile(`/api/finance/accounting/export?${acctQuery(fmt)}`, `accounting-${acctExport.from}_${acctExport.to}.${ext}`, token); }
    catch (e:any) { setErr(e.message); } finally { setAcctBusy(null); }
  };

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Finance operations · Ledger & controls"
        icon={<Landmark />}
        title="Finance &amp; Accounts"
        subtitle="Income, expenses, double-entry journals, reconciliation, and Tally/QuickBooks exports. Auto-refreshes every 60 seconds while visible."
        actions={(
          <>
            <LiveIndicator updatedAt={updatedAt} polling={!livePaused} onToggle={() => setLivePaused((v) => !v)} onRefresh={() => void load(true)} refreshing={refreshing} staleAfterMs={180000} />
            <AutomationShortcut compact label="Automation" category="billing" />
            <button onClick={()=>exportCsv('/api/finance/transactions/export.csv','finance-transactions.csv')} className="btn btn-outline"><Download className="w-3.5 h-3.5"/>Txns CSV</button>
            <button onClick={()=>exportCsv('/api/finance/ledger/export.csv','finance-ledger.csv')} className="btn btn-outline"><Download className="w-3.5 h-3.5"/>Ledger CSV</button>
            <button onClick={()=>void load(true)} disabled={loading || refreshing} className="btn btn-outline"><RefreshCw className={`w-3.5 h-3.5 ${loading || refreshing?'animate-spin':''}`}/>Refresh</button>
          </>
        )}
      />
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="page-tabbar" role="tablist" aria-label="Finance sections">
        {([
          ['overview','Overview & Cashflow'],
          ['transactions','Transactions'],
          ['vouchers','Vouchers & Journals'],
          ['reconciliation','Reconciliation'],
          ['export','Tally / QuickBooks Export'],
        ] as const).map(([k,l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab===k} className={`page-tab ${tab===k?'active':''}`} onClick={()=>selectTab(k)}>{l}</button>
        ))}
      </div>

      <div className="stat-grid">
        <Card label="Income" value={money(summary?.totals?.income)} tone="success" icon={ArrowUpCircle} />
        <Card label="Expense" value={money(summary?.totals?.expense)} tone="danger" icon={ArrowDownCircle} />
        <Card label="Net" value={money(summary?.totals?.net)} tone="primary" icon={Wallet} />
        <Card label="Outstanding Dues" value={money(summary?.dues?.outstanding)} sub={`${summary?.dues?.due_invoices||0} due invoices`} tone="warning" icon={Landmark} />
      </div>

      {(tab === 'overview') && (
        <div className="card p-4">
          <h2 className="card-title mb-3">Cashflow snapshot (recent transactions)</h2>
          <div className="flex items-end gap-2 h-28">
            {(() => {
              const byDay: Record<string, { income: number; expense: number }> = {};
              for (const t of txns.slice(0, 120)) {
                const d = String(t.txn_date || '').slice(0,10) || 'unknown';
                byDay[d] ||= { income: 0, expense: 0 };
                const amt = Number(t.amount || 0);
                if (['INCOME','COLLECTION'].includes(String(t.txn_type))) byDay[d].income += amt; else byDay[d].expense += amt;
              }
              const entries = Object.entries(byDay).sort(([a],[b]) => a.localeCompare(b)).slice(-14);
              const max = Math.max(1, ...entries.map(([,v]) => Math.max(v.income, v.expense)));
              if (!entries.length) return <div className="text-sm text-muted-foreground">No transaction data yet.</div>;
              return entries.map(([d,v]) => (
                <div key={d} className="flex-1 flex flex-col items-center gap-1">
                  <div className="w-full flex items-end gap-0.5 h-20">
                    <div className="flex-1 bg-success/70 rounded-sm" style={{ height: `${Math.max(2, (v.income/max)*72)}px` }} title={`Income ${v.income}`} />
                    <div className="flex-1 bg-danger/60 rounded-sm" style={{ height: `${Math.max(2, (v.expense/max)*72)}px` }} title={`Expense ${v.expense}`} />
                  </div>
                  <div className="text-[9px] text-muted-foreground">{d.slice(5)}</div>
                </div>
              ));
            })()}
          </div>
          <div className="text-[11px] text-muted-foreground mt-2">Green = income/collection, red = expense (last 14 active days).</div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-2 space-y-3.5">
          {(tab === 'overview' || tab === 'transactions') && <Panel title="Transactions">
            <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Type</th><th className="px-2 py-1.5">Account</th><th className="px-2 py-1.5">Method</th><th className="px-2 py-1.5">Amount</th><th className="px-2 py-1.5">Description</th></tr></thead>
              <tbody>{txns.map(t=>(<tr key={t.id} className="border-b border-border/50"><td data-label="Date" className="px-2 py-1.5 text-[11px] whitespace-nowrap">{String(t.txn_date).slice(0,10)}</td><td data-label="Type" className="px-2 py-1.5 text-[11px]"><span className={`badge ${['INCOME','COLLECTION'].includes(t.txn_type)?'badge-success':'badge-danger'}`}>{t.txn_type}</span></td><td data-label="Account" className="px-2 py-1.5 text-[11px]">{t.account_name||'-'}</td><td data-label="Method" className="px-2 py-1.5 text-[11px]">{t.method||'-'}</td><td data-label="Amount" className="px-2 py-1.5 text-[11px] font-semibold tabular-nums">{money(t.amount)}</td><td data-label="Description" className="px-2 py-1.5 text-[11px] text-muted-foreground truncate max-w-[260px]" title={t.description||''}>{t.description||t.reference_id||'-'}</td></tr>))}{!txns.length && <tr><td colSpan={6} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No transactions yet.</td></tr>}</tbody>
            </table>
          </Panel>}
          {(tab === 'overview' || tab === 'vouchers') && <Panel title="Journal Entries (Double-entry-lite)">
            <div className="space-y-3">{journals.slice(0,30).map((j:any)=>(<div key={j.id} className="card card-body-sm"><div className="flex flex-wrap items-center justify-between gap-2 text-xs"><div><b>{j.entry_no}</b> • {String(j.entry_date).slice(0,10)} • {j.source_type||'MANUAL'} {j.source_id||''}</div><div className="text-muted-foreground">{j.description||''}</div></div><table className="table table-hover mt-2 mobile-card-table"><tbody>{(j.lines||[]).map((l:any,i:number)=>(<tr key={i} className="border-t border-border/40"><td data-label="Account" className="px-3 py-2 text-[11px]">{l.account_code} {l.account_name||''}</td><td data-label="Debit" className="px-3 py-2 text-[11px] text-right tabular-nums">{Number(l.debit)>0?money(l.debit):''}</td><td data-label="Credit" className="px-3 py-2 text-[11px] text-right tabular-nums">{Number(l.credit)>0?money(l.credit):''}</td></tr>))}</tbody></table></div>))}{!journals.length && <div className="py-6 text-center text-muted-foreground text-sm">No journal entries yet (post vouchers or transactions with debit/credit accounts).</div>}</div>
          </Panel>}
          {(tab === 'overview' || tab === 'vouchers') && <Panel title="Vouchers">
            <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">No</th><th className="px-2 py-1.5">Type</th><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Amount</th><th className="px-2 py-1.5">Narration</th></tr></thead>
              <tbody>{vouchers.map(v=>(<tr key={v.id} className="border-b border-border/50"><td data-label="Voucher" className="px-2 py-1.5 text-[11px] font-mono">{v.voucher_no}</td><td data-label="Type" className="px-2 py-1.5 text-[11px]">{v.voucher_type}</td><td data-label="Date" className="px-2 py-1.5 text-[11px]">{String(v.date).slice(0,10)}</td><td data-label="Amount" className="px-2 py-1.5 text-[11px] font-semibold tabular-nums">{money(v.amount)}</td><td data-label="Narration" className="px-2 py-1.5 text-[11px] text-muted-foreground">{v.narration||'-'}</td></tr>))}{!vouchers.length && <tr><td colSpan={5} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No vouchers.</td></tr>}</tbody>
            </table>
          </Panel>}
        </div>

        <div className="space-y-3">
          {(tab === 'overview' || tab === 'reconciliation') && <div className="card p-4 space-y-3">
            <h2 className="card-title">Reconciliation</h2>
            <div className="text-sm space-y-1"><div className="flex justify-between"><span className="text-muted-foreground">Completed payments</span><span className="font-semibold">{money(recon?.completed_payments?.completed)} ({recon?.completed_payments?.count||0})</span></div><div className="flex justify-between"><span className="text-muted-foreground">Finance collections</span><span className="font-semibold">{money(recon?.finance_collections?.collected)} ({recon?.finance_collections?.count||0})</span></div><div className="flex justify-between"><span className="text-muted-foreground">Unmatched completed</span><span className={`font-semibold ${(recon?.unmatched_completed_payments?.length||0)>0?'text-warning tabular-nums':''}`}>{recon?.unmatched_completed_payments?.length||0}</span></div></div>
            {!!(recon?.unmatched_completed_payments?.length) && <div className="text-xs text-muted-foreground max-h-28 overflow-auto">Unmatched refs: {(recon.unmatched_completed_payments||[]).slice(0,10).map((p:any)=>p.payment_ref).join(', ')}</div>}
          </div>}

          {(tab === 'overview' || tab === 'export') && <div className="card p-4 space-y-3">
            <h2 className="card-title flex items-center gap-2"><Download className="w-4 h-4 text-primary"/>Accounting Export</h2>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <input type="date" className="form-control" value={acctExport.from} onChange={e=>setAcctExport({...acctExport, from:e.target.value})} />
              <input type="date" className="form-control" value={acctExport.to} onChange={e=>setAcctExport({...acctExport, to:e.target.value})} />
              <select className="form-select" value={acctExport.format} onChange={e=>setAcctExport({...acctExport, format:e.target.value})}>
                <option value="csv">CSV (universal)</option>
                <option value="tally">Tally XML</option>
                <option value="iif">QuickBooks IIF</option>
              </select>
              <input className="form-control" placeholder="Tally company (optional)" value={acctExport.company} onChange={e=>setAcctExport({...acctExport, company:e.target.value})} />
            </div>
            <div className="flex flex-wrap gap-3 text-xs">
              {['invoices','payments','journals','vouchers'].map(k => (
                <label key={k} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!acctExport.sources[k]} onChange={e=>setAcctExport({...acctExport, sources:{...acctExport.sources,[k]:e.target.checked}})} />
                  {k}
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <button onClick={previewAccounting} disabled={acctBusy==='preview'} className="btn btn-outline btn-sm flex-1">{acctBusy==='preview'?'Checking…':'Preview'}</button>
              <button onClick={downloadAccounting} disabled={acctBusy==='download'} className="btn btn-primary btn-sm flex-1"><Download className="w-3.5 h-3.5"/>{acctBusy==='download'?'Exporting…':'Download'}</button>
            </div>
            {acctPreview?.summary && (
              <div className="text-xs space-y-1 rounded-lg border border-border bg-muted/20 p-2">
                <div className="flex justify-between"><span>Vouchers / lines</span><span className="font-semibold">{acctPreview.summary.vouchers} / {acctPreview.summary.lines}</span></div>
                <div className="flex justify-between"><span>Debit / Credit</span><span className="font-semibold tabular-nums">{money(acctPreview.summary.debit_total)} / {money(acctPreview.summary.credit_total)}</span></div>
                <div className="flex justify-between"><span>Balanced</span><span className={`font-semibold ${acctPreview.summary.balanced?'text-success':'text-danger'}`}>{acctPreview.summary.balanced?'Yes':'No'}</span></div>
                {Object.entries(acctPreview.summary.by_type||{}).map(([k,v]:any)=>(<div key={k} className="flex justify-between text-muted-foreground"><span>{k}</span><span>{v.count} · {money(v.amount)}</span></div>))}
              </div>
            )}
            <div className="text-[11px] text-muted-foreground">Invoices become sales vouchers, completed payments become receipts, and journal entries become journals. Journals auto-created from payments/vouchers are de-duplicated.</div>
          </div>}

          {(tab === 'overview' || tab === 'transactions') && <div className="card p-4 space-y-3">
            <h2 className="card-title flex items-center gap-2"><Plus className="w-4 h-4 text-primary"/>Record Transaction</h2>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <input type="date" className="form-control" value={txnForm.txn_date} onChange={e=>setTxnForm({...txnForm,txn_date:e.target.value})} />
              <select className="form-select" value={txnForm.txn_type} onChange={e=>setTxnForm({...txnForm,txn_type:e.target.value})}>{['INCOME','EXPENSE','COLLECTION','PAYMENT','TRANSFER','ADJUSTMENT'].map(x=><option key={x} value={x}>{x}</option>)}</select>
              <select className="form-select" value={txnForm.account_id} onChange={e=>setTxnForm({...txnForm,account_id:e.target.value})}><option value="">Debit/Account</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.code?`${a.code} - `:''}{a.name}</option>)}</select>
              <select className="form-select" value={txnForm.counter_account_id} onChange={e=>setTxnForm({...txnForm,counter_account_id:e.target.value})}><option value="">Credit/Counter</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.code?`${a.code} - `:''}{a.name}</option>)}</select>
              <select className="form-select" value={txnForm.method} onChange={e=>setTxnForm({...txnForm,method:e.target.value})}>{['CASH','BANK','BKASH','NAGAD','ROCKET','CARD','OTHER'].map(x=><option key={x} value={x}>{x}</option>)}</select>
              <input type="number" placeholder="Amount" className="form-control" value={txnForm.amount} onChange={e=>setTxnForm({...txnForm,amount:e.target.value})} />
              <input placeholder="Description" className="form-control col-span-2" value={txnForm.description} onChange={e=>setTxnForm({...txnForm,description:e.target.value})} />
            </div>
            <button onClick={addTxn} disabled={!canManage || !txnForm.amount} className="btn btn-primary w-full">Save Transaction</button>
          </div>}

          {(tab === 'overview' || tab === 'vouchers') && <div className="card p-4 space-y-3">
            <h2 className="card-title">Post Voucher</h2>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <select className="form-select" value={voucherForm.voucher_type} onChange={e=>setVoucherForm({...voucherForm,voucher_type:e.target.value})}>{['RECEIPT','PAYMENT','JOURNAL'].map(x=><option key={x} value={x}>{x}</option>)}</select>
              <input type="date" className="form-control" value={voucherForm.date} onChange={e=>setVoucherForm({...voucherForm,date:e.target.value})} />
              <select className="form-select" value={voucherForm.method} onChange={e=>setVoucherForm({...voucherForm,method:e.target.value})}>{['CASH','BANK','BKASH','NAGAD','ROCKET','OTHER'].map(x=><option key={x} value={x}>{x}</option>)}</select>
              <input type="number" placeholder="Amount" className="form-control" value={voucherForm.amount} onChange={e=>setVoucherForm({...voucherForm,amount:e.target.value})} />
              <input placeholder="Narration" className="form-control col-span-2" value={voucherForm.narration} onChange={e=>setVoucherForm({...voucherForm,narration:e.target.value})} />
            </div>
            <button onClick={addVoucher} disabled={!canManage || !voucherForm.amount} className="btn btn-outline w-full">Post Voucher</button>
          </div>}

          {(tab === 'overview' || tab === 'reconciliation' || tab === 'export') && <div className="card p-3">
            <h2 className="card-title mb-2">Accounts & Balances</h2>
            <div className="space-y-1 max-h-56 overflow-auto text-xs">
              {accounts.map(a=>(<div key={a.id} className="flex items-center justify-between p-2 rounded-lg bg-muted/30 gap-2"><span className="truncate"><span className="text-muted-foreground">{a.code}</span> {a.name}</span><span className="text-muted-foreground whitespace-nowrap">{a.type} • {money(a.balance)}</span></div>))}
              {!accounts.length && <div className="text-muted-foreground">No accounts.</div>}
            </div>
          </div>}
        </div>
      </div>
    </div>
  );
}

function Panel({title,children}:any){ return <div className="card p-3"><h2 className="card-title mb-3">{title}</h2><div className="table-wrap overflow-auto max-h-[360px]" tabIndex={0} role="region" aria-label="Scrollable table">{children}</div></div>; }
function Card({ label, value, sub, tone = 'primary', icon: Icon }: any) { return (<div className={`dash-stat dash-stat-${tone}`}><span className="dash-stat-icon"><Icon /></span><span className="dash-stat-body"><span className="dash-stat-label">{label}</span><span className="dash-stat-value">{value}</span>{sub && <span className="dash-stat-hint">{sub}</span>}</span></div>); }
