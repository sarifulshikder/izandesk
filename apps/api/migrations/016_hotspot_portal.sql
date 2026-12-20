-- 016: Hotspot captive-portal login (voucher + mobile-number/PIN).
-- Backs the IzanDesk Wi-Fi sign-in page shown when a client joins the
-- hotspot (e.g. the hs888 server on the RB1100AHx4). Two credential types:
--   1) Voucher code  -> validated against hotspot_vouchers (reusable until expiry)
--   2) Mobile + PIN  -> validated against the dedicated hotspot_portal_users registry
-- On success IzanDesk provisions a session-scoped hotspot user on the router and
-- records the session here for lifecycle/usage tracking.
-- All statements are idempotent; initDb() also creates these objects so a fresh
-- database works even when MIGRATE_ON_START is disabled.

-- Dedicated hotspot-user registry (phone + static PIN). Intentionally separate
-- from the PPPoE `subscribers` table: Wi-Fi hotspot accounts are a distinct
-- population (walk-ins / prepaid) and must not inherit subscriber RBAC or billing.
CREATE TABLE IF NOT EXISTS hotspot_portal_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL UNIQUE,                 -- login identifier (BD mobile number)
  pin_hash TEXT NOT NULL,                     -- bcrypt hash of the static PIN (never plaintext)
  name TEXT,
  profile TEXT NOT NULL DEFAULT 'hs888',      -- router hotspot *user* profile (rate-limit/session)
  plan_name TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',      -- ACTIVE, SUSPENDED
  valid_until TIMESTAMPTZ,                    -- optional account expiry (NULL = no expiry)
  notes TEXT,
  last_login_at TIMESTAMPTZ,
  last_mac TEXT,
  last_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hotspot_portal_users_phone ON hotspot_portal_users(phone);
CREATE INDEX IF NOT EXISTS idx_hotspot_portal_users_status ON hotspot_portal_users(status);

-- One row per successful captive-portal login. Tracks which credential granted
-- access, the router-side hotspot user that was provisioned, and the session
-- window so the expiry sweeper can disconnect + clean up.
CREATE TABLE IF NOT EXISTS hotspot_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_type TEXT NOT NULL,                    -- VOUCHER, MOBILE
  voucher_id UUID REFERENCES hotspot_vouchers(id) ON DELETE SET NULL,
  portal_user_id UUID REFERENCES hotspot_portal_users(id) ON DELETE SET NULL,
  router_id UUID REFERENCES network_routers(id) ON DELETE SET NULL,
  router_username TEXT,                       -- hotspot user created on the router (cleanup key)
  mac_address TEXT NOT NULL,
  ip_address TEXT,
  phone TEXT,
  label TEXT,
  profile TEXT,
  plan_name TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',      -- ACTIVE, EXPIRED, DISCONNECTED
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  bytes_in BIGINT NOT NULL DEFAULT 0,
  bytes_out BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_mac ON hotspot_sessions(mac_address);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_status ON hotspot_sessions(status);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_expires ON hotspot_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_router_user ON hotspot_sessions(router_username);
