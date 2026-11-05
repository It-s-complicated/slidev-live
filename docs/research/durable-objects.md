# Durable Objects for collaborative presentations

Status: exploratory research and proposed design, updated 2026-10-27; implementation note added 2026-11-01. Coolify is the confirmed compute target. celld cells are validated for the smoke workload and local PoCs; the production object runtime and storage implementation remain candidates. This note supports the [initial project ideas](../initial-ideas.md).

Hosting clarification, 2026-10-27: compute must run on the user's Coolify server, with S3-compatible storage preferably in Coolify or elsewhere in the homelab. Celld is the deployment candidate for the object layer. Cloudflare's behavior below is the reference contract; see the [celld/Coolify assessment](./celld-coolify.md) for implementation differences and the storage-validation requirement.

Session clarification: the durable presentation state outlives any active editing session. Entering edit mode opens or joins that session, whose Slidev server can be started programmatically in a suitable Node runtime. The presentation object can coordinate session ownership and lifecycle without running Slidev inside the object itself. See [programmatic sessions](./programmatic-slidev-session.md).

Current direction: the draft is a **Slidev project consisting of source files**, edited by people or AI. This replaces the earlier structured-document-to-generated-source proposal. A Durable Object could own the persisted source content and collaboration state; a separate workspace materializes those files and runs Slidev. See [hosted workspace research](./hosted-slidev-workspace.md).

## Fit

Yes: a Durable Object is a plausible owner for one presentation's collaborative working draft. Cloudflare provides private, transactional, strongly consistent storage per object and recommends SQLite-backed objects for new namespaces. Memory alone does not survive eviction or deployment. [Cloudflare storage guidance](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/)

Cloudflare recommends separate objects for independently coordinated entities, rather than one global singleton. Its examples include a parent index that lists children without waking them. [Cloudflare design guidance](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)

Our proposed unit is **one object per presentation**, shared by every collaborator and AI edit targeting that presentation. Start here; separate objects per slide would complicate multi-file changes and project snapshots before we know it is needed.

## Proposed ownership

| Responsibility | Proposed home |
| --- | --- |
| Authoritative source-file contents, file-tree metadata, accepted update log, checkpoints, revision records, pending jobs | Presentation object and its SQLite storage |
| Collaborative text per file and shared file-tree metadata | CRDT or OT protocol; engine still open |
| User-facing presentation lists, accounts, membership records, catalogue metadata | D1/PostgreSQL or a workspace index, to be selected |
| Images, videos, large datasets, immutable snapshot bundles, generated builds | R2/S3-compatible object storage |
| Materialized project filesystem and programmatic Slidev server | Editing-session runtime, with worker/thread/runner strategy to validate |
| Ready builds, custom-code checks, server-side exports | Separate build/sandbox execution environment |

The global index must not become another independently writable copy of the draft. Derived titles, thumbnails, and activity timestamps can lag; access revocation needs an explicit enforcement path for existing connections. Authenticate and authorize server-side before accepting edits or publishing revisions.

These placements are design recommendations, not a requirement of either provider. They also mean PostgreSQL is optional: an object can persist the draft itself, rather than merely relay edits to PostgreSQL.

## Synchronization and durable saving

Yjs represents changes as binary updates. Applying the same update repeatedly or in a different order still converges once peers have all updates; its API supports encoding full state and exchanging missing changes. [Yjs update API](https://docs.yjs.dev/api/document-updates)

Proposed save path:

1. Receive an authenticated update; check its encoding, permissions, and resource limits before accepting it.
2. Append it to SQLite with a server-assigned sequence number.
3. Apply/broadcast the update and acknowledge its durable receipt.
4. Periodically write a checkpoint and retire the covered log entries transactionally.
5. On activation, reconstruct the shared document from the checkpoint and remaining updates.

The UI should distinguish locally edited content from server-confirmed saved content. A timer that only occasionally saves an in-memory document would leave acknowledged edits vulnerable to eviction. The runner's project files are materialized from accepted source-file content; they are not another independent writer. The runner writes the accepted versions to disk for Slidev's watcher, and reports which version it has applied. Human and AI changes use the same authority, through collaborative text edits or version-checked file patches.

Cloudflare's default output gates delay outgoing network messages until earlier writes are confirmed; opting into `allowUnconfirmed` relaxes this guarantee. Preserve that default and ensure persistence happens before reporting a successful save. [Cloudflare storage/output gates](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)

An object does not replace the editing protocol: receiving requests at one server does not itself merge stale browser edits. Conversely, Yjs convergence does not guarantee valid Markdown, Vue, imports, or dataset contents. Use stable file identities and explicit create/rename/delete operations; keep permission and publication controls outside client-writable document fields. Intermediate text may fail to compile without becoming an unsavable draft. Validate a fixed project snapshot before marking it ready.

Presence is separate: Yjs awareness handles transient cursor/user information outside the persisted document. [Yjs awareness](https://docs.yjs.dev/getting-started/adding-awareness)

## Multiple writers to one presentation object

**Use the object as a short, durable acceptance point for edits, not a lock held throughout editing.** Several collaborators can submit changes to the same object. It runs JavaScript on one thread, but a handler awaiting external I/O can interleave with other handlers. Storage input gates protect storage operations by default; they do not turn an arbitrary `await fetch()` or R2 call into an isolated transaction. [Cloudflare concurrency guidance](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#avoid-race-conditions-with-non-storage-io), [state API](https://developers.cloudflare.com/durable-objects/api/state/#blockconcurrencywhile)

Proposed recipe for this presentation service:

1. **Submit an operation.** Send a stable request/operation ID, authenticated actor identity, and either CRDT updates or a command/patch with an `expectedRevision`. Reject/rebase stale commands. A central object still loses work if it accepts blind stale whole-file replacements.
2. **Keep acceptance synchronous and atomic.** After any external authorization or preparation, recheck relevant current state. In one short `transactionSync` callback, check deduplication and any command's expected revision, append the accepted update, allocate its server sequence, and store the operation's result. CRDT deltas follow the engine's integration rules; do not reject all older deltas as stale commands. A retry with the same ID returns that result; reuse with a different payload is rejected. No AI calls, bucket uploads, or external awaits belong in this section.
3. **Persist before announcing success.** Preserve default output gates and avoid `allowUnconfirmed` for accepted edits. Acknowledgements, broadcasts, and materialization notifications follow persistence. If a response is lost after commit, the client retries the same operation ID. Keep any in-memory document consistent with the durable log; SQL rollback does not rewind an independently mutated CRDT cache.
4. **Make downstream work recoverable.** One workspace writer materializes accepted source and tracks its applied version. Record durable intent for external jobs before dispatch. Run AI/build work outside the acceptance section, then revalidate its base version and relevant permissions when its result returns.
5. **Recover from storage.** Reconstruct caches from checkpoints and subsequent accepted updates after restart. Checkpoint/log compaction must retain everything required for recovery and retry handling; never discard acknowledged edits merely because preview generation is behind.

These IDs, tables, and acceptance rules are application design, not a built-in collaboration protocol. SQLite operations run synchronously; Cloudflare also coalesces writes without intervening awaits. Explicit `transactionSync` makes the related-write boundary clear and rolls it back on an exception; its callback cannot be async. Output gates hold outgoing messages until pending storage writes complete. An explicit `storage.sync()` exists when a separate durability barrier is needed, but is not required on every normal gated response. [SQLite transactions](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transactionsync), [output gates](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#understand-how-input-and-output-gates-work), [storage sync](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#sync)

Use `blockConcurrencyWhile` for initialization/migrations or a short genuine need for exclusion across an await. Do not wrap every edit or hold it around model generation. It blocks other event delivery and has a 30-second reset timeout. [Cloudflare state API](https://developers.cloudflare.com/durable-objects/api/state/#blockconcurrencywhile)

Client operation order, the object's acceptance sequence, and CRDT causal versions are different concepts. Use actor-local counters where ordered commands need gap detection; use server sequences for acknowledgement/replay/materialization bookkeeping, while retaining the chosen CRDT's causal state for merging.

Small bounded edit batches can reduce overhead; content is only “saved” after durable acceptance. File writes for Slidev may coalesce intermediate accepted versions. Bound update size, queues, CPU work, and log growth. Keep one object per independently coordinated presentation, rather than one application-wide write bottleneck. [Cloudflare object boundaries](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/), [object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)

## Hibernation

Cloudflare's hibernation WebSocket API keeps client connections while discarding in-memory object state; the constructor runs again on wake. Connection attachments can restore session metadata. [Cloudflare WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

Therefore rebuild the Yjs document on wake and make clients able to reconnect and resynchronize. Prototype the provider's timers and awareness cleanup: do not assume an existing Yjs server adapter will hibernate correctly unchanged.

## Ready revisions and publication

Proposed publication flow:

1. Capture a fixed, server-accepted draft version and immutable dependency manifest.
2. Save a pending revision and durable job/outbox record locally.
3. Write the immutable snapshot/assets and build that exact revision.
4. Confirm the required artifacts exist, then transactionally mark the local revision ready and update its ready pointer.
5. Retry index updates and job delivery idempotently.

Capture all project files and pin component implementations, data files, assets, theme, Slidev/runtime versions, and dependency lockfile. Build from that fixed snapshot, never from the actively changing workspace. Later edits continue against the working draft.

Treat this as a recoverable multi-step process. The object's local transaction should not be assumed to atomically include an external bucket or global database. A failed build leaves a pending/failed revision while the previous ready revision stays available. Serve immutable build artifacts for viewers so audience size does not become editing-room traffic.

## Cloudflare and celld

celld implements Durable Objects as cells with SQLite on machines you operate, using a shared bucket for long-term state. Its documented durability modes wait for bucket persistence or fleet peer persistence; a single-node fleet waits for the bucket. [celld overview](https://celld.dev/docs/)

Its documented differences matter: a script rename changes deterministic object IDs; class rename/delete/transfer migrations are unsupported; WebSockets survive same-node hibernation but close when a cell moves. Responses are gated on durability, and `storage.sync()` is available. [celld Durable Objects](https://celld.dev/docs/services/durable-objects/)

| Choice | Why consider it | What to validate |
| --- | --- | --- |
| Cloudflare | Managed object hosting and SQLite/WebSocket facilities | Workload cost, placement latency, limits, deployment behavior |
| celld | Control over machines and bucket | Fleet operation, bucket semantics, upgrades, recovery, API compatibility |

celld documents compatibility gaps explicitly; shared API shape is not proof that an application or its stored state migrates unchanged between providers. [celld compatibility](https://celld.dev/docs/cloudflare-compat/)

For the specified Coolify deployment, celld documents the core APIs used by the write recipe: synchronous SQLite, `transactionSync`, `blockConcurrencyWhile`, `storage.sync`, and hibernating WebSockets. One node gates durable write acknowledgements on the bucket. A homelab bucket is therefore part of the live saving path, rather than just a periodic backup target. MinIO passes celld's probe but is not production-qualified by the project; validate the exact storage deployment before relying on it. [Celld object APIs](https://celld.dev/docs/services/durable-objects/), [storage requirements](https://celld.dev/docs/guarantees/)

MinIO's community repository is now archived and states that it is no longer maintained. Its historical probe result is not a recommendation to make it the default for a new deployment. Select and validate a maintained homelab S3 implementation; see the [storage assessment](./celld-coolify.md#bucket-latency-and-recovery) and [upstream maintenance status](https://github.com/minio/minio).

## Limits and first experiment

Cloudflare scales across objects; each individual object is single-threaded and has finite CPU/storage capacity. Benchmark realistic documents and edit patterns rather than treating object count as unlimited capacity for one popular presentation. [Cloudflare limits](https://developers.cloudflare.com/durable-objects/platform/limits/)

Individual SQLite rows/BLOBs also have a size limit. Chunk or offload large checkpoints and revision bundles rather than assuming a complete presentation will always fit in one row. Bound log growth and test compaction with realistic assets and data. [Cloudflare SQL storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/#sql-storage-limits)

Keep heavy rendering separate. Slidev can produce a static web build; its CLI image/PDF exports use Playwright. This supports a build-job architecture rather than compiling inside each edit handler. [Slidev hosting](https://sli.dev/guide/hosting), [Slidev exporting](https://sli.dev/guide/exporting)

Before choosing a provider, prototype two editors changing the same slide, server restart after a saved acknowledgement, checkpoint recovery, offline reconnect, permission revocation, a stale AI result, and publication failure between bucket upload and ready-pointer commit. Measure typing latency, recovery time, document growth, and idle behavior. On celld, additionally move/stop a node and verify reconnect plus acknowledged-write recovery.

Working recommendation for the confirmed hosting requirement: evaluate one celld cell per presentation on the Coolify server, alongside a separate Node runner. Prove the preferred homelab S3 store's compatibility, acknowledged-write recovery, and save latency first. Keep the document format and snapshot bundles provider-independent, while treating runtime and data migration as work that must be tested. See the [deployment assessment](./celld-coolify.md).
