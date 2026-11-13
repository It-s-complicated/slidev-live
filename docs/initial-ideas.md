# Slidev Live: first ideas

Status: exploratory product and architecture notes. These are starting hypotheses, not a settled specification.

Recorded: 2026-10-26. Updated 2026-10-28 after clarifying source editing, the editing-session lifecycle, hosting on the user's Coolify server, and the initial celld/RustFS validation. See the [working glossary](../GLOSSARY.md) and [current handoff](../README.md).

All discussed technical candidates are collected in [the options map](./options.md), with their roles, combinations, and open validation questions.

## Product idea

An application for creating Slidev presentations alone or with other people. Entering edit mode opens or joins an editing session with a presentation workspace and a running Slidev preview. Users edit the source directly or ask AI to change the same source. Component/example insertion and guided controls can help with those edits.

Current direction from the conversation:

- Collaboration between multiple users is a core part of the product.
- Users and AI work on the same Slidev project source.
- The application controls a Slidev development process so accepted file changes update the preview.
- An editing session opens when a presentation enters edit mode. It can be launched programmatically inside a Node runtime; the execution and filesystem strategy still needs a prototype.
- Multiple presentations can have active editing sessions at the same time, with explicit isolation between them.
- Using the latest appropriate Node release is acceptable; the locally installed version is not a project constraint.
- Ready-to-use components and examples can be inserted manually or through AI.
- AI can adapt examples and their Vue implementation.
- Guided controls for slides, components, and data remain useful, alongside direct source editing.
- Presentations can have an editable draft and a ready version.
- Compute must run on the user's Coolify server. S3-compatible storage in Coolify or elsewhere in the user's homelab is preferred. Celld is the candidate for the self-hosted Durable Object layer; the chosen object store must satisfy its storage contract.

The source project is the authoring model. This replaces the earlier proposal to make a separate structured presentation document authoritative and generate the editable source from it. Structured metadata and data schemas can assist the editor without becoming another independently editable representation of the presentation.

The compute deployment target is Coolify. The user has separately provisioned RustFS, and the celld-backed diagnostic Worker passed basic storage/concurrent-write and normal-restart checks. Crash/fresh-volume recovery and the actual Slidev runtime still need validation. Framework, collaboration library, session execution, and filesystem remain open choices. See the [celld/Coolify deployment assessment](./research/celld-coolify.md).

## A presentation is a source project

Slidev uses a Markdown entry file and supports custom components, layouts, styles, and static assets through its project conventions. [Slidev syntax](https://sli.dev/guide/syntax), [Slidev directory structure](https://sli.dev/custom/directory-structure)

An illustrative project could contain:

```text
presentation/
  slides.md
  components/
    RevenueChart.vue
  data/
    revenue.json
  public/
    logo.svg
  package.json
  pnpm-lock.yaml
```

The data directory is our convention, not a required Slidev directory. Vue components can consume project data or receive properties; examples should show the intended pattern.

| Concept | Meaning in this app |
| --- | --- |
| Presentation | The continuing project people collaborate on, including its draft and ready revisions. |
| Working draft | The current editable project files and referenced assets. |
| Editing session | The active, shared editing context for a presentation's draft, opened or joined in edit mode. |
| Workspace | A materialized copy of that draft, its dependencies, and processes used to edit and preview it. |
| Component | A reusable Vue implementation that can be placed in slide source. |
| Example/template | Starting source, component configuration, and sample data that users can copy and adapt. |
| Dataset | Data consumed by one or more presentation components, such as a JSON file or an immutable uploaded asset. |
| Revision | An immutable snapshot of the project and its dependencies. |
| Ready revision | A selected, successfully built revision that can be presented while draft edits continue. |

Use stable file identities in the collaboration layer so renames do not accidentally discard edits. The app's persistence format and messages need versioning even though the deck itself remains normal Slidev source.

## The editing and preview loop

Proposed flow:

```mermaid
flowchart TD
    Human["Users edit source or use guided controls"] --> Shared["Shared project state and durable saving"]
    AI["AI proposes source changes"] --> Shared
    Shared --> Files["Workspace file writer"]
    Files --> Dev["Slidev development process"]
    Dev --> Preview["Live preview in the web application"]
```

1. A user opens a presentation and the app authorizes access.
2. The app restores or starts an isolated workspace for that presentation.
3. The workspace runs the Slidev development command against its source files.
4. Human edits and accepted AI patches update shared project state.
5. One workspace writer applies those changes to disk; Slidev updates the preview through its development server.
6. Collaborators see the same evolving source and rendered result.

Slidev documents a development server and an integrated editor that saves source changes and reloads the presentation. Using the dev server for a hosted editing workspace is our proposed application architecture. Some changes may require a reload, dependency installation, or process restart rather than a seamless hot update. [Slidev CLI](https://sli.dev/builtin/cli), [Slidev integrated editor](https://sli.dev/features/side-editor)

Start with one active editing session and Slidev server instance per presentation draft, shared by its collaborators. Separate presentations get separate workspaces. The session manager starts, health-checks, restarts, and closes these instances. Whether an instance runs in the host Node process, a worker thread, or a separate runner is an execution choice to validate. Idle sessions can close and later reconstruct their workspaces from durable state.

The app embeds the preview, likely in an iframe on an isolated origin. Its authenticated gateway must route preview HTTP requests and hot-update WebSocket traffic. A small preview adapter can report the revision currently shown, navigate to slides, and report errors. File watching supplies the main content-update mechanism; a bespoke in-memory presentation renderer is not required for the first version.

## Editing sessions and programmatic launch

An editing session is a lifecycle concept, independent of a sign-in session, operating-system process, or filesystem implementation.

Proposed lifecycle:

1. Enter edit mode and atomically obtain or create the presentation's shared session.
2. Restore the durable draft and prepare its dependencies and workspace.
3. Start the Slidev server programmatically and wait until previewing is ready.
4. Let more users join the same session, and route human/AI edits through shared saving.
5. Track participants, active AI work, preview status, and the source version being rendered.
6. After an idle grace period, close the server and release the runtime resources.
7. Reopening edit mode restores the saved draft in a new runtime session when necessary.

A second user joining should not launch another independent Slidev instance. Leaving a browser tab should not immediately stop an instance that other collaborators or AI jobs still use. The durable draft and ready revisions outlive the editing session.

Slidev's current source exports `createServer` and `resolveOptions` from `@slidev/cli`. Its server factory builds a Vite development server, with `listen()` and `close()` used by the CLI. This supports investigating an in-process implementation rather than requiring a shell-launched CLI. This is source inspection, not a verified multi-session integration. [Slidev exports](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/index.ts), [Slidev server factory](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/commands/serve.ts)

The programmatic wrapper must also handle source reloads and configuration restarts: the CLI supplies a `loadData` callback and restart behavior beyond just creating the server. Current Slidev code also caches project roots at module scope. Therefore several unrelated decks in one shared module instance must not be assumed to work correctly. A dedicated Node worker per session is one candidate for separating module state while retaining a single host process; it still needs testing and is not a security boundary. [Slidev CLI lifecycle](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/cli.ts), [Slidev root resolution](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/resolver.ts)

The filesystem is a separate choice. Node 26 documents an experimental built-in `node:vfs` with per-instance file trees and mount points accessible to `node:fs` and module loading. This is relevant to an in-memory session, but does not establish compatibility with the entire Slidev/Vite toolchain. Dependency resolution, globbing, hot-update watchers, and tools running outside that runtime need a focused test. We can choose the latest appropriate Node release; the version installed locally is not a constraint. Record the chosen runtime with builds for reproducibility. [Node virtual filesystem](https://nodejs.org/api/vfs.html)

Initial experiment: implement the programmatic session lifecycle with an ordinary temporary directory first, then evaluate a mounted VFS behind the same workspace interface. Either can be reconstructed from durable source. A memory-backed filesystem does not provide durable saving or isolation for executable project code.

See [programmatic Slidev session research](./research/programmatic-slidev-session.md) for API, filesystem, and isolation details.

## Vite's role in an editing session

Vite is already the engine underneath Slidev's development server. Slidev's server factory resolves its presentation-specific configuration and then calls Vite's `createServer`. Reuse this configured Slidev entry point rather than rebuilding its compiler setup ourselves. [Slidev server factory](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/commands/serve.ts)

| Need | What Vite contributes |
| --- | --- |
| Programmatic runtime | Server lifecycle methods, a module graph, transformation APIs, and middleware integration. |
| Live preview | File watching, compilation, hot updates, and rendering-error feedback. |
| App integration | Middleware mode within a runtime, or a server endpoint behind the application's preview gateway. |
| In-memory inputs | Plugin hooks and virtual modules for selected generated content; a complete virtual filesystem remains a separate integration. |

Vite documents these server and plugin interfaces. Middleware within a runtime does not eliminate HTTP/WebSocket routing between an app and another worker or sandbox. [Vite JavaScript API](https://vite.dev/guide/api-javascript.html), [Vite plugins](https://vite.dev/guide/api-plugin.html)

Our session manager still owns presentation identity, shared editing, durable saving, idle lifecycle, and execution isolation. Vite's Environment API organizes compilation/runtime targets such as browser and server; it should not be treated as an isolation guarantee between presentations. [Vite environments](https://vite.dev/guide/api-environment.html)

Working approach: give each session its own configured Slidev/Vite server inside the chosen execution boundary. Use ordinary source updates and the existing hot-update path first. Evaluate VFS or custom virtual modules after the baseline works, without assuming Vite resolves Slidev's module-scoped state or filesystem expectations automatically.

## Isolation between concurrent sessions

Multiple editing sessions are expected across the application. Collaborators editing the same draft join its shared session; different presentations have separate sessions. Independent branches of one presentation, if introduced later, would need explicit draft identities.

Isolation has several responsibilities:

| Responsibility | Proposed treatment |
| --- | --- |
| Source and project state | Separate file tree, collaborative state, dependency choices, Vite module graph, writable caches, and preview routing for every session. |
| JavaScript state | Evaluate a Node worker thread per session to separate Slidev imports and module-scoped state. |
| Resource and failure containment | Track session health and budgets; use runtime-level limits for memory/CPU when hosting independent projects. |
| Access to host resources and other presentations | Use a restricted OS/platform sandbox when server-executed project code is user-controlled. A separate worker or VFS alone does not enforce this boundary. |

Node worker resource limits cover the JavaScript engine and do not cover every allocation; Node documents that global out-of-memory can still abort the process. Thus one worker failing normally can be handled independently, while sharing a host process still creates a shared failure boundary. [Node worker limits](https://nodejs.org/api/worker_threads.html#new-workerfilename-options)

The VFS provides a project file namespace, but Node explicitly says it does not prevent access to host paths or other Node capabilities. Node's permission model also does not promise protection from malicious code. These features are useful tools inside an execution design, not complete containment for arbitrary projects. [Node VFS security](https://nodejs.org/api/vfs.html#security), [Node permissions](https://nodejs.org/api/permissions.html)

Working approach: test one worker per session with a controlled dependency/plugin set first. For a hosted product that lets users or AI change Vite configuration, server plugins, or install arbitrary packages, place each session's Node runtime in a suitably restricted container/platform sandbox, with session-scoped files and credentials and resource limits. Start Slidev through its programmatic API inside that runtime. A worker inside the runtime is optional; programmatic launching does not require all projects to share one OS process.

The runtime manager should access saved source through a narrow interface rather than exposing application database or provider credentials to project execution. Any shared dependency/image cache should be read-only to sessions; keep mutable build caches separate.

Prototype checks should include two unrelated decks, concurrent source changes, differing dependencies, session shutdown/restart, one session exceeding its budget, and attempted access to another session's source. The local PoCs validate programmatic launch, materialization, HMR, and preview supervision on one Node process; the hosted isolation checks above and the execution strategy remain open.

## Collaboration and durable saving

Yjs is a candidate, not a selected dependency. The choice should follow the required editing behavior and the editor binding, independently of Nuxt/Start and the Slidev runtime. See [collaboration and sync research](./research/collaboration-and-sync.md).

Keep the layers explicit:

| Concern | Examples to evaluate |
| --- | --- |
| Merging simultaneous source edits | Text CRDTs such as Yjs, Loro, or Automerge; central operational transformation is another option. |
| Moving edits between participants | Authenticated WebSockets for the hosted session; Iroh when peer networking is a requirement. |
| Updating presentation lists, jobs, and session status | Server subscriptions/events or live queries over synchronized application data. |
| Updating the rendered slides | Slidev/Vite hot updates after accepted source changes. |

Iroh's documentation describes authenticated, encrypted QUIC connections and direct/relay transport, and provides an Automerge integration example. Our assessment is that it can transport a collaboration protocol; selecting Iroh alone does not specify character-level merging, editor undo, presence, or durable acknowledgement. [Iroh introduction](https://docs.iroh.computer/), [Automerge over Iroh](https://docs.iroh.computer/protocols/automerge)

Proposed authority: the presentation's durable collaborative file state. The workspace filesystem is the runtime copy that Slidev reads, and can be reconstructed after a restart.

A candidate is one Durable Object/cell per presentation, storing the accepted text updates, file tree metadata, checkpoints, revision records, and workspace coordination state. Yjs can represent collaboratively edited file text; it still needs explicit handling for file creation, deletion, rename, and multi-file edits. Binary assets belong in object storage and are referenced by the draft.

Yjs updates support merging and replay, while its awareness protocol keeps ephemeral presence/cursor data outside the persisted document. Neither a file watcher nor Slidev's hot reload merges simultaneous editor changes. [Yjs updates](https://docs.yjs.dev/api/document-updates), [Yjs awareness](https://docs.yjs.dev/getting-started/adding-awareness)

All accepted source mutations must go through the collaboration authority. Do not let the source editor, a guided form, a built-in editor, and an AI tool each overwrite the workspace files independently. An unchanged saved acknowledgement must survive a workspace or object restart.

Save project content and accepted edits before acknowledging them. Materialize accepted text changes to disk through one writer, track which project version is materialized, and keep checkpoints so the draft can be restored. Temporary syntax errors are normal during editing; show rendering errors while keeping the source editable.

## Components, examples, and AI

A component example can include Vue source, a Markdown usage snippet, configurable properties, sample data, and optional input schemas/editor hints.

Inserting an example copies or references a pinned implementation and adds its usage to the slide source. Presentation-specific code can then be adapted directly. Record catalogue provenance so a future upgrade is deliberate rather than a silent change to existing decks.

AI acts as another editor of project source. Proposed workflow:

1. Read a consistent source snapshot and its version.
2. Generate a patch or edit files in a scratch copy.
3. Submit the changed files through the shared editing interface.
4. Apply safely against current state, or detect stale/conflicting edits and rebase or retry.
5. Record the accepted change and make it undoable.

Do not replace a complete file from an old snapshot while a collaborator is typing. Multi-file changes need explicit batching/validation, and ready builds must use a fixed snapshot rather than a directory being edited.

Slidev now documents built-in MCP tools for inspecting, editing, reordering, and navigating slides. They are useful candidates for AI integration, but file-writing tools need an adapter or a scratch-workspace workflow so they cannot bypass shared state. Read/navigation operations do not by themselves provide collaborative saving. [Slidev work with AI](https://sli.dev/guide/work-with-ai)

## Data for components

Start with data stored alongside the source, such as JSON files and imported CSV data. Components receive properties or consume a documented project data format. Large datasets and binary files can be immutable object-storage references.

An example should declare what data it expects and include clearly labelled sample data. Guided controls can let users replace values, upload data, map columns, and validate inputs before changing the corresponding source or data file. JSON Schema is a candidate for describing object shapes, property types, and required fields. [JSON Schema reference](https://json-schema.org/understanding-json-schema/reference/object)

AI can adapt both the component and its data, while keeping supplied values distinguishable from sample/generated values. External integrations can later materialize datasets into the same project conventions; connection credentials stay outside project source.

Arbitrary source edits may not map back to a guided form. Show the source and explain unsupported controls rather than silently replacing custom code with a restricted generated representation.

## Drafts and ready revisions

A presentation can have a ready revision and unfinished draft changes at the same time.

Proposed flow:

1. Collaborators edit the working draft using the development process.
2. Marking it ready captures a synchronized, durable project checkpoint.
3. A separate job builds that exact snapshot and verifies required artifacts.
4. On success, select the immutable revision as ready.
5. Continue editing the draft without changing the ready revision.

Slidev can build a hostable static application using `slidev build`. Ready presentations can retain browser interactivity while being served as fixed artifacts, without requiring a live editing process. [Slidev building and hosting](https://sli.dev/guide/hosting)

Capture source files, data, asset versions, package manifest and lockfile, component/library versions, theme, and build environment. Preserve the build output. A failed build keeps the previous ready revision available. Snapshot creation, external object uploads, and ready-pointer updates need a recoverable publication workflow rather than an assumed cross-store transaction.

Readiness and sharing permissions are separate decisions. Decide what shared artifacts include, including presenter notes and source data.

## Application, objects, and process hosting

| Responsibility | Initial candidate |
| --- | --- |
| Application UI, identity integration, library, sharing, source editor, AI controls | Nuxt or TanStack Start |
| Shared source state, accepted updates, checkpoints, revision/workspace coordination | Durable Object/cell per presentation, with Yjs as a candidate |
| Editing-session execution and filesystem | Programmatic Slidev instance in a Node runtime; evaluate worker threads, separate runners, temporary directories, and VFS |
| Accounts, memberships, catalogue, presentation discovery | Shared database or workspace/user index objects |
| Assets, large datasets, project snapshots, ready builds, exports | R2/S3-compatible object storage |
| Building frozen revisions and browser exports | Separate jobs using an appropriate build environment |

A celld cell is the self-hosted coordinator and persistence candidate; the Slidev instance needs an appropriate Node runtime and filesystem on the Coolify host. Start by evaluating a separate Node runner and restricted per-presentation execution. Celld also documents container supervision, but labels it experimental; the runner need not depend on that integration. Launching Slidev programmatically and isolating its runtime remain compatible choices. See the [celld/Coolify plan](./research/celld-coolify.md) and [celld container support](https://celld.dev/docs/services/containers/).

Keep source state authoritative in one place. Listing/search entries and workspace files are projections. Authorization must cover source connections, preview requests, AI tools, and existing sessions when access changes.

## Framework choice

The source-driven session model works with either Nuxt or TanStack Start. The framework organizes the web app; a session manager controls the Slidev preview instance. Running the manager alongside a Node-hosted app or in a separate Node service is a deployment choice. Edge-hosted application requests still need a suitable session runner.

Nuxt is the Vue candidate. Start documents React and Solid variants. Both have Cloudflare Workers deployment guides. [Nuxt introduction](https://nuxt.com/docs/4.x/getting-started/introduction), [TanStack Start](https://tanstack.com/start/latest), [Nuxt on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/more-web-frameworks/nuxt/), [Start on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/)

Nuxt can reduce frontend technology variety and may reuse generic Vue components for catalogue previews. With an isolated Slidev preview, a React/Solid application can also work without reimplementing slide components. Framework preference is therefore mainly about building and maintaining the application UI. No framework is selected.

Live data is another independent choice. SvelteKit documents `query.live` for streaming server data. TanStack DB offers live queries with a Vue adapter, so using that data layer does not require TanStack Start. These capabilities can keep presentation lists and session/job status current; source-text conflict handling still needs an editing protocol. [SvelteKit live queries](https://svelte.dev/docs/kit/remote-functions#query.live), [TanStack DB Vue](https://tanstack.com/db/latest/docs/framework/vue/overview)

Nuxt core provides SSR-aware reactive fetching and refetch controls through `useAsyncData`/`useFetch`; those local reactive watches do not themselves subscribe to remote database changes. Options to investigate include TanStack DB's Vue library, the `@nuxtjs/supabase` integration for a Supabase-backed app, and community modules such as `nuxt-realtime` for shared values/events or Convex integrations for live backend queries. They address different data architectures and do not automatically supply a collaborative source editor. Keep the authoritative draft in one place if adopting another backend. [Nuxt data fetching](https://nuxt.com/docs/4.x/api/composables/use-async-data), [Supabase module](https://nuxt.com/modules/supabase), [Nuxt Realtime](https://nuxt.com/modules/nuxt-realtime), [community Convex module](https://github.com/qruto/nuxt-convex-module)

## First milestone

Build one complete workflow:

1. Enter edit mode, open a session, restore its project, and start Slidev programmatically.
2. Connect two users to the same session, source editor, and live preview.
3. Insert a component example with sample data.
4. Let one user type while AI proposes an adaptation; apply it without losing their edits.
5. Replace sample data and observe the preview update.
6. Save a ready snapshot and continue editing the draft.
7. Stop/restart the workspace and collaboration object, then restore every acknowledged edit and the ready revision.

Measure startup time, typing-to-preview latency, reconnect behavior, and idle resource usage. Test both Markdown and Vue changes, plus dependency/config changes that need a restart.

Before sharing a Node host, also run two unrelated presentations concurrently to detect project-root or module-cache interference. Compare temporary-directory and VFS behavior with the same test project and dependencies.

## Questions still open

- How much source editing versus guided editing should the initial UI expose?
- Which file types and dependencies can users or AI add?
- Which component types demonstrate the product best?
- Does the first release need offline editing or just safe reconnect?
- Which text engine/editor binding fits simultaneous human and AI edits: Loro, Automerge, Yjs, or central OT?
- Is peer-to-peer networking a product requirement, or is a hosted WebSocket session enough?
- Can users promote presentation-specific variants into a shared catalogue?
- What roles can edit, mark ready, share, or view a presentation?
- Should ready links follow the selected revision, provide pinned URLs, or support both?
- Does the selected RustFS deployment satisfy celld's conditional-write and recovery requirements, and what backup arrangement will protect it?
- Is there a strong Vue/Nuxt or React/Solid/Start preference for the app UI?
- What workspace lifecycle, resource budget, and startup latency are acceptable?
- Can programmatic Slidev instances operate independently in worker threads, including reloads and shutdown?
- Which server-executed configuration, plugins, and dependencies can users or AI control, and which session sandbox fits that scope?
- Does a mounted VFS support the required dependencies and hot updates, or is a temporary directory the better initial choice?
- What backup, restore, and provider migration path do we need?

## Supporting research

- [Technical options map](./options.md)
- [Collaboration and sync alternatives](./research/collaboration-and-sync.md)
- [Hosted Slidev workspace](./research/hosted-slidev-workspace.md)
- [Programmatic Slidev sessions](./research/programmatic-slidev-session.md)
- [Durable Objects](./research/durable-objects.md)
- [Application framework](./research/app-framework.md)
- [SvelteKit live queries versus TanStack DB: comparison and failure cases](./research/live-data-comparison.md)
- [Celld on Coolify with homelab object storage](./research/celld-coolify.md)
