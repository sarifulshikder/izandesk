# Changelog

All notable changes are documented here. This project follows
[Semantic Versioning](https://semver.org/) once a stable release is tagged;
until then, `main` is the development line.

## [Unreleased]

### Security hardening (deep-audit follow-up, 2026-12-10)

- Replaced the `xlsx` (SheetJS) parser with ExcelJS — the npm `xlsx` builds
  carry unpatched HIGH advisories (prototype pollution, ReDoS). Legacy binary
  `.xls` uploads are now rejected; use `.xlsx` or CSV.
- API CORS is fail-closed: no wildcard reflection with credentials, LAN
  origins opt-in via `ALLOW_LAN_ORIGINS=true`, loopback always allowed.
- `/api/docs/openapi.json` requires a staff session (was public).
- Compose secrets (`POSTGRES_PASSWORD`, `GENIEACS_UI_JWT_SECRET`) are now
  required environment values instead of baked-in defaults.
- Reseller hotspot access is scoped to the reseller's own vouchers;
  voucher codes are 64-bit.
- Reminder dedupe no longer treats `SIMULATED` message sends as delivered.
- OLT discovery/telemetry no longer fabricates simulated ONUs/readings when
  SNMP is unreachable.
- Added `LICENSE`, `SECURITY.md`, Dependabot and CodeQL workflows.

### Added

- Encrypted backups (`BACKUP_ENCRYPTION_PASSPHRASE`, AES-256-GCM), optional
  offsite copy (`BACKUP_OFFSITE_DIR`), and a gated restore endpoint
  (SUPER_ADMIN + MFA step-up + explicit filename confirmation).
- NAT/CGNAT log ingest + BTRC-style IP/port/time lookup
  (`POST/GET /api/network/nat-logs*`, `X-NAT-INGEST-TOKEN` for collectors).
- IPv6 IPAM pools with manual/delegated-prefix entries; IPv6 allocation syncs
  `subscribers.ipv6_address`; RADIUS now emits `Delegated-IPv6-Prefix` /
  `Framed-IPv6-Address` when present.
- Multi-window FUP: daily/weekly caps, block-after tier (256K restrict), and
  monthly rollover of unused allowance.
- OLT ONU reboot/deauthorize operations (dry-run default, SSH opt-in).
- Org-wide finance/HR/reports/procurement/BW modules now deny client-scoped
  staff accounts.
- PWA: manifest icons, conservative static-only service worker.
- `PLUGIN_ALLOWLIST` production gate for the plugin kernel.

### Changed

- Telemetry/NAT log retention defaults raised to 180 days (BTRC cl. 25.4).
- Database dumps are created with `pg_dump --clean --if-exists` so the
  gated restore endpoint can apply them to a live database.
