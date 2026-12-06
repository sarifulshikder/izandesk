-- 012: data migration batches with dry-run preview and rollback.
-- Idempotent; initDb() creates the same objects so a fresh database works
-- even when MIGRATE_ON_START is disabled.

CREATE TABLE IF NOT EXISTS migration_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'GENERIC',
  file_name TEXT,
  status TEXT NOT NULL DEFAULT 'PREVIEWED',
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  committed_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS migration_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES migration_batches(id) ON DELETE CASCADE,
  row_no INT NOT NULL,
  raw JSONB,
  mapped JSONB,
  action TEXT NOT NULL DEFAULT 'PENDING',
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  subscriber_id UUID REFERENCES subscribers(id) ON DELETE SET NULL,
  username TEXT,
  rollback_status TEXT,
  rollback_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_migration_rows_batch ON migration_rows(batch_id, row_no);
CREATE INDEX IF NOT EXISTS idx_migration_rows_subscriber ON migration_rows(subscriber_id) WHERE subscriber_id IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE migration_batches ADD CONSTRAINT migration_batches_status_check
    CHECK (status IN ('PREVIEWED','COMMITTING','COMMITTED','PARTIAL','ROLLED_BACK','ROLLBACK_PARTIAL'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
