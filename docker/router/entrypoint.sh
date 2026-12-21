#!/bin/sh
# IzanDesk all-in-one entrypoint (RouterOS container).
# 1) Initialise PostgreSQL (+PostGIS) into /data/pgdata on first boot and
#    create the app role/db. 2) Template the FreeRADIUS SQL module.
# 3) Hand over to supervisord as PID 1.
set -e

export TZ="${TZ:-Asia/Dhaka}"

# Alpine: /usr/libexec/postgresql<ver>/ (+ /usr/bin wrappers); Debian: /usr/lib/postgresql/<ver>/bin
PGBIN="$(ls -d /usr/libexec/postgresql*/bin /usr/lib/postgresql*/bin 2>/dev/null | sort -V | tail -1)"
[ -z "$PGBIN" ] && [ -x /usr/libexec/postgresql17/initdb ] && PGBIN=/usr/libexec/postgresql17
[ -z "$PGBIN" ] && [ -x /usr/bin/initdb ] && PGBIN=/usr/bin
if [ -z "$PGBIN" ]; then
  echo "[izandesk-router] FATAL: no PostgreSQL binaries found" >&2
  exit 1
fi
echo "[izandesk-router] postgresql bindir: $PGBIN"

mkdir -p /data/pgdata /data/redis /data/logs /run/postgresql
chown -R postgres:postgres /data/pgdata /data/logs /run/postgresql
chmod 700 /data/pgdata

if [ ! -f /data/pgdata/PG_VERSION ]; then
  echo "[izandesk-router] initialising PostgreSQL data directory..."
  : "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
  PW="$(mktemp)"
  printf '%s' "$POSTGRES_PASSWORD" > "$PW"
  chmod 600 "$PW"
  chown postgres:postgres "$PW"
  su postgres -c "$PGBIN/initdb -D /data/pgdata -U postgres --pwfile=$PW \
    --auth-local=trust --auth-host=scram-sha-256 --encoding=UTF8" >/dev/null
  rm -f "$PW"

  # Lean tuning for 1 GB RAM alongside the rest of the stack.
  cat >> /data/pgdata/postgresql.conf <<'CONF'
listen_addresses = '127.0.0.1'
max_connections = 60
shared_buffers = 64MB
work_mem = 4MB
maintenance_work_mem = 32MB
effective_cache_size = 256MB
CONF

  echo "[izandesk-router] PostgreSQL initialised."
fi

# Always ensure app role/password matches env (idempotent; survives password
# rotation and partial/failed inits).
su postgres -c "$PGBIN/pg_ctl -D /data/pgdata -o '-c listen_addresses=127.0.0.1' -w start" >/dev/null 2>&1
su postgres -c "PGPASSWORD=\"$POSTGRES_PASSWORD\" $PGBIN/psql -h 127.0.0.1 -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -v pguser=\"$POSTGRES_USER\" -v pgpass=\"$POSTGRES_PASSWORD\" -v pgdb=\"$POSTGRES_DB\"" <<'SQL'
SELECT 'CREATE ROLE ' || quote_ident(:'pguser') || ' LOGIN SUPERUSER PASSWORD ' || quote_literal(:'pgpass')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'pguser') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN SUPERUSER PASSWORD %L', :'pguser', :'pgpass') \gexec
SELECT 'CREATE DATABASE ' || quote_ident(:'pgdb') || ' OWNER ' || quote_ident(:'pguser')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'pgdb') \gexec
SQL
su postgres -c "$PGBIN/pg_ctl -D /data/pgdata -m fast -w stop" >/dev/null 2>&1

# Defaults / convenience exports for the app process (supervisord env).
export POSTGRES_USER="${POSTGRES_USER:-izandesk_user}"
export POSTGRES_DB="${POSTGRES_DB:-izandesk}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
export DB_PASSWORD="${DB_PASSWORD:-$POSTGRES_PASSWORD}"
export DB_HOST="${DB_HOST:-127.0.0.1}"
export DB_PORT="${DB_PORT:-5432}"
export DB_USER="${DB_USER:-$POSTGRES_USER}"
export DB_NAME="${DB_NAME:-$POSTGRES_DB}"
export REDIS_HOST="${REDIS_HOST:-127.0.0.1}"
export REDIS_PORT="${REDIS_PORT:-6379}"

# FreeRADIUS SQL module templating (same placeholders as the server deployment).
# NOTE: secrets must not contain '|' or '&' (sed delimiters) — appliance envs
# are generated alphanumeric.
if [ -f /etc/raddb/sql.template ]; then
  sed -e "s|__POSTGRES_USER__|${POSTGRES_USER:-izandesk_user}|g" \
      -e "s|__POSTGRES_PASSWORD__|${POSTGRES_PASSWORD}|g" \
      -e "s|__POSTGRES_DB__|${POSTGRES_DB:-izandesk}|g" \
      -e "s|izandesk-postgres|127.0.0.1|g" \
      /etc/raddb/sql.template > /etc/raddb/mods-enabled/sql
fi

# Sanity: the /app volume must have been seeded from the image on first run.
if [ ! -f /app/apps/api/dist/main.js ]; then
  echo "[izandesk-router] FATAL: /app volume is empty (image volumes did not seed)." >&2
  echo "[izandesk-router] Check the container volume mounts for /app." >&2
  exit 1
fi

echo "[izandesk-router] starting services under supervisord..."
exec supervisord -c /etc/supervisor/supervisord.conf
