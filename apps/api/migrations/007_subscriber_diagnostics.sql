-- Migration 007: per-subscriber network quality samples and active probes.
-- Complements 006_snmp_traffic.sql (rates) with the signals needed to explain
-- "slow internet / buffering": drops, errors, latency, jitter and loss.

CREATE TABLE IF NOT EXISTS subscriber_session_quality (
  id BIGSERIAL PRIMARY KEY,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  subscriber_id UUID,
  router_id UUID,
  username TEXT NOT NULL,
  rx_bps BIGINT NOT NULL DEFAULT 0,
  tx_bps BIGINT NOT NULL DEFAULT 0,
  rx_delta_bytes BIGINT NOT NULL DEFAULT 0,
  tx_delta_bytes BIGINT NOT NULL DEFAULT 0,
  in_discards BIGINT NOT NULL DEFAULT 0,
  out_discards BIGINT NOT NULL DEFAULT 0,
  in_errors BIGINT NOT NULL DEFAULT 0,
  out_errors BIGINT NOT NULL DEFAULT 0,
  queue_drops BIGINT NOT NULL DEFAULT 0,
  plan_down_mbps NUMERIC(10,2),
  plan_up_mbps NUMERIC(10,2),
  source TEXT NOT NULL DEFAULT 'snmp'
);

CREATE INDEX IF NOT EXISTS idx_sub_quality_sub_time ON subscriber_session_quality(subscriber_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_quality_user_time ON subscriber_session_quality(username, recorded_at DESC);

CREATE TABLE IF NOT EXISTS subscriber_probe_results (
  id BIGSERIAL PRIMARY KEY,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  subscriber_id UUID,
  router_id UUID,
  target TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'mikrotik',
  packets_sent INTEGER NOT NULL DEFAULT 0,
  packets_received INTEGER NOT NULL DEFAULT 0,
  loss_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  rtt_min_ms NUMERIC(10,2),
  rtt_avg_ms NUMERIC(10,2),
  rtt_max_ms NUMERIC(10,2),
  jitter_ms NUMERIC(10,2)
);

CREATE INDEX IF NOT EXISTS idx_sub_probe_sub_time ON subscriber_probe_results(subscriber_id, recorded_at DESC);
