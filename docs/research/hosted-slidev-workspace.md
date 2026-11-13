# Hosting collaborative Slidev workspaces

Status: exploratory design and primary-source research, 2026-10-26; implementation note added 2026-11-01. Local programmatic Slidev materialization, preview, HMR, and two-editor authoring are implemented; the hosted workspace, proxy, and isolation design has not been tested. This note follows the clarified direction in the [initial ideas](../initial-ideas.md).

Session clarification: entering edit mode opens or joins one shared editing session for the presentation. A session can launch Slidev programmatically in a Node runtime; a separate CLI child process is not a product requirement. See [programmatic sessions](./programmatic-slidev-session.md) for the API and current module-state limitations.

## Current model

Users open our hosted application, edit Slidev source directly or ask AI to edit it, and see a live preview. The application manages **one editing session, workspace, and primary Slidev dev server per active presentation**, shared by its collaborators. A second browser tab joins that session. The choice between worker threads and separate runners is still open.

The source is an ordinary Slidev project. This supersedes generating Markdown/Vue from a separate structured slide document. Structured catalogue metadata and optional forms may help insert examples, but the resulting files remain the presentation's source.

Slidev documents its CLI dev server, entry-file selection, port, and base-path options. Its project conventions include `slides.md`, Vue components, layouts, static assets, styles, snippets, and Vite configuration. [Slidev CLI](https://sli.dev/builtin/cli), [project structure](https://sli.dev/custom/directory-structure)

Slidev explicitly uses Vite HMR to update slides when source changes. Our hosting integration should preserve that existing edit-preview behavior. [Slidev live editing](https://sli.dev/guide/why#fast)

## Proposed editing path

1. A browser editor or AI tool reads the presentation's current files.
2. It submits collaborative text edits or version-checked file patches to the collaboration authority.
3. The authority durably accepts the changes and broadcasts them to editors.
4. A workspace adapter materializes the accepted files on the runner's filesystem.
5. Slidev observes those changes and updates the connected previews through HMR.

This is our proposed integration, not a turnkey Slidev collaboration feature. Separate **saved**, **materialized**, and **preview updated** states: durable saving can succeed while a runner restarts or a half-written Vue expression fails to compile.

The file watcher triggers rendering; it is not the merge mechanism. Two independent whole-file writes on disk cannot reliably capture two people's typing intentions. Choose one editing authority and make browser edits, AI patches, file creation, rename, and deletion pass through it.

## Durable source and working files

One candidate is Yjs text per editable file, plus shared file-tree metadata, persisted through a presentation Durable Object. Yjs can encode state and incremental updates for storage and synchronization. Durable Object storage survives object eviction, whereas its in-memory state does not. [Yjs updates](https://docs.yjs.dev/api/document-updates), [Durable Object persistence](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/)

With that candidate, the durable file content is authoritative and the runner's filesystem is a working copy. Track stable file identities and an applied version so reconnecting a runner can reconstruct the correct tree. Large assets belong in object storage and are referenced or materialized as needed. Preserve an entry path, package manifest, dependency lockfile, and runtime version alongside the source.

Data can initially be ordinary JSON/CSV files or literal component properties. Loading data and passing it to Vue components can remain project code. Optional example metadata can describe expected fields and include sample data; the first version does not need a universal dataset model to support every component.

## AI and Slidev's MCP server

Slidev provides an MCP endpoint at `/__mcp` during development, and a standalone `slidev mcp` command. Its tools inspect, update, insert, remove, reorder, and navigate slides. The documentation explicitly says mutation tools write Markdown files and hot-reload them. [Slidev MCP](https://sli.dev/features/mcp)

That is useful, but native disk mutations would bypass the proposed collaboration authority. Either adapt mutation tools to submit changes through our file-edit interface, or run them against a fixed scratch copy and submit the resulting patch conditionally. A stale patch should be rebased or regenerated rather than replace newer human edits.

A typed file interface can expose reading, patching with expected versions, and file-tree changes to both humans and AI. This supports arbitrary Markdown/Vue/data edits without requiring a fixed list of slide-domain commands. Inspection tools remain useful; navigation should respect collaborators' individual preview positions. Protect or disable direct mutation endpoints on the shared runner until they follow the same editing path.

## Process hosting and preview access

The application shell can use Nuxt or Start. A programmatic Slidev session needs an appropriate Node execution environment. A Cloudflare Worker/Durable Object can coordinate a container or separate runner; it does not become a conventional Node runtime by exposing some compatible APIs.

Cloudflare Containers supports full filesystems and specific runtimes, and its documentation shows forwarding WebSocket upgrades through a Durable Object to a container. That makes it one candidate; a VM/container runner operated elsewhere is another. [Cloudflare Containers](https://developers.cloudflare.com/containers/), [container WebSockets](https://developers.cloudflare.com/containers/examples/websocket/)

Proxy preview HTTP requests **and HMR WebSockets** through authenticated routes to the correct workspace. Vite expects reverse proxies to support WebSockets and documents its connection settings and host restrictions. Configure these deliberately instead of exposing an unrestricted dev-server port. [Vite server/proxy options](https://vite.dev/config/server-options.html#server-ws)

Serve executable presentation content on an isolated preview origin without application credentials. Keep the supervisor and file synchronization interface outside the project's editable code. The preview can use an iframe; optional navigation or selection messages need an adapter, while ordinary source updates already use HMR.

## Lifecycle and ready presentations

On activation, restore accepted files, resolve the pinned dependencies, start Slidev, and wait for readiness before routing previews. Reconcile edits accepted during startup. On inactivity, close the editing session's server and release its resources; the next activation should reconstruct it without losing saved work.

Do not assume container disk is durable: Cloudflare documents ephemeral disk by default and fresh disk after sleep, with optional snapshot mechanisms. Persist accepted source incrementally rather than relying on a final shutdown save. [Cloudflare container lifecycle and disk](https://developers.cloudflare.com/containers/faq/#is-disk-persistent-what-happens-to-my-disk-when-my-container-sleeps)

Marking ready captures an immutable source snapshot, assets, and dependencies. Build that snapshot separately from the changing workspace. Slidev supports a static interactive web build with `slidev build`; CLI PDF/image exports use Playwright. [Slidev builds](https://sli.dev/guide/hosting), [Slidev exports](https://sli.dev/guide/exporting)

A first experiment should connect two editors to one dev process, proxy HMR successfully, accept a conflicting AI patch safely, restore after a runner crash, and build a ready snapshot while editing continues. Those checks test the core hosted-workspace model before choosing a provider or expanding the component catalogue.
