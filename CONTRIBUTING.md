# Contributing

## Development setup

See `README.md` (Local Run). In short:

```bash
cp docker/.env.example docker/.env   # set real secrets before starting
pnpm install
pnpm --filter @izandesk/shared-types build
docker compose -f docker/docker-compose.yml -f docker/docker-compose.dev.yml up
```

## Before opening a PR

```bash
pnpm --filter api build          # typecheck + build (tests run against dist/)
pnpm --filter api test           # API regression suite (mock-DB unit tests)
pnpm --filter web lint
pnpm --filter web exec tsc --noEmit
```

Money-path, provisioning, and auth changes need a regression test in
`apps/api/tests/*.test.cjs` (add it to the `test` script chain in
`apps/api/package.json`). Behaviour must match the production invariants
documented in `docs/staging-smoke-checklist.md`.

## Rules of thumb

- Never commit secrets, `.env` files, or backup dumps.
- Simulated/demo behaviour must be labelled as such in API responses and UI;
  never silently fabricate telemetry, payments, or message delivery.
- Schema changes need both a migration in `apps/api/migrations/` **and** the
  matching bootstrap change in `apps/api/src/db/index.ts`.
- Regenerate the OpenAPI inventory when routes change: `pnpm docs:openapi`.
