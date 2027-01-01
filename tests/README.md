# Playwright smoke suite

Verifies the reseller portal and the shared subscriber wizard against a running
dev stack. It **does not start a server** — bring up `pnpm dev:all` (or the Docker
dev containers) first.

## Run

```bash
pnpm test:e2e                 # safe, read-only smoke + desktop/mobile regression
pnpm test:e2e:a11y            # axe WCAG A/AA + keyboard accessibility checks
pnpm test:e2e:mobile          # Pixel 7 viewport, bottom nav, overflow, wizard checks
pnpm test:e2e:mutations       # opt-in create/edit/delete/money flows
                              # (billing, reseller top-up, lifecycle, GIS, MCP)
pnpm test:readiness           # read-only production-readiness probe (API+web)
pnpm test:preflight           # payment-idempotency duplicate/orphan preflight
pnpm test:mcp                 # standalone MCP JSON-RPC protocol smoke test
pnpm test:snmp                # router/NAS SNMP config CRUD smoke (disposable router)
pnpm test:diagnostics         # per-subscriber live diagnostics/snapshots/probes smoke
BKASH_WEBHOOK_SECRET=... pnpm test:billing-webhook  # signed webhook + idempotency
pnpm seed:e2e                 # idempotent demo fixtures for a fresh disposable stack
node scripts/smoke-security.mjs  # guards, TOTP, secret encryption, rate limiter (after api build)
```

The self-care checkout, created-EXPIRED recharge and webhook smoke checks create
throwaway `SC-E2E-*` / `SC-WH-*` subscribers. All use
`scripts/cleanup-e2e-fixtures.sh` in `finally` / `trap EXIT` so the subscriber,
pending/completed payment, webhook event and RADIUS rows are removed even on
failure. The webhook smoke also asserts the RADIUS projection before and after
reactivation: restricted/DISABLED before the verified payment, then `SYNCED`
with a usable password and no walled-garden group afterwards.

Tests target `http://localhost:3000` by default. For a fast, deterministic run
against the Docker stack, start the optional built web server and point the suite
at it (first start builds once, subsequent runs are fast):

```bash
pnpm test:e2e:docker
```

That script starts the `web-e2e` profile container and points Playwright at
`http://localhost:3100`. `web-e2e` builds from an isolated copy of the source
with its own node_modules volume, so the hot-reloading `web` service on `:3000`,
the public URL and generated files in the working tree are unaffected.

Point at another host explicitly with `E2E_BASE_URL=https://your-host` (only do
this for a disposable environment when running `test:e2e:mutations`). The smoke
suite itself is read-only; the reseller wizard and tenant-scoping checks seed
their own disposable subscriber. GIS checks still expect seeded topology, so run
`pnpm seed:e2e` once against a fresh disposable stack first. CI does this
automatically.

CI (`.github/workflows/e2e-smoke.yml`) boots `postgres`, `redis`, `api` and `web`
from `docker/docker-compose.yml`, waits for `/api/health` (readiness) and the web
root, then runs the default (non-mutating) desktop + mobile suite against
`http://localhost:3000` on every push to `master`, pull request and manual
dispatch. The main gate also runs typecheck, web lint, OpenAPI drift, production
builds, database preflight, API unit/regression tests, the readiness probe, the
standalone `pnpm test:mcp` protocol smoke and `scripts/smoke-security.mjs`.

Two additional jobs run on the weekly schedule and manual dispatch against fresh
disposable stacks:

- **mutations** — `pnpm test:e2e:mutations` (`E2E_MUTATIONS=1`), covering billing
  adjustment/waiver/payment idempotency, reseller top-up approval binding and
  single-credit, subscriber mark-left/undo-left/trash/restore/RBAC, and the
  existing GIS/MCP/CRM/OLT mutation flows.
- **production-readiness** — boots the stack with `NODE_ENV=production`,
  `SECURITY_STRICT_MODE=true`, `DISABLE_DEMO_ACCOUNTS=true`, disabled LAN origins,
  encrypted KYC/secrets, scheduled backups and a bootstrap admin, then runs
  `EXPECT_PRODUCTION_PROFILE=1 EXPECT_DEMO_DISABLED=1 pnpm test:readiness`.

The demo/CI smoke job opts into the demo security profile
(`DISABLE_DEMO_ACCOUNTS=false`, `SECURITY_ALLOW_INSECURE_DEMO=true`); real
deployments must leave that flag unset. Never run `test:e2e:mutations` against a
live customer stack.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_BASE_URL` | `http://localhost:3000` | App under test (`http://localhost:3100` for the built `web-e2e` container) |
| `E2E_WEB_PORT` | `3100` | Host port for the optional `e2e` profile service |
| `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` | `admin@izandesk.com` / `admin123` | Admin login |
| `E2E_RESELLER_EMAIL` / `E2E_RESELLER_PASSWORD` | `reseller@cybernet.bd` / `reseller123` | Partner login |
| `E2E_RESELLER_ID` | resolved from `/api/resellers` | Partner id for scoping assertions |
| `E2E_MUTATIONS` | unset | Enables the opt-in mutating checks (disposable stack only) |
| `E2E_NOC_EMAIL` / `E2E_NOC_PASSWORD` | `noc@izandesk.com` / `noc123` | Read-only NOC identity for RBAC denial checks |
| `E2E_BILLING_EMAIL` / `E2E_BILLING_PASSWORD` | `billing@izandesk.com` / `billing123` | Billing-operator identity for lifecycle checks |
| `API_URL` / `WEB_URL` | `http://localhost:4000` / `http://localhost:3000` | Targets for `test:readiness` |
| `EXPECT_PRODUCTION_PROFILE` | unset | Strict readiness assertions (production security flags, zero warnings, backups) |
| `EXPECT_DEMO_DISABLED` | unset | Assert demo logins are rejected |
| `ALLOW_FAILED_ENFORCEMENT` | unset | Demo-only warning escape hatch for legacy terminal enforcement rows (never production) |
| `BKASH_WEBHOOK_SECRET` | required for `test:billing-webhook` | bKash webhook signing secret (never commit) |
| `E2E_API_URL` | `http://localhost:4000` | API used by the standalone billing webhook smoke |
| `E2E_PACKAGE_ID` | `profile-v777` package id | Package used by the billing webhook smoke |
| `E2E_POSTGRES_CONTAINER` | `izandesk-postgres` | Container used by the disposable-fixture cleanup script |

## Coverage

- All 17 reseller portal tabs render with no console errors or failed `/api/` calls.
- Add and Edit open the shared four/five-step wizard for both reseller and admin,
  including the `?new=1` deep link.
- Dashboard KPI cards navigate to the Complaints and Parental Control modules.
- The reseller mobile bottom nav exposes both new tabs with query-aware active
  state and no horizontal overflow at phone widths.
- A reseller gets `404` for KYC, live status, customer detail and complaint
  creation against a foreign subscriber.
- GIS: resellers get `403` from every GIS/topology-mutation endpoint (including
  geocoding, live sessions, audit and trash), read-only roles can browse the map
  and governance views but get `403` on mutations, viewport `bbox` filtering
  returns only pins in view, direct URL navigation shows the access-restricted
  page, and the admin workbench renders its KPIs, layers, Satellite/Streets
  switch, heatmap and live toggles without API errors or phone-width overflow.
- The MCP Server settings tab renders key management, tool allowlisting and a
  client-config template; `/api/mcp/tools` returns the role-safe catalog; and the
  audit deep link filters to MCP events.
- (Opt-in) A scoped, read-only MCP key can be created, used for `tools/list` and
  revoked.
- Security settings render TOTP enrollment and active sessions; the audit CSV
  export requires a session and honours the `entity_type` filter; unknown
  accounts hit progressive lockout with `Retry-After`; and logout revokes the
  current session.
- The login page's Customer tab switches to an inline self-care form without
  leaving `/`. (Opt-in) a valid customer sign-in then opens `/portal` with a
  `portal_token`, and its disposable subscriber is cleaned up afterwards.
- The global staff header and customer portal expose an EN/বাংলা language
  toggle. The selected language persists in `localStorage`, updates `<html lang>`,
  and switches the shared header/sidebar/portal labels. Every portal label has a
  reviewed English/বাংলা dictionary entry.
- Accessibility: login, staff dashboard, subscribers, billing, tickets and the
  reseller portal are scanned with axe against WCAG 2.0/2.1 A + AA; the staff
  workspace skip link, primary navigation landmark and keyboard command palette
  (open with Ctrl/⌘+K, Escape to close) are verified.
- Mobile (Pixel 7): login, dashboard bottom nav, subscribers list and wizard,
  billing/tickets layouts and ticket modal, and the reseller portal bottom nav
  switch without horizontal overflow; the wizard and ticket modal stay inside
  the viewport.
- Subscriber 360° quick actions and dashboard renewal-queue SMS (intercepted
  API, no mutations): invoice buttons fetch a signed share link before
  downloading the PDF, SMS reports provider failures and simulated dispatches
  distinctly without false communication logs, renew previews preserve the
  business-timezone expiry time, and created-EXPIRED renewals lock the package
  price and term.
- Readiness probe: `/api/live`, `/api/ready`, `/api/health`, browser hardening
  headers on API and web (nosniff, SAMEORIGIN, referrer policy, permissions
  policy, frame-ancestors CSP, no X-Powered-By), authenticated-only OpenAPI
  spec, strict security status (production profile), applied migration
  checksums, active BullMQ queues, system health, billing convergence health
  and scheduled/encrypted backups (production profile).
- (Opt-in) Invoice adjustments/waivers are bounded, recorded payments are
  idempotent per gateway transaction id, and waived dues are not recreated by a
  later payment (it becomes advance credit once).
- (Opt-in) Reseller wallet top-up approval is bound to the reseller path,
  restricted to billing roles, credits the wallet/ledger exactly once, and
  cannot be replayed.
- (Opt-in) Subscriber `mark-left` / `undo-left` transitions and soft-delete
  Trash → restore → permanent delete are audited and guarded by role (NOC and
  resellers denied; permanent delete Super Admin only).
- The customer portal is a task-focused control room: subscription banner with
  validity countdown, proactive alerts, quick actions, one-click pay/renew,
  usage charts, authenticated speed test, device picker, session revocation and
  a profile form that cannot edit staff-verified NID data. Sections are real
  URLs (`/portal/pay-now`, `/portal/plans`, `/portal/profile`, …), so nav clicks,
  browser history and shared links all open the requested section. Checkout opens
  the bKash-hosted page when sandbox credentials and a registered callback are
  configured; otherwise the staging fallback opens a same-origin
  `/portal/sandbox-checkout` page that completes only through a server-signed
  webhook. No internal `.local` host is exposed to customers.
- Portal tokens are revocable: logout and password changes reject an old token immediately. Checkout responses expose only the server-owned amount/reference/URL and never the raw payment row, gateway token or client secret. (Opt-in) those mutations and the sanitized checkout shape are exercised against disposable subscribers.
- (Opt-in) unsigned bKash cancel/fail redirects are treated as hints only: they
  never complete a pending payment or leak its reference, and provider amount
  mismatches are rejected against the server-owned checkout amount.
- (Opt-in) A reseller can create and delete a subscriber through the wizard.
- (Opt-in) An admin can create, edit, drag, undo a drag and delete a GIS box,
  create, rename and delete a GIS area, and bulk-import boxes/routes from a
  GeoJSON FeatureCollection, and verify a deleted area is snapshotted into the
  trash, recorded in the audit log and restorable. All test data is removed
  afterwards.

---

## API unit / regression tests

Run directly with Node (no server required):

```bash
pnpm --filter api test
```

All 14 test files run sequentially and must pass with **0 failures**:

| File | Tests | What it covers |
|------|------:|----------------|
| `ai.test.cjs` | 39 | AI copilot intent engine, role scoping, action allowlist |
| `acs.test.cjs` | 34 | TR-069/GenieACS subscriber self-care, Wi-Fi update auth |
| `security-regressions.test.cjs` | 38 | Staff auth guards, TOTP, MFA step-up, session revocation |
| `portal-security-regressions.test.cjs` | 16 | Portal token isolation, cross-subscriber guards |
| `portal-gaps-regressions.test.cjs` | 19 | Enabled-gateway list, TERMINATED checkout block, expiry-day boundary, announcements from DB, payment-method validation, active-only sessions, revoke-others, profile empty-string clearing |
| `billing-regressions.test.cjs` | 37 | Invoice idempotency, overpayment credit, webhook validation |
| `package-purchase-regressions.test.cjs` | 23 | Package checkout price lock, created-EXPIRED activation |
| `ops-regressions.test.cjs` | 30 | Scheduler, enforcement outbox, billing-health sweep |
| `platform-upgrades.test.cjs` | 31 | Secret re-encryption, migration idempotency |
| `captive-regressions.test.cjs` | 22 | Captive brand resolver, state description, walled-garden flow |
| `created-expired.test.cjs` | 38 | Created-EXPIRED lifecycle end-to-end |
| `event-alerts.test.cjs` | 21 | Event bus, webhook dispatch, Telegram/SMS alert hooks |
| `telegram.test.cjs` | 39 | Telegram bot notification formatting and delivery |
| `usage-regressions.test.cjs` | 54 | Usage/quota accounting, monthly quota source resolution |

**Total: 445 tests, 0 failures** (last run 2026-11-29).
