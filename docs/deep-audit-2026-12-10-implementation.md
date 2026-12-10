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
