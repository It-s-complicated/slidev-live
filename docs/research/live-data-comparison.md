# SvelteKit live queries versus TanStack DB for Slidev Live

Status: research and proposed decision criteria, 2026-10-27; implementation note added 2026-11-01. Both approaches now have local PoCs: Nuxt + TanStack DB in `apps/structured-poc/` and SvelteKit `query.live` in `apps/sveltekit-poc/`. Neither is a final selection. The scenarios below are architecture assessments, not measured performance results. Read alongside the [product model](../initial-ideas.md), [framework research](./app-framework.md), and [source-collaboration alternatives](./collaboration-and-sync.md).

## The decision for this project

**For the currently described first milestone, live server views are sufficient for application metadata. TanStack DB becomes attractive when the application needs substantial shared client collections, many derived views, or durable offline metadata workflows. Neither choice supplies the collaborative source editor.**

This is a proposed default based on the existing requirements: simultaneous human/AI source editing, a shared Slidev runner, presentation discovery, session/build status, and immutable ready revisions. Offline editing remains an open product question. There is no demonstrated requirement yet for a large local relational application database.

If we prefer Svelte for the application, SvelteKit's built-in live queries are a credible way to implement those server views. If we prefer Vue/Nuxt or React/Solid/Start, ordinary fetching plus pushed status events can satisfy the same initial requirement; adopting TanStack DB is a separate decision. Choose the application framework for its UI and server model, and evaluate DB against the need to reuse collections across views.

## What the two approaches actually provide

SvelteKit `query.live` runs an application-supplied async iterable on the server and exposes its values through streaming fetch. The framework manages active-consumer lifetime, shared connections for matching consumers, automatic reconnect, and initial SSR/hydration. It does not infer a database subscription from SQL. Slow iterable consumers keep the latest pending value, so these streams are unsuitable as lossless event logs. Remote functions remain experimental and require opt-in. [SvelteKit remote functions](https://svelte.dev/docs/kit/remote-functions#query.live)

TanStack DB models data as collections. Its local query engine incrementally maintains filtered, joined, ordered, and aggregated results when collection rows change. Collections can be supplied by HTTP loading, a sync integration, local storage, or a custom source. The client query engine and the mechanism that moves server changes into it are distinct pieces. [DB overview](https://tanstack.com/db/latest/docs/overview), [live queries](https://tanstack.com/db/latest/docs/guides/live-queries)

| Question | SvelteKit `query.live` | TanStack DB plus a meta-framework |
| --- | --- | --- |
| Where is the queried application view assembled? | Normally on the server; the browser receives its latest value. | Normally from client collections; their loader may also perform filtering on the server. |
| What does the application implement? | Authorized initial state and subsequent values from its database/session service. | Collection loading/sync, authorized writes, and backend confirmation. |
| Does another user's change arrive automatically? | Only if our iterable observes it. | Only if the collection source receives it or refetches. |
| Where does frontend reuse happen? | Matching remote-query arguments share a resource; different views can still need different server queries. | Multiple component queries can derive results from the same normalized collection rows. |
| How much data crosses the boundary? | Whatever each yielded value contains; full view snapshots are a simple design. | Whatever the source loads or syncs; row deltas and query subsets depend on the adapter. |
| What is the framework commitment? | SvelteKit remote-function API and a Svelte application. | A supported UI adapter plus the chosen framework; not a dependency on Start. |

TanStack DB has official [Vue](https://tanstack.com/db/latest/docs/framework/vue/overview) and [Svelte](https://tanstack.com/db/latest/docs/framework/svelte/overview) adapters as well as React/Solid integrations. Nuxt can host the Vue adapter; SvelteKit can also use DB. Therefore this is not an exclusive choice between the Svelte ecosystem and the TanStack ecosystem.

## Writes, recovery, and integration work

**Optimistic metadata writes:** DB supplies an optimistic transaction layer and persistence handlers; failure can roll back the optimistic state. The handler defines when persistence is complete, including any acknowledgement/read-back/sync confirmation required. This does not impose backend conflict resolution or turn a client transaction into a cross-service transaction. [DB mutations](https://tanstack.com/db/latest/docs/guides/mutations)

The current SvelteKit `RemoteLiveQuery` type has `connected`, `done`, and `reconnect()`, but does not expose ordinary remote queries' `set()`, `refresh()`, or `withOverride()`. Use commands/forms for writes and implement any optimistic overlay and its reconciliation separately, or use ordinary queries for suitable interactions. [SvelteKit resource types](https://svelte.dev/docs/kit/$app-server#RemoteLiveQuery)

**Reconnect:** reconnecting a Svelte stream is not proof that every intervening application operation was delivered. For session/build state, our generator should start with a fresh authorized snapshot. Text operations and complete build logs need their own replay protocol. Re-establishing a DB adapter's connection likewise proves only what that adapter's recovery contract promises; a custom adapter needs an explicit gap/replay/reset policy.

**TanStack Query is not database push:** a Query Collection can load our existing REST endpoints and use Query's refetch policies. For external changes, add invalidation/polling, feed accepted events through direct-write utilities, or choose a sync-backed collection. Direct writes bypass optimistic mutation handling; snapshot ordering, partial-result membership, and later refetches need care. The current pre-1.0 automatic mutation-refetch behavior is explicitly transitional. [Query Collection](https://tanstack.com/db/latest/docs/collections/query-collection)

**Offline:** current DB documentation includes SQLite persistence for collection rows and a separate durable mutation outbox. They require configuration; persistence alone does not send writes to a server. The outbox needs server idempotency and has browser storage/leadership conditions, including online-only fallback paths. Do not promise offline operation merely because DB was installed. SvelteKit's live-stream abstraction supplies no equivalent durable offline application model. [SQLite persistence](https://tanstack.com/db/latest/docs/guides/sqlite-persistence), [offline transactions](https://tanstack.com/db/latest/docs/guides/offline-transactions)

For this product, offline source editing and offline preview are further decisions. A metadata outbox does not merge an offline Markdown draft with another person's changes, install missing dependencies, or replace the hosted Node/Slidev runtime.

**SSR:** SvelteKit's first yielded value is the SSR result, reused during hydration; the server iterator then closes. Yield the initial snapshot promptly rather than waiting only for a future change. DB documents preloading, hydration, and request-scoped `DbClient` ownership, with React/Start and Svelte integration. Its guide explicitly distinguishes Vue/Solid/Angular, which retain their existing reactivity model pending their own provider work. Nuxt's Vue adapter is therefore not proof of equivalent turnkey SSR integration: use a client-rendered editor or verify the actual Nuxt hydration path. Never share private collection state across server requests. [SvelteKit SSR semantics](https://svelte.dev/docs/kit/remote-functions#query.live), [DB SSR and hydration](https://tanstack.com/db/latest/docs/guides/ssr)

**API maturity:** both paths need a prototype against pinned versions. SvelteKit labels remote functions experimental; DB's current documentation describes pre-1.0 API migrations and deprecations. Treat integration effort and upgrade behavior as part of the comparison. [SvelteKit status](https://svelte.dev/docs/kit/remote-functions), [DB migration notes](https://tanstack.com/db/latest/docs/guides/ssr#migration-guide)

**Authorization and lifecycle:** our server must authorize both reads and mutations. A live subscription must react to revoked access; checking permission only when a connection opens can leak later updates. Client-side filtering is not authorization. For DB, scope rows and persisted caches to user/tenant and clear or block them appropriately on account changes. A custom collection sync source owns cleanup of sockets, pending requests, and timers. [Persistence and authorization](https://tanstack.com/db/latest/docs/guides/sqlite-persistence#render-after-sqlite-restore), [custom collection sources](https://tanstack.com/db/latest/docs/guides/collection-options-creator)

## How each fits our proposed presentation authority

These are two alternative integration designs, not existing project implementations:

In both designs, the Durable Object can own persisted collaborative source and a workspace writer can materialize its current text as `slides.md` for Slidev. CRDTs or version-checked patches govern concurrent source writes. See the [concrete source-state model](./collaboration-and-sync.md#applying-crdts-to-our-shared-source).

| State | With SvelteKit live views | With TanStack DB |
| --- | --- | --- |
| Presentation list, permissions summary, catalogue | Server view from the relevant index/database, updated when its source changes. | Authorized metadata collections; local queries form the various lists and catalogue views. |
| Active session, runner health, build status | A small initial status snapshot plus replacement snapshots from the session/job authority. | Collections populated by the same authority's snapshots and accepted row changes. |
| Collaborative source files and tree operations | Separate editor protocol connected to the presentation authority. | Same separate editor protocol; DB can optionally expose derived metadata. |
| Ready revision | Display the authority's confirmed revision/build result. | Display the confirmed result; an optimistic row is not publication success. |

Project data such as `data/revenue.json` belongs to the versioned source and ready snapshot. Do not create a second mutable DB-row authority for the same chart data. File-tree or dataset summaries may be projections, but accepted edits still pass through the collaboration authority. A live metadata refresh must not silently change the chart behind an immutable ready presentation.

For a custom Durable Object/cell authority, neither option eliminates backend wiring. With SvelteKit, adapt its status feed into an async iterable. With DB, implement a collection source or carefully bridge an existing fetch-plus-events API. A robust custom source needs a snapshot/change boundary, stable keys, versions, deletes, replay/reset after gaps, mutation acknowledgements, and cleanup. DB documents the primitives for implementing such sources. [Collection-source contract](https://tanstack.com/db/latest/docs/guides/collection-options-creator)

The official DB repository contains a SQLite persistence adapter for Cloudflare Durable Objects. It stores collections inside an object; it is not a turnkey browser-to-object synchronization service. Using it also does not decide whether our source authority should store CRDT updates, OT history, or another format. [Durable Object persistence adapter](https://github.com/TanStack/db/blob/main/packages/cloudflare-durable-objects-db-sqlite-persistence/README.md)

An Electric-backed collection is a different implementation path: it synchronizes Postgres data through Electric shapes. It does not directly subscribe to arbitrary private SQLite databases inside presentation objects. We could publish metadata projections into Postgres, but then own projection lag and recovery and should avoid creating a second draft authority. [Electric Collection](https://tanstack.com/db/latest/docs/collections/electric-collection)

Deployment cost follows that implementation. A server-view design can repeat query work across distinct viewers/views; a DB design can reuse local rows but adds loading, memory, sync, and cache management. Neither is inherently cheaper. On Cloudflare, WebSocket hibernation is a specific Durable Object API that can retain idle connections without keeping the object resident; a streaming HTTP generator does not automatically acquire that behavior. Compare the actual deployment paths before making an idle-cost claim. [Cloudflare WebSockets and hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

## Where SvelteKit live queries fall flat for us

The following are concrete failure conditions under stated assumptions, with possible repairs. They are project-specific deductions from the contracts above.

| Scenario | What fails | Repair or decision |
| --- | --- | --- |
| We send one indispensable text operation or build-log line per yield and assume every consumer receives all of them. | A latest-value resource is being used as an event log; losing an operation can make the editor state or log incomplete. | Keep editor updates and complete logs on a durable replayable protocol. Use live queries for a current status/log cursor or complete recoverable view. |
| A disconnected user must reload, rename/reorganize presentations offline, close the tab, and later reconcile. | The built-in live query has neither a durable local dataset nor a durable mutation outbox. | Build those systems or choose DB with appropriate persistence/outbox/sync. First establish that this is a product requirement. |
| The library becomes a dense workspace UI with folders, tags, members, jobs, selections, and many overlapping views that must respond immediately. | View-specific streams and hand-maintained optimistic overlays multiply. One entity change can require coordinated updates in many remote views. | Measure this complexity; normalized collections and local derivations become a strong DB use case. Svelte itself can host DB. |
| We resubmit a large complete catalogue/status array for every tiny change and attach many distinct viewers. | Our snapshot/query design makes server work or network traffic excessive. | Narrow projections, share backend work, reduce update rate, or use row sync/local queries. This is not a universal stream throughput limit. |
| The only activity after subscription is a future change, or the upstream subscription is never released. | SSR can wait indefinitely for an initial value; abandoned subscriptions leak resources. | Initial snapshot, cancellation-aware upstream subscription, and explicit cleanup. The framework's stream lifecycle is only part of that integration. |
| We expect the live API to remove the need for the hosted source authority and editor protocol. | Two users or AI overwrite one another's whole-file snapshots. | Retain the authority and CRDT/OT/version-aware patch design; no live-query setting repairs this data model. |

## Where TanStack DB plus a meta-framework falls flat for us

| Scenario | What fails | Repair or decision |
| --- | --- | --- |
| We install DB with a REST Query Collection and expect another user's build completion or rename to appear immediately. | No remote-change feed has been supplied; local reactivity can only react to rows it receives. | Add events/invalidation/refetch or a sync adapter. A simpler pushed server view may already satisfy the requirement. |
| Our app mainly needs a short presentation list and one session/job status card, while the editor already has its own socket and state. | We pay for collection modeling, sync integration, mutation reconciliation, SSR, and lifecycle without enough derived views to justify them. | Start with fetch plus status events/live views. Add DB when collection reuse is demonstrated. This is a complexity failure, not a correctness defect. |
| We choose Electric because it sounds like automatic sync for our existing per-presentation object storage. | Its Postgres-backed source does not match that authority. A new database projection introduces additional consistency work. | Choose the source deliberately or write the object adapter; do not change the draft authority just to fit a convenient adapter. |
| We bootstrap with HTTP, then blindly apply socket deltas; an older request finishes after a newer update or a deletion was missed offline. | The client can regress or retain deleted rows despite every local query being correct for its collection contents. Treating one capped endpoint page as a complete collection can also remove or hide rows. | Snapshot versions, complete results for the requested scopes, ordered deltas, gap recovery, tombstones/reset, and acknowledgement rules—or a sync provider owning those guarantees. |
| We eagerly replicate all presentations, source bodies, assets, and datasets to make every possible query local. | Slow startup, excessive memory/transfer, and an unnecessarily broad private-data boundary. | Authorized subsets and projections; on-demand loading where supported. DB supports multiple loading modes, so eager replication is our design choice. |
| We interpret a local multi-collection transaction or offline outbox entry as “this ready revision is durably published.” | Browser state/outbox storage does not atomically persist a source checkpoint, build/upload artifacts, and advance the ready pointer. | Let a recoverable server workflow confirm success. Display pending/failed/confirmed states separately. |

Both approaches also fail the source-editing requirement if `slides.md` is modeled as one last-writer-wins string and AI submits an old full-file replacement. Both fail to revoke access promptly if active subscriptions are never reauthorized. These are application protocol errors rather than reasons to pick a frontend library.

## Proposed choice and the experiment that can change it

Keep source collaboration, durable saving, workspace materialization, and ready publication behind the same explicit authority regardless of framework. For the initial milestone, expose small authorized application views and ordinary commands. **Favor SvelteKit live queries if SvelteKit is the preferred host; otherwise use the chosen framework's fetch/server APIs with pushed status events. Do not require DB for the first milestone.**

Choose DB when a representative library/editor UI demonstrates repeated local joins/filters over the same metadata, broad optimistic interactions that are expensive to coordinate per view, or a committed offline metadata requirement. Pair that choice with an identified source adapter and backend contract. Nuxt versus Start then mostly concerns the app UI and framework integration; DB does not decide it.

Compare one small workflow with the same authority and data on both sides:

1. Show a presentation list and the same presentation's title/build/session status in several UI locations. Rename it optimistically; verify rejection and another user's rename.
2. Disconnect during changes, including deletion and access revocation; reconnect and verify the authorized current state without resurrected rows or old optimistic values.
3. Deliver a stale initial HTTP response after a newer event. Verify the implementation cannot regress to the stale result.
4. Run simultaneous source edits and a late AI patch through the editor protocol, then restart the authority and runner. Live metadata must not conceal lost acknowledged edits.
5. Build an immutable ready revision while the draft continues changing; inject a failed build/upload and confirm the previous ready revision remains selected.
6. If offline is required, close/reopen the browser offline and test persisted rows, pending writes, multiple tabs, expired authorization, replay idempotency, and conflicts. Do not substitute a temporary network disconnect for this test.

Record implementation effort, connection counts, bytes transferred, server query work, client memory, and recovery correctness. No numeric winner is justified until this exists. The decisive question is whether our application needs a synchronized local metadata model; the hardest source-collaboration and execution risks remain on both paths.
