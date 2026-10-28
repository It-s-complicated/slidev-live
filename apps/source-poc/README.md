# Single-deck source → cell → Slidev PoC

A local integration baseline, not a deployed application or a collaboration engine.

## Which parts of celld are used?

**celld runs the source authority: a Worker HTTP handler, one Durable Object (cell), and that cell's SQLite storage.** The PoC exercises these through `celld dev` with persistent local state.

| celld capability used | Concrete use in this PoC |
| --- | --- |
| **Worker runtime** | Runs the HTTP handler in [`worker.js`](./worker.js), including `/health` and bearer-authenticated `/source` requests. |
| **Durable Objects (cells)** | The `SOURCE` binding in [`wrangler.json`](./wrangler.json) selects one `SourceDocument` instance via `env.SOURCE.get(env.SOURCE.idFromName('single-deck'))`. |
| **Cell SQLite storage** | `state.storage.sql` stores one document's `content` and `version`. Application code uses a conditional SQL update to reject stale saves with **409**. |
| **Local development mode** | `celld dev` runs the Worker and cell on port **9876**, persisting state under `.celld/source-poc/authority/.celld/dev/` at the repository root. |

The bearer-token check and version-checking protocol are application code in `worker.js`, executed inside celld's Worker runtime and cell.

**Outside celld:** Node serves the editor, supervises processes, writes the working `slides.md`, and runs Slidev/Vite. Preview HTTP and HMR WebSockets connect the browser directly to that Node/Slidev server.

**celld features not exercised:** Containers, Dynamic Workers, cell WebSockets, and alarms. The hosted celld fleet and RustFS storage are outside this local path.

## Components

All components run locally. The cell owns the saved source; the filesystem copy feeds the Slidev preview and can be reconstructed from the cell.

```mermaid
flowchart TB
    browser["Browser<br/>Source editor + preview iframe"]
    gateway["Node gateway + supervisor :3030<br/>server.mjs + session.mjs"]

    subgraph celld["celld features used - local dev :9876"]
        worker["Worker runtime<br/>worker.js HTTP handler"]
        cell["Durable Object / cell<br/>SourceDocument: single-deck"]
        sqlite[("Cell SQLite storage<br/>content + version")]
        worker -->|SOURCE binding| cell
        cell <-->|state.storage.sql| sqlite
    end

    subgraph preview["Preview outside celld - workspace and Node child"]
        slides["Working slides.md<br/>Reconstructible copy"]
        slidev["Slidev + Vite :3031<br/>preview.mjs"]
        slides -->|File watching| slidev
    end

    browser <-->|Editor HTTP + /api/source| gateway
    gateway <-->|Bearer-authenticated /source| worker
    gateway -->|Atomic materialization of accepted source| slides
    slidev <-->|Preview HTTP + HMR WebSocket| browser
    gateway -.->|Fork and supervise| slidev
```

`server.mjs` starts and stops both `celld dev` and the Slidev Node child. `session.mjs` serializes cell reads/saves and writes accepted snapshots to the working file. Saving, writing that file, and rendering it are separate steps.

## App screenshot

![Source PoC with the slides.md editor, saved-version status, and rendered Slidev preview side by side.](./assets/source-poc.png)

The editor on the left saves source through celld; the Slidev preview on the right renders the working filesystem copy.

## Run

From the project root, with the tools in `mise.toml` installed:

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

The root `dev` command delegates to the `@slidev-live/source-poc` workspace package. You can also run `mise exec -- pnpm --filter @slidev-live/source-poc dev`, or `pnpm dev` from this directory.

Open **http://127.0.0.1:3030**. Edit `slides.md`; it saves automatically after **750 ms** without typing. **Save** still saves immediately. Wait for “Preview ready” in the terminal on first startup.

- **3030:** Node editor/gateway, bound to loopback.
- **9876:** real `celld dev`, using persistent local storage and a generated bearer token.
- **3031:** programmatically started Slidev 53.0.0, on a separate origin with native Vite HMR.

Ctrl+C stops the supervisor, local celld, and preview. Ports must be free; do not start two instances. No root `.env`, homelab credentials, fleet bucket, Coolify configuration, or live Worker deployment is used or changed.

## What happens

1. The editor reads the source and its version through the Node gateway.
2. Debounced autosave (or **Save**) sends the full source with that expected version to one SQLite-backed cell.
3. A single conditional SQL update accepts the source or returns **409**. A stale tab cannot silently replace newer work. This is optimistic version checking, **not collaborative text merging**.
4. The gateway serializes source operations and atomically materializes the accepted source as `slides.md`.
5. Slidev observes it and updates the preview through HMR. Configuration/feature changes restart its server. The installed default theme is fixed for this experiment.

The editor checks for saved source changes every **2 seconds**, including retrying reads while the cell starts. It refreshes only when there are no local changes, no request in flight, and no uncertain save. Edits typed during a refresh are preserved, and edits typed during a save are queued for another debounced save. Unchanged reads do not rewrite `slides.md` or trigger Slidev's file watcher.

Save acknowledgement and filesystem materialization are reported separately. A failed projection does not erase an acknowledged save; automatic refresh (or **Reload saved source**) retries materialization. A rendering error belongs to the preview, not to durable saving. On conflicts or uncertain network outcomes, automatic saving **and** refreshing pause: the editor keeps the local text and requires **Reload saved source** before another save; copy unsaved text first. There are no automatic retries of uncertain writes, and unsaved changes still trigger a warning when leaving the page.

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
mise exec -- pnpm test # all tests, from the repository root
mise exec -- pnpm --filter @slidev-live/source-poc test # this app's tests
```

Coverage includes debounced autosave, clean-editor refresh, in-flight edit preservation, serialized saves, conflict/network pauses, manual recovery, authorization, Unicode, malformed/oversized saves, stale concurrent replacements, ordered projection, projection failure, reconstruction, unchanged-file preservation, gateway origin/host checks, and blocking direct Slidev source writes.

Manual integration checks passed against real local celld and a browser:

- Save changed the rendered iframe through HMR, including Unicode source.
- Clean shutdown closed all three ports.
- After deleting the working file and restarting, the same saved version/content was reconstructed from the cell.
- Unauthenticated cell reads returned 401; direct Slidev HTTP mutation/MCP routes returned 403.

These are local integration results, not RustFS recovery or Coolify proxy results. The resolved Slidev/Twoslash dependency stack emits a caught `Failed to patch FloatingVue` console message; the checked slides render and update despite it. Screen wake lock is disabled for the embedded preview.

## Boundaries and next step

Trusted source only. The preview child separates JavaScript state and does not receive application credentials; it is **not a security sandbox**. No untrusted code, multi-tenancy, configurable dependencies, multi-file editing, broadcasts, offline edits, CRDT/OT, AI patches, or ready builds are implemented.

Next, exercise this source/preview path on Coolify with authenticated preview HTTP/HMR, then add a second editor and real collaboration semantics. The local Node child is a baseline, not a final choice between a separate runner and celld Containers.

**Do not publish this configuration to the existing smoke fleet without an explicit deployment plan and approval.** Worker publication is a live operation, separate from local development and from restarting the celld container.
