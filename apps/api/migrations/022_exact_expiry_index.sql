-- Exact timestamp expiry index for fast due-policy and scheduler sweeps.
ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS expiry_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_subscribers_expiry_at_due
  ON subscribers(expiry_at)
  WHERE deleted_at IS NULL AND expiry_at IS NOT NULL AND status IN ('ACTIVE', 'EXPIRED');
