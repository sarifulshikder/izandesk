import { RouterOSAPI } from 'node-routeros';
import type { RouterRow } from './mikrotik';
import { normalizeMikrotikError } from './mikrotik-errors';
import { decryptSecretValue } from '../security/secret-store';

type Managed = {
  key: string;
  api: RouterOSAPI;
  busy: boolean;
  busySince?: number;
  queue: Array<{ resolve: (api: RouterOSAPI) => void; reject: (e: any) => void }>;
  lastUsed: number;
  configSig: string;
};

const pool = new Map<string, Managed>();
const connecting = new Map<string, Promise<Managed>>();
const IDLE_CLOSE_MS = Math.max(30_000, Number(process.env.MIKROTIK_API_IDLE_MS || 120_000));
const BUSY_MAX_MS = Math.max(15_000, Number(process.env.MIKROTIK_API_BUSY_MS || 30_000));

function sig(r: RouterRow, mode: 'API' | 'REST'): string {
  const host = String(r.host || '').trim();
  const user = String(r.username || 'admin');
  const password = decryptSecretValue(r.password);
  const tls = !!r.use_ssl;
  const tlsVerify = !!r.tls_verify;
  const port = mode === 'REST' ? Number(r.rest_port || (tls ? 443 : 80)) : Number(r.api_port || (tls ? 8729 : 8728));
  return [r.id || host, host, port, user, password, tls ? '1' : '0', tlsVerify ? '1' : '0', mode].join('|');
}

function keyOf(r: RouterRow, mode: 'API' | 'REST') {
  return `${String(r.id || r.host || 'unknown')}:${mode}`;
}

function makeApi(r: RouterRow, mode: 'API' | 'REST') {
  const host = String(r.host || '').trim();
  const user = String(r.username || 'admin');
  const password = decryptSecretValue(r.password);
  const tls = !!r.use_ssl;
  const ca = String(r.tls_ca_cert || process.env.MIKROTIK_TLS_CA_CERT || '').trim();
  const tlsOpt: any = tls
    ? (r.tls_verify ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : { rejectUnauthorized: false })
    : false;
  const port = mode === 'REST' ? Number(r.rest_port || (tls ? 443 : 80)) : Number(r.api_port || (tls ? 8729 : 8728));
  // keepalive sends a harmless '#' command every timeout/2. Without it the
  // pooled connection goes idle, node-routeros' socket timeout fires after
  // `timeout` seconds and RouterOS logs a logout on every reconnect cycle.
  return new RouterOSAPI({ host, user, password, port, tls: tlsOpt, timeout: 8, keepalive: true });
}

async function connectFresh(r: RouterRow, mode: 'API' | 'REST'): Promise<Managed> {
  const k = keyOf(r, mode);
  const existing = pool.get(k);
  if (existing && (existing.api as any).connected) return existing;
  const api = makeApi(r, mode);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      api.connect(),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('MikroTik connect timeout')), 12_000); }),
    ]);
  } catch (e) {
    try { await api.close(); } catch {}
    throw normalizeMikrotikError(e, r);
  } finally {
    if (timer) clearTimeout(timer);
  }
  // Another caller may have connected while we were awaiting
  const existing2 = pool.get(k);
  if (existing2 && (existing2.api as any).connected) {
    try { await api.close(); } catch {}
    return existing2;
  }
  const m: Managed = { key: k, api, busy: false, queue: [], lastUsed: Date.now(), configSig: sig(r, mode) };
  pool.set(k, m);
  // If the underlying socket drops, remove from pool so next acquire reconnects.
  try {
    (api as any).on?.('close', () => dropManaged(m.key, api));
    (api as any).on?.('error', () => { /* handled by callers; close/drop on release */ });
  } catch {}
  return m;
}

function dropManaged(key: string, api?: RouterOSAPI) {
  const cur = pool.get(key);
  if (cur && (!api || cur.api === api)) {
    pool.delete(key);
  }
}

function connectionLostError(): Error & { reconnect?: boolean } {
  const e: any = new Error('MikroTik API connection lost');
  e.reconnect = true;
  return e;
}

export async function acquireMikrotikApi(r: RouterRow, mode: 'API' | 'REST' = 'API'): Promise<RouterOSAPI> {
  const k = keyOf(r, mode);
  const wantSig = sig(r, mode);
  // Loop-claim: after every await (connect, close, queue wait) the busy state
  // is re-read before claiming, so a connection can never be handed to two
  // callers or claimed while another caller holds it.
  for (;;) {
    let m = pool.get(k);
    if (m && m.configSig !== wantSig && !m.busy) {
      // Config changed and nobody is using it: safe to drop + close.
      pool.delete(k);
      try { await m.api.close(); } catch {}
      m = undefined;
    }
    if (!m) {
      let p = connecting.get(k);
      if (!p) {
        p = connectFresh(r, mode).finally(() => connecting.delete(k));
        connecting.set(k, p);
      }
      try { await p; } catch (e) { pool.delete(k); throw e; }
      continue;
    }
    if (!m.busy && !(m.api as any).connected) {
      pool.delete(k);
      try { await m.api.close(); } catch {}
      continue;
    }
    if (!m.busy) {
      m.busy = true;
      m.busySince = Date.now();
      m.lastUsed = Date.now();
      return m.api;
    }
    // Busy: queue instead of force-closing. The old code closed a busy
    // connection after 30s, corrupting the holder's in-flight writes; the
    // holder now finishes (its own call timeouts bound the work), and a
    // dropped connection rejects waiters with a reconnect signal so they
    // loop around and reconnect instead of failing the operation.
    try {
      return await new Promise<RouterOSAPI>((resolve, reject) => {
        const entry = { resolve, reject };
        m!.queue.push(entry);
        setTimeout(() => {
          const idx = m!.queue.indexOf(entry);
          if (idx >= 0) {
            m!.queue.splice(idx, 1);
            reject(new Error('MikroTik API acquire timeout'));
          }
        }, 60_000).unref?.();
      });
    } catch (e: any) {
      if (e?.reconnect) continue;
      throw e;
    }
  }
}

export async function releaseMikrotikApi(r: RouterRow, api: RouterOSAPI, ok: boolean, mode: 'API' | 'REST' = 'API') {
  const k = keyOf(r, mode);
  const m = pool.get(k);
  if (!m || m.api !== api) {
    if (!ok) try { await api.close(); } catch {}
    return;
  }
  m.lastUsed = Date.now();
  if (!ok || !(api as any).connected || m.configSig !== sig(r, mode)) {
    // Errored, dropped, or config changed under us: never hand this socket
    // on. Waiters get a reconnect signal and loop back to a fresh connect
    // instead of failing their whole operation.
    pool.delete(k);
    try { await api.close(); } catch {}
    while (m.queue.length) m.queue.shift()!.reject(connectionLostError());
    return;
  }
  const next = m.queue.shift();
  if (next) {
    m.busy = true;
    m.busySince = Date.now();
    next.resolve(api);
  } else {
    m.busy = false;
    m.busySince = undefined;
  }
}

export async function invalidateMikrotikApi(routerId: string) {
  for (const mode of ['API', 'REST'] as const) {
    const k = `${routerId}:${mode}`;
    const m = pool.get(k);
    if (m) {
      pool.delete(k);
      while (m.queue.length) m.queue.shift()!.reject(new Error('MikroTik API invalidated'));
      try { await m.api.close(); } catch {}
    }
  }
}

// Periodic idle cleanup - don't keep stale router sessions forever.
setInterval(() => {
  const now = Date.now();
  for (const [k, m] of pool.entries()) {
    if (!m.busy && now - m.lastUsed > IDLE_CLOSE_MS) {
      pool.delete(k);
      try { m.api.close(); } catch {}
    }
  }
}, 60_000).unref?.();
