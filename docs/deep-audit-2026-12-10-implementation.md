# Deep Audit Implementation — 10 Dec 2026

Follow-up to the 2026-12-09 deep audit. This records what was implemented in
code, what was deliberately **not** claimed as done, and how to verify.

## Implemented

### P0 — security & correctness

1. **Spreadsheet parser replaced.** `xlsx` (SheetJS npm, unpatched HIGH
   prototype-pollution + ReDoS advisories) removed from `apps/api`. Parsing
   and writing now use ExcelJS (`apps/api/src/integrations/excel.ts`):
   migration workbench, subscriber import, reseller XLSX export. Legacy
   binary `.xls` is rejected on every upload path (use `.xlsx`/CSV).
2. **CORS fail-closed.** Empty `WEB_ORIGIN` no longer reflects arbitrary
   origins with credentials; `*` entries are dropped; LAN origins require
   `ALLOW_LAN_ORIGINS=true`; loopback always allowed for local tooling.
3. **API docs gated.** `GET /api/docs/openapi.json` now requires a staff
   session and is served `private, no-store` (was public, enumerated ~470
   paths). The HTML shell explains the 401 and reads the staff token.
4. **Hotspot reseller scoping.** Resellers only list/sell/activate their own
   vouchers (incl. claiming unassigned ones); subscriber ownership is
   checked on sell. Voucher codes are now 64-bit (`randomBytes(8)`).
5. **No more fabricated success.**
   - Reminder sweeps only count `SENT` (not `SIMULATED`) as delivered, so an
     unconfigured provider no longer permanently suppresses reminders.
   - `sent_at` is only set for real sends.
   - OLT discovery returns `unreachable` with no ONUs (was: invented ONUs);
     telemetry refresh keeps last-known values as `stale` (was: random Rx/Tx).
6. **Encrypted, restorable backups.** `BACKUP_ENCRYPTION_PASSPHRASE` enables
   AES-256-GCM `.sql.enc` backups (`integrations/backup-crypto.ts`);
   `BACKUP_OFFSITE_DIR` copies to a second location with retention pruning;
   dumps use `pg_dump --clean --if-exists`; new
   `POST /api/system/backups/restore` (SUPER_ADMIN + MFA step-up +
   `confirm_file` must match the filename). No baked-in DB password
   fallbacks remain in code; compose requires `POSTGRES_PASSWORD` and
   `GENIEACS_UI_JWT_SECRET`.
7. **Scoped-staff denial.** AREA/ZONE/RESELLER-scoped staff accounts are
   denied org-wide finance, HR, reports, procurement and BW modules
   (`isScopedStaffUser` in `subscriber-scope.ts`).
8. **Public health payload minimised** (booleans only; sizing detail stays
   behind admin `diagnostics`).

### Compliance / network depth

- **NAT/CGNAT logs:** `nat_log_records` (migration 013), collector ingest via
  staff account or `X-NAT-INGEST-TOKEN` (`NAT_LOG_INGEST_TOKEN`, 16+ chars,
  constant-time compare), BTRC-style lookup by public IP (+optional port) at
  a timestamp with RADIUS-accounting fallback, daily retention prune
  (default 180 days).
- **Retention defaults raised** to 180 days (telemetry + new NAT setting),
  aligned with BTRC ISP Guideline cl. 25.4 (6 months live minimum).
- **IPv6 IPAM:** `ip_pools.family`/`delegated_prefix_length`, IPv6 CIDR
  validation, manual address/prefix entries (`POST /pools/:id/addresses`),
  IPv6 allocation syncs `subscribers.ipv6_address`, RADIUS emits
  `Delegated-IPv6-Prefix`/`Framed-IPv6-Address`, IPv6 duplicate conflicts.
- **OLT operations:** reboot + deauthorize provisioning for
  Huawei/ZTE/VSOL/CDATA (`buildRebootOnuCommands` /
  `buildDeauthorizeOnuCommands`, shared DRY_RUN-default transport with
  authorize). Deleted the hardcoded `plugins/olt-huawei` stub.

### Billing depth

- **Multi-window FUP:** per-package daily/weekly caps, block-after tier
  (256K restrict rate, persisted `fup_blocked`), monthly rollover of unused
  allowance (idempotent per Dhaka month). Decision logic stays pure and
  backwards-compatible (`decideFupState` gained optional window inputs).

### Platform / hygiene

- `PLUGIN_ALLOWLIST` gate + production warning (plugins are unsandboxed
  `require()`; the allowlist is the control, documented in `SECURITY.md`).
- PWA: manifest icons (`/icon.svg`), conservative static-only service
  worker (never caches `/api`), production-only registration.
- Speedtest copy now states it measures to the IzanDesk server, not the NAS.
- `LICENSE` (MIT), `SECURITY.md`, `CHANGELOG.md`, `CONTRIBUTING.md`,
  Dependabot, CodeQL workflow, SBOM+provenance on the all-in-one image.
- OpenAPI regenerated (587 routes). New regression suites:
  `backup-crypto`, `nat-logs`, `audit-hardening` (49 new assertions);
  `ops-regressions` reminder assertion updated to the new SENT-only dedupe.

## OLT bench verification (2026-12-10)

Live CLI exploration against the dev OLTs (VSOL V1600D `10.90.0.2`, BDCOM
P3310C `10.90.0.3`), read-only first, then a reversible write round-trip.

**Transport findings**

- The previous spawn-`ssh` transport could never work: neither the dev nor
  production images ship an SSH client. Replaced with pure-JS `ssh2`
  (password auth, legacy kex/host-key/cipher sets, keyboard-interactive)
  plus a Telnet fallback (BDCOM P3310C has no SSH listener).
- VSOL SSH drops during handshake even with legacy algorithms
  ("Connection lost before handshake"); Telnet login works and is used.
- VSOL privileged mode requires a **separate enable password** (login
  password rejected). Added `olts.enable_password` (migration 015,
  encrypted, presence-flag only in API responses); transports send
  `enable` + password prompt-aware when configured. Supplying the VSOL
  enable password completes VSOL write verification.
- CLI error detection widened (`Incomplete command`, `Too many
  parameters`, …) after a false-success on `write` (incomplete).

**BDCOM P3310C — verified end-to-end (Telnet)**

Dialect: `enable` (passwordless) → `terminal length 0` → `config` →
`interface epon0/<pon>` → `epon bind-onu mac <xxxx.xxxx.xxxx> <llid>` →
`exit` / `exit` / `write all`. Deauthorize: `no epon bind-onu mac <mac>`.
Round-trip proven on an offline, unlinked ONU (LLID 22): authorize →
bind present in running-config → deauthorize → bind gone → device left
exactly as found, saved. The firmware exposes **no ONU reboot command**;
`rebootOnu` returns explicit `unsupported` for BDCOM instead of fake
commands.

**VSOL V1600D — partial**

Telnet login verified; user-level CLI mapped (`show` is limited to
channel-group/history/ip/monitor at user level). Privileged/config
dialect could not be explored without the enable password (see above);
the existing GPON-style driver commands remain unverified for VSOL.
Huawei/ZTE/CDATA/Nokia drivers likewise remain generation-only.

## Not implemented (needs hardware, credentials, or a business/legal decision)

These were in the audit's P1/P2 and remain open — listed honestly rather
than simulated:

| Item | Why it is not code-complete here |
|---|---|
| OLT SSH provisioning verified on real Huawei/ZTE/VSOL/CDATA/BDCOM/FiberHome/HSGQ hardware; BDCOM/FiberHome/HSGQ drivers | No bench hardware in this environment; CLI generation exists and stays DRY_RUN-default until verified per vendor |
| Nagad/Rocket/Stripe/PayPal live flows; SSLCommerz/ShurjoPay/aamarPay; tokenized autopay | Needs merchant credentials/contracts per gateway; portal sandbox gating already fails closed in production |
| Native iOS/Android apps (customer + field) | Separate mobile codebase/product decision; PWA improved meanwhile |
| Live Xero/QuickBooks/Sage sync, e-invoicing/Mushak | Needs accounting-provider accounts; file export (CSV/Tally/QuickBooks IIF) exists |
| IPoE/DHCP-Option-82 provisioning, built-in vBNG, TR-369/USP | Access-network engineering beyond a settings-level change; PPPoE/RADIUS + static-IP paths remain |
| Zabbix/DDoS/Preseem/LibreQoS, Cisco/Juniper/Ubiquiti/Cambium automation | Third-party systems/credentials; SNMP collector + diagnostics cover the current fleet |
| VoIP/CDR, IPTV/triple-play converged billing | New product verticals, not hardening fixes |
| Multi-tenant SaaS control plane | Architectural decision (currently one operator per deployment by design) |
| HA (worker tier split, DB replica, paired FreeRADIUS, K8s) | Deployment-topology project; single-host compose remains the supported shape |
| SOC 2 / external pen-test | Audit engagements, not code; CodeQL + Dependabot added meanwhile |
| Test-runner migration (node:test/Jest) + coverage gates; schema single-sourcing (`db/index.ts` vs migrations) | Large churn with regression risk; the mock-pool suites still guard the money paths |
| Full Bangla staff UI | Ongoing translation programme; portal is fully EN/BN |

## Verification

```bash
pnpm --filter @izandesk/shared-types build
pnpm --filter api build        # tsc clean
pnpm --filter api test         # 19 suites incl. 3 new; see per-suite counts
pnpm --filter web lint
pnpm docs:openapi              # after route changes
pnpm --filter api audit        # 0 vulnerabilities after the overrides below
docker compose -f docker/docker-compose.yml config   # needs docker/.env secrets set
```

Dependency overrides (`pnpm-workspace.yaml`): `unzipper>=0.12.5` (HIGH,
via ExcelJS), `uuid>=11.1.1 <12`, `glob>=14.0.6 <15`,
`minimatch>=11.0.10 <12` — `pnpm --filter api audit` reports zero
critical/high/moderate/low advisories after this change.

Runtime notes verified during implementation:

- The dev stack's `tsc -w` watch build (root, in-container) owns `dist/`;
  stopping `izandesk-api` is required before a host-side `pnpm --filter api
  build`, or files collide.
- Migration `013_nat_ipv6_fup.sql` applies on next API boot
  (`MIGRATE_ON_START=true` in compose) and is mirrored in `db/index.ts`.

## Phase 0 + Phase 1 (13 Dec 2026)

Follow-up hardening after the five-part deep audit. Every item below was
compiled, exercised by the listed regression suite, and (where the dev stack
allows) verified against the running API/DB.

### Phase 0 — security & tenant isolation

- **Captive portal enumeration closed.** `/api/captive/resolve` and the
  identifier-based `/ticket` path now require the portal password (or the
  PPPoE secret when no portal password is set). IP-based `/session` stays
  passwordless for router-redirected customers, but only a *unique live*
  session may bind an IP; `X-Forwarded-For` is read from the right-most hop
  behind a local proxy. The captive view exposes no phone/email/address/GPS.
- **Subscriber PUT cannot restore service.** EXPIRED/SUSPENDED/TERMINATED →
  ACTIVE is refused; activation must go through renew or audited billing
  reactivation. `excess_amount` is no longer writable, and the batch activate
  action skips blocked accounts.
- **Billing/reseller/installation scopes.** FUP, suspend/expire/reactivate,
  invoice generate/cancel, SMS matching, checkout/confirm, recent payments,
  share/email, payment record, installation-order CRUD/checklists and reseller
  finance now assert subscriber ownership or filter by `clientScope`.
  Client-scoped staff cannot administer reseller accounts or credit wallets.
- **AI/MCP leak paths.** AI queries fail closed for RESELLER tokens without a
  partner and for RESELLER-scoped staff; external-model history has phone,
  email and national-ID patterns redacted. MCP mutations are hidden from
  long-lived API keys unless `MCP_ALLOW_API_KEY_WRITES=true`.
- **ACS scrubbing/roles.** Task/preset payloads, stored actions and
  `setParameterValues` credentials are masked; task/preset/provision listings
  are restricted to SUPER_ADMIN/NOC_ENGINEER. `ManagementServer.*` remains
  unsettable through generic set-params.
- **OLT CLI interpolation.** ONU serials/profiles are validated against a
  strict allowlist; newlines/semicolons are rejected instead of stripped, so a
  malformed serial cannot append vendor commands.
- **Due sweep safety.** `suspension_source='CREATION'` and `'MANUAL'` rows are
  excluded, so the automation cannot wall a created-expired account or undo a
  deliberate staff suspension.
- **Automation lock.** The 30-minute MikroTik automation job takes the shared
  scheduler lock, preventing overlapping queue/interval runs from
  double-discovering the same PPP secret.
- **DB exposure.** Postgres/Redis published ports are bound to `127.0.0.1`.

### Phase 1 — money integrity

- **Crash-safe payments.** Invoice allocation, advance credit and
  `payments.applied_at` commit in one transaction; provider retries of an
  applied payment are duplicates, while an unapplied row is repaired. A
  per-payment `advance_credit_applied` marker prevents double-crediting an
  overpayment. Finance posting is also transactional and idempotent per
  `payment_ref`. An advisory lock serializes concurrent deliveries of the same
  trx/ref.
- **Invoice numbering/uniqueness.** `invoice_number_seq` replaces
  `COUNT(*)+1` (atomic under concurrency); a partial unique index enforces one
  live invoice per subscriber per bill month. Forced reissue refuses invoices
  that already have payments.
- **Invoicing no longer moves validity.** Monthly invoice generation updates
  `last_billed_at`/`next_bill_date` only; `expiry_date`/`due_date` stay owned by
  the package/renewal (phpnuxbill-aligned) dates.
- **Exact wallet recharge.** Reseller gateway recharges require the verified
  provider amount to equal the checkout amount; a partial transfer cannot
  credit the full stored amount.
- **Renewal remainder.** Payment allocation treats `due_amount` as
  authoritative (waivers are not recreated), and unallocated renewal money is
  added to `excess_amount` instead of being zeroed on activation.

### Verification

- `tsc --noEmit` clean; `pnpm --filter web lint` 0 errors (18 pre-existing
  warnings).
- All 20 API regression suites pass, including billing 43, package-purchase
  23, created-expired 38, captive 26, ACS 47, audit-hardening 54, AI 71.
- Live API checks: identifier-only captive lookup returns 401; an MCP API key
  calling a mutating tool is denied (key revoked after the test); Postgres and
  Redis listen on `127.0.0.1` only; OLT serial validator rejects
  newline/semicolon payloads.
- Live money round-trip on a throwaway subscriber: 40 BDT partial payment,
  duplicate retry detected, second 100 BDT payment cleared 60 due and credited
  exactly 40 advance, both rows `applied_at` set, one finance row per payment.
  The subscriber, invoice and ledger rows were removed afterwards.

## Phase 2 — remaining money/accounting correctness (13 Dec 2026)

Follow-up to the Phase 0 + Phase 1 commit (`6f89922`), implementing the nine
remaining items from the billing audit recall. Each was tested in the fake-DB
suites and the money items were re-verified live on the dev stack with
throwaway rows (removed afterwards).

- **Invoice cancel / forced reissue can no longer strand money.** Cancelling
  an invoice that has payments applied, linked completed payments, or advance
  credit consumed into it now returns 409 (transactional check-and-cancel).
  Forced reissue in `generateInvoiceForSubscriber` refuses credit-applied
  invoices instead of deleting them and destroying the consumed credit.
- **Central invoicing eligibility + agreed price.** `generateInvoiceForSubscriber`
  skips TERMINATED, created-EXPIRED (`CREATION`), auto-discovered and
  non-POSTPAID (FREE/PREPAID) subscribers on every path, and bills
  `price_override` when set (batch selection updated to match).
- **SMS paths no longer truncate money.** SMS ingest uses the same
  `webhookAmountMatchesPayment` binding as signed webhooks (exact amount for
  `PACKAGE_PURCHASE`/wallet recharges — a partial SMS can no longer complete a
  package purchase). Manual SMS matching records the full SMS amount; the
  remainder becomes advance credit inside `recordPaymentAndReactivate`.
- **Activation/renewal ledger is transactional.** `activateCreatedExpired` no
  longer deducts the cash recharge amount from pre-existing `excess_amount`
  (advance payers were double-charged). `renewSubscriber` and
  `activateCreatedExpired` now post wallet/finance/journal rows inside the
  money transaction via `postPaymentLedgerTx`, keyed by `payment_ref`; a
  ledger failure rolls the payment back instead of being swallowed.
- **Durable, ordered reactivation.** `reactivateSubscriber` commits the ACTIVE
  state and the enforcement-outbox row in one transaction. `enqueueEnforcement`
  supersedes older PENDING/FAILED jobs per subscriber; the outbox worker
  heartbeats claims, uses a 10-minute stale window, supersedes stale claims
  overtaken by newer jobs, and never claims a row a newer job has passed.
- **FUP desired-vs-applied.** `executeFupDecision` reverts `fup_exceeded`/
  `fup_blocked` when the authoritative network application fails (RADIUS DB
  for RADIUS mode, router secret sync for ROUTER mode), so the next sweep
  retries instead of seeing an unchanged flag and never re-applying. Live
  CoA failure alone does not revert (RADIUS reply still throttles the next
  session) but is recorded as `retry_pending` in the enforcement log.
- **BW wholesale billing.** `uq_bw_invoices_client_period` partial unique
  index + advisory-locked generate (duplicate period → 409); BW payments
  require a reference/idempotency key, replay duplicates idempotently
  (`uq_bw_payments_invoice_reference`), and reject overpayments instead of
  truncating them. Finance rows are keyed by the BW payment id. Paid/partial
  BW invoices can no longer be cancelled.
- **No orphaned provider checkouts.** Portal, staff and reseller-wallet
  checkouts insert the PENDING payment row before creating the provider
  session, then attach the session outcome (`FAILED` on provider failure).
- **Holder-checked scheduler locks.** Locks carry a unique holder per
  acquisition with heartbeat renewal and release (`withSchedulerLock`);
  due/FUP/outbox/messaging sweeps use it, and the manual
  `/suspension/evaluate` + `/fup/evaluate` routes run through the same locked
  wrappers (409 while a sweep is already running).
- **Auto-discovered confirmation UI.** The Subscribers page has a "Needs
  Confirmation" filter (API: `?auto_discovered=1`), an "Auto-found" badge, and
  a Confirm action (billing roles) backed by the audited
  `POST /api/subscribers/:id/confirm-auto-discovered` endpoint with an
  `AUTO_DISCOVERED_CONFIRMED` audit-log entry. The 7 real auto-found accounts
  were left flagged for the operator.

### Verification

- `tsc --noEmit` clean; web lint 0 errors (18 pre-existing warnings).
- All 20 API suites pass (billing 54 incl. 11 new Phase 2 checks,
  created-expired 38, package-purchase 23, portal-security 17 updated for the
  row-first checkout), plus real-Postgres `integration-money-path` 14/14.
- Live: cancel-with-payments → 409; created-EXPIRED excess preserved (200)
  with wallet+finance posted once; BW generate duplicate → 409, payment
  without reference / overpayment → 400, exact payment PAID, duplicate
  reference replayed, paid BW cancel blocked; staff checkout persisted a
  bindable PENDING row with its session URL; scheduler lock holder semantics
  (second acquire blocked, wrong-holder renew fails, re-acquire after
  release); auto-discovered filter + confirm endpoint round-trip. All test
  rows removed afterwards.
