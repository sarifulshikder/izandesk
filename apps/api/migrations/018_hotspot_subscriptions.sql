-- 018: Legacy hotspot subscription import (phpNuxBill "IDC Network" panel).
--
-- The ISP's existing Wi-Fi customers (router hotspot usernames = phone numbers)
-- are managed — with their subscription expiry — in the legacy phpNuxBill panel.
-- IzanDesk imports those expiry dates here so the Hotspot admin can show them,
-- track who is still inside their validity window, and later take over expiry
-- enforcement when the legacy system is retired.
--
-- The sync is idempotent (username is the natural key) and re-runnable from the
-- admin UI (Settings > Hotspot > Subscriptions > Sync from legacy) or the
-- scheduled job.
--
-- All statements are idempotent; initDb() also creates this object so a fresh
-- database works even when MIGRATE_ON_START is disabled.

CREATE TABLE IF NOT EXISTS hotspot_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,        -- router hotspot username (legacy = phone number)
  full_name TEXT,
  phone TEXT,
  plan_name TEXT,                       -- legacy plan/type label (e.g. "Lite")
  invoice_no TEXT,                      -- latest legacy invoice number
  price NUMERIC(12,2),                  -- price of the latest invoice
  account_status TEXT,                  -- status shown by the legacy panel (Active/Banned/...)
  expires_at TIMESTAMPTZ,               -- subscription expiry (legacy source of truth)
  source TEXT NOT NULL DEFAULT 'phpnuxbill',
  source_id TEXT,                       -- legacy customer id
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hotspot_subscriptions_expires ON hotspot_subscriptions(expires_at);
CREATE INDEX IF NOT EXISTS idx_hotspot_subscriptions_source ON hotspot_subscriptions(source_id);
