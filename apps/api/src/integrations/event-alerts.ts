import { pool } from '../db';
import { emitNocAlert, type NocAlertSeverity } from './noc-alerts';
import { getCached } from './settings';

/**
 * Named operational events. Keeping the catalogue here (instead of scattering
 * emitNocAlert calls) gives every event a stable source/title for dedupe, a
 * sensible severity, and a settings toggle so a noisy category can be muted
 * without changing code.
 */
export type EventAlertKey =
  | 'SUBSCRIBER_CREATED'
  | 'SUBSCRIBER_UPDATED'
  | 'SUBSCRIBER_RENEWED'
  | 'SUBSCRIBER_PACKAGE_CHANGED'
  | 'SUBSCRIBER_EXPIRED'
  | 'SUBSCRIBER_SUSPENDED'
  | 'SUBSCRIBER_REACTIVATED'
  | 'SUBSCRIBER_OFFLINE'
  | 'SUBSCRIBER_ONLINE'
  | 'SUBSCRIBER_SLOW'
  | 'SUBSCRIBER_PACKET_LOSS'
  | 'ROUTER_OFFLINE'
  | 'ROUTER_ONLINE'
  | 'OLT_OFFLINE'
  | 'OLT_ONLINE';

type Category = 'subscriber_lifecycle' | 'subscriber_connectivity' | 'device_connectivity';

type Spec = {
  source: string;
  severity: NocAlertSeverity;
  category: Category;
  dedupeMinutes: number;
  title: (label: string) => string;
};

const SPECS: Record<EventAlertKey, Spec> = {
  SUBSCRIBER_CREATED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'INFO', category: 'subscriber_lifecycle', dedupeMinutes: 15,
    title: (l) => `Subscriber created: ${l}`,
  },
  SUBSCRIBER_UPDATED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'INFO', category: 'subscriber_lifecycle', dedupeMinutes: 15,
    title: (l) => `Subscriber updated: ${l}`,
  },
  SUBSCRIBER_RENEWED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'INFO', category: 'subscriber_lifecycle', dedupeMinutes: 15,
    title: (l) => `Subscriber renewed: ${l}`,
  },
  SUBSCRIBER_PACKAGE_CHANGED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'INFO', category: 'subscriber_lifecycle', dedupeMinutes: 15,
    title: (l) => `Subscriber package changed: ${l}`,
  },
  SUBSCRIBER_EXPIRED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'WARNING', category: 'subscriber_lifecycle', dedupeMinutes: 30,
    title: (l) => `Subscriber expired: ${l}`,
  },
  SUBSCRIBER_SUSPENDED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'WARNING', category: 'subscriber_lifecycle', dedupeMinutes: 30,
    title: (l) => `Subscriber suspended: ${l}`,
  },
  SUBSCRIBER_REACTIVATED: {
    source: 'SUBSCRIBER_LIFECYCLE', severity: 'INFO', category: 'subscriber_lifecycle', dedupeMinutes: 15,
    title: (l) => `Subscriber reactivated: ${l}`,
  },
  SUBSCRIBER_OFFLINE: {
    source: 'SUBSCRIBER_CONNECTIVITY', severity: 'INFO', category: 'subscriber_connectivity', dedupeMinutes: 120,
    title: (l) => `Subscriber offline: ${l}`,
  },
  SUBSCRIBER_ONLINE: {
    source: 'SUBSCRIBER_CONNECTIVITY', severity: 'INFO', category: 'subscriber_connectivity', dedupeMinutes: 120,
    title: (l) => `Subscriber back online: ${l}`,
  },
  SUBSCRIBER_SLOW: {
    source: 'SUBSCRIBER_QUALITY', severity: 'WARNING', category: 'subscriber_connectivity', dedupeMinutes: 60,
    title: (l) => `Slow connection / congestion: ${l}`,
  },
  SUBSCRIBER_PACKET_LOSS: {
    source: 'SUBSCRIBER_QUALITY', severity: 'WARNING', category: 'subscriber_connectivity', dedupeMinutes: 60,
    title: (l) => `Interface errors / packet loss: ${l}`,
  },
  ROUTER_OFFLINE: {
    source: 'DEVICE_CONNECTIVITY', severity: 'CRITICAL', category: 'device_connectivity', dedupeMinutes: 30,
    title: (l) => `Router offline: ${l}`,
  },
  ROUTER_ONLINE: {
    source: 'DEVICE_CONNECTIVITY', severity: 'INFO', category: 'device_connectivity', dedupeMinutes: 30,
    title: (l) => `Router back online: ${l}`,
  },
  OLT_OFFLINE: {
    source: 'DEVICE_CONNECTIVITY', severity: 'CRITICAL', category: 'device_connectivity', dedupeMinutes: 30,
    title: (l) => `OLT offline: ${l}`,
  },
  OLT_ONLINE: {
    source: 'DEVICE_CONNECTIVITY', severity: 'INFO', category: 'device_connectivity', dedupeMinutes: 30,
    title: (l) => `OLT back online: ${l}`,
  },
};

const TOGGLE: Record<Category, string> = {
  subscriber_lifecycle: 'notifications.alert_subscriber_lifecycle',
  subscriber_connectivity: 'notifications.alert_subscriber_connectivity',
  device_connectivity: 'notifications.alert_device_connectivity',
};

export function eventAlertTitle(key: EventAlertKey, label: string): string {
  return SPECS[key].title(String(label || 'unknown').trim() || 'unknown');
}

/** True when the category is enabled. Defaults on; a stored false mutes it. */
export async function eventAlertsEnabled(key: EventAlertKey): Promise<boolean> {
  const value = await getCached(TOGGLE[SPECS[key].category], true);
  return value !== false && String(value).toLowerCase() !== 'false';
}

function describeDetails(details?: Record<string, any>): string | undefined {
  if (!details?.message) {
    const parts: string[] = [];
    for (const k of ['by', 'reason', 'from', 'from_status', 'to', 'old_expiry_date', 'new_expiry_date', 'package', 'amount', 'payment_ref', 'stage', 'source', 'fields', 'mode', 'error', 'username']) {
      const v = details?.[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') parts.push(`${k.replace(/_/g, ' ')}: ${v}`);
    }
    if (parts.length) return parts.join(' · ');
  }
  return details?.message ? String(details.message) : undefined;
}

export async function emitEventAlert(
  key: EventAlertKey,
  label: string,
  details?: Record<string, any>,
): Promise<any | null> {
  if (!(await eventAlertsEnabled(key))) return null;
  const spec = SPECS[key];
  return emitNocAlert({
    severity: spec.severity,
    source: spec.source,
    title: spec.title(String(label || 'unknown').trim() || 'unknown'),
    message: describeDetails(details),
    details: { event: key, label, ...(details || {}) },
    dedupeMinutes: spec.dedupeMinutes,
  });
}

/** Close an open offline alert when the entity recovers. Without this, an
 *  acknowledged alert would stay in the feed forever and a later outage could
 *  look like a continuation of the old one. */
export async function resolveEventAlert(
  key: EventAlertKey,
  label: string,
  details?: Record<string, any>,
): Promise<number> {
  const spec = SPECS[key];
  const match = details && Object.keys(details).length ? JSON.stringify(details) : null;
  const r = await pool.query(
    `UPDATE noc_alerts
        SET acknowledged=true, acknowledged_at=now(), acknowledged_by='system'
      WHERE source=$1 AND title=$2 AND acknowledged=false
        AND ($3::jsonb IS NULL OR details @> $3::jsonb)`,
    [spec.source, spec.title(String(label || 'unknown').trim() || 'unknown'), match],
  ).catch(() => ({ rowCount: 0 }));
  return r.rowCount || 0;
}

/** Emit only on a real state change. `UNKNOWN` is a baseline, not an outage,
 *  so a device seen healthy for the first time does not cry wolf. `RECOVER`
 *  keys always close the matching outage alert, even when category alerts are
 *  muted. */
async function maybeAutoOutageTicket(kind: 'ROUTER' | 'OLT', offline: boolean, label: string, details?: Record<string, any>) {
  try {
    const sourceId = String(details?.router_id || details?.olt_id || '').trim();
    if (!sourceId) return; // require real entity id to avoid noisy/duplicate tickets
    const { getAutomationRule, recordAutomationRunStart, completeAutomationRun } = await import('./automation-rules');
    const rule = await getAutomationRule('auto_ticket_on_outage');
    if (rule && rule.enabled === false) return;
    const sourceKey = sourceId;
    const tag = `AUTO_OUTAGE:${kind}:${sourceKey}`;
    if (offline) {
      const existing = await pool.query(`SELECT id FROM tickets WHERE status NOT IN ('CLOSED','RESOLVED') AND (title ILIKE $1 OR description ILIKE $1) ORDER BY created_at DESC LIMIT 1`, [`%${tag}%`]);
      if (existing.rows[0]) return;
      const started = Date.now();
      const run = await recordAutomationRunStart('auto_ticket_on_outage', 'event', { kind, label, sourceKey });
      if (rule?.dry_run) {
        await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: 0, details: { dryRun: true, tag }, duration_ms: Date.now() - started });
        return;
      }
      const priority = 'HIGH';
      const title = `${kind} outage: ${label}`;
      const desc = `[${tag}]\nAuto-detected ${kind.toLowerCase()} outage.\nLabel: ${label}\nDetails: ${JSON.stringify(details || {})}`;
      await pool.query(`INSERT INTO tickets(title, description, priority, status, source, category) VALUES($1,$2,$3,'OPEN','SYSTEM','NETWORK')`, [title, desc, priority]).catch(async () => {
        // fallback for schemas without source/category columns
        await pool.query(`INSERT INTO tickets(title, description, priority, status) VALUES($1,$2,$3,'OPEN')`, [title, desc, priority]).catch(() => null);
      });
      await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: 1, details: { tag, kind, label }, duration_ms: Date.now() - started });
    } else {
      // recovery: comment and optionally auto-resolve after stability is immediate for now
      const open = await pool.query(`SELECT id FROM tickets WHERE status NOT IN ('CLOSED','RESOLVED') AND (title ILIKE $1 OR description ILIKE $1) ORDER BY created_at DESC LIMIT 1`, [`%${tag}%`]);
      const t = open.rows[0];
      if (!t) return;
      await pool.query(`INSERT INTO ticket_comments(ticket_id, comment, created_by) VALUES($1,$2,$3)`, [t.id, `Auto-recovery detected for ${kind} ${label} at ${new Date().toISOString()}.`, 'system']).catch(() => null);
      await pool.query(`UPDATE tickets SET status='RESOLVED', updated_at=now() WHERE id=$1 AND status NOT IN ('CLOSED','RESOLVED')`, [t.id]).catch(() => null);
    }
  } catch {}
}

export async function emitConnectivityTransition(
  offlineKey: EventAlertKey,
  onlineKey: EventAlertKey,
  previous: string | null | undefined,
  next: string | null | undefined,
  label: string,
  details?: Record<string, any>,
): Promise<EventAlertKey | null> {
  const before = String(previous || '').toUpperCase();
  const after = String(next || '').toUpperCase();
  const wasDown = ['OFFLINE', 'STALE', 'DISABLED'].includes(before);
  const isUp = ['ONLINE', 'ACTIVE', 'SYNCED'].includes(after);
  const isDown = ['OFFLINE', 'STALE', 'DISABLED'].includes(after);
  const wasUp = ['ONLINE', 'ACTIVE', 'SYNCED'].includes(before);

  if (isDown && (wasUp || !before)) {
    await emitEventAlert(offlineKey, label, details);
    if (offlineKey === 'ROUTER_OFFLINE') void maybeAutoOutageTicket('ROUTER', true, label, details).catch(() => {});
    if (offlineKey === 'OLT_OFFLINE') void maybeAutoOutageTicket('OLT', true, label, details).catch(() => {});
    return offlineKey;
  }
  if (isUp && wasDown) {
    await resolveEventAlert(offlineKey, label, details?.subscriber_id ? { subscriber_id: String(details.subscriber_id) } : undefined);
    await emitEventAlert(onlineKey, label, details);
    if (onlineKey === 'ROUTER_ONLINE') void maybeAutoOutageTicket('ROUTER', false, label, details).catch(() => {});
    if (onlineKey === 'OLT_ONLINE') void maybeAutoOutageTicket('OLT', false, label, details).catch(() => {});
    return onlineKey;
  }
  return null;
}
