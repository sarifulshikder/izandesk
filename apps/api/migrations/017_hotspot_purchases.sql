-- 017: Online hotspot voucher purchase (bKash tokenized checkout from the
-- captive-portal sign-in page).
--
-- A walk-in customer with no subscriber account buys a Wi-Fi pass from the
-- hotspot login page: IzanDesk creates a PENDING payment row (subscriber_id
-- NULL), opens a bKash tokenized checkout for the package price, and on the
-- verified gateway callback mints a voucher (hotspot_vouchers) and provisions
-- the MAC-bound hotspot user so the phone auto-connects.
--
-- This table binds the three together: MAC <-> payment <-> voucher. The
-- payments row stays the authoritative money record (status/trx/verify); this
-- table is the portal-side lifecycle (PENDING -> PAID/FAILED/EXPIRED).
--
-- All statements are idempotent; initDb() also creates this object so a fresh
-- database works even when MIGRATE_ON_START is disabled.

CREATE TABLE IF NOT EXISTS hotspot_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mac_address TEXT NOT NULL,                  -- client Wi-Fi MAC (normalized lowercase)
  package_id UUID REFERENCES bandwidth_packages(id) ON DELETE SET NULL,
  payment_ref TEXT NOT NULL,                  -- payments.payment_ref (PENDING row created first)
  voucher_id UUID REFERENCES hotspot_vouchers(id) ON DELETE SET NULL,
  gateway TEXT NOT NULL DEFAULT 'bkash',
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING',     -- PENDING, PAID, FAILED, EXPIRED
  trx_id TEXT,                                -- gateway transaction id (set on PAID)
  payer_number TEXT,                          -- payer wallet number reported by the gateway
  checkout_url TEXT,                          -- gateway-hosted checkout URL (bkashURL)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hotspot_purchases_mac ON hotspot_purchases(mac_address);
CREATE INDEX IF NOT EXISTS idx_hotspot_purchases_ref ON hotspot_purchases(payment_ref);
CREATE INDEX IF NOT EXISTS idx_hotspot_purchases_status ON hotspot_purchases(status);
