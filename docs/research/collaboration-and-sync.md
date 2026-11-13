# Collaborative editing, networking, and live queries

Status: exploratory research, 2026-10-26; CRDT application clarified 2026-10-27; implementation note added 2026-11-01. No CRDT/OT library or peer transport has been selected or prototyped. The local structured PoCs prototype authority-enforced per-content leases and authenticated SSE instead; simultaneous text merging remains open. This follows the [initial ideas](../initial-ideas.md), [hosted workspace model](./hosted-slidev-workspace.md), and [programmatic editing sessions](./programmatic-slidev-session.md).

See [the options map](../options.md) for all technical candidates discussed, including framework/module, session-runtime, filesystem, and provider choices. The user-supplied [LoFi directory](https://lofi.so/directory?category=Sync+Engine) is a discovery source; the capability claims below use the projects' own documentation. PowerSync was also noted in that directory and is recorded for later evaluation, without a detailed assessment here.

## Applying CRDTs to our shared source

**Yes: collaborative project source is the strongest CRDT use case here.** CRDTs give replicas a way to combine concurrent edits and converge once they receive the necessary updates. For example, a person's new bullet and an AI heading change can both survive when represented as text operations. Replacing the entire file with an old AI-generated string can still erase the person's work.

Proposed model:

| Project state | Representation and responsibility |
| --- | --- |
| `slides.md`, `.vue`, styles, JSON edited as source | One collaborative text container per file, accessed through an editor binding or source-patch adapter. Treat JSON as text while source is authoritative; structured controls must edit that same representation. |
| File identities, names, folders, order | Stable file IDs with CRDT maps/tree structures; a rename changes metadata without replacing the text container. Choose and test concurrent move/delete and duplicate-path policies. |
| Assets and large binary data | Immutable storage references in project state; no need to merge bytes character by character. |
| Cursors and online presence | Ephemeral awareness with expiry/disconnect handling, separate from saved project content. |
| ACLs, ready selection, build/publication | Authorized server commands and recoverable workflows; these do not need to become peer-merged CRDT fields. |

Text and nested containers are actual library capabilities, but this file model is our proposal. Loro documents movable trees; Yjs documents awareness outside its persisted document. Neither automatically chooses our filename-collision or deletion UX. [Loro containers](https://loro.dev/docs/tutorial/loro_doc), [Loro tree](https://loro.dev/docs/tutorial/tree), [Yjs awareness](https://docs.yjs.dev/getting-started/adding-awareness)

**The Durable Object as the source of `slides.md` makes sense.** Here, generating the file means materializing the current collaborative Markdown source, rather than introducing a second structured slide model. Its persisted draft is authoritative; the runner's file is reconstructible runtime output.

The hosted architecture is:

1. Browsers keep editable CRDT replicas and send updates over an authorized collaboration connection.
2. The presentation's Durable Object accepts updates from authorized editors, durably stores accepted CRDT updates/checkpoints, acknowledges saving, and distributes updates. CRDTs do not require peer-to-peer hosting.
3. One materializer per workspace writes the accepted state into `slides.md` and the other files; Slidev watches them and updates its preview. Track durable source version, materialized version, and preview readiness separately. Coalescing file writes is reasonable; acknowledged source updates must all remain recoverable.
4. Application status and discovery views project the authority's state through SvelteKit live queries or TanStack DB. Keep the original CRDT state needed for future merging; plain text/row projections alone are insufficient.

Central acceptance does not itself merge stale whole-file replacements. CRDT operations are one solution; version-checked patches with rejection/rebase are another. Multiple editors do not make CRDTs mandatory.

**For AI, preserve the version it read.** A candidate flow forks the CRDT at that version, converts the AI patch into text operations on that fork, and submits the resulting changes through the same authority. Loro documents `forkAt`; this workflow still needs an implementation and review policy. Another option is a version-checked patch that rebases or retries when stale. Blindly diffing the AI's old replacement string against the latest human-edited text can interpret the new human work as a deletion. [Loro branching](https://loro.dev/docs/tutorial/loro_doc#detached-mode), [Automerge collaborative text](https://automerge.org/docs/reference/documents/text/)

**Convergence is narrower than correctness.** Two syntactically valid edits can merge into broken Vue/JSON or contradictory prose. A file deletion concurrent with editing needs an explicit recovery policy. Multi-file AI changes need grouping/validation, and ready builds must use a frozen accepted snapshot. Preserve the previous ready revision when validation fails. CRDTs do not replace authorization or coordination for these decisions. [Loro's coordination boundaries](https://loro.dev/docs/concepts/when_not_crdt)

**Offline source editing is possible with persisted local CRDT state and later synchronization.** It does not provide the hosted Slidev preview offline. Reconnection must eventually exchange all missing causal information, including dependencies: reordering and duplicate-tolerant updates do not magically deliver missing messages. Yjs documents state-vector-based difference exchange. A latest-value stream may carry a sufficient complete state or sync cursor, but dropping independent CRDT update packets without repair is unsafe. [Yjs update and synchronization contract](https://docs.yjs.dev/api/document-updates)

Thus CRDT source collaboration combines with either live-data approach; it does not make them interchangeable. See the [live-data comparison](./live-data-comparison.md) for their separate responsibilities. Loro, Automerge, and Yjs remain candidates; central OT remains an alternative. No engine has been chosen.

## What can replace Yjs?

Yjs is a candidate, not a requirement. **Loro, Automerge, or an operational-transformation approach can fill the collaborative-text role.** Iroh addresses connectivity and can carry their messages; it does not by itself supply the same editing semantics.

The names in a sync-engine directory span several responsibilities:

| Responsibility | Question it answers in this application |
| --- | --- |
| Collaborative text / CRDT / OT | How do simultaneous character edits combine? |
| Network transport | How do updates reach collaborators and the session authority? |
| Database sync | Which records/events are replicated to each client? |
| Live queries / subscriptions | When do presentation lists, job status, and other views update? |
| Presence | Who is online, and where are their cursors? |
| Durable saving | Which accepted edits survive a restart? |
| Slidev HMR | How does accepted source become an updated preview? |

One product can cover several rows. The evaluation question remains whether it provides the specific semantics we need. Broadcasting two replacement strings does not establish how to preserve both people's concurrent insertions.

## Where iroh fits

Iroh establishes authenticated, encrypted QUIC connections, preferring direct connections and using relays when necessary. Its protocols are composable. [Iroh introduction](https://docs.iroh.computer/)

Current official Node bindings are published as `@number0/iroh`, with prebuilt native N-API binaries, requiring Node 20.3 or newer. Browser support exists through a Rust/WASM build. The browser documentation currently says connections are relay-only, because browsers cannot send arbitrary UDP packets; it does not publish that WASM build as a browser npm package and recommends an application-specific `wasm-bindgen` wrapper. These are current integration constraints, not a claim that browsers are unsupported. [Node bindings](https://docs.iroh.computer/languages/javascript), [browser support](https://docs.iroh.computer/languages/wasm-browser)

Its `iroh-docs` protocol replicates key-value entries identified by namespace, author, and key, with hashes pointing to blob contents. This is a conflict-free replicated document store, but storing an entire Markdown file as one entry does not supply character-level editing operations. That last distinction is our architectural inference from the documented model. [Iroh documents](https://docs.iroh.computer/protocols/documents)

Iroh's own Automerge example layers Automerge synchronization messages over iroh streams. We could likewise transport another CRDT's updates with an application protocol. [Automerge over iroh](https://docs.iroh.computer/protocols/automerge)

Consider iroh if direct/native-device connectivity, distributed hosts, or peer-to-peer operation becomes a requirement. Our current hosted session already has an available server, so WebSockets remain a simpler candidate to evaluate first. Browser iroh would still require relays; production relay operation/hosting is an explicit choice, since public development relays are not recommended for production workloads. [Relay deployment](https://docs.iroh.computer/add-a-relay)

A native iroh endpoint belongs in a compatible Node/Rust runtime; do not assume its N-API package runs inside a Durable Object. An object can still own saved CRDT updates while networking executes elsewhere.

## Direct text-editing alternatives

**Loro** is a CRDT with collaborative text, maps, lists, and trees, plus snapshot/update import and export. Its package exports include browser and Node builds. Official examples list a CodeMirror 6 binding with document synchronization, cursor awareness, and undo/redo. [Loro model](https://loro.dev/docs), [package targets](https://github.com/loro-dev/loro/blob/main/crates/loro-wasm/package.json), [editor bindings](https://loro.dev/docs/examples)

This makes Loro a concrete alternative for source files and file-tree metadata. Use text containers for source content rather than atomic map-string replacement. Loro documents local undo and a separate ephemeral presence store; its persistence documentation also describes pure-TypeScript `loro.js`. Verify the exact package/binding combination rather than assuming all builds expose identical integration behavior. [Local undo](https://loro.dev/docs/advanced/undo), [presence](https://loro.dev/docs/tutorial/ephemeral), [persistence](https://loro.dev/docs/tutorial/persistence)

**Automerge** supports collaborative text and JSON-like state in browsers and Node, with network-independent synchronization. Its text APIs include `splice` and `updateText`, which turns replacement text into editing operations; the docs warn that large infrequent replacements merge less well. There is an official CodeMirror binding. [Platform/model](https://automerge.org/docs/hello/), [text operations](https://automerge.org/docs/reference/documents/text/), [CodeMirror binding](https://github.com/automerge/automerge-codemirror)

Automerge's repository layer supplies storage and networking adapters; the core merge algorithm does not automatically persist or transmit data. It also provides ephemeral messages suitable for cursor information. Validate local undo, selection behavior, and the selected binding versions in the prototype. [JavaScript packages](https://automerge.org/docs/reference/the-js-packages/), [ephemeral messages](https://automerge.org/docs/reference/repositories/ephemeral/)

**CodeMirror's own OT collaboration** is another credible fit for a hosted session. It orders changes through a central authority, tracks document versions and unconfirmed edits, and supports rebasing. We must provide the authority, transport, persistence, and history-retention policy. This is an alternative to choosing a CRDT, particularly if we select CodeMirror and do not need unrestricted offline/P2P synchronization. [CodeMirror collaboration example](https://codemirror.net/examples/collab/)

Yjs remains a useful comparison because its official ecosystem documents Monaco and CodeMirror bindings. Choosing a different engine includes evaluating those editor integration responsibilities, not just changing the update encoding. [Yjs editor bindings](https://docs.yjs.dev/ecosystem/editor-bindings)

## Live queries and database sync are useful too

Current SvelteKit documents streaming `query.live`. TanStack DB has a Vue live-query adapter, usable alongside a Nuxt host. Community `nuxt-realtime` provides Socket.IO-backed shared state and events. These can update application UI, but the existence of server push alone does not define concurrent source-text merging. [SvelteKit remote functions](https://svelte.dev/docs/kit/remote-functions#query.live), [TanStack Vue adapter](https://tanstack.com/db/latest/docs/framework/vue/overview), [Nuxt realtime module](https://nuxt.com/modules/nuxt-realtime)

Similarly, Electric's Postgres Sync delivers database subsets, Zero replicates row changes and reconciles optimistic mutators, and LiveStore materializes synced events into reactive SQLite. These can serve metadata or carry explicitly modeled operations. None of those descriptions alone establishes a ready-made character-edit protocol. That is a distinction about our required model, not a claim that a text editor cannot be built on them. [Electric](https://electric.ax/sync/postgres-sync), [Zero mutators](https://zero.rocicorp.dev/docs/mutators), [LiveStore](https://docs.livestore.dev/api/livestore/classes/store/)

For completeness, the Nuxt-specific options discussed also include core `useFetch`/`useAsyncData`, `@nuxtjs/supabase`, and the community `nuxt-convex-module`. Core async data handles fetching, reactive inputs, and refresh; Supabase's client can subscribe to database changes; the Convex module documents reactive backend queries. These are separate alternatives for application data, rather than a recommendation to combine all of them. [Nuxt async data](https://nuxt.com/docs/4.x/api/composables/use-async-data), [Nuxt Supabase module](https://nuxt.com/modules/supabase), [Supabase subscriptions](https://supabase.com/docs/guides/realtime/postgres-changes), [community Convex integration](https://github.com/qruto/nuxt-convex-module)

## Preserve the session architecture

Whichever merge engine we choose, maintain stable file identities, explicit rename/delete behavior, authorization, durable acknowledgements, and versioned ready snapshots. Persist library updates/checkpoints in the presentation object or another selected store, then materialize accepted text into the session filesystem for Slidev. A CRDT library does not replace those application responsibilities.

Checkpointing needs library-specific care: Loro documents remote operations waiting for causal predecessors that ordinary snapshots exclude. Preserve received bytes until the durable checkpoint includes everything needed for recovery. [Loro recovery requirements](https://loro.dev/docs/tutorial/persistence)

AI should submit patches against the version it read and integrate them through the same authority. Automatic text convergence does not guarantee that merged Vue/Markdown is meaningful, compiles, or respects a collaborator's intent. A ready build still validates a fixed snapshot.

Working shortlist: compare Loro and Automerge against Yjs; include CodeMirror OT if the editor choice fits. Keep iroh as an independent networking option. Test simultaneous typing, local undo, cursors, Unicode/IME input, an AI patch arriving late, file rename/delete, and save/restart/rejoin recovery before committing to an engine.
