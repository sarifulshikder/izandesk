# Staging rehearsal runbook

How the 2026-12-10 rehearsal was run, what it proved, and the gotchas it
surfaced. Reusable for every future clean deployment.

## Topology used for the rehearsal

Isolated compose project (`izandesk-staging`) next to the dev stack:

- Staging env file in `/tmp/opencode/staging/.env` (generated secrets;
  admin password in `/tmp/opencode/staging/admin-password.txt`)
- `docker-compose.override.yml` in the same temp dir: unique
  `container_name`s, `!override` volumes (dedicated `staging_backups`
  volume instead of the shared bind mount), and explicit port mappings
  `4100:4100` (api) / `3100:3000` (web)
- Only `postgres`, `redis`, `api`, `web` started (no FreeRADIUS/WireGuard/
  GenieACS/Caddy — core flows don't need them)

```bash
docker compose --env-file /tmp/opencode/staging/.env \
  -p izandesk-staging \
  -f docker/docker-compose.yml \
  -f /tmp/opencode/staging/docker-compose.override.yml \
  up -d postgres redis api web
```

Teardown: same command with `down -v`.

## Gotchas found (all fixed in code/config)

1. **`API_PORT` must match the container-side port.** Compose maps
   `${API_PORT}:4000` (host→container 4000) while the app listens on
   `$API_PORT` *inside* the container. Setting `API_PORT=4100` without a
   ports override makes the API unreachable while looking "up". Either
   keep `API_PORT=4000` and map host ports via an override, or override
   `ports: ["4100:4100"]` as done here.
2. **Bcrypt hashes in env files get mangled by compose interpolation**
   (`$2b$12$…` is read as variable references). Use
   `BOOTSTRAP_ADMIN_PASSWORD` (hashed at boot, cost 12) or escape every
   `$` as `$$` in the hash value.
3. **`GENIEACS_UI_JWT_SECRET` was not passed to the api service**, so
   strict-mode boot always failed under production compose. Fixed with an
   env passthrough in `docker/docker-compose.yml`.
4. **`ERR_PNPM_IGNORED_BUILDS` for `cpu-features`** (ssh2's optional native
   dep) broke container installs. `pnpm-workspace.yaml` now sets
   `cpu-features: false` in `allowBuilds` (pure-JS fallback is fine).
5. **Cross-version dumps:** PG18 `pg_dump` emits `SET transaction_timeout`
   and `\restrict` meta-commands that PG16 psql rejects. Restores sanitize
   both (`sanitizePgDump` in `backup-crypto.ts`) — always restore through
   the sanitizer or strip those lines when piping dumps manually.

## Restore procedure (encrypted backup → fresh DB)

```bash
# 1. Decrypt + sanitize inside a container that has the passphrase
docker exec izandesk-api node -e \
  "const fs=require('fs');const c=require('/app/apps/api/dist/integrations/backup-crypto.js');\
const enc=fs.readFileSync('/app/backups/<backup>.sql.enc');\
fs.writeFileSync('/app/backups/.restore.sql', c.sanitizePgDump(c.decryptBuffer(enc, process.env.BACKUP_ENCRYPTION_PASSPHRASE).toString('utf8')), {mode:0o600})"
docker cp izandesk-api:/app/backups/.restore.sql /tmp/restore.sql
docker exec izandesk-api rm -f /app/backups/.restore.sql

# 2. Restore into the empty staging database, then delete the plaintext
docker exec -i izandesk-staging-postgres psql -U izandesk_user -d izandesk \
  -v ON_ERROR_STOP=1 -q < /tmp/restore.sql
rm -f /tmp/restore.sql
```

Restored dumps carry the source DB's encrypted secrets (gateway/router
credentials). With fresh staging encryption keys those values are
unreadable — expected. **Re-enter device/gateway secrets after a restore**
instead of trusting restored ciphertext.

## Smoke checklist (all passed 2026-12-10)

- [x] `GET /api/health` → ok, `dbReady: true` (strict mode boot, demo accounts off)
- [x] Migrations 014/015 applied on the restored (013) schema at boot
- [x] Demo login (`admin123`) **rejected** — restored demo rows cannot sign in with `DISABLE_DEMO_ACCOUNTS=true`
- [x] Bootstrap admin login works; subscriber total = 60 (restored data)
- [x] `GET /api/docs/openapi.json` without token → 401
- [x] Create subscriber with package → starts `EXPIRED` (payment-gated)
- [x] Portal login for the new subscriber works
- [x] Admin renew (recorded payment = package price) → `ACTIVE`, expiry extended
- [x] Encrypted backup run → `.sql.enc` + offsite copy in staging volume
- [x] Web (production build) serves 200 on the staging port
- [x] Browser hardening headers on API and web (nosniff, SAMEORIGIN, referrer,
      permissions, frame-ancestors CSP, no X-Powered-By)
- [x] Strict readiness profile (`EXPECT_PRODUCTION_PROFILE=1 EXPECT_DEMO_DISABLED=1
      pnpm test:readiness`): zero security warnings, migrations/checksums,
      queues, system health, billing health and scheduled encrypted backups
- [x] Accessibility (axe WCAG A/AA on login/dashboard/subscribers/billing/tickets/
      reseller + keyboard skip link/command palette) and Pixel 7 mobile
      regression checks in the desktop/mobile Playwright projects
- [x] Opt-in mutation suite against disposable stacks (invoice adjustment/waiver
      and payment idempotency, reseller top-up single-credit/binding, subscriber
      mark-left/undo-left/trash/restore/RBAC, plus existing GIS/CRM/OLT/MCP flows)

## Known remaining manual steps for a real pilot

- Rotate any secret that existed in a restored dump (DB password, gateway
  webhook secrets, device credentials) — treat the dump as compromised
  once it has left the source host.
- The tracked `backups/izandesk-2026-11-15…sql` in git history predates
  the `backups/` gitignore; purge + rotate if it contains real data.
