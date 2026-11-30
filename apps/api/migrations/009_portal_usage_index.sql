-- Migration 009: index for the self-care usage window query (last 31 days).
CREATE INDEX IF NOT EXISTS idx_radacct_username_start ON radacct(username, acctstarttime DESC);
