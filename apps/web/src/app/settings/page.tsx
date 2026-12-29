'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import McpAdmin from '@/components/settings/mcp-admin';
import { SecurityAdmin } from '@/components/settings/security-admin';
import { StaffAdmin } from '@/components/settings/staff-admin';
import { AppearanceControls } from '@/components/settings/appearance-controls';
import { CardSkeleton, ErrorState } from '@/components/ui/state-panels';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { PageHeader } from '@/components/ui/page-header';
import {
  Settings as SettingsIcon, Shield, Bell, Palette, Receipt, Network as NetworkIcon,
  Save, RotateCcw, KeyRound, Send, AlertTriangle, CheckCircle2, Building2, Bot, ClipboardCheck, Users, Search, Workflow,
} from 'lucide-react';

type Field = {
  key: string; category: string; field: string; label: string; type: string;
  options?: string[]; min?: number; max?: number; default: any; description?: string; secret?: boolean;
};
type CategoryMeta = { label: string; description: string };

const TAB_ICONS: Record<string, any> = {
  general: Building2, security: Shield, notifications: Bell, branding: Palette, billing: Receipt, network: NetworkIcon, acs: NetworkIcon, mcp: Bot, kyc: ClipboardCheck,
};

export default function SettingsPage() {
  const { token, user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN';
  const [schema, setSchema] = useState<{ categories: Record<string, CategoryMeta>; fields: Field[] } | null>(null);
  const [values, setValues] = useState<Record<string, any>>({}); // category -> {field: value}
  const [tab, setTab] = useState('general');
  const [form, setForm] = useState<Record<string, any>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // change-password
  const [pw, setPw] = useState({ old: '', next: '', confirm: '' });
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [smtpMsg, setSmtpMsg] = useState<string | null>(null);
  const [smtpTestTo, setSmtpTestTo] = useState('');
  const [search, setSearch] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [s, v] = await Promise.all([
        apiFetch<any>('/api/settings/schema', {}, token),
        apiFetch<any>('/api/settings', {}, token),
      ]);
      setSchema({ categories: s.categories, fields: s.fields });
      setValues(v.data || {});
      const cat = Object.keys(v.data || {})[0] || 'general';
      const requested = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('tab') : null;
      const specialTabs = ['appearance', 'staff', 'mcp'];
      setTab((t) => (requested && (s.categories?.[requested] || specialTabs.includes(requested)) ? requested : (v.data[t] ? t : cat)));
    } catch (e: any) { setErr(e.message); }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const allCategoryFields = useMemo(() => (schema?.fields || []).filter((f) => f.category === tab), [schema, tab]);
  const fields = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allCategoryFields;
    return allCategoryFields.filter((f) => [f.label, f.field, f.key, f.description || '', f.type].join(' ').toLowerCase().includes(q));
  }, [allCategoryFields, search]);

  // when switching tab, load current values into the form
  useEffect(() => {
    const v = values[tab] || {};
    const f: Record<string, any> = {};
    for (const field of fields) {
      const cur = v[field.field];
      f[field.field] = field.secret ? '' : (Array.isArray(cur) ? cur.join(', ') : (cur?.masked !== undefined ? '' : cur ?? ''));
    }
    setForm(f); setMsg(null); setSmtpMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, schema]);

  const setF = (field: string, val: any) => setForm((f) => ({ ...f, [field]: val }));

  const changedFields = useMemo(() => {
    const v = values[tab] || {};
    const changed: { field: Field; from: string; to: string }[] = [];
    for (const field of allCategoryFields) {
      const cur = v[field.field];
      const base = field.secret ? '' : (Array.isArray(cur) ? cur.join(', ') : (cur?.masked !== undefined ? '' : cur ?? ''));
      const now = form[field.field] ?? '';
      if (String(now) !== String(base ?? '')) {
        changed.push({ field, from: field.secret ? (cur?.has_value ? '••••••••' : '') : String(base ?? ''), to: field.secret ? '••••••••' : String(now) });
      }
    }
    return changed;
  }, [allCategoryFields, form, tab, values]);
  const dirty = changedFields.length > 0;

  // "/" focuses the settings search, Escape clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key === '/' && !typing) { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape' && document.activeElement === searchRef.current) { setSearch(''); searchRef.current?.blur(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Warn before closing/reloading the tab with unsaved settings edits.
  useEffect(() => {
    if (!dirty || !isAdmin) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty, isAdmin]);

  const selectTab = (next: string) => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      if (next === 'general') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    } catch { /* ignore */ }
  };

  const save = async () => {
    if (!token) return;
    setBusy(true); setMsg(null); setErr(null);
    try {
      const payload: Record<string, any> = {};
      for (const field of fields) {
        let v = form[field.field];
        if (field.type === 'number') v = v === '' ? field.default : Number(v);
        if (field.type === 'boolean') v = v === true || v === 'true';
        if (field.type === 'array' && typeof v === 'string') v = v.split(',').map((s) => s.trim()).filter(Boolean);
        payload[field.field] = v;
      }
      const r = await apiFetch<any>(`/api/settings/${tab}`, { method: 'PUT', body: JSON.stringify({ values: payload }) }, token);
      setMsg(`Saved ${r.updated?.length || 0} change(s) in ${tab}.`);
      await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const reset = async () => {
    if (!token) return;
    setBusy(true); setMsg(null); setErr(null);
    try {
      const r = await apiFetch<any>(`/api/settings/reset/${tab}`, { method: 'POST' }, token);
      setMsg(`Reset ${r.reset?.length || 0} keys in ${tab} to defaults.`);
      toast.push({ tone: 'success', message: `Reset ${tab} settings to defaults.` });
      await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const testSmtp = async () => {
    if (!token) return;
    setSmtpMsg(null);
    try {
      const saved = values.notifications || {};
      const r = await apiFetch<any>('/api/settings/test-smtp', {
        method: 'POST',
        body: JSON.stringify({
          host: form.smtp_host || saved.smtp_host || '',
          port: Number(form.smtp_port ?? saved.smtp_port ?? 587),
          secure: form.smtp_secure ?? saved.smtp_secure,
          user: form.smtp_user ?? saved.smtp_user,
          ...(form.smtp_pass ? { pass: form.smtp_pass } : {}),
          ...(form.smtp_from ? { from: form.smtp_from } : {}),
          ...(smtpTestTo.trim() ? { test_to: smtpTestTo.trim() } : {}),
        }),
      }, token);
      setSmtpMsg(r.ok ? `✅ ${r.detail}` : `❌ ${r.detail}`);
    } catch (e: any) { setSmtpMsg(`❌ ${e.message}`); }
  };

  const changePw = async () => {
    if (!token) return;
    setPwMsg(null); setPwErr(null);
    if (pw.next !== pw.confirm) { setPwErr('New passwords do not match'); return; }
    try {
      const r = await apiFetch<any>('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ old_password: pw.old, new_password: pw.next }) }, token);
      setPwMsg(r.message || 'Password updated');
      setPw({ old: '', next: '', confirm: '' });
    } catch (e: any) { setPwErr(e.message); }
  };

  const maint = values.security?.maintenance_mode;

  const renderField = (f: Field) => {
    const cur = values[tab]?.[f.field];
    const common = 'form-control';
    if (f.type === 'boolean') {
      return (
        <select className="form-select" value={String(form[f.field] ?? false)} onChange={(e) => setF(f.field, e.target.value === 'true')} disabled={!isAdmin}>
          <option value="true">Enabled</option><option value="false">Disabled</option>
        </select>
      );
    }
    if (f.type === 'select') {
      return (
        <select className="form-select" value={String(form[f.field] ?? '')} onChange={(e) => setF(f.field, e.target.value)} disabled={!isAdmin}>
          {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    if (f.type === 'text') {
      return <textarea className={common} rows={2} value={form[f.field] ?? ''} onChange={(e) => setF(f.field, e.target.value)} disabled={!isAdmin} />;
    }
    if (f.type === 'password') {
      return (
        <div>
          <input type="password" className={common} placeholder={cur?.has_value ? '•••••••• (set — leave blank to keep)' : 'not set'} value={form[f.field] ?? ''} onChange={(e) => setF(f.field, e.target.value)} disabled={!isAdmin} />
        </div>
      );
    }
    if (f.type === 'number') {
      return <input type="number" className={common} min={f.min} max={f.max} value={form[f.field] ?? ''} onChange={(e) => setF(f.field, e.target.value)} disabled={!isAdmin} />;
    }
    // array -> comma separated
    return <input type="text" className={common} placeholder="comma, separated, values" value={form[f.field] ?? ''} onChange={(e) => setF(f.field, e.target.value)} disabled={!isAdmin} />;
  };

  return (
    <div className="space-y-3">
      <PageHeader
        eyebrow="Workspace administration · Control plane"
        icon={<SettingsIcon />}
        title="Settings &amp; Security"
        subtitle="Company profile, security policy, notifications, branding, billing defaults and network parameters — every change audited."
        actions={(
          <>
            {!isAdmin && <span className="badge badge-warning">Read-only · SUPER_ADMIN can edit</span>}
            <a href="/system/health?tab=automation" className="btn btn-outline btn-sm"><Workflow className="w-3.5 h-3.5" />Automation rules</a>
          </>
        )}
      />

      {maint === true && (
        <div className="alert alert-warning">
          <AlertTriangle className="w-4 h-4"/> Maintenance mode is ON — non-admin API access is blocked with 503. ({values.security?.maintenance_message || ''})
        </div>
      )}
      {err && <ErrorState message={err} onRetry={() => void load()} retryLabel="Retry" />}
      {msg && <div className="alert alert-success" role="status"><CheckCircle2 className="w-4 h-4"/>{msg}</div>}

      <div className="flex flex-col gap-2">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input ref={searchRef} className="form-control pl-9 pr-12" placeholder="Search settings (name, key, description)..." value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search settings" />
          <span className="kbd absolute right-2.5 top-1/2 -translate-y-1/2" aria-hidden="true">/</span>
        </div>
        <div className="page-tabbar" role="tablist" aria-label="Settings categories">
          {Object.entries(schema?.categories || {}).map(([k, meta]) => {
            const Icon = TAB_ICONS[k] || SettingsIcon;
            const catValues = values[k] || {};
            const configured = Object.values(catValues).some((v: any) => v !== null && v !== undefined && v !== '' && !(typeof v === 'object' && v?.masked) ? true : (typeof v === 'object' && v?.has_value));
            return (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => selectTab(k)} className={`page-tab ${tab === k ? 'active' : ''}`}>
                <Icon className="w-3.5 h-3.5"/>{meta.label}
                {configured && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-success" title="Configured" />}
              </button>
            );
          })}
          <button role="tab" aria-selected={tab === 'appearance'} onClick={() => selectTab('appearance')} className={`page-tab ${tab === 'appearance' ? 'active' : ''}`}>
            <Palette className="w-3.5 h-3.5"/>Appearance
          </button>
          {isAdmin && (
            <button role="tab" aria-selected={tab === 'staff'} onClick={() => selectTab('staff')} className={`page-tab ${tab === 'staff' ? 'active' : ''}`}>
              <Users className="w-3.5 h-3.5"/>Staff &amp; Access
            </button>
          )}
        </div>
      </div>

      {tab === 'appearance' && (
        <div className="card overflow-hidden">
          <div className="card-header">
            <div>
              <h2 className="card-title">Appearance &amp; Theme</h2>
              <p className="card-subtitle">Personalize contrast, palette, and UI density. Saved on this device.</p>
            </div>
            <span className="badge badge-secondary whitespace-nowrap">Personal</span>
          </div>
          <div className="card-body max-w-xl">
            <AppearanceControls showSidebarOption />
          </div>
        </div>
      )}

      {!schema && !err && tab !== 'staff' && tab !== 'appearance' && (
        <div className="card overflow-hidden">
          <CardSkeleton lines={6} />
        </div>
      )}

      {schema && tab !== 'staff' && tab !== 'appearance' && (
        <div className="card overflow-hidden">
          <div className="card-header">
            <div>
              <h2 className="card-title">{schema.categories[tab]?.label}</h2>
              <p className="card-subtitle">{schema.categories[tab]?.description}</p>
            </div>
            <span className="badge badge-secondary font-mono whitespace-nowrap">{fields.length} keys</span>
          </div>
          <div className="card-body">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {fields.map((f) => (
                <label key={f.key} className={`block ${f.type === 'text' ? 'md:col-span-2' : ''}`}>
                  <div className="form-label">{f.label}</div>
                  {renderField(f)}
                  {f.description && <div className="form-hint">{f.description}</div>}
                </label>
              ))}
            </div>
          </div>
          <div className="card-footer flex items-center gap-2 flex-wrap">
            {isAdmin ? (
              <>
                <button onClick={save} disabled={busy} className="btn btn-primary"><Save className="w-4 h-4"/>{busy ? 'Saving…' : 'Save changes'}</button>
                <button onClick={() => setConfirmReset(true)} disabled={busy} className="btn btn-outline"><RotateCcw className="w-4 h-4"/>Reset to defaults</button>
              </>
            ) : (
              <span className="text-[11px] text-muted-foreground">Viewing in read-only mode.</span>
            )}
            {tab === 'notifications' && isAdmin && (
              <>
                <input
                  type="email"
                  className="form-control max-w-[220px]"
                  placeholder="Optional test recipient email"
                  value={smtpTestTo}
                  onChange={(e) => setSmtpTestTo(e.target.value)}
                />
                <button onClick={testSmtp} className="btn btn-outline"><Send className="w-4 h-4"/>Test SMTP</button>
              </>
            )}
            {smtpMsg && <span className="text-xs text-muted-foreground">{smtpMsg}</span>}
          </div>
        </div>
      )}

      {tab === 'staff' && isAdmin && <StaffAdmin token={token} currentUserId={user?.id} />}

      {tab === 'mcp' && <McpAdmin token={token} isAdmin={isAdmin} />}

      {tab === 'security' && (
        <div className="card p-4 space-y-3">
          <div className="text-xs uppercase font-bold text-muted-foreground tracking-wider flex items-center gap-2"><KeyRound className="w-4 h-4"/>Change my password</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input type="password" placeholder="Current password" className="form-control" value={pw.old} onChange={(e) => setPw({ ...pw, old: e.target.value })} />
            <input type="password" placeholder="New password" className="form-control" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            <input type="password" placeholder="Confirm new password" className="form-control" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          </div>
          <div className="flex items-center gap-2">
            <button onClick={changePw} className="btn btn-primary">Update password</button>
            {pwMsg && <span className="text-xs text-success">{pwMsg}</span>}
            {pwErr && <span className="text-xs text-danger">{pwErr}</span>}
          </div>
          <div className="text-[11px] text-muted-foreground">Policy enforced from Security tab: min {values.security?.password_min_length ?? 8} chars, upper {String(values.security?.password_require_upper ?? true)}, lower {String(values.security?.password_require_lower ?? true)}, digit {String(values.security?.password_require_digit ?? true)}, symbol {String(values.security?.password_require_symbol ?? false)}. Passwords are stored bcrypt-hashed and survive restarts. Changing your password signs out other sessions.</div>
        </div>
      )}

      {tab === 'security' && <SecurityAdmin token={token} isSuperAdmin={isAdmin} />}

      {dirty && isAdmin && tab !== 'staff' && tab !== 'appearance' && tab !== 'mcp' && (
        <div className="unsaved-dock" role="status" aria-live="polite">
          <div className="min-w-0">
            <div className="text-sm font-semibold whitespace-nowrap">{changedFields.length} unsaved change{changedFields.length === 1 ? '' : 's'}</div>
            <div className="text-[11px] text-muted-foreground truncate max-w-[42vw]">
              {schema?.categories?.[tab]?.label || tab}: {changedFields.slice(0, 3).map((c) => c.field.label).join(', ')}{changedFields.length > 3 ? ` +${changedFields.length - 3} more` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={() => { const v = values[tab] || {}; const f: Record<string, any> = {}; for (const field of allCategoryFields) { const cur = v[field.field]; f[field.field] = field.secret ? '' : (Array.isArray(cur) ? cur.join(', ') : (cur?.masked !== undefined ? '' : cur ?? '')); } setForm(f); }} className="btn btn-outline btn-sm">Discard</button>
            <button onClick={save} disabled={busy} className="btn btn-primary btn-sm"><Save className="w-4 h-4"/>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmReset}
        title="Reset settings to defaults?"
        message={`This will reset ${schema?.categories?.[tab]?.label || tab} settings to defaults.`}
        confirmLabel="Reset"
        tone="danger"
        onConfirm={() => { setConfirmReset(false); void reset(); }}
        onCancel={() => setConfirmReset(false)}
      />
    </div>
  );
}
