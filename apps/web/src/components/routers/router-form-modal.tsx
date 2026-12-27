'use client';

import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { Link2, Radio, ShieldCheck, X } from 'lucide-react';

export interface RouterFormModalProps {
  token: string;
  initial: any | 'new';
  onClose: () => void;
  onSaved: (saved: any) => void | Promise<void>;
}

function buildInitialForm(initial: any | 'new') {
  if (initial === 'new') {
    return {
      name: '',
      host: '',
      integration_mode: 'API',
      api_port: 8728 as number | null,
      rest_port: null as number | null,
      username: 'admin',
      password: '',
      router_type: 'MIKROTIK',
      ros_version: 'v7',
      use_ssl: false,
      tls_verify: false,
      tls_ca_cert: '',
      site: '',
      is_enabled: true,
      radius_secret: '',
      coa_port: 3799,
      nas_identifier: '',
      snmp_enabled: false,
      snmp_community: '',
      snmp_port: 161,
    };
  }
  const m = String(initial.integration_mode || 'API').toUpperCase();
  return {
    ...initial,
    integration_mode: m,
    password: '',
    radius_secret: '',
    tls_ca_cert: '',
    snmp_community: '',
    api_port: m === 'RADIUS' ? null : (initial.api_port ?? (m === 'API' ? 8728 : null)),
    rest_port: m === 'RADIUS' ? null : (initial.rest_port ?? (m === 'REST' ? 443 : null)),
    coa_port: initial.coa_port ?? 3799,
    nas_identifier: initial.nas_identifier || '',
    snmp_enabled: !!initial.snmp_enabled,
    snmp_port: initial.snmp_port ?? 161,
    is_enabled: initial.is_enabled !== false,
    use_ssl: !!initial.use_ssl,
    tls_verify: !!initial.tls_verify,
  };
}

function validPort(v: any): boolean {
  if (v === null || v === undefined || v === '') return true;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

export function RouterFormModal({ token, initial, onClose, onSaved }: RouterFormModalProps) {
  const isNew = initial === 'new';
  const [form, setForm] = useState<any>(() => buildInitialForm(initial));
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setForm(buildInitialForm(initial));
    setLocalError(null);
  }, [initial]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const mode = String(form.integration_mode || 'API').toUpperCase();

  const validate = (): string | null => {
    if (!String(form.name || '').trim()) return 'Router name is required.';
    if (!String(form.host || '').trim()) return mode === 'RADIUS' ? 'NAS IP / host is required.' : 'Host / IP is required.';
    if (mode === 'RADIUS' && isNew && !String(form.radius_secret || '').trim()) {
      return 'RADIUS shared secret is required for a new RADIUS NAS.';
    }
    if (mode === 'RADIUS' && !isNew && !String(form.radius_secret || '').trim() && !initial?.has_radius_secret) {
      return 'RADIUS shared secret is required when switching to RADIUS mode.';
    }
    if (mode !== 'RADIUS') {
      if (!validPort(form.api_port)) return 'API port must be an integer between 1 and 65535.';
      if (!validPort(form.rest_port)) return 'REST port must be an integer between 1 and 65535.';
      if (mode === 'API' && !form.api_port) return 'API port is required for API mode.';
      if (mode === 'REST' && !form.rest_port) return 'REST port is required for REST mode.';
    } else if (!validPort(form.coa_port)) {
      return 'CoA / PoD port must be an integer between 1 and 65535.';
    }
    if (!validPort(form.snmp_port)) return 'SNMP UDP port must be an integer between 1 and 65535.';
    return null;
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    const err = validate();
    if (err) { setLocalError(err); return; }
    setSaving(true);
    setLocalError(null);
    try {
      const payload: any = {
        ...form,
        name: String(form.name || '').trim(),
        host: String(form.host || '').trim(),
        site: String(form.site || '').trim() || null,
        nas_identifier: String(form.nas_identifier || '').trim() || null,
        integration_mode: mode,
      };
      if (!isNew) {
        if (!payload.password) delete payload.password;
        if (!payload.radius_secret) delete payload.radius_secret;
        if (!payload.snmp_community) delete payload.snmp_community;
        if (!payload.tls_ca_cert) delete payload.tls_ca_cert;
      } else {
        if (!payload.snmp_community) delete payload.snmp_community;
        if (!payload.tls_ca_cert) delete payload.tls_ca_cert;
      }
      if (mode === 'RADIUS') {
        payload.api_port = null;
        payload.rest_port = null;
      }
      const saved = isNew
        ? await apiFetch<any>('/api/network/routers', { method: 'POST', body: JSON.stringify(payload) }, token)
        : await apiFetch<any>(`/api/network/routers/${initial.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      await onSaved(saved);
    } catch (e: any) {
      setLocalError(e?.message || 'Failed to save router');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-4 overflow-auto"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}
    >
      <form onSubmit={handleSave} className="w-full max-w-2xl card my-8">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <h2 className="font-bold">{isNew ? 'Add Router / NAS' : `Edit ${initial.name || 'Router / NAS'}`}</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">Secrets are encrypted at rest and never returned by the API.</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="p-2 rounded-lg hover:bg-muted" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
          {localError && <div className="md:col-span-2 alert alert-danger text-xs">{localError}</div>}

          <F label="Integration Method">
            <select
              className="form-select"
              value={mode}
              onChange={(e) => {
                const m = e.target.value;
                setForm({
                  ...form,
                  integration_mode: m,
                  api_port: m === 'RADIUS' ? null : (form.api_port || (m === 'API' ? 8728 : null)),
                  rest_port: m === 'RADIUS' ? null : (m === 'REST' ? (form.rest_port || 443) : (form.rest_port ?? null)),
                });
              }}
            >
              <option value="API">API (RouterOS API — direct per router)</option>
              <option value="REST">REST (RouterOS v7 REST — direct per router)</option>
              <option value="RADIUS">RADIUS (NAS for centralized AAA / CoA pool)</option>
            </select>
          </F>

          <F label="Status">
            <select
              className="form-select"
              value={form.is_enabled ? 'enabled' : 'disabled'}
              onChange={(e) => setForm({ ...form, is_enabled: e.target.value === 'enabled' })}
            >
              <option value="enabled">Enabled (polled &amp; synced)</option>
              <option value="disabled">Disabled (paused)</option>
            </select>
          </F>

          <F label="Name">
            <input className="form-control" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Core-Mirpur-01" required />
          </F>
          <F label={mode === 'RADIUS' ? 'NAS IP / Host' : 'Host / IP'}>
            <input className="form-control font-mono" value={form.host || ''} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="e.g. 10.0.0.1" required />
          </F>
          <F label="Site / POP">
            <input className="form-control" value={form.site || ''} onChange={(e) => setForm({ ...form, site: e.target.value })} placeholder="Optional location" />
          </F>
          <F label="Router Type">
            <input className="form-control" value={form.router_type || 'MIKROTIK'} onChange={(e) => setForm({ ...form, router_type: e.target.value })} />
          </F>

          {mode !== 'RADIUS' && (
            <>
              <F label="API Port">
                <input className="form-control tabular-nums" type="number" min={1} max={65535} value={form.api_port ?? ''} onChange={(e) => setForm({ ...form, api_port: e.target.value === '' ? null : Number(e.target.value) })} placeholder={mode === 'API' ? '8728' : 'optional'} />
              </F>
              <F label="REST Port">
                <input className="form-control tabular-nums" type="number" min={1} max={65535} value={form.rest_port ?? ''} onChange={(e) => setForm({ ...form, rest_port: e.target.value === '' ? null : Number(e.target.value) })} placeholder={mode === 'REST' ? '443' : 'optional'} />
              </F>
              <F label="Username">
                <input className="form-control" value={form.username || ''} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </F>
              <F label="Password">
                <input
                  className="form-control"
                  type="password"
                  value={form.password || ''}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder={!isNew && initial?.has_password ? 'Saved — leave blank to keep' : ''}
                  autoComplete="new-password"
                />
              </F>
              <F label="RouterOS Version">
                <select className="form-select" value={form.ros_version || 'v7'} onChange={(e) => setForm({ ...form, ros_version: e.target.value })}>
                  <option value="v7">v7</option>
                  <option value="v6">v6</option>
                </select>
              </F>
              <F label="Use SSL / TLS">
                <select className="form-select" value={form.use_ssl ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, use_ssl: e.target.value === 'yes' })}>
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                </select>
              </F>
              {form.use_ssl && (
                <>
                  <F label="Verify TLS Certificate">
                    <select className="form-select" value={form.tls_verify ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, tls_verify: e.target.value === 'yes' })}>
                      <option value="no">Allow self-signed</option>
                      <option value="yes">Strict CA verification</option>
                    </select>
                  </F>
                  {form.tls_verify && (
                    <div className="md:col-span-2">
                      <F label="Custom CA Certificate (PEM, optional)">
                        <textarea
                          className="form-control font-mono text-xs"
                          rows={3}
                          placeholder={!isNew && initial?.has_tls_ca_cert ? 'Saved — leave blank to keep current CA' : '-----BEGIN CERTIFICATE-----\n...'}
                          value={form.tls_ca_cert || ''}
                          onChange={(e) => setForm({ ...form, tls_ca_cert: e.target.value })}
                        />
                      </F>
                    </div>
                  )}
                </>
              )}
              <div className="md:col-span-2 text-xs text-muted-foreground p-3 rounded-xl bg-muted/30 border border-border flex items-start gap-2">
                <Link2 className="w-4 h-4 mt-0.5 text-primary shrink-0" />
                <span>Direct provisioning for subscribers assigned to this router (API/REST). Captive portal redirect rules sync automatically in the background when connectivity settings change.</span>
              </div>
            </>
          )}

          {mode === 'RADIUS' && (
            <>
              <F label="RADIUS Shared Secret">
                <input
                  className="form-control"
                  type="password"
                  value={form.radius_secret || ''}
                  onChange={(e) => setForm({ ...form, radius_secret: e.target.value })}
                  placeholder={!isNew && initial?.has_radius_secret ? 'Saved — leave blank to keep' : 'Per-NAS shared secret'}
                  autoComplete="new-password"
                />
              </F>
              <F label="CoA / PoD Port">
                <input className="form-control tabular-nums" type="number" min={1} max={65535} value={form.coa_port ?? 3799} onChange={(e) => setForm({ ...form, coa_port: e.target.value === '' ? 3799 : Number(e.target.value) })} />
              </F>
              <div className="md:col-span-2">
                <F label="NAS Identifier">
                  <input className="form-control font-mono" value={form.nas_identifier || ''} onChange={(e) => setForm({ ...form, nas_identifier: e.target.value })} placeholder="e.g. nas-mirpur-01" />
                </F>
              </div>
              <div className="md:col-span-2 text-xs text-muted-foreground p-3 rounded-xl bg-purple/5 border border-purple/20 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 mt-0.5 text-purple shrink-0" />
                <span>Synced automatically to the FreeRADIUS <span className="font-mono">nas</span> table while enabled. Reload FreeRADIUS if dynamic clients are not picked up automatically.</span>
              </div>
            </>
          )}

          <div className="md:col-span-2 border-t border-border pt-3 mt-1">
            <div className="text-xs font-bold text-muted-foreground mb-2 flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-teal" />
              SNMP v2c traffic polling (per-subscriber live rates)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <F label="Enable SNMP">
                <select className="form-select" value={form.snmp_enabled ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, snmp_enabled: e.target.value === 'yes' })}>
                  <option value="no">Disabled</option>
                  <option value="yes">Enabled</option>
                </select>
              </F>
              <F label="SNMP Community">
                <input
                  className="form-control"
                  type="password"
                  autoComplete="new-password"
                  placeholder={!isNew && initial?.has_snmp_community ? 'Saved — leave blank to keep' : 'public'}
                  value={form.snmp_community || ''}
                  onChange={(e) => setForm({ ...form, snmp_community: e.target.value })}
                />
              </F>
              <F label="SNMP UDP Port">
                <input className="form-control tabular-nums" type="number" min={1} max={65535} value={form.snmp_port ?? 161} onChange={(e) => setForm({ ...form, snmp_port: e.target.value === '' ? 161 : Number(e.target.value) })} />
              </F>
            </div>
            <div className="text-[11px] text-muted-foreground mt-2">
              Enable a read-only SNMP community on the router/NAS so IzanDesk can poll PPPoE interface counters for subscriber traffic rates.
            </div>
          </div>
        </div>

        <div className="px-5 py-4 border-t border-border flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="btn btn-outline">Cancel</button>
          <button type="submit" disabled={saving} className="btn btn-primary">{saving ? 'Saving...' : isNew ? 'Add router' : 'Save changes'}</button>
        </div>
      </form>
    </div>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div>
      {children}
    </label>
  );
}
