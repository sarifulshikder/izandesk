'use client';
import { todayYmd } from '@/lib/timezone';

import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { RefreshCw, Plus, ShoppingCart } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

function money(v:any){ const n=Number(v||0); return `৳${n.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`; }

export default function ProcurementPage() {
  const { token, user } = useAuth();
  const [vendors, setVendors] = useState<any[]>([]);
  const [purchases, setPurchases] = useState<any[]>([]);
  const [assets, setAssets] = useState<any[]>([]);
  const [err, setErr] = useState<string|null>(null);
  const [msg, setMsg] = useState<string|null>(null);
  const [loading, setLoading] = useState(false);
  const canManage = ['SUPER_ADMIN','BILLING_OPERATOR'].includes(String(user?.role));
  const isAdmin = String(user?.role)==='SUPER_ADMIN';
  const [vendor, setVendor] = useState<any>({ name:'', company_name:'', phone:'', email:'', category:'' });
  const [purchase, setPurchase] = useState<any>({ vendor_id:'', purchase_date: todayYmd(), notes:'', items:[{ item_name:'', qty:1, unit_cost:'' }] });
  const [asset, setAsset] = useState<any>({ name:'', category:'', cost:'', location:'', status:'ACTIVE', depreciation_rate:'' });
  const [depPeriod, setDepPeriod] = useState(new Date().toISOString().slice(0,7));

  const load = useCallback(async () => {
    if(!token) return; setLoading(true); setErr(null);
    try {
      const [v,p,a] = await Promise.all([
        apiFetch<any>('/api/procurement/vendors', {}, token),
        apiFetch<any>('/api/procurement/purchases', {}, token),
        apiFetch<any>('/api/procurement/assets', {}, token),
      ]);
      setVendors(v.data||[]); setPurchases(p.data||[]); setAssets(a.data||[]);
    } catch(e:any){ setErr(e.message); } finally { setLoading(false); }
  }, [token]);
  useEffect(()=>{ load(); }, [load]);

  const addVendor = async () => { if(!token) return; setErr(null); try { await apiFetch('/api/procurement/vendors',{method:'POST',body:JSON.stringify(vendor)},token); setMsg('Vendor added'); setVendor({name:'',company_name:'',phone:'',email:'',category:''}); await load(); } catch(e:any){ setErr(e.message);} };
  const addPurchase = async () => { if(!token) return; setErr(null); try { const items = (purchase.items||[]).filter((it:any)=>String(it.item_name||'').trim()).map((it:any)=>({ item_name: it.item_name||'Item', qty:Number(it.qty||1), unit_cost:Number(it.unit_cost||0) })); if (!items.length) throw new Error('Add at least one purchase line item.'); await apiFetch('/api/procurement/purchases',{method:'POST',body:JSON.stringify({ vendor_id: purchase.vendor_id||null, purchase_date: purchase.purchase_date, notes: purchase.notes, items })},token); setMsg('Purchase created'); setPurchase({ vendor_id:'', purchase_date: todayYmd(), notes:'', items:[{ item_name:'', qty:1, unit_cost:'' }] }); await load(); } catch(e:any){ setErr(e.message);} };
  const receive = async (id:string) => { if(!token) return; setErr(null); try { await apiFetch(`/api/procurement/purchases/${id}/receive`,{method:'POST'},token); setMsg('Purchase received (stock-in attempted for linked inventory items, expense recorded)'); await load(); } catch(e:any){ setErr(e.message);} };
  const addAsset = async () => { if(!token) return; setErr(null); try { await apiFetch('/api/procurement/assets',{method:'POST',body:JSON.stringify({ ...asset, cost:Number(asset.cost||0), depreciation_rate: asset.depreciation_rate===''?0:Number(asset.depreciation_rate) })},token); setMsg('Asset added'); setAsset({ name:'', category:'', cost:'', location:'', status:'ACTIVE', depreciation_rate:'' }); await load(); } catch(e:any){ setErr(e.message);} };
  const runDep = async () => { if(!token) return; setErr(null); try { const r=await apiFetch<any>('/api/procurement/assets/depreciate/run',{method:'POST',body:JSON.stringify({ period_month: depPeriod })},token); setMsg(`Depreciation run ${r.period}: ${r.updated} assets, total ${money(r.total_depreciation)} (expense recorded)`); await load(); } catch(e:any){ setErr(e.message);} };

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Supply chain · Procurement & assets"
        icon={<ShoppingCart />}
        title="Procurement &amp; Assets"
        subtitle="Vendors, purchases/GRN stock-in, assets and depreciation."
        actions={(
          <>
            <AutomationShortcut compact label="Stock automation" category="inventory" />
            <button onClick={() => void load()} disabled={loading} className="btn btn-outline">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}/>Refresh
            </button>
          </>
        )}
      />
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status">{msg}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="dash-stat dash-stat-primary"><span className="dash-stat-icon"><ShoppingCart /></span><span className="dash-stat-body"><span className="dash-stat-label">Vendors</span><span className="dash-stat-value">{vendors.length}</span></span></div>
        <div className="dash-stat dash-stat-warning"><span className="dash-stat-icon"><ShoppingCart /></span><span className="dash-stat-body"><span className="dash-stat-label">Purchases</span><span className="dash-stat-value">{purchases.length}</span></span></div>
        <div className="dash-stat dash-stat-success"><span className="dash-stat-icon"><ShoppingCart /></span><span className="dash-stat-body"><span className="dash-stat-label">Received</span><span className="dash-stat-value">{purchases.filter((p:any)=>String(p.status)==='RECEIVED').length}</span></span></div>
        <div className="dash-stat dash-stat-secondary"><span className="dash-stat-icon"><ShoppingCart /></span><span className="dash-stat-body"><span className="dash-stat-label">Assets</span><span className="dash-stat-value">{assets.length}</span></span></div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3.5">
        <div className="xl:col-span-2 space-y-3.5">
          <Panel title="Purchases / GRN">
            <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">No</th><th className="px-2 py-1.5">Vendor</th><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Total</th><th className="px-2 py-1.5">Status</th><th className="px-2 py-1.5">Action</th></tr></thead>
              <tbody>{purchases.map(p=>(<tr key={p.id} className="border-b border-border/50"><td data-label="No" className="px-2 py-1.5 text-[11px] font-mono">{p.purchase_no}</td><td data-label="Vendor" className="px-2 py-1.5 text-[11px]">{p.vendor_name||'-'}</td><td data-label="Date" className="px-2 py-1.5 text-[11px]">{String(p.purchase_date).slice(0,10)}</td><td data-label="Total" className="px-2 py-1.5 text-[11px] font-semibold tabular-nums">{money(p.total)}</td><td data-label="Status" className="px-2 py-1.5 text-[11px]">{p.status}</td><td data-label="Action" className="px-2 py-1.5 text-[11px]">{canManage && p.status!=='RECEIVED' && <button onClick={()=>receive(p.id)} className="btn btn-primary btn-sm">Receive (GRN)</button>}</td></tr>))}{!purchases.length && <tr><td colSpan={6} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No purchases.</td></tr>}</tbody>
            </table>
          </Panel>
          <Panel title="Assets & Depreciation">
            <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Tag</th><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Cost</th><th className="px-2 py-1.5">Current</th><th className="px-2 py-1.5">Acc. Dep</th><th className="px-2 py-1.5">Rate%</th><th className="px-2 py-1.5">Status</th></tr></thead>
              <tbody>{assets.map(a=>(<tr key={a.id} className="border-b border-border/50"><td data-label="Tag" className="px-2 py-1.5 text-[11px] font-mono">{a.asset_tag}</td><td data-label="Name" className="px-2 py-1.5 text-[11px] font-medium">{a.name}<div className="text-muted-foreground">{a.category||''}</div></td><td data-label="Cost" className="px-2 py-1.5 text-[11px] tabular-nums">{money(a.cost)}</td><td data-label="Current" className="px-2 py-1.5 text-[11px] tabular-nums">{money(a.current_value)}</td><td data-label="Acc. Dep" className="px-2 py-1.5 text-[11px] tabular-nums">{money(a.accumulated_depreciation||0)}</td><td data-label="Rate%" className="px-2 py-1.5 text-[11px] tabular-nums">{Number(a.depreciation_rate||0)}</td><td data-label="Status" className="px-2 py-1.5 text-[11px]">{a.status}</td></tr>))}{!assets.length && <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No assets.</td></tr>}</tbody>
            </table>
            <div className="toolbar-strip mt-3 text-sm"><input type="month" className="form-control w-auto" value={depPeriod} onChange={e=>setDepPeriod(e.target.value)} /><button onClick={runDep} disabled={!isAdmin} className="btn btn-primary">Run Monthly Depreciation</button><span className="text-[11px] text-muted-foreground">Applies straight-line monthly rate to active assets and records expense.</span></div>
          </Panel>
          <Panel title="Vendors">
            <table className="table table-hover min-w-[720px] mobile-card-table"><thead className="sticky top-0 z-10"><tr className="border-b border-border"><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Company</th><th className="px-2 py-1.5">Phone</th><th className="px-2 py-1.5">Category</th><th className="px-2 py-1.5">Status</th></tr></thead>
              <tbody>{vendors.map(v=>(<tr key={v.id} className="border-b border-border/50"><td data-label="Name" className="px-2 py-1.5 text-[11px] font-medium">{v.name}</td><td data-label="Company" className="px-2 py-1.5 text-[11px]">{v.company_name||'-'}</td><td data-label="Phone" className="px-2 py-1.5 text-[11px]">{v.phone||'-'}</td><td data-label="Category" className="px-2 py-1.5 text-[11px]">{v.category||'-'}</td><td data-label="Status" className="px-2 py-1.5 text-[11px]">{v.status}</td></tr>))}{!vendors.length && <tr><td colSpan={5} className="px-3 py-10 text-center text-muted-foreground text-[11px]">No vendors.</td></tr>}</tbody>
            </table>
          </Panel>
        </div>
        <div className="space-y-3">
          <FormCard title="Add Vendor" onSubmit={addVendor} disabled={!canManage || !vendor.name}>
            <input placeholder="Name" className="form-control" value={vendor.name} onChange={e=>setVendor({...vendor,name:e.target.value})} />
            <input placeholder="Company" className="form-control" value={vendor.company_name} onChange={e=>setVendor({...vendor,company_name:e.target.value})} />
            <div className="grid grid-cols-2 gap-2"><input placeholder="Phone" className="form-control" value={vendor.phone} onChange={e=>setVendor({...vendor,phone:e.target.value})} /><input placeholder="Category" className="form-control" value={vendor.category} onChange={e=>setVendor({...vendor,category:e.target.value})} /></div>
          </FormCard>
          <FormCard title="Create Purchase (Multi-line)" onSubmit={addPurchase} disabled={!canManage || !(purchase.items||[]).some((it:any)=>String(it.item_name||'').trim())}>
            <select className="form-select" value={purchase.vendor_id} onChange={e=>setPurchase({...purchase,vendor_id:e.target.value})}><option value="">Vendor (optional)</option>{vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select>
            <input type="date" className="form-control" value={purchase.purchase_date} onChange={e=>setPurchase({...purchase,purchase_date:e.target.value})} />
            <div className="space-y-2">
              {(purchase.items||[]).map((it:any, idx:number) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input placeholder="Item name" className="form-control col-span-5" value={it.item_name||''} onChange={e=>{ const items=[...(purchase.items||[])]; items[idx]={...items[idx], item_name:e.target.value}; setPurchase({...purchase, items}); }} />
                  <input type="number" placeholder="Qty" className="form-control col-span-2" value={it.qty} onChange={e=>{ const items=[...(purchase.items||[])]; items[idx]={...items[idx], qty:e.target.value}; setPurchase({...purchase, items}); }} />
                  <input type="number" placeholder="Unit cost" className="form-control col-span-3" value={it.unit_cost} onChange={e=>{ const items=[...(purchase.items||[])]; items[idx]={...items[idx], unit_cost:e.target.value}; setPurchase({...purchase, items}); }} />
                  <button type="button" className="btn btn-outline btn-sm col-span-2" onClick={()=>{ const items=(purchase.items||[]).filter((_:any,i:number)=>i!==idx); setPurchase({...purchase, items: items.length?items:[{item_name:'',qty:1,unit_cost:''}]}); }}>Remove</button>
                </div>
              ))}
              <button type="button" className="btn btn-outline btn-sm" onClick={()=>setPurchase({...purchase, items:[...(purchase.items||[]), {item_name:'',qty:1,unit_cost:''}]})}>Add line</button>
              <div className="text-xs text-muted-foreground">Total: {money((purchase.items||[]).reduce((sum:number,it:any)=>sum + (Number(it.qty||0)*Number(it.unit_cost||0)), 0))}</div>
            </div>
          </FormCard>
          <FormCard title="Add Asset" onSubmit={addAsset} disabled={!canManage || !asset.name}>
            <input placeholder="Asset name" className="form-control" value={asset.name} onChange={e=>setAsset({...asset,name:e.target.value})} />
            <input placeholder="Category" className="form-control" value={asset.category} onChange={e=>setAsset({...asset,category:e.target.value})} />
            <div className="grid grid-cols-2 gap-2"><input type="number" placeholder="Cost" className="form-control" value={asset.cost} onChange={e=>setAsset({...asset,cost:e.target.value})} /><input type="number" placeholder="Depreciation %/yr" className="form-control" value={asset.depreciation_rate} onChange={e=>setAsset({...asset,depreciation_rate:e.target.value})} /></div>
            <input placeholder="Location" className="form-control" value={asset.location} onChange={e=>setAsset({...asset,location:e.target.value})} />
          </FormCard>
        </div>
      </div>
    </div>
  );
}

function Panel({title,children}:any){ return <div className="card p-3"><h2 className="card-title mb-3">{title}</h2><div className="table-wrap overflow-auto max-h-[360px]" tabIndex={0} role="region" aria-label="Scrollable table">{children}</div></div>; }
function FormCard({title,onSubmit,disabled,children}:any){ return <div className="card p-4 space-y-3"><h2 className="card-title"><Plus className="w-4 h-4 text-primary"/>{title}</h2><div className="space-y-2 text-sm">{children}</div><button onClick={onSubmit} disabled={disabled} className="btn btn-primary w-full">Save</button></div>; }
