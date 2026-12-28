'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Bookmark, Check, Plus, Star, Trash2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useToast } from '@/components/ui/toast';

type SavedView = { id: string; name: string; filters: any; is_default: boolean };

export function SavedViewsBar({
  scope,
  currentFilters,
  onApply,
}: {
  scope: string;
  currentFilters: Record<string, any>;
  onApply: (filters: Record<string, any>) => void;
}) {
  const { token } = useAuth();
  const toast = useToast();
  const [views, setViews] = useState<SavedView[]>([]);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const r = await apiFetch<any>(`/api/saved-views?scope=${encodeURIComponent(scope)}`, {}, token);
      setViews(r.data || []);
    } catch { /* ignore */ }
  }, [token, scope]);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!token || !name.trim()) return;
    setSaving(true);
    try {
      await apiFetch('/api/saved-views', { method: 'POST', body: JSON.stringify({ scope, name: name.trim(), filters: currentFilters }) }, token);
      setName(''); setOpen(false);
      toast.success('View saved');
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to save view');
    } finally { setSaving(false); }
  };

  const remove = async (id: string) => {
    if (!token) return;
    try { await apiFetch(`/api/saved-views/${id}`, { method: 'DELETE' }, token); setViews((v) => v.filter((x) => x.id !== id)); }
    catch (e: any) { toast.error(e?.message || 'Failed to delete view'); }
  };

  const makeDefault = async (id: string) => {
    if (!token) return;
    try { await apiFetch(`/api/saved-views/${id}/default`, { method: 'POST' }, token); await load(); toast.success('Default view updated'); }
    catch (e: any) { toast.error(e?.message || 'Failed to set default'); }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground"><Bookmark className="w-3.5 h-3.5" />Saved views</span>
      {views.map((v) => (
        <div key={v.id} className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-1.5 py-1">
          <button type="button" className="text-[11px] font-medium hover:text-primary px-1" onClick={() => onApply(v.filters || {})} title="Apply view">{v.name}</button>
          <button type="button" className={`p-1 rounded hover:bg-muted ${v.is_default ? 'text-warning' : 'text-muted-foreground'}`} title={v.is_default ? 'Default view' : 'Set as default'} onClick={() => void makeDefault(v.id)}><Star className="w-3 h-3" fill={v.is_default ? 'currentColor' : 'none'} /></button>
          <button type="button" className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-danger" title="Delete view" onClick={() => void remove(v.id)}><Trash2 className="w-3 h-3" /></button>
        </div>
      ))}
      {open ? (
        <div className="inline-flex items-center gap-1.5">
          <input className="input h-8 text-[11px] w-40" placeholder="View name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
          <button type="button" className="btn btn-primary btn-sm h-8 px-2" disabled={saving || !name.trim()} onClick={() => void save()}><Check className="w-3 h-3" /></button>
          <button type="button" className="btn btn-outline btn-sm h-8 px-2" onClick={() => { setOpen(false); setName(''); }}>Cancel</button>
        </div>
      ) : (
        <button type="button" className="btn btn-outline btn-sm h-8 px-2 text-[11px]" onClick={() => setOpen(true)}><Plus className="w-3 h-3" />Save view</button>
      )}
    </div>
  );
}
