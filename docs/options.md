# Technical options

Status: discussion record, updated 2026-11-01. celld on the user's Coolify server, backed by separately hosted RustFS, has passed basic storage/concurrent-write and normal-restart checks. Crash/fresh-volume recovery and hosted WebSockets/Slidev remain unverified. A [local source → cell → programmatic Slidev/HMR baseline](../apps/source-poc/README.md) and two structured-authoring PoCs ([Nuxt/TanStack DB](../apps/structured-poc/README.md), [SvelteKit remote functions](../apps/sveltekit-poc/README.md)) are implemented and tested locally; they are not hosted runner decisions. No application framework, collaboration engine, or application-data sync backend has been selected. The shortlists below are candidates for experiments, not commitments. See the [current handoff](../README.md).

Read this alongside the [initial ideas](./initial-ideas.md) and [glossary](../GLOSSARY.md). The research notes linked below contain primary sources and integration limitations.

## Working product model

- A presentation is an ordinary Slidev source project, with components, data, and assets.
- Entering edit mode creates or joins a shared editing session for its draft.
- Humans and AI edit the same source through one collaboration authority.
- Multiple presentations can have concurrent sessions with separate project state and suitable execution isolation.
- Slidev is launched programmatically; its Vite development server supplies the live preview.
- Saved source outlives the active session. Ready revisions are frozen snapshots built independently of draft editing.
- We can choose the latest appropriate Node release. The locally installed version is not a constraint.

## Application framework

| Option | Why it is relevant | Question to resolve |
| --- | --- | --- |
| Nuxt | Vue app UI, server routes, and potential reuse of generic Vue presentation components. | Does Vue reuse make the editor/catalogue easier to maintain? |
| TanStack Start | React or Solid app UI around the separately hosted Slidev preview. | Do we prefer its application and routing model? |
| SvelteKit | Another possible host for the isolated preview; its built-in `query.live` was raised in the discussion. | Is its UI/server-data model a better fit for the team? |
| Vue/Vite plus a separate API | A meta-framework is optional; frontend and server can be assembled separately. | Do we gain enough from framework conventions to choose one? |

The preview/session interface lets these options share the same source-editing and rendering design. A live-query feature does not decide the collaborative text protocol. See [framework research](./research/app-framework.md).

## Concurrent source editing

| Option | Role | Main evaluation point |
| --- | --- | --- |
| Yjs | Text/structured CRDT and editor-binding ecosystem. | Reference candidate; it has not been selected. |
| Loro | Alternative CRDT for text and project structures. | Test the chosen editor binding, local undo, cursors, persistence, and tree operations. |
| Automerge | Collaborative documents/text with a transport-independent synchronization protocol. | Test editor integration, source patch behavior, and storage/network adapters. |
| CodeMirror collaboration / OT | Central authority orders and rebases editor changes. | Fits the hosted-session model; requires CodeMirror integration, authority, transport, persistence, and a history policy. |

CodeMirror and Monaco are editor candidates, separately from the merge algorithm. Verify actual bindings rather than assuming every engine supports both equally.

Provisional experiment focus: compare Loro and CodeMirror OT, retaining Automerge and Yjs in the comparison. The structured PoCs instead prototype exclusive per-content leases for concurrent authoring; that is a local experiment, not a final choice. Offline/P2P requirements and editor choice could change that focus. See [collaboration research](./research/collaboration-and-sync.md).

## Transport, presence, and application data

These choices cover different responsibilities. One product may cover several; we do not need to select a separate package for every row.

| Option | Role in this app | Relationship to source editing |
| --- | --- | --- |
| Authenticated WebSockets | Exchange live edits and session events through the hosted authority. | Carries the chosen editing protocol. |
| Iroh | QUIC-based peer connectivity with direct/relay connections. | Can carry CRDT messages; character-level merging remains a separate choice. |
| Iroh Docs | Replicated key/value entries referencing blob contents. | Worth recording separately from Iroh transport; whole-file entries alone do not define concurrent character editing. |
| SSE / streaming server results | Push application status or query results to clients. | Useful for jobs, session readiness, and other views; merging edits still needs an explicit model. |
| Presence channel | Online users, selections, and cursors. | Ephemeral state, with integration depending on the editor/engine. |

Iroh and Automerge can be combined; Iroh is not limited to being an alternative to WebSockets for one specific CRDT. Its browser/Node integration and relay requirements need their own evaluation. See [Iroh findings](./research/collaboration-and-sync.md#where-iroh-fits).

### Live-query and Nuxt options

The [SvelteKit live queries versus TanStack DB comparison](./research/live-data-comparison.md) covers capability boundaries, the work each leaves to us, and concrete failure cases for Slidev Live. It also distinguishes Nuxt from React Start integration; TanStack DB does not require Start and can be used with SvelteKit too.

| Option | What it addresses | Important distinction |
| --- | --- | --- |
| Nuxt core `useFetch` / `useAsyncData` | SSR-aware fetching, reactive inputs, cached values, and refresh. | Remote changes need an added subscription/invalidation mechanism. |
| TanStack DB / `@tanstack/vue-db` | Live queries over client collections. | Usable with Nuxt; source collections still need a loading/sync strategy. It does not require Start. |
| SvelteKit `query.live` | Built-in streaming server-query results. | The application supplies the change stream; it does not define character merging. |
| `@nuxtjs/supabase` plus Supabase Realtime | Nuxt client/backend integration and database subscriptions. | Adopts a Supabase-backed data architecture. |
| `nuxt-realtime` | Community Socket.IO-backed shared values and events. | Broadcast state is not automatically a collaborative text protocol or durable storage. |
| Community Convex integration (`nuxt-convex-module`) | Live backend queries, mutations, and Nuxt integration. | Adopts a Convex-backed data architecture; evaluate ownership alongside the session authority. |
| Electric | Database subset synchronization. | A possible application-data layer; a source editor would still need explicit editing semantics. |
| Zero | Row synchronization and optimistic mutation reconciliation. | Evaluate as an application-data architecture, separately from editor bindings. |
| LiveStore | Synced events materialized into reactive SQLite views. | Could carry modeled operations; does not by itself choose our source-text protocol. |
| PowerSync | Another entry noted in the supplied sync-engine directory. | Recorded for later review; not evaluated in depth in this discussion. |

Sources and details: [collaboration research](./research/collaboration-and-sync.md#live-queries-and-database-sync-are-useful-too), [framework research](./research/app-framework.md#deployment-and-collaboration), and the user-supplied [LoFi sync-engine directory](https://lofi.so/directory?category=Sync+Engine).

For a small first version, regular fetching plus pushed status events remains an option. A full application-data sync engine is not a prerequisite for collaborative source editing. Keep one authoritative writer for each kind of state when combining systems.

## Session execution and filesystem

| Choice | Options recorded | What to verify |
| --- | --- | --- |
| Programmatic launch | Slidev's exported `resolveOptions` / `createServer`, with an application-owned lifecycle adapter. | Source reload callback, configuration restarts, preview readiness, and complete shutdown. |
| JavaScript state separation | Worker thread per session; separately hosted Node runtime; multiple instances in one module only if its shared-state issues are addressed. | Slidev currently caches project roots at module scope. |
| Execution containment | Restricted container/platform sandbox; VM as another runner option. | Required boundary depends on user-controlled server configuration, plugins, and dependencies. |
| Working files | Ordinary temporary directory or mounted Node VFS. | Dependency lookup, file discovery, watcher behavior, caches, and recovery. |
| Other memory-backed approaches | `memfs` or selected Vite virtual modules. | Neither automatically replaces every filesystem operation in Slidev and its dependencies. |
| Preview integration | Isolated iframe; HTTP/WebSocket gateway; Vite middleware within a compatible runtime. | Authentication, correct session routing, HMR, and optional navigation/error messages. |

Worker threads separate JavaScript state; a VFS provides a file namespace. Execution containment, resource limits, and durable saving remain separate responsibilities. See [programmatic session research](./research/programmatic-slidev-session.md) and [hosted workspace research](./research/hosted-slidev-workspace.md).

## Coordination, storage, and hosting

Coolify is the required compute target. Compare a separate Node/Slidev runner with celld-managed Containers there, using a homelab object store meeting celld's storage guarantees. Cloudflare services below remain API references or comparison options; celld also documents support for the Cloudflare Sandbox SDK. See the [celld/Coolify assessment](./research/celld-coolify.md) and [celld runtime comparison](./research/celld-slidev-runtime.md).

| Responsibility | Options recorded |
| --- | --- |
| Presentation coordination and durable draft updates | Celld cells on Coolify as the current candidate; shared PostgreSQL-backed authority as another self-hosted design. Cloudflare Durable Objects remain an API reference. |
| Accounts, memberships, discovery, catalogue | D1/PostgreSQL or workspace/user index objects; reassess if adopting another backend such as Convex or Supabase. |
| Assets, large data, source bundles, ready artifacts | R2/S3-compatible object storage. |
| Node session hosting | Separate Node runner on the Coolify host, or celld's experimental Containers, with suitable per-presentation isolation. The supported `@cloudflare/sandbox` SDK adds file and process APIs over Containers. |
| Deployment control | Coolify for compute services; celld application deployment has its own bundle/pointer lifecycle. Basic Worker publishing/runtime operation passed; preview and release-pipeline integration remain unverified. |
| Ready builds and exports | Separate jobs from frozen project snapshots, preserving exact dependencies and artifacts. |

A Durable Object can coordinate the session and own persisted edits while the Slidev server runs in a suitable Node runtime. celld Dynamic Workers load Worker code into V8 isolates; their limited Node compatibility does not support the existing Slidev/Vite server. They are distinct from Node worker threads and are not needed merely to allocate one container per presentation. See [Durable Objects research](./research/durable-objects.md) and the [runtime comparison](./research/celld-slidev-runtime.md).

## Experiments before choosing

1. Launch Slidev programmatically; verify Markdown/Vue updates and configuration restarts.
2. Run two unrelated sessions concurrently and verify state, cache, routing, and shutdown independence.
3. Compare a temporary directory and Node VFS with the same project.
4. Compare editor/merge candidates using simultaneous typing, Unicode/IME input, local undo, and remote cursors.
5. Apply a late AI patch while a person types; test file creation, rename, and deletion too.
6. Restore every acknowledged edit after stopping the runtime and coordination service.
7. Build a ready snapshot while the draft continues changing.
8. Add the smallest live-data mechanism needed for library and job/session status; evaluate a larger sync backend only against concrete needs.
9. Test celld Containers or the Sandbox SDK on the actual Coolify host: file updates, programmatic Slidev launch, HTTP/HMR proxying, idle shutdown/recovery, and engine/network/runtime integration.

A diagnostic celld Worker and verification scripts are implemented; the basic deployment and normal-restart results are recorded in the [deployment assessment](./research/celld-coolify.md#celld-readiness-smoke-check). The [local source/preview PoC](../apps/source-poc/README.md) implements a single-deck editor, version-checked cell saves, atomic materialization, programmatic Slidev/HMR, configuration restarts, and local restart reconstruction. The [structured Nuxt PoC](../apps/structured-poc/README.md) and [SvelteKit variant](../apps/sveltekit-poc/README.md) implement lease-based two-editor authoring, a content library, deterministic Slidev projection, and live preview updates locally. Hosted sessions, simultaneous text merging (CRDT/OT), isolation, and the remaining runtime comparisons above are still proposed work.
