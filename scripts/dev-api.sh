#!/usr/bin/env bash
# Local API hot-reload: rebuild shared-types + api once, then watch-compile the
# API (tsc -w) while `node --watch` restarts dist/main.js on every emit.
#
# Requires apps/api/.env (DB/REDIS_HOST=127.0.0.1) and Postgres/Redis running.
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm --filter @izandesk/shared-types build
pnpm --filter api build

pnpm --filter api dev &
TSC_PID=$!
cleanup() {
  trap - EXIT INT TERM
  kill "$TSC_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Run from apps/api so dotenv/config loads apps/api/.env (same cwd as `pnpm --filter api start`).
cd apps/api
node --watch dist/main.js
