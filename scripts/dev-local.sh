#!/usr/bin/env bash
# One-command local dev stack:
#   - starts Postgres + Redis from docker/docker-compose.yml
#   - rebuilds shared-types + api
#   - runs API in watch mode (tsc -w + node --watch) on :4000
#   - runs Next.js web dev server (HMR) on :3000
#
# Prerequisites (gitignored):
#   docker/.env       - copy from docker/.env.example and set secrets
#   apps/api/.env     - copy from apps/api/.env.example, set DB/REDIS hosts to 127.0.0.1
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f docker/.env ]; then
  echo "[dev-local] Missing docker/.env. Copy docker/.env.example to docker/.env and set secrets first." >&2
  exit 1
fi
if [ ! -f apps/api/.env ]; then
  echo "[dev-local] Missing apps/api/.env. Copy apps/api/.env.example to apps/api/.env and set DB/REDIS to 127.0.0.1." >&2
  exit 1
fi

if docker info >/dev/null 2>&1; then
  (cd docker && docker compose up -d postgres redis)
else
  echo "[dev-local] Docker daemon not reachable; skipping container startup (run 'newgrp docker' or start postgres/redis manually)." >&2
fi

pnpm --filter @izandesk/shared-types build
pnpm --filter api build

pids=()
cleanup() {
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM

pnpm --filter api dev &
pids+=($!)
# Run from apps/api so dotenv/config loads apps/api/.env.
(cd apps/api && node --watch dist/main.js) &
pids+=($!)
pnpm --filter web dev &
pids+=($!)

wait -n
