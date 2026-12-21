# IzanDesk on MikroTik RouterOS (all-in-one container)

Mirrors phpNuxBill's container design: **one Alpine image, supervisord inside**
(Caddy + Node API + PostgreSQL/PostGIS + Redis + FreeRADIUS), with app code and
databases on persistent volumes under the container `root-dir` on `disk1`.
The RB1100AHx4 is **ARMv8 64-bit (aarch64)** — RouterOS reports it as `arm`.
Target platform for every build: `linux/arm64`.

## Memory budget (measured, Phase 1)

Router total RAM 1 GB, ~490 MB free. Real footprints (docker-stats numbers are
inflated by page cache; below are process RSS):

| Service | Budget |
|---|---|
| API (heap capped `--max-old-space-size=384`) | ~200–280 MB |
| Web (Next standalone, loopback) | ~90–120 MB |
| PostgreSQL (tuned: 64 MB buffers, 60 conns) | ~90 MB |
| Redis (96 MB cap) | ~10–40 MB |
| Caddy + FreeRADIUS | ~30 MB |
| **Total** | **~430–480 MB** |

Tight by design — the router pilot (below) measures the truth before cutover.

## Build (arm64)

```bash
docker buildx create --name arm64build --driver docker-container --use   # once
docker run --privileged --rm tonistiigi/binfmt --install arm64            # once
docker buildx build --platform linux/arm64 -f docker/router/Dockerfile \
  -t izandesk-router:dev --load .
docker save izandesk-router:dev | gzip > /tmp/opencode/izan-router.tar.gz
```

## Ship + pilot on the router

1. Copy the tar to the router: `scp /tmp/opencode/izan-router.tar.gz <sariful>@10.77.0.2:/disk1/`
2. Fill the `<...>` secrets in `provision.rsc` (generate fresh; alphanumeric only).
3. Apply `provision.rsc` (WinBox terminal paste, or via API). It creates an
   **isolated** veth network (172.27.0.0/24), imports the image, and exposes
   the pilot **only** to the WireGuard hub (`10.77.0.1:18080`).
4. Verify: `http://10.77.0.1:18080` (from the server) serves the sign-in;
   watch `/system/resource` free-memory and `/log` (container logging).
5. Rollback: `/container remove [find name=izandesk-router]`, remove the
   `IZAN-PILOT` rules, `veth-izan`/`izan-br`. Nothing production is touched.

## Updates (target design, Phase 4)

Like phpNuxBill: app code lives in the `/app` volume. The admin panel's
updater downloads a release tarball (GitHub), extracts it over `/app`, runs
`pnpm install`, then `supervisorctl restart api web`. DB migrations run at
API boot (`MIGRATE_ON_START=true`). Image (runtime) updates remain a manual
tar load — rare by design.

## No WireGuard inside the container version

By design the image contains **no WireGuard hub**. On the router the stack is
self-contained: MikroTik API access is loopback/local, RADIUS is local, and
the server-only docker-socket features (`OLT_ALLOW_DOCKER_EXEC`, wg-hub route
reconciliation) stay off. The existing WG tunnel is only used *around* the
pilot (image transfer + management access) and is not part of the product.

## Cutover notes (later phase, not pilot)

- RADIUS: repoint the router RADIUS client from `10.77.0.1` (hub) to the
  container IP; NAS rows seed from `RADIUS_NAS_HOSTS`.
- Portal origin changes from the hub DNAT to the container address.
- Public URL (`izandesk.duckdns.org`) currently terminates on the server's
  public IP — decide the router's public path (WAN IP/DDNS) before DNS moves.
- GenieACS/Mongo/services outside this image stay server-side unless scoped in.
