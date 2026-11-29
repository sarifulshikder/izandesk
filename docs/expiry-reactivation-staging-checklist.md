# Expiry → self-service renewal staging checklist

Target deployment: `https://izandesk.duckdns.org/`

Use this after deploying the package-purchase / reactivation changes. Do **not** run mutation checks against production customer data.

## 1. Deploy order

1. **Deploy/restart the API first.**
   - `initDb()` applies the new schema at boot:
     - `payments.purpose`
     - `payments.package_id`
     - `enforcement_outbox`
   - Confirm startup logs have no `[DB] enforcement outbox skipped` warning.
2. **Deploy/rebuild the web app.**
   - The updated `/portal` and `/expired` pages need the new production build.
3. **Keep the API supervised.**
   - `billing-due-policy-sweep`, `enforcement-outbox-worker`, and `billing-health-sweep` run inside the API process.

## 2. Environment / gateway configuration

Set these on the API container/service:

```bash
PUBLIC_BASE_URL=https://izandesk.duckdns.org
PORTAL_URL=https://izandesk.duckdns.org/portal
CAPTIVE_PORTAL_BASE_URL=https://izandesk.duckdns.org
```

Payment gateway settings (per chosen gateway):

- Webhook endpoint: `https://izandesk.duckdns.org/api/billing/webhooks/<gateway>`
- Webhook secret: must be configured; unsigned events are rejected.
- bKash callback URL: `https://izandesk.duckdns.org/api/billing/payments/bkash/callback`
  - The callback is allowlisted per bKash merchant app and credential set.
    Register this exact URL for the credentials in use. Otherwise bKash `create`
    returns `2049 Invalid Merchant Callback URL`.
  - The live app has this callback registered; a real hosted checkout and
    callback were verified end to end. The public demo sandbox credentials do
    **not**: sandbox `create` still returns `2049` until this URL is registered
    in the bKash sandbox merchant portal.
  - The plugin/callback config must override captive `return_url=/expired`;
    a customer return URL is never sent as the bKash callback.
- bKash sandbox credentials are supplied to the API container via
  `BKASH_SANDBOX_APP_KEY`, `BKASH_SANDBOX_APP_SECRET`,
  `BKASH_SANDBOX_USERNAME`, `BKASH_SANDBOX_PASSWORD`,
  `BKASH_SANDBOX_BASE_URL` and `BKASH_CALLBACK_URL` in `docker/.env`.
  Keep these values in the ignored file; never commit them.
- Live credentials are supported via the matching `BKASH_LIVE_*` variables in
  `docker/.env` and the gateway row set to `mode=LIVE`. This is a real-money
  opt-in: only enable it for an explicitly authorized test and restore
  `mode=SANDBOX` afterward. Never weaken webhook signature verification or let
  the browser submit a signed webhook; all amounts remain server-owned.
- Public checkout fails closed when the gateway is disabled or unconfigured.

For **staging only**, a local simulated checkout can be enabled:

```bash
PORTAL_SANDBOX_CHECKOUT=1
```

It only works when the gateway row has `mode=SANDBOX`. Never enable this in production.

With valid credentials and a registered callback, the portal opens the bKash-hosted
checkout URL returned by bKash. In staging with `mode=SANDBOX`, the same-origin page
at `/portal/sandbox-checkout?payment_ref=...&amount=...` is the fallback when bKash
credentials are absent or checkout creation fails (for example `2049`). It asks the
API to submit a server-signed webhook; the browser never sees the webhook secret and
cannot approve a payment by itself. Production and `mode=LIVE` fail closed instead of
minting a simulated checkout. The old `sandbox-payments.izandesk.local` URL is removed
because public DNS cannot resolve it; public checkout must never expose internal
`.local` hosts.

### Live callback verification (authorized real-money test only)

1. Set `BKASH_LIVE_*` in ignored `docker/.env`, pass them into the API container,
   and set the gateway row to `mode=LIVE` with `enabled=true`.
2. Create a checkout from a disposable `SC-E2E-*` fixture. Confirm the response has
   `host=payment.bkash.com`, `simulated=false`, `mode=LIVE`, and the server-owned
   amount; never accept a caller-supplied amount.
3. Approve the payment in a browser. Confirm:
   - bKash redirects to `/portal?bkash=success&payment_ref=...`;
   - the payment is `COMPLETED` with that exact amount and one row only;
   - the subscriber is `ACTIVE` and RADIUS rows are restored/unrestricted;
   - replaying the callback returns `Payment already completed` and creates no
     second payment.
4. Clean the fixture with `scripts/cleanup-e2e-fixtures.sh`, restore `mode=SANDBOX`,
   remove the `BKASH_LIVE_*` lines from `docker/.env`, and recreate the API container.

## 3. Fast database verification

Run inside the API container or with the app DB client:

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_name = 'payments'
  AND column_name IN ('purpose', 'package_id')
ORDER BY column_name;

SELECT to_regclass('public.enforcement_outbox');
```

Expected: both columns and the `enforcement_outbox` table exist.

## 4. Rakib scenario

Use a test subscriber and a package with `validity_value=1`, `validity_unit=CALENDAR_MONTH`.

### A. First purchase / activation

1. Create the subscriber with that package.
2. Confirm:
   - `subscribers.status='EXPIRED'`
   - `suspension_source='CREATION'`
   - portal login still works with the **portal** password, not the PPPoE secret.
3. In `/portal` → **Plans**, click **Buy/Renew**.
4. Complete checkout.
5. Confirm:
   - `payments.status='COMPLETED'`
   - `payments.purpose='PACKAGE_PURCHASE'`
   - `payments.package_id=<selected package id>`
   - exactly **one** completed payment for the transaction
   - no second `ADM-RECHARGE-*` payment
   - `subscribers.status='ACTIVE'`
   - new `expiry_date` = today + package validity in the business timezone
   - UI shows the new expiry and “Internet restored”

### B. Expiry day

On the package expiry date:

1. Wait for the 60-second due-policy sweep.
2. Confirm:
   - internet session is blocked/redirected,
   - `/portal` and `/expired` remain reachable through the walled garden,
   - portal shows `EXPIRED` and days remaining `0`.
3. Confirm the boundary rule: restriction starts **on** the expiry date, not at the next UTC midnight.

### C. Renewal after expiry

1. From `/expired`, select the same or another active package.
2. Complete online checkout.
3. Confirm:
   - one completed payment,
   - subscriber `ACTIVE`,
   - expiry extended from today (not from the lapsed date),
   - RADIUS/MikroTik state restored,
   - captive redirect entries removed,
   - UI polls payment status and confirms restoration without manual refresh.

## 5. Useful verification queries

Replace the identifiers with the test subscriber’s values:

```sql
SELECT id, status, expiry_date, suspension_stage, suspension_source,
       walled_garden, current_due
FROM subscribers
WHERE client_code = 'TEST-RAKIB';

SELECT payment_ref, purpose, package_id, amount, status, trx_id, created_at
FROM payments
WHERE subscriber_id = '<subscriber-id>'
ORDER BY created_at DESC
LIMIT 10;

SELECT id, action, status, attempts, last_error, next_attempt_at
FROM enforcement_outbox
WHERE subscriber_id = '<subscriber-id>'
ORDER BY created_at DESC
LIMIT 10;

SELECT username, attribute, value
FROM radcheck
WHERE username = '<pppoe-username>';
```

For RADIUS hard suspension expect `Auth-Type := Reject`; for walled garden expect restricted attributes/address list rather than a full reject.

## 6. Failure-path checks

- **Webhook replay:** deliver the same signed event twice. Expect one completed payment; second delivery returns duplicate.
- **Failed side effect:** temporarily break the payment write path. Event must remain `processed=false` and be retried.
- **Disabled gateway:** `enabled=false` must return HTTP 403 and create no pending payment.
- **Underpayment:** amount below server package price must not activate.
- **Unrelated dues:** a package purchase must extend validity without clearing a separate open invoice.
- **Router outage:** point the subscriber at an unreachable router, complete a purchase, then restore the router. The outbox worker should converge DB and network state.
- **Paid but not active:** `GET /api/system/billing-health` must eventually report zero for `paidNotActive`.
- **Abandoned checkout:** a `PENDING`/`VERIFYING` row older than 30 minutes is moved to `ABANDONED` by `billing-health-sweep` so it no longer generates endless Telegram warnings. A later signed webhook or bKash execute can still complete that row; unauthenticated cancel/fail callbacks still mutate nothing.
- **OLT discovery:** discovery only auto-links by ONU name; cross-OLT FDB MAC correlation stays an explicit `/api/olt/auto-link` operation so an unreachable SNMP host cannot stall discovery for minutes.

## 7. Health endpoint

Authenticate as `SUPER_ADMIN` or `NOC_ENGINEER`:

```bash
curl -sS \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://izandesk.duckdns.org/api/system/billing-health
```

Healthy response has `healthy: true` and all counts zero. The sweep also returns
`expiredCheckouts`, the number of stale checkout rows it closed in that tick.
After resolving a `BILLING_HEALTH` condition, acknowledge the related NOC alert so
historical warnings do not look open; no new Telegram message is sent once the
count returns to zero.

Telegram NOC messages render their `Time:` in the configured
`general.timezone` (`Asia/Dhaka`, e.g. `2026-11-29 16:43:09 GMT+6`), not UTC.
Node containers also set `TZ=${TZ:-Asia/Dhaka}` for local log timestamps.
Stored timestamps stay UTC ISO strings, and PostgreSQL intentionally keeps UTC
so `CURRENT_DATE`-based billing queries do not shift at Dhaka midnight.

## 7a. Named operational alerts

`NOC_ALERT` Telegram messages now use stable titles so each event is easy to
recognise and deduplicate:

- Subscriber lifecycle (`INFO`, except expiry/suspension `WARNING`): created,
  updated, renewed, package changed, expired, suspended, reactivated.
- Subscriber connectivity (`INFO`, entity-scoped, 120-minute dedupe): offline
  after a 5-minute PPP grace period, and back online only if an outage was
  actually reported.
- Device connectivity: router/RADIUS NAS and SNMP-managed OLT offline
  (`CRITICAL`) and back online (`INFO`). A first-seen `UNKNOWN` state is a
  baseline, not an outage; simulated telemetry never marks hardware offline.

A recovery acknowledges the matching open outage alert, so a later outage is
not mistaken for a continuation. Categories can be muted in Settings →
Notifications (`alert_subscriber_lifecycle`, `alert_subscriber_connectivity`,
`alert_device_connectivity`). Alert failures are advisory and never block
payment, entitlement, or provisioning work.

## 7b. Portal usage and live traffic data

Customer usage comes from one shared helper so the portal, staff subscriber
view, and FUP enforcement agree:

- **Accounting first:** `radacct` is preferred, with session byte counters
  allocated across the Dhaka billing month by overlap. `acctoutputoctets` is
  download and `acctinputoctets` is upload, matching the customer labels.
- **Derived fallback:** when `radacct` has no rows in the window, usage comes
  from `subscriber_session_history` interval deltas. The same fallback feeds
  `/api/portal/usage`, FUP checks, staff subscriber quota, and reseller
  bandwidth reports. Empty history is reported as `source: 'none'` rather than
  silently looking like zero usage. A transient accounting error never clears
  an active FUP throttle.
- **Month boundary:** month start is calculated in `Asia/Dhaka`, then converted
  back to UTC for the query. PostgreSQL itself stays UTC so billing
  `CURRENT_DATE` checks do not shift at Dhaka midnight.
- **Caps are decimal GB:** `data_cap_gb` means `1e9` bytes, matching the portal's
  GB/MB/KB formatter. `fup_exempt` suppresses both warnings and enforcement.
- **Live rates:** MikroTik `/ppp/active` counters (`rx-byte` / `tx-byte`) are
  sampled once per poll and converted to deltas and bps in process. A fresh
  install reports `rate_available:false` until a second sample exists; the
  portal shows "Live rate unavailable" instead of a fake `0 kbps` graph.
- **Stale state:** a stale/unknown RADIUS session no longer becomes `ONLINE`.
  Portal and live endpoints return `UNKNOWN`, and area health ignores rows
  older than 10 minutes.

RADIUS authentication writes to `radpostauth`, but this staging router is not
currently sending Accounting-Request packets to port 1813, so `radacct` stays
empty. The derived history fallback keeps the portal usable; to restore RADIUS
as the primary source, enable interim accounting on the NAS/router and confirm
`radacct` rows appear before disabling the fallback.

## 8. E2E command against this host

```bash
E2E_BASE_URL=https://izandesk.duckdns.org \
E2E_ADMIN_EMAIL='<admin-email>' \
E2E_ADMIN_PASSWORD='<admin-password>' \
E2E_MUTATIONS=1 \
pnpm test:e2e
```

Run mutations only in staging/test data. For a faster local run, use
`pnpm test:e2e:docker`; it starts the optional `web-e2e` container on `:3100`
with a prebuilt copy of the app, leaving `:3000` and the public URL on the
hot-reloading dev server.

## 9. Resolved staging E2E flakiness

Earlier full runs on this slow Docker host hit UI-only timeouts on pages untouched by the expiry/reactivation work. These are now addressed:

- Playwright ceilings raised for on-demand Next dev compiles (`180s` test, `30s` action, `15s` expect).
- Reseller tab sweep, wizard buttons, dashboard KPI click and AI sidebar link pass with those ceilings.
- Reseller wizard and tenant-scoping checks now seed their own disposable subscriber and delete it in `finally`; they no longer depend on leftovers from opt-in mutation runs.
- MapLibre readiness no longer misses a cached `style.load`: the GIS map checks `isStyleLoaded()` after attaching the listener and initializes once.
- The location-picker canvas assertion is page-scoped because the picker portal renders outside the wizard DOM.
- `pnpm test:e2e:docker` starts an isolated built web server on `:3100`; the full suite runs in ~8.4m instead of ~18m and leaves `:3000` / the public URL untouched.

These were test/environment and readiness issues, not billing regressions. The self-care purchase checks, signed webhook/idempotency checks and GIS workbench checks pass.

## 10. Failure-path checks (disposable data only)

These checks were verified against staging with throwaway subscribers. Each one cleans up its own subscriber, payment, webhook event, and RADIUS rows. Use `E2E_BASE_URL=http://localhost:3100 E2E_MUTATIONS=1 pnpm exec playwright test tests/portal-smoke.spec.ts -g 'self-care package purchase smoke'` for the checkout check, `E2E_BASE_URL=http://localhost:3100 E2E_MUTATIONS=1 pnpm exec playwright test tests/created-expired.spec.ts` for the created-EXPIRED recharge check, and `BKASH_WEBHOOK_SECRET=... pnpm test:billing-webhook` for the signed webhook/idempotency check. The webhook smoke now checks RADIUS before and after the verified payment (restricted/DISABLED → `SYNCED` with a usable password and no walled-garden group). All three call `scripts/cleanup-e2e-fixtures.sh`, which purges by the throwaway `SC-E2E-*` / `SC-WH-*` client code.

1. **Webhook side-effect retry:** temporarily force the payment insert to fail for one checkout ref. The signed delivery returns 500 and leaves the webhook event `processed=false` with the payment still `PENDING`. After removing the fault, replaying the *same* event gives `processed=true`, one `COMPLETED` payment, no synthetic `ADM-RECHARGE-*`, and an `ACTIVE` subscriber.
2. **Underpayment:** send a signed webhook for a `PACKAGE_PURCHASE` checkout with an amount below the server price. It is rejected with `verified=false, processed=false`; the checkout stays `PENDING` and the subscriber stays `EXPIRED`. A later webhook with the exact price then completes and activates. Invoice payments may still be partial, but no webhook may exceed the stored payment amount.
3. **Router/RADIUS outage:** block the provisioning write to `radius_users` for one subscriber. The entitlement commits (`ACTIVE`, renewed expiry) but the outbox job moves to `FAILED` with `last_error=Enforcement failed: radius_sync` and an exponential backoff. After the write is restored, the worker moves the job to `DONE` and the RADIUS projection becomes `SYNCED`. A job that reaches 8 attempts is marked terminal instead of retried forever.

After each check, `GET /api/system/billing-health` must return `healthy: true` with all counts zero.

## 11. Rollback note

Rolling back code does not remove the new schema columns or `enforcement_outbox`; they are additive and safe to leave. Disable `PORTAL_SANDBOX_CHECKOUT` first if it was enabled for staging.
