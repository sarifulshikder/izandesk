-- 010: Bangladesh parity pack
-- Dedicated bandwidth (BW) clients, upstream/IIG-NTTN billing, per-package
-- reseller wholesale prices, MFS reconciliation metadata and staff scoping.
-- All statements are idempotent; initDb() also creates these objects so a
-- fresh database works even when MIGRATE_ON_START is disabled.

CREATE TABLE IF NOT EXISTS bw_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'INTERNET',
  price_per_mbps NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BDT',
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bw_clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_code TEXT NOT NULL UNIQUE,
  company_name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  billing_day INT NOT NULL DEFAULT 1,
  tax_percent NUMERIC(6,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bw_clients_status ON bw_clients(status);

CREATE TABLE IF NOT EXISTS bw_client_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bw_client_id UUID NOT NULL REFERENCES bw_clients(id) ON DELETE CASCADE,
  source_id UUID REFERENCES bw_sources(id) ON DELETE SET NULL,
  label TEXT,
  mbps NUMERIC(12,3) NOT NULL DEFAULT 0,
  price_per_mbps NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bw_items_client ON bw_client_items(bw_client_id, is_active);

CREATE TABLE IF NOT EXISTS bw_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no TEXT NOT NULL UNIQUE,
  bw_client_id UUID NOT NULL REFERENCES bw_clients(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE,
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  due_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'UNPAID',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bw_invoices_client ON bw_invoices(bw_client_id, period_start DESC);
CREATE INDEX IF NOT EXISTS idx_bw_invoices_status ON bw_invoices(status);

CREATE TABLE IF NOT EXISTS bw_invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES bw_invoices(id) ON DELETE CASCADE,
  source_id UUID REFERENCES bw_sources(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  mbps NUMERIC(12,3) NOT NULL DEFAULT 0,
  price_per_mbps NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bw_invoice_items_invoice ON bw_invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS bw_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bw_client_id UUID NOT NULL REFERENCES bw_clients(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES bw_invoices(id) ON DELETE SET NULL,
  amount NUMERIC(14,2) NOT NULL,
  method TEXT NOT NULL DEFAULT 'CASH',
  reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bw_payments_client ON bw_payments(bw_client_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS upstream_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'IIG',
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  billing_day INT NOT NULL DEFAULT 1,
  currency TEXT NOT NULL DEFAULT 'BDT',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS upstream_bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_no TEXT NOT NULL UNIQUE,
  provider_id UUID NOT NULL REFERENCES upstream_providers(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  mbps NUMERIC(12,3) NOT NULL DEFAULT 0,
  price_per_mbps NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  due_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'UNPAID',
  due_date DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_upstream_bills_provider ON upstream_bills(provider_id, period_start DESC);

CREATE TABLE IF NOT EXISTS upstream_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id UUID NOT NULL REFERENCES upstream_providers(id) ON DELETE CASCADE,
  bill_id UUID REFERENCES upstream_bills(id) ON DELETE SET NULL,
  amount NUMERIC(14,2) NOT NULL,
  method TEXT NOT NULL DEFAULT 'BANK',
  reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_upstream_payments_provider ON upstream_payments(provider_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS reseller_package_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reseller_id UUID NOT NULL REFERENCES resellers(id) ON DELETE CASCADE,
  package_id UUID NOT NULL REFERENCES bandwidth_packages(id) ON DELETE CASCADE,
  wholesale_price NUMERIC(12,2) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(reseller_id, package_id)
);
CREATE INDEX IF NOT EXISTS idx_reseller_package_prices ON reseller_package_prices(reseller_id, is_active);

ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS scope_type TEXT NOT NULL DEFAULT 'ALL';
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS scope_id TEXT;
ALTER TABLE payment_sms_events ADD COLUMN IF NOT EXISTS matched_payment_id UUID;
ALTER TABLE payment_sms_events ADD COLUMN IF NOT EXISTS matched_by TEXT;
ALTER TABLE payment_sms_events ADD COLUMN IF NOT EXISTS matched_at TIMESTAMPTZ;
ALTER TABLE payment_sms_events ADD COLUMN IF NOT EXISTS match_note TEXT;

INSERT INTO bw_sources(name, kind, price_per_mbps)
  VALUES
    ('Internet', 'INTERNET', 0),
    ('FNA', 'FNA', 0),
    ('GGC', 'GGC', 0),
    ('Baishan', 'BAISHAN', 0),
    ('CDN', 'CDN', 0),
    ('BDIX', 'BDIX', 0)
  ON CONFLICT (name) DO NOTHING;
