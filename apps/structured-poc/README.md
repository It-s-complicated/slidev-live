# Structured authoring → cell → Slidev

Local PoC 2 implementing the manual/lease-based direction in [PLAN.md](./PLAN.md).
PoC 1 is unchanged. This is a single presentation, not a hosted application.

A [SvelteKit variant](../sveltekit-poc/README.md) implements the same authoring
workflow using experimental remote live queries and commands, with its own draft,
ports, and Slidev preview. This Nuxt/TanStack version remains available.

## Run

From the repository root (Node/celld versions in `mise.toml`):

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm --filter @slidev-live/structured-poc dev
```

Open **http://127.0.0.1:3040** in two tabs. Ctrl+C stops this PoC's children.

| Port | Process |
| --- | --- |
| 3040 | Nuxt 4 + Nuxt UI editor |
| 3042 | Loopback authenticated API and SSE gateway; Nuxt proxies /api |
| 9877 | Real local celld Worker, one SQLite-backed draft cell |
| 3041 | Shared Slidev 53 preview and its native HMR connection |

All four ports must be free. No root `.env`, homelab credentials, deployment,
Coolify configuration, or live smoke fleet is used. Dependencies (including both
themes and the TanStack DB release candidate) are pinned in this app/lockfile.
The workspace explicitly allows esbuild/vue-demi installation scripts.

## Try it

1. Add/select/reorder slides; choose a theme, presentation default, or explicit
   slide layout. An inherited slide follows the default; an override does not.
2. Select an entry in the content library. **Edit (acquire lease)** enables its
   Markdown or component-specific form. **Save now** saves immediately; otherwise
   autosave waits 750 ms. **Save & finish** saves then releases the lease.
3. Select the same entry in the other tab. It shows the editing owner and live,
   read-only accepted content. A different entry can be edited concurrently.
4. **Reuse selected entry** places the SAME instance in a slot. Edits affect all
   its occurrences. **Duplicate** copies a complete independent entry.
5. Move/reorder/unplace occurrences using their placement controls. Deleting
   slides or removing layout slots retains all entries, including chart data.
   The acknowledgement reports removed placements and newly unplaced entries.
6. Only an unplaced entry can be permanently deleted (with confirmation).
   Presenter notes have their own slide-scoped lease.
7. Selecting, adding, or reordering a slide automatically points this tab's
   embedded preview at that slide. The new-tab preview link uses the same slide.
   You can still navigate inside Slidev to inspect other slides/overflow. Both
   editors share generated files, but each follows its own slide selection.

Title edits retain their original structural revision. If the draft advances,
compare the displayed accepted title before explicitly rebasing the pending title.
Other structural controls issue immediate revision-checked commands.

## Persistence and processes

- Durable state: repository-root `.celld/structured-poc/authority/.celld/dev/`.
- Private gateway→cell token: `.celld/structured-poc/authority/.dev.vars`.
- Cell diagnostics: `.celld/structured-poc/celld.log`.
- Disposable generated project: `apps/structured-poc/.celld/workspace/`.

Stop the app, delete ONLY the generated workspace, and restart to reconstruct
`slides.md`, `package.json`, and the two pinned Vue implementations from the
saved cell. Deleting the authority directory destroys the local draft.

The TypeScript supervisor (`server.ts`) bundles `worker.ts` to the `worker.js`
entry expected by the generated celld configuration, then starts celld, the API,
Nuxt, and Slidev. Node runs the `.ts` entry points and tests using native type
stripping; use the Node version pinned in `mise.toml`.
Only two small existing PoC 1 helpers are imported: bounded JSON request reading
and read-only Slidev policy. Neither experiment's authority, workspace, nor ports
are shared. Generated source is inspectable output, never an editing endpoint.

## Protocol and conflict decisions

`catalogue.ts` defines schema-v1 defaults, approved component versions, and
registered theme/layout slots. `model.ts` validates every resulting document
and deterministically projects it. IDs, not indices, target slides, entries and
placements; insertion/movement uses a stable optional `beforeId` anchor.

`authority.ts` runs synchronously in the cell after each bounded body is read:
validate → verify preconditions → SQLite compare-and-swap → acknowledge.
No accepted revision is published or generated before durable storage succeeds.

| Operation | Required precondition |
| --- | --- |
| Settings, slide/placement commands, entry create/duplicate/delete | Current overall `revision` |
| `entry.update`, `notes.update` | Current target `version` AND owning session/lease token |
| Lease renew/release | Owning session AND current lease token |
| Undo | Your immediately preceding accepted revision, with no foreign active lease |

Leases last **15 seconds**, renew while a form is open, and use server time.
Acquisition returns current value/version and a fresh token only to its owner.
Public snapshots contain owner/expiry metadata, never bearer credentials or
lease tokens. Another session cannot delete leased content/notes. Placements
can be removed without locking their surviving entries.

Undo restores only the immediately previous document for that session, refuses
intervening writes/foreign leases, advances the accepted revision and affected
target versions, and has no redo. History and leases are intentionally volatile;
a cell restart invalidates both. Version tombstones prevent reuse from rewinding
a target's version.

### Live state

Each tab receives an independent in-memory bearer credential and public session
identity; tabs do not share rights via a cookie. Sessions expire after eight
hours. This is **local capability authentication**, not a real account/login
system: anyone with local access can create an editor session.

The API serializes cell reads/mutations and one materialization writer. It
broadcasts complete accepted snapshots over authenticated **SSE**, rather than
the plan's provisional WebSocket transport. A 750 ms cell poll catches expiry
and authority restart; client updates are subscriptions, not editor polling.

A subscriber is registered before its complete cached snapshot is sent, without
an asynchronous fetch/subscribe gap. Reconnect sends a current full snapshot.
Clients reject older revisions, stale coordination sequences, and retired
authority epochs (including delayed responses across restart).

All normalized settings/slide/entry/placement rows share **one TanStack DB
collection and one sync commit per snapshot**. Logical live-query views expose
ordered slides, content and placements; usage/slot views derive from them.
This deliberately avoids a non-atomic multi-collection update. Forms never write
this accepted collection or generated files directly; commands go to the cell.

Leases have a separate live sequence/epoch; heartbeats do not create document
revisions or rewrite files. UI labels distinguish **accepted revision**,
**generated revision/error**, and **preview server readiness**. Readiness is not
a per-client proof that every slide rendered. A theme/configuration change may
restart Slidev. A preview error does not undo an accepted edit. Preview status
has its own monotonic version, so delayed command responses cannot overwrite
newer readiness. Each completed restart remounts the embedded frame at this tab's
selected slide, even if Vue batches the status transitions or reconnect misses
`starting`; ordinary accepted edits and lease updates keep native Slidev HMR.

### Retained local work

Rejected/uncertain writes stop retrying; lease loss or disconnect stops autosave.
Input stays visible and is also retained in per-tab `sessionStorage`, without
credentials/tokens. After reacquisition, compare with current accepted content
and explicitly choose **Use retained input** or **Use accepted content**.
The app never retries old text with a fresh token silently. Retained work for a
deleted entry remains accessible in the local-input list and can be copied.

Tab-close release is best effort; expiry handles crashes. After a gateway
restart or expired session, copy work if needed and reload to establish a new
session, then reacquire/compare. Browser storage is recovery convenience, not
offline authoring, durable backup, or a production recovery guarantee.

## AI boundary

**Prepare current context** provides the accepted snapshot, catalogue, operation
shapes and frozen revision/target versions. Paste one JSON proposal from an
external model and explicitly **Accept reviewed proposal**. Structural proposals
retain their original revision. Content proposals acquire a lease, retain their
original target version, write through the SAME API, then release.

Active manual leases are never taken over; stale proposals are rejected and stay
in the input. Accepted proposals use the same conservative undo. There is no
configured model/provider, chat loop, or model SDK yet; these remain open choices
in the plan. No generated-file access is granted to AI.

## Supported input and safety

Markdown supports headings, paragraphs, emphasis, lists, tables, absolute
HTTP(S) links, inline code, and closed top-level static code fences with a
registered plain language name. Tilde fences are normalized to collision-safe
backticks because Slidev's slide splitter only understands backticks. Indented
or nested fences/code blocks must be rewritten as top-level fences.

Vue/HTML/comments, expressions/attribute directives, images, slide separators,
frontmatter/slot markers/imports, executable/special code fences, and non-HTTP(S)
links are rejected with a field error, without stripping the author's input.
Literal examples belong inside static fences. The
[unsupported source fixture](./fixtures/unsupported-source.md) deliberately
stays source-first; there is no automatic conversion/import path.

Properties use escaped JSON object literals, not concatenated executable
expressions. Notes and YAML title scalars are escaped for Slidev's actual parser.
Chart values must be finite and non-negative; empty/all-zero states are explicit.
LinkCard only accepts absolute HTTP(S) URLs without credentials.

Nuxt/Slidev deny filesystem access to authority credentials, and the preview's
HTTP/MCP mutation routes and Monaco-writing WS hook are disabled. Nevertheless,
a local preview child is **not a security sandbox**. Do not expose these dev
servers, run untrusted code, or publish this setup to the live fleet.

## Verification

```sh
mise exec -- pnpm test
mise exec -- pnpm --filter @slidev-live/structured-poc test
mise exec -- pnpm --filter @slidev-live/structured-poc typecheck
mise exec -- pnpm --filter @slidev-live/structured-poc build
```

The build is a compilation check; the supported runtime is the local supervisor,
not standalone deployment of `.output/` (the API proxy is development-only).
The type check covers Vue single-file scripts and templates, the composable,
application modules, Worker, and tests.
Portable component tests load the Vue fixtures through Vite's Vue plugin in
middleware mode; no separate prebuild or generated fixture artifacts are needed.

Focused tests cover model integrity/retention, stable targets/anchors,
independent duplication, escaping against Slidev's real parser and Vue compiler,
rejected Markdown/URLs/data, component SSR/accessibility text, SQLite durability,
lease contention/expiry/restart/old-token rejection, undo, scoped versions,
coherent TanStack DB updates/stale epochs, retained input/in-flight typing,
authenticated two-subscriber SSE, failed projection, and reconstruction.

Local browser checks also exercised two distinct editor sessions: an accepted
Markdown edit updated the other editor's read-only form/list and BOTH embedded
previews without reloading; a second-tab shared chart edit rendered; default →
Seriph restarted and rendered the two-column chart/LinkCard. Workspace deletion
while stopped followed by restart reproduced the saved source byte-for-byte.
Malformed Markdown remained in the local recovery list rather than being saved;
a gateway/cell restart and page reload recovered it read-only, required a fresh
lease/comparison, and only discarded it after an explicit accepted-content choice.

Known development diagnostics: the installed Slidev/Twoslash stack emits the
same caught “Failed to patch FloatingVue” warning as PoC 1; checked slides still
render/HMR. Nuxt's build reports a large client chunk. Neither is hidden as a
successful production/performance audit.

No deployment, simultaneous typing/CRDT, rich-text/canvas editing, forced lease
takeover, offline queue, arbitrary themes/components/dependencies, or production
auth/recovery is implemented.

## Multiplayer test report

The [2026-10-30 multiplayer test report](./multiplayer-test-2026-10-30/report.md) records three confirmed findings, reproduction evidence, passing scenarios, and remaining test limits.
