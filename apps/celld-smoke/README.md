# Initial celld smoke deployment

> **Retired experiment.** The hosted editor runs the [Blood server](../../blood/README.md). These commands are only for a separate, disposable celld fleet. Never use the editor’s RustFS prefix for this diagnostic Worker. See the [Coolify guide](../../docs/deployment/railpack-coolify.md) for the current deployment.

This diagnostic Worker boots the empty celld fleet and exercises one SQLite-backed cell. It is separate from the presentation application and is the `@slidev-live/celld-smoke` pnpm workspace package. It has no Node package dependencies; celld/esbuild remain mise-managed tools.

From the project root on the homelab/VPN network:

```sh
mise install npm:esbuild
mise exec -- node scripts/bootstrap-celld.mjs --deploy
```

The helper reads `.env`: `CELLD_URL`, `CELLD_BUCKET`, `S3_ENDPOINT`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optional `AWS_SESSION_TOKEN`. The bucket and prefix must match the Coolify node. A bare S3 bucket name and `s3://bucket[/prefix]` both work.

Before publishing, it checks for `deploy/current.json` in that fleet and refuses to proceed if a deployment exists or its absence cannot be established. This is a single-operator bootstrap check; do not run another publisher concurrently.

It publishes `slidev-live-smoke`, waits for node readiness, checks Worker routing, rejects an unauthenticated write, sends eight concurrent authenticated increments to one cell, reads the final value, and resets the test counter. The Worker and cell remain deployed; only the counter contents are reset. This does not test crash recovery, server restarts, WebSockets, or Slidev.

A generated bearer token protects the counter route. Its local copy lives under ignored `.celld/smoke/` with restrictive permissions; keep it to repeat the checks. celld publishes the token as a Worker variable, so the fleet bucket and its readers are trusted. Storage credentials go only into the CLI environment and a temporary private curl configuration, never into the Worker.

To repeat checks without publishing (this still resets the live diagnostic counter):

```sh
mise exec -- pnpm --filter @slidev-live/celld-smoke verify
```

If publishing passes but readiness fails, rerun `--verify`, not `--deploy`. Readiness errors include the last HTTP status or a sanitized network error. A proxy 502 needs listener/proxy diagnosis; startup logs containing `celld listening` and `celld internal listening` identify the actual bound addresses. For the standard Coolify bridge setup, route the domain to public port 8080, and advertise the private internal listener on `celld:8081`. [Listener contract](https://celld.dev/docs/security/#separate-the-listeners), [Coolify 502 diagnosis](https://coolify.io/docs/troubleshoot/applications/bad-gateway)

## Normal container restart check

Save a nonzero value using the existing deployed Worker:

```sh
mise exec -- node scripts/bootstrap-celld.mjs --prepare-restart
```

Wait for `READY`, then restart only celld in Coolify while retaining its existing volume and bucket. Do not run `--verify` between preparation and checking: it resets the counter. Once celld is running again:

```sh
mise exec -- node scripts/bootstrap-celld.mjs --check-restart
```

The check reads the saved value before cleanup. A mismatch fails without resetting the counter and records the failure under ignored `.celld/smoke/`. A match is recorded before the counter is reset and read back as zero. These commands rely on the operator performing the actual restart; they do not restart the service themselves. This tests continuity with the existing storage, not an abrupt crash, a new empty volume, or host loss.

On 2026-10-28 (Europe/Berlin), the live test passed: value **1** was acknowledged and read back before the user's Coolify restart, a different node session was independently observed afterward, value **1** was read again, and the counter was reset to zero. No Worker deployment was needed.

## Build and local checks

To validate bundling without network access or publishing:

```sh
mise exec -- pnpm --filter @slidev-live/celld-smoke build
```

An optional environment-file path follows the mode when invoking `scripts/bootstrap-celld.mjs` directly. From this package directory, `pnpm build` and `pnpm verify` work too. Local helper checks use Node's built-in SQLite and remain in the root tooling suite:

```sh
mise exec -- pnpm test:tools
```

The celld CLI and Coolify runtime image should use compatible versions. This helper was bundled with celld 0.6.3 and esbuild 0.28.2. On 2026-10-28 (Europe/Berlin) the user reported a complete passing remote check, including eight concurrent increments and counter reset; independent agent requests also confirmed node readiness and Worker health returning HTTP 200. The normal restart check subsequently passed as described above. Crash/fresh-volume recovery, WebSockets, and Slidev remain untested. [Deployment results](../../docs/research/celld-coolify.md#celld-readiness-smoke-check), [celld deployment](https://celld.dev/docs/#deploy-an-application), [Durable Object configuration](https://celld.dev/docs/services/durable-objects/)
