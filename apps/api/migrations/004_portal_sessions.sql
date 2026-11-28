-- 004: Server-revocable customer portal sessions
--
-- A portal JWT now carries a jti that must match an unrevoked row here.
-- Logout, password changes and "revoke this device" update revoked_at.

CREATE TABLE IF NOT EXISTS portal_sessions (
  id UUID PRIMARY KEY,
  subscriber_id UUID NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_portal_sessions_subscriber ON portal_sessions(subscriber_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_sessions_expiry ON portal_sessions(expires_at);
