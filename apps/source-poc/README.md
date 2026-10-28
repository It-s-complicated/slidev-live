# Single-deck source → cell → Slidev PoC

A local integration baseline, not a deployed application or a collaboration engine.

## Run

From the project root, with the tools in `mise.toml` installed:

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

The root `dev` command delegates to the `@slidev-live/source-poc` workspace package. You can also run `mise exec -- pnpm --filter @slidev-live/source-poc dev`, or `pnpm dev` from this directory.

Open **http://127.0.0.1:3030**. Edit `slides.md` and click **Save**. Wait for “Preview ready” in the terminal on first startup.

- **3030:** Node editor/gateway, bound to loopback.
- **9876:** real `celld dev`, using persistent local storage and a generated bearer token.
- **3031:** programmatically started Slidev 53.0.0, on a separate origin with native Vite HMR.

Ctrl+C stops the supervisor, local celld, and preview. Ports must be free; do not start two instances. No root `.env`, homelab credentials, fleet bucket, Coolify configuration, or live Worker deployment is used or changed.

## What happens

1. The editor reads the source and its version through the Node gateway.
2. Save sends the full source with that expected version to one SQLite-backed cell.
3. A single conditional SQL update accepts the source or returns **409**. A stale tab cannot silently replace newer work. This is optimistic version checking, **not collaborative text merging**.
4. The gateway serializes source operations and atomically materializes the accepted source as `slides.md`.
5. Slidev observes it and updates the preview through HMR. Configuration/feature changes restart its server. The installed default theme is fixed for this experiment.

Save acknowledgement and filesystem materialization are reported separately. A failed projection does not erase an acknowledged save; **Reload saved source** retries materialization. A rendering error belongs to the preview, not to durable saving. On conflicts or uncertain network outcomes, the editor keeps the local text and requires reloading before another save; copy unsaved text first. There are no automatic retries of uncertain writes.

The gateway rejects cross-origin saves and unexpected Host headers. The cell token remains server-side. Slidev's native HTTP editing/MCP routes and Monaco file-writing WebSocket hook are disabled so source changes go through the authority.

## Local state

Persistent state stays at the repository root under ignored `.celld/source-poc/`:

- `authority/.dev.vars`: generated local token; keep private.
- `authority/.celld/dev/`: celld's persisted local source state.
- `celld.log`: local celld diagnostics.

The reconstructible runtime copy is now `apps/source-poc/.celld/workspace/slides.md`, restored from the same cell on startup. It lives under this workspace package so Slidev resolves the app's own dependencies, without root-level hoisting. All `.celld/` directories are ignored. The former root-level working copy is not used; saved cell state has not moved.

Deleting only the working `slides.md` while stopped is safe: the next startup restores it. Deleting the authority's state loses this local draft. Do not use disposable local state for important user data.

## Verification

```sh
mise exec -- pnpm test # all 16 tests, from the repository root
mise exec -- pnpm --filter @slidev-live/source-poc test # this app's 7 tests
```

**16 local tests pass**, including the 9 existing infrastructure-helper tests. New coverage includes authorization, Unicode, malformed/oversized saves, stale concurrent replacements, ordered projection, projection failure, reconstruction, gateway origin/host checks, and blocking direct Slidev source writes.

Manual integration checks passed against real local celld and a browser:

- Save changed the rendered iframe through HMR, including Unicode source.
- Clean shutdown closed all three ports.
- After deleting the working file and restarting, the same saved version/content was reconstructed from the cell.
- Unauthenticated cell reads returned 401; direct Slidev HTTP mutation/MCP routes returned 403.

These are local integration results, not RustFS recovery or Coolify proxy results. The resolved Slidev/Twoslash dependency stack emits a caught `Failed to patch FloatingVue` console message; the checked slides render and update despite it. Screen wake lock is disabled for the embedded preview.

## Boundaries and next step

Trusted source only. The preview child separates JavaScript state and does not receive application credentials; it is **not a security sandbox**. No untrusted code, multi-tenancy, configurable dependencies, multi-file editing, autosave, broadcasts, offline edits, CRDT/OT, AI patches, or ready builds are implemented.

Next, exercise this source/preview path on Coolify with authenticated preview HTTP/HMR, then add a second editor and real collaboration semantics. The local Node child is a baseline, not a final choice between a separate runner and celld Containers.

**Do not publish this configuration to the existing smoke fleet without an explicit deployment plan and approval.** Worker publication is a live operation, separate from local development and from restarting the celld container.
