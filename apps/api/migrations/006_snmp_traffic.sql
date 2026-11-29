-- Migration 006: SNMP traffic collection fields for network_routers
-- and snmp_collected_at timestamp for subscriber_sessions

-- Router SNMP configuration
ALTER TABLE network_routers
  ADD COLUMN IF NOT EXISTS snmp_enabled   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS snmp_community TEXT    NOT NULL DEFAULT 'public',
  ADD COLUMN IF NOT EXISTS snmp_port      INTEGER NOT NULL DEFAULT 161;

-- Timestamp so the portal /live endpoint knows when SNMP data is fresh
ALTER TABLE subscriber_sessions
  ADD COLUMN IF NOT EXISTS snmp_collected_at TIMESTAMP WITH TIME ZONE;

-- Index to quickly find SNMP-enabled routers
CREATE INDEX IF NOT EXISTS idx_network_routers_snmp ON network_routers(snmp_enabled) WHERE snmp_enabled = true;
