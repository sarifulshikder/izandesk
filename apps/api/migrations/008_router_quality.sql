-- Migration 008: continuous synthetic quality probes from each NAS to upstream
-- targets. Complements per-subscriber on-demand probes (007) by showing whether
-- a slowdown is isolated to one line or shared across the router/area.

CREATE TABLE IF NOT EXISTS router_probe_results (
  id BIGSERIAL PRIMARY KEY,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  router_id UUID NOT NULL,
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

CREATE INDEX IF NOT EXISTS idx_router_probe_router_time ON router_probe_results(router_id, recorded_at DESC);
