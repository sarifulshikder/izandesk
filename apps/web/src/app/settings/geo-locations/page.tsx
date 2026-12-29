'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import { ArrowLeft, Download, MapPin, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';

type Item = { id: string; name: string };
type Level = 'districts' | 'upazilas' | 'thanas' | 'wards' | 'villages';

function GeoColumn({ title, level, items, selected, onSelect, canAdd, canWrite, busy, nameValue, onNameChange, onAdd, onRemove }: any) {
  const [q, setQ] = useState('');
  const filtered = (items || []).filter((it: Item) => !q.trim() || String(it.name || '').toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="card p-3 space-y-2">
      <div className="flex items-center justify-between gap-2"><div className="font-semibold text-sm">{title}</div><span className="text-[11px] text-muted-foreground">{filtered.length}/{(items||[]).length}</span></div>
      <input className="form-control" placeholder={`Search ${title.toLowerCase()}...`} value={q} onChange={(e)=>setQ(e.target.value)} />
      {canAdd && (
        <div className="flex gap-2">
          <input
            className="form-control flex-1"
            value={nameValue || ''}
            onChange={(e) => onNameChange(e.target.value)}
            onKeyDown={(e)=>{ if(e.key==='Enter'){ e.preventDefault(); onAdd(level); } }}
            placeholder={`New ${title.toLowerCase()}`}
          />
          <button disabled={busy || !canWrite} onClick={() => onAdd(level)} className="btn btn-primary btn-sm"><Plus className="w-3.5 h-3.5" /></button>
        </div>
      )}
      <div className="max-h-64 overflow-auto space-y-1">
        {filtered.map((it: Item) => (
          <div key={it.id} className={`flex items-center justify-between gap-2 p-2 rounded-lg text-sm ${selected === it.id ? 'bg-primary/10 border border-primary/30' : 'bg-muted/30'}`}>
            <button onClick={() => onSelect(it.id)} className="text-left flex-1 truncate">{it.name}</button>
            {canWrite && <button onClick={() => onRemove(level, it.id)} className="text-muted-foreground hover:text-danger"><Trash2 className="w-3.5 h-3.5" /></button>}
          </div>
        ))}
        {!filtered.length && <div className="text-xs text-muted-foreground p-2">No items</div>}
      </div>
    </div>
  );
}

export default function GeoLocationsPage() {
  const { token, user } = useAuth();
  const canWrite = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role || ''));
  const [districts, setDistricts] = useState<Item[]>([]);
  const [upazilas, setUpazilas] = useState<Item[]>([]);
  const [thanas, setThanas] = useState<Item[]>([]);
  const [wards, setWards] = useState<Item[]>([]);
  const [villages, setVillages] = useState<Item[]>([]);
  const [sel, setSel] = useState({ district: '', upazila: '', thana: '', ward: '' });
  const [name, setName] = useState({ district: '', upazila: '', thana: '', ward: '', village: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDistricts = useCallback(async () => { if (!token) return; const r = await apiFetch<{data:Item[]}>('/api/geo/districts', {}, token); setDistricts(r.data||[]); }, [token]);
  const loadUpazilas = useCallback(async () => { if (!token || !sel.district) { setUpazilas([]); return; } const r = await apiFetch<{data:Item[]}>(`/api/geo/upazilas?district_id=${sel.district}`, {}, token); setUpazilas(r.data||[]); }, [token, sel.district]);
  const loadThanas = useCallback(async () => { if (!token || !sel.upazila) { setThanas([]); return; } const r = await apiFetch<{data:Item[]}>(`/api/geo/thanas?upazila_id=${sel.upazila}`, {}, token); setThanas(r.data||[]); }, [token, sel.upazila]);
  const loadWards = useCallback(async () => { if (!token || !sel.thana) { setWards([]); return; } const r = await apiFetch<{data:Item[]}>(`/api/geo/wards?thana_id=${sel.thana}`, {}, token); setWards(r.data||[]); }, [token, sel.thana]);
  const loadVillages = useCallback(async () => { if (!token || !sel.ward) { setVillages([]); return; } const r = await apiFetch<{data:Item[]}>(`/api/geo/villages?ward_id=${sel.ward}`, {}, token); setVillages(r.data||[]); }, [token, sel.ward]);

  useEffect(() => { loadDistricts().catch((e:any)=>setErr(e.message)); }, [loadDistricts]);
  useEffect(() => { setSel(s=>({ ...s, upazila:'', thana:'', ward:'' })); loadUpazilas().catch((e:any)=>setErr(e.message)); }, [loadUpazilas]);
  useEffect(() => { setSel(s=>({ ...s, thana:'', ward:'' })); loadThanas().catch((e:any)=>setErr(e.message)); }, [loadThanas]);
  useEffect(() => { setSel(s=>({ ...s, ward:'' })); loadWards().catch((e:any)=>setErr(e.message)); }, [loadWards]);
  useEffect(() => { loadVillages().catch((e:any)=>setErr(e.message)); }, [loadVillages]);

  const exportJson = async () => {
    if (!token) return;
    setBusy(true); setErr(null);
    try {
      const r = await apiFetch<{ data: any[] }>('/api/geo/export', {}, token);
      const blob = new Blob([JSON.stringify(r.data || [], null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = 'geo-locations.json'; a.click(); URL.revokeObjectURL(url);
      setMsg('Exported geo-locations.json');
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const importJson = async (file: File) => {
    if (!token) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const r = await apiFetch<{ ok: boolean; counts: any }>('/api/geo/import', { method: 'POST', body: JSON.stringify(parsed) }, token);
      setMsg(`Imported: ${JSON.stringify(r.counts)}`);
      await Promise.all([loadDistricts(), loadUpazilas(), loadThanas(), loadWards(), loadVillages()]);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const add = async (level: Level) => {
    if (!token) return;
    const v = name[level === 'districts' ? 'district' : level === 'upazilas' ? 'upazila' : level === 'thanas' ? 'thana' : level === 'wards' ? 'ward' : 'village'].trim();
    if (!v) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const body: any = { name: v };
      if (level === 'upazilas') body.district_id = sel.district;
      if (level === 'thanas') body.upazila_id = sel.upazila;
      if (level === 'wards') body.thana_id = sel.thana;
      if (level === 'villages') body.ward_id = sel.ward;
      await apiFetch(`/api/geo/${level}`, { method: 'POST', body: JSON.stringify(body) }, token);
      setName(n => ({ ...n, [level === 'districts' ? 'district' : level === 'upazilas' ? 'upazila' : level === 'thanas' ? 'thana' : level === 'wards' ? 'ward' : 'village']: '' }));
      setMsg(`Added ${v}`);
      await Promise.all([loadDistricts(), loadUpazilas(), loadThanas(), loadWards(), loadVillages()]);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const remove = async (level: Level, id: string) => {
    if (!token || !canWrite) return;
    if (!confirm('Delete this location item?')) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      await apiFetch(`/api/geo/${level}/${id}`, { method: 'DELETE' }, token);
      setMsg('Deleted');
      await Promise.all([loadDistricts(), loadUpazilas(), loadThanas(), loadWards(), loadVillages()]);
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Platform · Master data</span>
          <h1 className="page-title"><span className="page-title-icon"><MapPin /></span>Geo Locations</h1>
          <p className="page-subtitle">Manage District, Upazila, Thana, Ward, and Village hierarchies used in onboarding forms.</p>
        </div>
        <div className="page-actions">
          <Link href="/settings" className="btn btn-ghost btn-sm"><ArrowLeft className="w-3.5 h-3.5" />Settings</Link>
          <button onClick={exportJson} disabled={busy} className="btn btn-outline btn-sm"><Download className="w-3.5 h-3.5" />Export</button>
          {canWrite && <label className="btn btn-outline btn-sm cursor-pointer"><Upload className="w-3.5 h-3.5" />Import<input type="file" accept="application/json,.json" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = ''; }} /></label>}
          <button onClick={() => { loadDistricts(); loadUpazilas(); loadThanas(); loadWards(); loadVillages(); }} className="btn btn-outline btn-sm"><RefreshCw className="w-3.5 h-3.5" />Refresh</button>
        </div>
      </div>
      {msg && <div className="alert alert-success text-sm" role="status">{msg}</div>}
      {err && <div className="alert alert-danger text-sm" role="alert">{err}</div>}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
        <GeoColumn title="District" level="districts" items={districts} selected={sel.district} onSelect={(id:string)=>setSel({ district:id, upazila:'', thana:'', ward:'' })} canAdd={true} canWrite={canWrite} busy={busy} nameValue={name.district} onNameChange={(v:string)=>setName(n=>({ ...n, district:v }))} onAdd={add} onRemove={remove} />
        <GeoColumn title="Upazila" level="upazilas" items={upazilas} selected={sel.upazila} onSelect={(id:string)=>setSel(s=>({ ...s, upazila:id, thana:'', ward:'' }))} canAdd={!!sel.district} canWrite={canWrite} busy={busy} nameValue={name.upazila} onNameChange={(v:string)=>setName(n=>({ ...n, upazila:v }))} onAdd={add} onRemove={remove} />
        <GeoColumn title="Thana" level="thanas" items={thanas} selected={sel.thana} onSelect={(id:string)=>setSel(s=>({ ...s, thana:id, ward:'' }))} canAdd={!!sel.upazila} canWrite={canWrite} busy={busy} nameValue={name.thana} onNameChange={(v:string)=>setName(n=>({ ...n, thana:v }))} onAdd={add} onRemove={remove} />
        <GeoColumn title="Ward" level="wards" items={wards} selected={sel.ward} onSelect={(id:string)=>setSel(s=>({ ...s, ward:id }))} canAdd={!!sel.thana} canWrite={canWrite} busy={busy} nameValue={name.ward} onNameChange={(v:string)=>setName(n=>({ ...n, ward:v }))} onAdd={add} onRemove={remove} />
        <GeoColumn title="Village" level="villages" items={villages} selected="" onSelect={()=>{}} canAdd={!!sel.ward} canWrite={canWrite} busy={busy} nameValue={name.village} onNameChange={(v:string)=>setName(n=>({ ...n, village:v }))} onAdd={add} onRemove={remove} />
      </div>
    </div>
  );
}
