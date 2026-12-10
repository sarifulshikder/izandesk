-- 015: separate CLI enable (privileged-mode) password for OLTs.
-- Some platforms (e.g. VSOL V1600D) reject the login password at `enable`
-- and require a distinct enable password. Stored encrypted like `password`;
-- never returned by the API (only has_enable_password presence flag).
ALTER TABLE olts ADD COLUMN IF NOT EXISTS enable_password TEXT;
