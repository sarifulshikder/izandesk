# IzanDesk — MikroTik RouterOS all-in-one container (arm64)
# Mirrors the phpNuxBill container pattern: ONE Alpine image, supervisord
# running every service, app code + data on persistent volumes so the admin
# panel can self-update by replacing files (no image rebuild).
#
# Build (from repo root):
#   docker buildx build --platform linux/arm64 -f docker/router/Dockerfile \
#     -t izandesk-router:dev --load .
# Ship to router (tar import; RouterOS pull from plain-HTTP registry is flaky):
#   docker save izandesk-router:dev | gzip > /tmp/opencode/izan-router.tar.gz
#   then /tool/fetch from router to disk1 and /container add file=...
#
# Runtime services (supervisord): PostgreSQL 17 + PostGIS, Redis, API
# (Node, heap-capped), Web (Next standalone, loopback only), Caddy (:80/:443
# front door), FreeRADIUS (SQL against local PG).
# Volumes: /app (code — panel-updatable), /data/pgdata, /data/redis.

# --- build JS artifacts natively (fast; platform-independent) ---
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /build
RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY patches ./patches
RUN pnpm install --frozen-lockfile=false
COPY apps ./apps
COPY packages ./packages
COPY plugins ./plugins
RUN pnpm --filter @izandesk/shared-types build && pnpm --filter api build
# Web standalone, with /api rewrites baked to the in-container loopback API.
RUN INTERNAL_API_URL=http://127.0.0.1:4000 pnpm --filter web build \
  && mkdir -p apps/web/.next/standalone/apps/web/.next/static apps/web/.next/standalone/apps/web/public \
  && cp -R apps/web/.next/static/. apps/web/.next/standalone/apps/web/.next/static/ \
  && cp -R apps/web/public/. apps/web/.next/standalone/apps/web/public/

# --- arm node_modules (native deps like bcrypt must match target) ---
# pnpm has no prebuilt arm32 binary, so reuse the native-build node_modules
# (JS is platform-independent) and rebuild only the native addon(s).
FROM node:22-alpine AS deps
WORKDIR /deps
COPY --from=build /build/package.json /build/pnpm-lock.yaml /build/pnpm-workspace.yaml ./
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/apps/api/package.json ./apps/api/package.json
COPY --from=build /build/apps/web/package.json ./apps/web/package.json
COPY --from=build /build/packages/shared-types/package.json ./packages/shared-types/package.json
RUN BCRYPT_DIR=$(find /deps/node_modules/.pnpm -type d -path '*/node_modules/bcrypt' | head -1) \
  && if [ -n "$BCRYPT_DIR" ]; then cd "$BCRYPT_DIR" && npm run install; else echo "bcrypt not found"; exit 1; fi

FROM alpine:3.21 AS runtime
RUN apk add --no-cache \
      nodejs \
      postgresql17 postgresql17-contrib postgresql17-client postgis \
      redis \
      caddy \
      supervisor \
      freeradius freeradius-postgresql freeradius-sql \
      bash ca-certificates tzdata libpq procps

# App payload: arm64 node_modules + natively-built artifacts.
# The /app volume is seeded from this image on first run; the panel updater
# later replaces files inside the volume.
COPY --from=deps /deps/package.json /deps/pnpm-lock.yaml /deps/pnpm-workspace.yaml /app/
COPY --from=deps /deps/node_modules /app/node_modules
COPY --from=deps /deps/apps /app/apps
COPY --from=deps /deps/packages /app/packages
# Overlay built outputs (dist/.next) from the native build stage.
COPY --from=build /build/apps /app/apps
COPY --from=build /build/packages /app/packages
COPY --from=build /build/plugins /app/plugins
# Ensure any platform-specific binaries in the web standalone trace come from
# the arm64 node_modules (native build may have traced amd64 SWC binaries).
RUN rm -rf /app/apps/web/.next/standalone/node_modules/@next/swc-*-linux-* 2>/dev/null;     if [ -d /app/node_modules/@next ]; then mkdir -p /app/apps/web/.next/standalone/node_modules/@next && cp -a /app/node_modules/@next/swc-* /app/apps/web/.next/standalone/node_modules/@next/ 2>/dev/null || true; fi

# FreeRADIUS config (same files as the server deployment).
COPY docker/radius/clients.conf /etc/raddb/clients.conf
# Keep the SQL module as a template; entrypoint renders it with local DB creds.
COPY docker/radius/mods-enabled/sql /etc/raddb/sql.template
COPY docker/radius/mods-config/sql/main/postgresql/queries.conf /etc/raddb/mods-config/sql/main/postgresql/queries.conf
COPY docker/radius/sites-enabled/default /etc/raddb/sites-enabled/default
# The slim alpine FreeRADIUS image may not ship the EAP module; IzanDesk uses
# PAP/CHAP/MSCHAP for PPPoE+hotspot, so strip EAP references for the appliance.
RUN sed -i '/eap {/,/}/d; /^[[:space:]]*eap[[:space:]]*$/d' /etc/raddb/sites-enabled/default

# Router runtime glue.
COPY docker/router/supervisord.conf /etc/supervisor/supervisord.conf
RUN ln -sf /etc/supervisor/supervisord.conf /etc/supervisord.conf
COPY docker/router/Caddyfile /etc/caddy/Caddyfile
COPY docker/router/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh \
  && mkdir -p /data/pgdata /data/redis /data/logs /var/log/freeradius \
  && chown -R postgres:postgres /data/pgdata /data/logs \
  && chmod 700 /data/pgdata

VOLUME ["/app", "/data/pgdata", "/data/redis"]
EXPOSE 80 443 1812/udp 1813/udp
ENTRYPOINT ["/entrypoint.sh"]
