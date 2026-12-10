-- 013: NAT/CGNAT log records (BTRC/LEA IP lookups), IPv6 IPAM pools,
-- and multi-window FUP (daily/weekly caps, block tier, monthly rollover).
-- Idempotent; initDb() in apps/api/src/db/index.ts creates the same objects
-- so a fresh database works even when MIGRATE_ON_START is disabled.

-- NAT translation records: public IP+port -> private IP+port at a point in
-- time. Ingested from CGNAT/BNG syslog or API collectors (see
-- POST /api/network/nat-logs). Retention: network.nat_log_retention_days.
CREATE TABLE IF NOT EXISTS nat_log_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  nas_id UUID REFERENCES network_routers(id) ON DELETE SET NULL,
  nas_ip TEXT,
  protocol TEXT NOT NULL DEFAULT 'TCP',
  private_ip TEXT NOT NULL,
  private_port INT,
  public_ip TEXT NOT NULL,
  public_port INT NOT NULL,
  dest_ip TEXT,
  dest_port INT,
  subscriber_id UUID REFERENCES subscribers(id) ON DELETE SET NULL,
  username TEXT,
  raw JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT nat_log_ports_ok CHECK (
    (private_port IS NULL OR (private_port >= 0 AND private_port <= 65535)) AND
    public_port >= 0 AND public_port <= 65535 AND
    (dest_port IS NULL OR (dest_port >= 0 AND dest_port <= 65535))
  )
);
CREATE INDEX IF NOT EXISTS idx_nat_public ON nat_log_records(public_ip, public_port, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_nat_private ON nat_log_records(private_ip, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_nat_recorded_at ON nat_log_records(recorded_at DESC);

-- IPAM address family. Existing pools are IPv4; IPv6 pools hold manually
-- entered addresses / delegated prefixes (no enumeration generation).
ALTER TABLE ip_pools ADD COLUMN IF NOT EXISTS family TEXT NOT NULL DEFAULT 'IPv4';
ALTER TABLE ip_pools ADD COLUMN IF NOT EXISTS delegated_prefix_length INT;
DO $$ BEGIN
  ALTER TABLE ip_pools ADD CONSTRAINT ip_pools_family_check CHECK (family IN ('IPv4','IPv6'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Subscriber IPv6 fields live in the bootstrap schema; repeat here so a
-- migrations-only database has them too.
ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS ipv6_address TEXT;
ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS ipv6_prefix TEXT;

-- Multi-window FUP on packages: daily/weekly caps throttle at the same
-- fup_speed_mbps; block_after_gb hard-restricts; rollover carries unused
-- monthly allowance forward (capped at one month of allowance).
ALTER TABLE bandwidth_packages ADD COLUMN IF NOT EXISTS fup_daily_cap_gb NUMERIC(12,2);
ALTER TABLE bandwidth_packages ADD COLUMN IF NOT EXISTS fup_weekly_cap_gb NUMERIC(12,2);
ALTER TABLE bandwidth_packages ADD COLUMN IF NOT EXISTS fup_block_after_gb NUMERIC(12,2);
ALTER TABLE bandwidth_packages ADD COLUMN IF NOT EXISTS fup_rollover_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS fup_rollover_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS fup_rollover_month TEXT;
ALTER TABLE subscribers ADD COLUMN IF NOT EXISTS fup_blocked BOOLEAN NOT NULL DEFAULT false;
