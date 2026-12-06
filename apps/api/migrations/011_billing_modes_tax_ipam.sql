-- 011: per-client billing settings, tax profiles and IP address management.
-- Idempotent; initDb() creates the same objects so a fresh database works even
-- when MIGRATE_ON_START is disabled.

-- Reusable VAT/tax profiles (Bangladesh ISPs commonly run several: standard
-- VAT, SD on internet service, exempt corporate lines, ...).
CREATE TABLE IF NOT EXISTS tax_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  rate NUMERIC(6,2) NOT NULL DEFAULT 0,
  description TEXT,
  is_default BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-subscriber billing overrides. Kept in a side table so the wide
-- subscribers row and its positional INSERT/UPDATE stay untouched.
CREATE TABLE IF NOT EXISTS subscriber_billing_settings (
  subscriber_id UUID PRIMARY KEY REFERENCES subscribers(id) ON DELETE CASCADE,
  billing_mode TEXT NOT NULL DEFAULT 'POSTPAID',
  permanent_discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  invoice_due_day INT,
  grace_days INT,
  tax_profile_id UUID REFERENCES tax_profiles(id) ON DELETE SET NULL,
  auto_renew BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  ALTER TABLE subscriber_billing_settings ADD CONSTRAINT subscriber_billing_settings_mode_check
    CHECK (billing_mode IN ('PREPAID','POSTPAID','FREE'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE subscriber_billing_settings ADD CONSTRAINT subscriber_billing_settings_due_day_check
    CHECK (invoice_due_day IS NULL OR (invoice_due_day BETWEEN 1 AND 31));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE subscriber_billing_settings ADD CONSTRAINT subscriber_billing_settings_grace_check
    CHECK (grace_days IS NULL OR (grace_days BETWEEN 0 AND 60));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_sub_billing_mode ON subscriber_billing_settings(billing_mode);

-- IP address management: pools are operator-defined ranges; individual
-- addresses track allocation to subscribers with a full history (the row is
-- kept on release so the audit trail survives).
CREATE TABLE IF NOT EXISTS ip_pools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  cidr TEXT NOT NULL,
  gateway TEXT,
  dns1 TEXT,
  dns2 TEXT,
  vlan INT,
  router_id UUID REFERENCES network_routers(id) ON DELETE SET NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ip_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id UUID NOT NULL REFERENCES ip_pools(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'FREE',
  subscriber_id UUID REFERENCES subscribers(id) ON DELETE SET NULL,
  router_id UUID REFERENCES network_routers(id) ON DELETE SET NULL,
  mac_address TEXT,
  assigned_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(pool_id, ip)
);

CREATE INDEX IF NOT EXISTS idx_ip_addresses_status ON ip_addresses(pool_id, status);
CREATE INDEX IF NOT EXISTS idx_ip_addresses_subscriber ON ip_addresses(subscriber_id) WHERE subscriber_id IS NOT NULL;

INSERT INTO tax_profiles(name, rate, description, is_default)
  VALUES ('Standard VAT', 15, 'Default VAT rate for internet service', true)
  ON CONFLICT (name) DO NOTHING;
