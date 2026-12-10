# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately to the maintainers (GitHub
Security Advisories / private vulnerability reporting on this repository)
rather than opening a public issue. Include reproduction steps, affected
versions/components, and impact. Do not test against systems you do not own.

## Supported deployment baseline

IzanDesk is self-hosted. A deployment is only supported when the production
bootstrap guard passes (`SECURITY_STRICT_MODE=true` or `NODE_ENV=production`
without `SECURITY_ALLOW_INSECURE_DEMO`):

- `DISABLE_DEMO_ACCOUNTS=true` and a bootstrap `SUPER_ADMIN` seeded from
  `BOOTSTRAP_ADMIN_PASSWORD_HASH`
- 32+ character random `JWT_SECRET`, `SECRETS_ENCRYPTION_KEYS`,
  `KYC_ENCRYPTION_KEYS`, `GENIEACS_UI_JWT_SECRET`, and a non-default
  `POSTGRES_PASSWORD`
- Explicit `WEB_ORIGIN`; `ALLOW_LAN_ORIGINS=false` unless you operate only
  on a trusted LAN/VPN
- `PLUGIN_ALLOWLIST` set to exactly the plugins that deployment trusts
  (plugins run as code in the API process — there is no sandbox)
- `BACKUP_ENCRYPTION_PASSPHRASE` set and backups copied off-host
  (`BACKUP_OFFSITE_DIR`); restore drills performed before go-live

Staff MFA (TOTP), revocable sessions, login lockout, and audit logging are
built in. See `docs/security-hardening.md` for the full checklist and
`apps/api/src/security/guards.ts` for the machine-checked subset.

## Known trust boundaries

- **Plugins** (`plugins/`) execute arbitrary JavaScript in the API process.
  Only load plugins you trust; hot-reload + allowlist controls are in
  `apps/api/src/kernel/plugin-manager.ts`.
- **Device credentials** (MikroTik/OLT/RADIUS/WireGuard) are encrypted at
  rest. Management TLS to routers defaults to accepting self-signed certs
  unless a CA is configured per router (`tls_verify`) — terminate/verify at
  the network layer for production.
- **RADIUS** uses classic shared-secret UDP. Run it on a management network
  or tunnelled path, and require `Message-Authenticator` on NAS devices
  where supported (beyond IzanDesk's control).
