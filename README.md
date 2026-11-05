# Slidev Live

Hosted collaborative editing of ordinary Slidev project source by people and AI. Compute runs on the user's Coolify server; separately hosted RustFS provides the current homelab S3 storage trial.

## Handoff — 2026-11-01

The repository contains architecture research, a diagnostic Worker, verification scripts, and three local PoCs on real local `celld dev`:

- [`apps/source-poc/`](apps/source-poc/README.md) — a plain source editor, version-checked cell saves, a reconstructible working file, and programmatic Slidev/HMR.
- [`apps/structured-poc/`](apps/structured-poc/README.md) — a Nuxt 4 + Nuxt UI + TanStack DB structured editor with layout slots, a content library, short-lived edit leases, two-editor collaboration over authenticated SSE, reviewed AI proposals, and a shared Slidev preview.
- [`apps/sveltekit-poc/`](apps/sveltekit-poc/README.md) — the same structured authority and editor workflow using experimental SvelteKit remote functions (`query.live` and `command`) instead of TanStack DB.

All three are local, trusted-user experiments. Hosted editing, application accounts/authorization, simultaneous text merging (CRDT/OT), production session isolation, and immutable ready revisions are not implemented. Framework, collaboration engine, editor, and hosted runner choices remain open. See the [product model](docs/initial-ideas.md), [options map](docs/options.md), and [glossary](GLOSSARY.md).

**Verified on the live deployment:**

- RustFS authenticated access, sequential conditional writes, range reads, read-after-write behavior, and test-object deletion.
- celld readiness, smoke Worker routing, rejection of unauthenticated writes, and eight concurrent SQL counter increments without lost updates.
- A normal celld restart with existing storage: acknowledged value **1** survived, a new node session was observed, and the test counter was reset to **0** afterward.

**Verified locally:**

- The root suite has **58 passing checks**: 9 tooling, 17 source PoC, 27 structured Nuxt PoC, and 5 SvelteKit PoC.
- Both structured variants pass TypeScript checks and builds. The source PoC's browser HMR, restart/reconstruction, and authorization checks passed; the Nuxt structured PoC records local two-editor browser checks, while the SvelteKit variant records its HTTP gateway integration test and notes that browser parity was not manually verified.

The `slidev-live-smoke` Worker and its small test cell remain deployed. There is no unfinished restart test. [Detailed evidence and limitations](docs/research/celld-coolify.md#celld-readiness-smoke-check)

## Working deployment

Coolify's domain targets public container port **8080**, not internal port **8081**. Post-restart container-terminal output now confirms celld **0.6.3**, public bind `0.0.0.0:8080`, internal bind `0.0.0.0:8081`, corrected `CELLD_ADVERTISE=celld:8081`, and `CELLD_WATCH=/var/lib/celld/state`. The deployment settings are:

```dotenv
CELLD_ADDR=0.0.0.0:8080
CELLD_INTERNAL_ADDR=0.0.0.0:8081
CELLD_ADVERTISE=celld:8081
CELLD_WATCH=/var/lib/celld/state
CELLD_BUCKET=s3://slidev-live-celld
```

Keep internal port 8081 private. **Availability recovered:** the user reports deleting **29,123 approved noncurrent versions through S3 APIs**, after which Coolify shows Running. Independent read-only checks now pass: unfiltered bucket listing **200** (24 objects, not truncated), celld readiness **200** with `ok=true`, and smoke Worker health **200**. The agent did not reset the counter, recreate the bucket, change volumes, or republish the Worker. **Bucket versioning is now disabled (user-confirmed).** These checks establish availability, not complete data integrity or crash recovery.

RustFS is native **1.0.4** in **Proxmox LXC CT 110**; the [incident notes](docs/research/celld-coolify.md#rustfs-connection-handoff) record the prior full-listing failure and metadata errors. Detailed deployment capture is deferred to [After the experiment](#after-the-experiment). Keep the current runtime versions stable during the PoC. The earlier smoke and normal-restart tests passed on this bridge-networked deployment, but did not establish correctness of its advertised internal route. The host-network proposal in the [Slidev runtime research](docs/research/celld-slidev-runtime.md) remains untested.

Local `.env` holds connection settings and storage credentials. Keep it and `.celld/smoke/*.token` locally; the token files authorize repeat checks against the existing Worker. Both locations are ignored. Restart evidence is under `.celld/smoke/`, with the durable summary in the deployment notes. No Coolify API credentials or SSH target are configured in the project; the user performed the restart in Coolify.

## Workspace

This is a pnpm monorepo with one shared `pnpm-lock.yaml`. `pnpm-workspace.yaml` includes `apps/*`; each app owns its dependencies and scripts. The root package only orchestrates commands.

| Package | Directory | Purpose |
| --- | --- | --- |
| `@slidev-live/source-poc` | `apps/source-poc/` | Local source editor, source cell, and Slidev preview. |
| `@slidev-live/structured-poc` | `apps/structured-poc/` | [Layout-aware Nuxt editor](apps/structured-poc/README.md), cell-enforced leases, live TanStack DB state, and its own shared Slidev preview. |
| `@slidev-live/sveltekit-poc` | `apps/sveltekit-poc/` | [SvelteKit version of the structured PoC](apps/sveltekit-poc/README.md), using experimental `query.live` and remote commands instead of TanStack DB, with isolated state and preview. |
| `@slidev-live/celld-smoke` | `apps/celld-smoke/` | Diagnostic Worker; package commands call the existing deployment helpers. |

Shared operational helpers and their nine tests remain under `scripts/`. celld remains pinned by `mise.toml`; the structured PoC also pins its own esbuild dependency to bundle its local Worker. The three PoCs have separate state, workspaces, and ports; root `dev` starts the source PoC and `dev:sveltekit` starts the SvelteKit variant.

```sh
mise exec -- pnpm install --frozen-lockfile             # install every workspace package
mise exec -- pnpm dev                                 # source PoC
mise exec -- pnpm --filter @slidev-live/structured-poc dev # structured PoC :3040
mise exec -- pnpm dev:sveltekit                       # SvelteKit structured PoC :3050
mise exec -- pnpm test                                # tooling tests, then app tests
mise exec -- pnpm --filter @slidev-live/source-poc test # only source PoC tests
mise exec -- pnpm --filter @slidev-live/celld-smoke build # local bundle check; no publication
```

Add dependencies to the app that uses them, e.g. `pnpm --filter @slidev-live/source-poc add <package>`. Introduce shared packages with `workspace:*` dependencies when there is actual shared implementation to extract; no extra task runner or empty shared packages are needed now.

## Resume here

**Current state: three working local slices.** Treat celld as a dependency rather than a separate infrastructure-testing milestone. Run the smallest source loop first:

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

Open **http://127.0.0.1:3030**, edit `slides.md`, and save. This starts real local `celld dev` and a separate-origin Slidev preview; it does not use `.env` or change the live fleet. Browser HMR, local restart/reconstruction, and authorization checks passed. [Operation, verification, and limits](apps/source-poc/README.md)

For structured, two-editor authoring, run either variant:

```sh
mise exec -- pnpm --filter @slidev-live/structured-poc dev # http://127.0.0.1:3040
mise exec -- pnpm dev:sveltekit                            # http://127.0.0.1:3050
```

Both use drafts, state directories, and ports separate from the source PoC. [Nuxt/TanStack DB operation](apps/structured-poc/README.md), [SvelteKit remote functions](apps/sveltekit-poc/README.md)

**Next:** move the source/preview and structured-authoring paths onto Coolify, validating authenticated preview HTTP/HMR, source transport/reconnect, and proxy routing. The structured PoCs already implement a local second editor, lease-based editing, and reconnect snapshots; simultaneous text merging, hosted authorization, and runner isolation remain open. Live publishing still needs an explicit plan/approval. The after-experiment checklist below is not a prerequisite.

The existing HTTP/cell smoke check can be repeated from the homelab/VPN network:

```sh
mise exec -- pnpm --filter @slidev-live/celld-smoke verify
```

This resets only the diagnostic counter. Use `--verify` for the existing deployment; `--deploy` is an empty-fleet bootstrap and refuses an existing deployment. A container restart and publishing Worker code are separate operations. See the [smoke and restart procedures](apps/celld-smoke/README.md).

Local checks:

```sh
mise exec -- pnpm test
```

## Remaining work

### Continue the experiment

Use disposable data and trusted project code. Keep internal port 8081 private; authorization and runner isolation are required before opening this to untrusted users/code.

1. Move the working source/preview and structured-authoring slices onto Coolify, validating authenticated preview HTTP/HMR, source transport/reconnect, and proxy routing. Local saving, materialization, HMR, restart/reconstruction, and lease-based collaboration are implemented; the live integration is not.
2. Choose and prototype simultaneous source-merging semantics separately from transport. The structured PoCs implement exclusive per-content leases, not CRDT/OT text merging: [CRDT/OT comparison](docs/research/collaboration-and-sync.md), [SvelteKit live queries versus TanStack DB](docs/research/live-data-comparison.md).
3. Extend the local programmatic Slidev baseline into hosted sessions with suitable isolation. Compare a separate runner with celld Containers/Sandbox SDK before changing the working deployment's networking.

Application accounts/authorization, collaborative file operations, and immutable ready revisions still require implementation. Reviewed AI proposals and stale-revision rejection are implemented locally. The source project remains the authoring model; the cell is intended as its collaboration authority and the runner filesystem as a reconstructible projection.

### After the experiment

Deferred from the PoC, not forgotten. Complete the relevant checks before relying on durable user data or committing to this deployment.

- [ ] **Reproducibility:** capture and pin the tested celld image digest alongside the CLI version; record native RustFS's binary checksum, service configuration, and community-script revision if available. CLI **0.6.3** and esbuild **0.28.2** are already pinned locally.
- [ ] **Deployment settings:** capture sanitized effective Compose, actual volume mounts, restart/health-check policies, and shutdown signal/grace settings; verify private peer reachability. See the [partial baseline capture](docs/research/celld-coolify.md#partial-deployment-baseline).
- [ ] **RustFS incident follow-up:** confirm the metadata/listing failure mechanism, retain the cleanup evidence, document the disabled-versioning policy, and monitor full-bucket listing and storage growth—not just health endpoints.
- [ ] **Backups:** document celld/RustFS data locations and backup coverage, including Proxmox bind mounts; test restoring the actual data, not merely creating a backup.
- [ ] **Failure recovery:** test abrupt termination and reconstruction from RustFS without the original local volume. Use an isolated test fleet/prefix and disposable volume; the passing normal restart did not prove this.
- [ ] **Rollouts:** test Worker publication separately from container replacement, including reconnect/resync, schema compatibility, and rollback behavior.
- [ ] **Limits and outages:** measure saved-acknowledgement latency and load limits, and test bucket-failure behavior. The [acceptance checklist](docs/research/celld-coolify.md#acceptance-spike) covers the broader application checks.
