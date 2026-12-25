-- 019: Hotspot audit hardening indexes.
-- Unique payment_ref per hotspot purchase (FOR UPDATE lookups assume one row),
-- and batch_no lookup support for voucher batches / reconciliation.
-- Guarded so pre-existing duplicate rows don't block startup; duplicates are
-- surfaced by the index creation failure in logs and can be cleaned manually.

CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_purchases_ref_unique ON hotspot_purchases(payment_ref);
CREATE INDEX IF NOT EXISTS idx_vouchers_batch_no ON hotspot_vouchers(batch_no);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_router ON hotspot_sessions(router_id);
