import { pool } from '../db';
import { getAutomationRule, recordAutomationRunStart, completeAutomationRun, ensureAutomationRule } from './automation-rules';

export async function runScheduledOnuInventorySync(trigger: 'scheduler' | 'manual' = 'scheduler') {
  const rule = await getAutomationRule('scheduled_onu_inventory_sync');
  if (!rule || !rule.enabled) return { ok: true, skipped: 'disabled' };
  const started = Date.now();
  const run = await recordAutomationRunStart('scheduled_onu_inventory_sync', trigger, {});
  try {
    const { autoLinkOnusBulk } = await import('./onu-autolink');
    const { syncAllLinkedOnusToInventory } = await import('./onu-inventory-sync');
    const linkRes = rule.dry_run ? { linked: [], checked: 0 } : await autoLinkOnusBulk({ allowFdb: true, limit: 500 });
    const syncRes = rule.dry_run ? { synced: [], checked: 0, skipped: 0 } : await syncAllLinkedOnusToInventory({ limit: 500 });
    const unlinked = (await pool.query(`SELECT COUNT(*)::int AS c FROM onus WHERE subscriber_id IS NULL`)).rows[0]?.c || 0;
    if (unlinked > 0) {
      await pool.query(`INSERT INTO system_notifications(type, message, target_role, related_entity_type, related_entity_id) VALUES('ONU_UNLINKED',$1,'SUPER_ADMIN','onu',NULL)`, [`${unlinked} ONU(s) are currently unlinked to subscribers.`]).catch(() => null);
    }
    const details = { dry_run: rule.dry_run, linked: (linkRes as any).linked?.length || 0, synced: (syncRes as any).synced?.length || 0, unlinked };
    await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: (details.linked + details.synced), details, duration_ms: Date.now() - started });
    return { ok: true, ...details };
  } catch (e: any) {
    await completeAutomationRun(run.id, { status: 'FAILED', affected_count: 0, error: e?.message || String(e), duration_ms: Date.now() - started });
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function runScheduledIpamConflictSweep(trigger: 'scheduler' | 'manual' = 'scheduler') {
  const rule = await getAutomationRule('scheduled_ipam_conflict_sweep');
  if (!rule || !rule.enabled) return { ok: true, skipped: 'disabled' };
  const started = Date.now();
  const run = await recordAutomationRunStart('scheduled_ipam_conflict_sweep', trigger, {});
  try {
    const threshold = Number(rule.config?.utilization_threshold || 85);
    const conflicts = await pool.query(`SELECT ip_address::text AS ip, COUNT(*)::int AS cnt FROM ipam_addresses WHERE status IN ('USED','STATIC','RESERVED') GROUP BY ip_address HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 100`).catch(() => ({ rows: [] as any[] }));
    const highUtil = await pool.query(`SELECT p.id, p.name, p.cidr, COUNT(a.id)::int AS total, COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::int AS used, CASE WHEN COUNT(a.id)=0 THEN 0 ELSE ROUND((COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::numeric / COUNT(a.id)::numeric) * 100, 2) END AS util_pct FROM ipam_pools p LEFT JOIN ipam_addresses a ON a.pool_id=p.id GROUP BY p.id,p.name,p.cidr HAVING COUNT(a.id)>0 AND ((COUNT(*) FILTER (WHERE a.status IN ('USED','STATIC','RESERVED'))::numeric / COUNT(a.id)::numeric) * 100) >= $1 ORDER BY util_pct DESC LIMIT 100`, [threshold]).catch(() => ({ rows: [] as any[] }));
    if (!rule.dry_run) {
      for (const c of conflicts.rows) await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('IP_CONFLICT','CRITICAL',$1,'ipam',NULL)`, [`IP conflict: ${c.ip} assigned ${c.cnt} times`]).catch(() => null);
      for (const p of highUtil.rows) await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('IPAM_HIGH_UTILIZATION','WARNING',$1,'ipam_pool',$2)`, [`IP pool ${p.name} (${p.cidr}) utilization ${p.util_pct}% (${p.used}/${p.total})`, p.id]).catch(() => null);
    }
    const details = { dry_run: rule.dry_run, conflicts: conflicts.rows.length, high_utilization: highUtil.rows.length, threshold };
    await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: details.conflicts + details.high_utilization, details, duration_ms: Date.now() - started });
    return { ok: true, ...details };
  } catch (e: any) {
    await completeAutomationRun(run.id, { status: 'FAILED', affected_count: 0, error: e?.message || String(e), duration_ms: Date.now() - started });
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function runScheduledPppoeDriftAudit(trigger: 'scheduler' | 'manual' = 'scheduler') {
  const rule = await getAutomationRule('scheduled_pppoe_drift_audit');
  if (!rule || !rule.enabled) return { ok: true, skipped: 'disabled' };
  const started = Date.now();
  const run = await recordAutomationRunStart('scheduled_pppoe_drift_audit', trigger, {});
  try {
    const missing = await pool.query(`SELECT id FROM subscribers WHERE status IN ('ACTIVE','PENDING','EXPIRED') AND (router_id IS NULL OR COALESCE(pppoe_username, username, '') = '') LIMIT 500`).catch(() => ({ rows: [] as any[] }));
    const dupes = await pool.query(`SELECT LOWER(COALESCE(pppoe_username, username)) AS uname, COUNT(*)::int AS cnt FROM subscribers WHERE COALESCE(pppoe_username, username, '') <> '' GROUP BY LOWER(COALESCE(pppoe_username, username)) HAVING COUNT(*) > 1 LIMIT 200`).catch(() => ({ rows: [] as any[] }));
    if (!rule.dry_run && (missing.rows.length || dupes.rows.length)) {
      await pool.query(`INSERT INTO noc_alerts(type,severity,message,entity_type,entity_id) VALUES('PPPOE_DRIFT_AUDIT','WARNING',$1,'network',NULL)`, [`PPPoE drift audit: ${missing.rows.length} missing router/PPPoE binding, ${dupes.rows.length} duplicate username group(s).`]).catch(() => null);
    }
    const details = { dry_run: rule.dry_run, missing_binding: missing.rows.length, duplicate_usernames: dupes.rows.length };
    await completeAutomationRun(run.id, { status: 'SUCCESS', affected_count: missing.rows.length + dupes.rows.length, details, duration_ms: Date.now() - started });
    return { ok: true, ...details };
  } catch (e: any) {
    await completeAutomationRun(run.id, { status: 'FAILED', affected_count: 0, error: e?.message || String(e), duration_ms: Date.now() - started });
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function runPhase4NetworkAutomationSweeps() {
  await ensureAutomationRule({ rule_key:'scheduled_onu_inventory_sync', name:'Scheduled OLT-to-Inventory Sync & Auto-Link', category:'network', description:'Periodically auto-link ONUs and sync linked ONUs to inventory.', enabled:true, dry_run:false, config:{} });
  await ensureAutomationRule({ rule_key:'scheduled_ipam_conflict_sweep', name:'Scheduled IPAM Conflict & Utilization Sweep', category:'network', description:'Detect IP conflicts and high-utilization pools (>85%) and emit NOC alerts.', enabled:true, dry_run:false, config:{ utilization_threshold: 85 } });
  await ensureAutomationRule({ rule_key:'scheduled_pppoe_drift_audit', name:'Scheduled PPPoE Drift Audit', category:'network', description:'Periodically compare PPPoE secrets/profiles across routers and raise drift alerts.', enabled:true, dry_run:true, config:{ auto_fix:false } });
  await runScheduledOnuInventorySync('scheduler').catch(() => null);
  await runScheduledIpamConflictSweep('scheduler').catch(() => null);
  await runScheduledPppoeDriftAudit('scheduler').catch(() => null);
}
