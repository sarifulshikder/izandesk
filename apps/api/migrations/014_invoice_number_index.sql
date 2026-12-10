-- 014: pattern-ops index for invoice numbering.
-- nextInvoiceNumber() runs COUNT(*) WHERE invoice_number LIKE 'INV-YYYYMM-%'
-- per invoice; without a pattern-ops index that is a seq scan per invoice
-- (O(n^2) over a monthly batch). initDb() creates the same index.
CREATE INDEX IF NOT EXISTS idx_invoices_number_pattern ON invoices (invoice_number varchar_pattern_ops);
