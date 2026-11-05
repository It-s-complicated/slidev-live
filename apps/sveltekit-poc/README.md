# Structured authoring with SvelteKit remote functions

SvelteKit version of the latest [structured PoC](../structured-poc/README.md).
It retains the structured document, Markdown boundary, content library, shared
instances, layouts, leases, revision checks, autosave, retained-input recovery,
reviewed AI proposals, and real Slidev preview. The original Nuxt PoC remains
available for comparison.

## Run

From the repository root, using the Node/celld versions in `mise.toml`:

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev:sveltekit
```

Open **http://127.0.0.1:3050** in two tabs. Ctrl+C stops the supervisor and its
children. All four ports must be free:

| Port | Process |
| --- | --- |
| 3050 | SvelteKit 3 editor and generated remote-function endpoints |
| 3052 | Loopback authenticated cell gateway, accessed by SvelteKit's server |
| 9878 | Real local celld Worker and SQLite draft authority |
| 3051 | Shared Slidev 53 preview and its native HMR connection |

The supervisor uses `.celld/sveltekit-poc/authority/` at repository root for its
own durable cell state and private gateway token. Generated files are under
`apps/sveltekit-poc/.celld/workspace/`; celld diagnostics are in
`.celld/sveltekit-poc/celld.log` at repository root. Earlier PoCs have separate
state, generated files, and ports and can run alongside this one. No root `.env`,
homelab credentials, live deployment, or hosted fleet is used.

This starts a **separate draft**, seeded with the same example as the structured
PoC. It does not migrate or edit the Nuxt PoC's saved draft. Stop the app, remove
only its generated workspace, and restart to reconstruct files from its cell.

## Try it

1. Select a content-library entry in both tabs. Acquire its lease in one tab;
   the other displays its owner and accepted content. Different targets can be
   edited concurrently. Autosave waits 750 ms; **Save & finish** releases the lease.
2. Reuse an entry in another slide slot. Accepted edits update every occurrence;
   duplicate creates an independent entry. Unplacing content or deleting slides
   retains library entries. Only unplaced entries can be permanently deleted.
3. Choose a theme, presentation default, or slide layout override. Add, reorder,
   and delete slides or move placements between slots. Presenter notes have
   independent leases. The preview follows each tab's own selected slide.
4. A pending title keeps its original revision. If the deck advances, compare
   the accepted title and explicitly rebase or discard the pending title.
5. Interrupt the connection while editing. Autosave stops and local input is
   retained. Reconnect, reacquire, and explicitly choose retained or accepted
   content before saving. Recovery uses a separate per-tab `sessionStorage`
   namespace without credentials or tokens, including after reload.
6. **Review & recovery** offers revision-checked undo and generated-source
   inspection. **AI proposal interface** exports context for an external model
   and applies a reviewed command with its original revision/target version.

## Remote data flow

`src/lib/authoring.remote.ts` is the browser/server API:

| Function | SvelteKit primitive | Purpose |
| --- | --- | --- |
| `createEditor` | `command` | Create an independent in-memory tab capability |
| `watchDraft` | `query.live` | Initial complete snapshot and accepted/lease/preview updates |
| `mutateDraft` | `command` | Revision-checked structural edits, version-checked content edits, and leases |
| `getSource` | `query` | Read the current generated Markdown; explicitly refresh on inspection |

Remote functions remain [experimental](https://svelte.dev/docs/kit/remote-functions).
This app pins **SvelteKit 3.1.1 / Svelte 5.57.3** and enables
`experimental.remoteFunctions` and `compilerOptions.experimental.async` in
`vite.config.ts`, as required by these versions. The compiler's async option is
enabled even though the editor reads the live resource's reactive `current`
property rather than suspending the entire UI on `await`.

There are no TanStack collections or queries in this app. It consumes one
atomic document snapshot and derives slide/content/usage/slot views with Svelte
runes. An accepted-state guard rejects stale revisions, stale lease sequences,
and retired authority epochs. Preview readiness has its own monotonic version;
completed preview restarts remount the frame, while ordinary edits retain HMR.

SvelteKit owns the browser streaming-fetch connection, resource lifetime, and
transport reconnects. `remote-transport.ts` adapts the existing authenticated SSE
gateway into an async iterable **on the server**. It forwards the live request's
abort signal so closing an idle query closes its upstream gateway subscription.
Reconnect starts from a full snapshot; the stream is a current-state view, not
a lossless operation log. No SSE parser, polling loop, or gateway fetch API is
shipped to the editor browser. The supervisor still polls the cell every 750 ms
to observe lease expiry and authority restarts, as in the Nuxt PoC.

Mutations go through the same serialized cell authority and materialization
writer; no optimistic acceptance or automatic write retry is added. Accepted
revision, generated revision/error, and preview-server readiness stay distinct.
The gateway authenticates capabilities on every read/write, and closes expired
sessions' streams. SvelteKit also checks local hosts and mutation origins.

The authority, catalogue, types, validation, projection, preview runner, and
edit-buffer state machine are imported directly from `../structured-poc/`.
The shared gateway and preview runner accept configurable ports, retaining their
existing defaults for Nuxt. `ReactiveEditBuffer` adds rune-backed accessors to
the existing buffer state machine, including removal of shadowing base-class
fields. This keeps lease/conflict/recovery behavior consistent across versions.

## Checks

```sh
mise exec -- pnpm --filter @slidev-live/sveltekit-poc typecheck
mise exec -- pnpm --filter @slidev-live/sveltekit-poc build
mise exec -- pnpm test
```

The app's five tests cover atomic/stale snapshot handling, independent preview
versions, the compiled rune buffer's reactive save/recovery behavior,
mount-time retained-input restoration, and the real HTTP gateway → async
iterable bridge with two sessions and cancellation.
The root suite also covers the shared authority, model, projection, and gateway.

With this app running, exercise its generated remote-function endpoints against
real local celld:

```sh
mise exec -- pnpm --filter @slidev-live/sveltekit-poc test:integration
```

This opens two independent remote live queries, creates one disposable unplaced
entry, acquires/contests its lease, edits it through a remote command, verifies
both streams, rejects a stale write and a foreign-origin mutation, reconnects,
then releases/deletes the disposable entry. It advances the draft's revisions.
It does not reset the document or use live infrastructure. It passed locally
along with typecheck, build, and the root test suite. Browser interaction and
visual parity have not been manually verified for this variant.

`build` verifies the SvelteKit/Node editor bundle; `dev` remains the supported
full local supervisor. This is a local trusted-user PoC, not a hosted account
system or production deployment. Gateway restart/expired sessions require
copying retained work as needed and reloading for a new tab capability.
Other structured-authoring limitations remain in the original PoC's README.
