-- Phase 0: Shared Signal Atelier UX & Automation Foundation
-- Additive, idempotent. Mirrors bootstrap in apps/api/src/db/index.ts.

CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_saved_views_user_scope ON saved_views(user_id, scope);
CREATE INDEX IF NOT EXISTS idx_saved_views_scope_default ON saved_views(scope, is_default);

CREATE TABLE IF NOT EXISTS automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  enabled BOOLEAN NOT NULL DEFAULT false,
  dry_run BOOLEAN NOT NULL DEFAULT true,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_run_at TIMESTAMPTZ,
  last_status TEXT,
  last_summary JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_automation_rules_category ON automation_rules(category);

CREATE TABLE IF NOT EXISTS automation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  affected_count INT NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  duration_ms INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_rule_created ON automation_runs(rule_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_created ON automation_runs(created_at DESC);

INSERT INTO automation_rules (rule_key, name, category, description, enabled, dry_run, config)
VALUES
  ('monthly_auto_invoicing',      'Monthly auto invoicing',            'billing',   'Generate cycle invoices automatically for eligible subscribers.', false, true, '{}'::jsonb),
  ('subscriber_auto_renew_credit','Subscriber auto-renew from credit', 'billing',   'Auto-renew active subscribers from advance credit before/at expiry.', false, true, '{}'::jsonb),
  ('mfs_auto_reconcile',          'MFS auto reconcile',                'billing',   'Auto-match unambiguous MFS SMS/webhook payments to subscribers.', false, true, '{}'::jsonb),
  ('dunning_multi_stage_reminders','Dunning multi-stage reminders',    'messaging', 'Send staged expiry/overdue reminders within business-hour windows.', false, true, '{"stages_days":[-3,0,1,3,7],"quiet_start":"09:00","quiet_end":"21:00"}'::jsonb),
  ('auto_ticket_on_outage',       'Auto ticket on outage',             'support',   'Open deduplicated outage tickets for router/OLT/offline events.', false, true, '{}'::jsonb),
  ('scheduled_pppoe_drift_audit', 'Scheduled PPPoE drift audit',       'network',   'Audit PPPoE secret/profile drift and optionally auto-fix.', false, true, '{"auto_fix":false}'::jsonb),
  ('scheduled_onu_inventory_sync','Scheduled ONU inventory sync',      'inventory', 'Auto-link ONUs and sync ONU inventory periodically.', false, true, '{}'::jsonb),
  ('low_stock_procurement_alert', 'Low stock procurement alert',       'inventory', 'Notify when inventory stock falls below reorder levels.', false, true, '{}'::jsonb),
  ('kyc_expiry_reminders',        'KYC expiry reminders',              'messaging', 'Notify staff/subscribers before KYC document expiry.', false, true, '{"days_before":30}'::jsonb),
  ('monthly_payroll_draft',       'Monthly payroll draft',             'billing',   'Create a draft payroll run on the first of each month.', false, true, '{}'::jsonb)
ON CONFLICT (rule_key) DO NOTHING;
