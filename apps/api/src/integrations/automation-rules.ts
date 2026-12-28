import { pool } from '../db';

export type AutomationRule = {
  id: string;
  rule_key: string;
  name: string;
  category: string;
  description: string | null;
  enabled: boolean;
  dry_run: boolean;
  config: Record<string, any>;
  last_run_at: string | null;
  last_status: string | null;
  last_summary: any;
  updated_at: string;
};

const PHASE4_DEFAULT_RULES = [
  { rule_key:'auto_ticket_on_outage', name:'Auto-Ticket on Outage / Recovery', category:'network', description:'Auto-create deduplicated high-priority outage tickets on router/OLT offline and auto-resolve on recovery.', enabled:true, dry_run:false, config:{ stability_window_minutes: 5 } },
  { rule_key:'scheduled_pppoe_drift_audit', name:'Scheduled PPPoE Drift Audit', category:'network', description:'Periodically compare PPPoE secrets/profiles across routers and raise drift alerts.', enabled:true, dry_run:true, config:{ auto_fix:false } },
  { rule_key:'scheduled_onu_inventory_sync', name:'Scheduled OLT-to-Inventory Sync & Auto-Link', category:'network', description:'Periodically auto-link ONUs and sync linked ONUs to inventory.', enabled:true, dry_run:false, config:{} },
  { rule_key:'scheduled_ipam_conflict_sweep', name:'Scheduled IPAM Conflict & Utilization Sweep', category:'network', description:'Detect IP conflicts and high-utilization pools (>85%) and emit NOC alerts.', enabled:true, dry_run:false, config:{ utilization_threshold: 85 } },
];

export async function ensurePhase4AutomationRules() {
  for (const rule of PHASE4_DEFAULT_RULES) await ensureAutomationRule(rule);
}

export async function listAutomationRules(): Promise<AutomationRule[]> {
  await ensurePhase4AutomationRules().catch(() => {});
  const r = await pool.query(`SELECT * FROM automation_rules ORDER BY category ASC, name ASC`);
  return r.rows;
}

export async function ensureAutomationRule(rule: { rule_key: string; name: string; category: string; description?: string; enabled?: boolean; dry_run?: boolean; config?: Record<string, any> }) {
  await pool.query(
    `INSERT INTO automation_rules(rule_key, name, category, description, enabled, dry_run, config)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT (rule_key) DO NOTHING`,
    [rule.rule_key, rule.name, rule.category, rule.description || null, rule.enabled ?? true, rule.dry_run ?? true, JSON.stringify(rule.config || {})]
  ).catch(() => {});
}

export async function getAutomationRule(ruleKey: string): Promise<AutomationRule | null> {
  const r = await pool.query(`SELECT * FROM automation_rules WHERE rule_key=$1 LIMIT 1`, [ruleKey]);
  return (r as any)?.rows?.[0] || null;
}

export async function updateAutomationRule(ruleKey: string, patch: { enabled?: boolean; dry_run?: boolean; config?: Record<string, any>; name?: string; description?: string | null; }) {
  const current = await getAutomationRule(ruleKey);
  if (!current) return null;
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
  const dryRun = typeof patch.dry_run === 'boolean' ? patch.dry_run : current.dry_run;
  const config = patch.config && typeof patch.config === 'object' && !Array.isArray(patch.config)
    ? { ...(current.config || {}), ...patch.config }
    : (current.config || {});
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : current.name;
  const description = patch.description === null ? null : (typeof patch.description === 'string' ? patch.description : current.description);
  const r = await pool.query(
    `UPDATE automation_rules
     SET enabled=$2, dry_run=$3, config=$4::jsonb, name=$5, description=$6, updated_at=now()
     WHERE rule_key=$1 RETURNING *`,
    [ruleKey, enabled, dryRun, JSON.stringify(config), name, description]
  );
  return r.rows[0] || null;
}

export async function listAutomationRuns(limit = 100, ruleKey?: string) {
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
  if (ruleKey) {
    const r = await pool.query(`SELECT * FROM automation_runs WHERE rule_key=$1 ORDER BY created_at DESC LIMIT $2`, [ruleKey, safeLimit]);
    return r.rows;
  }
  const r = await pool.query(`SELECT * FROM automation_runs ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
  return r.rows;
}

export async function recordAutomationRunStart(ruleKey: string, trigger: 'scheduler' | 'manual' | 'event', details: any = {}) {
  const r = await pool.query(
    `INSERT INTO automation_runs(rule_key, trigger, status, details) VALUES($1,$2,'RUNNING',$3::jsonb) RETURNING *`,
    [ruleKey, trigger, JSON.stringify(details || {})]
  );
  return r.rows[0];
}

export async function completeAutomationRun(runId: string, result: { status: 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'SKIPPED'; affected_count?: number; details?: any; error?: string | null; duration_ms?: number | null; }) {
  const r = await pool.query(
    `UPDATE automation_runs
     SET status=$2, affected_count=$3, details=COALESCE($4::jsonb, details), error=$5, duration_ms=$6
     WHERE id=$1 RETURNING *`,
    [runId, result.status, Math.max(0, Number(result.affected_count || 0)), result.details ? JSON.stringify(result.details) : null, result.error || null, result.duration_ms ?? null]
  );
  const run = r.rows[0];
  if (run) {
    await pool.query(
      `UPDATE automation_rules SET last_run_at=now(), last_status=$2, last_summary=$3::jsonb, updated_at=now() WHERE rule_key=$1`,
      [run.rule_key, run.status, JSON.stringify({ affected_count: run.affected_count, error: run.error, at: new Date().toISOString(), ...(run.details || {}) })]
    ).catch(() => {});
  }
  return run;
}
