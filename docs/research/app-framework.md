# Application framework around Slidev

Status: exploratory research and proposed architecture, updated 2026-10-27; implementation note added 2026-11-01. No framework has been selected. Nuxt and SvelteKit now have local structured-authoring integrations; neither is a production decision. See [initial ideas](../initial-ideas.md), [Durable Objects research](./durable-objects.md), and the [SvelteKit versus TanStack DB comparison](./live-data-comparison.md).

Session clarification: edit mode opens or joins a shared editing session. Its Slidev server can be launched through JavaScript inside a Node runtime. The app framework and the choice of worker thread or separate runner remain independent decisions. See [programmatic session research](./programmatic-slidev-session.md).

Current direction: people and AI edit the same **Slidev project source files**. An editing session manages a shared Slidev dev server that watches their materialized files. This replaces the earlier proposal to generate presentation source from a structured slide document. See [hosted workspace research](./hosted-slidev-workspace.md).

## Recommendation

We need an application around the presentation runtime. A meta-framework is convenient, but not a prerequisite. A Vue/Vite client plus an API and collaboration service could implement the same product. A meta-framework packages routing, server endpoints, data loading, and deployment conventions together.

**Nuxt and Start are both viable.** A modest Nuxt preference remains if there is no strong React/Solid preference, because optional catalogue previews can reuse trusted Vue components. Keeping the actual Slidev preview behind a session interface reduces that advantage: Start does not need to render Vue directly. This is a project-specific judgement, not a claim that Nuxt is required by Slidev.

SvelteKit is also a viable application host. Its built-in live queries are a reason to evaluate its data model, rather than sufficient reason to switch frameworks. For the current online editing milestone, small server-owned status views fit server subscriptions; TanStack DB becomes more compelling if the application needs many related views, shared optimistic metadata edits, or an explicit offline workflow. The [detailed comparison](./live-data-comparison.md) separates those cases and identifies where each approach fails without additional work.

Nuxt documents Vue components, file-based routing, SSR, data-fetching helpers, and server functionality. It can also disable SSR or select rendering modes, so the interactive editor need not be driven by SSR. [Nuxt introduction](https://nuxt.com/docs/4.x/getting-started/introduction)

TanStack's current product page explicitly describes Start as a framework for **React and Solid**. Both have official framework-specific documentation. Its server layer includes routes, middleware, and typed server functions. This is the documented support we should evaluate; a Vue adapter in another TanStack library is not evidence of a Vue Start implementation. [Start product page](https://tanstack.com/start/latest), [React overview](https://tanstack.com/start/latest/docs/framework/react/overview), [Solid overview](https://tanstack.com/start/latest/docs/framework/solid/overview)

## Keep the application and presentation runtime distinct

| Part | Proposed responsibility |
| --- | --- |
| Application host (Nuxt, Start, or SvelteKit) | Accounts, presentation list, sharing, component catalogue, collaborative source editor, file browser, AI controls |
| Slidev runtime | Render slides with their layouts, components, navigation, and presentation behavior |
| Presentation object | Authoritative source-file contents and file tree, durable collaborative updates, selected ready revision |
| Editing session and workspace | Materialize accepted source files, manage one shared programmatic Slidev server, expose private preview HTTP/WebSockets |
| Build execution | Build immutable ready artifacts from frozen source snapshots and perform server-side exports |

Slidev documents custom Vue components in a presentation's `components/` directory. Its runtime also supplies context such as `$nav`, `$slidev`, and composables from `@slidev/client`. These are actual runtime dependencies, not features Nuxt automatically supplies. [Slidev components](https://sli.dev/guide/component), [Slidev global context](https://sli.dev/guide/global-context)

Our proposed integration is the proxied Slidev dev preview inside an iframe. Normal content updates flow from accepted source-file edits to the runner filesystem and Slidev's watcher/HMR. A small versioned message protocol could additionally support handshake, navigation, selection, and rendering errors. That optional protocol is **our integration design**, not a documented turnkey Slidev iframe API; it needs a runtime adapter.

The browser provides cross-window `postMessage`; its documentation requires checking the sender and received message shape and using an exact target origin. TypeScript types alone do not validate incoming messages. [Browser messaging](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)

For custom or AI-generated code, use an isolated preview origin and restricted capabilities, without application session credentials. Do not treat iframe messages as authority to publish, change permissions, or access arbitrary datasets. Server-side authorization still applies. Preview sandboxing and allowed network access need explicit implementation work.

## What Vue reuse buys us

With Nuxt, trusted presentation primitives can live in a shared Vue package consumed by both optional catalogue previews and users' Slidev projects. Keep their interfaces to ordinary properties, slots, events, and data. Define styling and asset handling explicitly. The source editor itself does not require shared Vue primitives.

A Slidev-specific wrapper can add navigation, click steps, or slide lifecycle behavior. Components that depend on Slidev context should stay in the Slidev runtime, or receive an explicit adapter for catalogue previews. Likewise, a Nuxt-specific composable or auto-import should not accidentally become a dependency of a presentation component.

This shared-package approach is a proposal based on their common Vue foundation. It must be tested with the actual component dependencies and build configuration. Slidev itself is not automatically a Nuxt plugin.

With Start, keep the Vue presentation runtime inside the iframe and share file-operation types, project metadata, and message contracts with the React/Solid host. The host does not need to render Vue components directly. Catalogue previews can use the isolated runtime too, rather than implementing each presentation component a second time.

## Deployment and collaboration

The deployment target is now the user's Coolify server, with S3-compatible storage preferably on Coolify or elsewhere in the homelab. Evaluate celld for the presentation-object service and a separate Node deployment for the web app and Slidev runner. The Cloudflare guides below document API/deployment comparisons; they are not the selected hosting path. Celld's partial Node compatibility does not establish that an entire framework build will run unchanged inside it. See the [celld/Coolify assessment](./celld-coolify.md) and [runtime compatibility](https://celld.dev/docs/cloudflare-compat/).

The editor's merge algorithm and the application's live-data layer are separate choices. Yjs remains only one text-collaboration candidate; see [the alternatives research](./collaboration-and-sync.md).

Nuxt's `useAsyncData` provides reactive fetching, cached refs, and explicit/watch-driven refresh. This does not establish a subscription to changes made by another user on the backend. For live application data, TanStack DB has an official Vue adapter with `useLiveQuery`; its source collections still need a synchronization/loading strategy. This layer can be used with Nuxt as well as Start. [Nuxt async data](https://nuxt.com/docs/4.x/api/composables/use-async-data), [TanStack DB Vue adapter](https://tanstack.com/db/latest/docs/framework/vue/overview)

Nuxt module options include `@nuxtjs/supabase`, which exposes the Supabase client, and the community `nuxt-realtime` module, which documents Socket.IO shared state and events. Community Convex integrations also document live backend queries. These are backend/transport choices to evaluate against the intended deployment, not interchangeable text-merging engines. [Supabase module](https://nuxt.com/modules/supabase), [Supabase database subscriptions](https://supabase.com/docs/guides/realtime/postgres-changes), [Nuxt Realtime](https://nuxt.com/modules/nuxt-realtime), [Convex module source](https://github.com/qruto/nuxt-convex-module)

SvelteKit's currently documented `query.live` streams results from a server-side async iterable and manages the client connection. It is a real built-in live-data capability; it still leaves the underlying change stream and source-edit merging to the application. The existence of this API should be considered separately from which editor and text protocol we choose. [SvelteKit live queries](https://svelte.dev/docs/kit/remote-functions#query.live)

These live-query APIs work at different layers: SvelteKit streams a server-computed value, while TanStack DB maintains queries over client collections populated by a chosen loading/sync integration. A REST-backed DB collection alone does not subscribe to collaborators' changes. Conversely, SvelteKit's reconnect behavior does not supply durable operation replay. See the [comparison and project failure cases](./live-data-comparison.md) before choosing either as the application-data layer. [TanStack Query Collection](https://tanstack.com/db/latest/docs/collections/query-collection), [SvelteKit live queries](https://svelte.dev/docs/kit/remote-functions#query.live)

Cloudflare currently publishes **Workers** deployment guides for both Nuxt and Start. Use those when evaluating a new deployment rather than copying older Pages-specific instructions. Nuxt's guide describes bindings in local development and production. [Nuxt on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/more-web-frameworks/nuxt/), [Start on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/)

Start's Workers guide documents a custom server entrypoint for named Durable Object exports. Standalone Nitro's Cloudflare guide also documents explicit object exports and bindings, including local development. Verify the exact Nuxt/server-engine versions and generated entrypoint before assuming this integration transfers unchanged. Neither framework choice alone creates our presentation-object namespace or deployment configuration. [Start custom entrypoints](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/#custom-entrypoints), [Nitro Cloudflare integration](https://nitro.build/deploy/providers/cloudflare)

Nuxt server routes or Start server functions suit authentication, listings, uploads, and job submission. They should not turn each keystroke into an ordinary request. Route an authorized collaboration connection through a Worker to the presentation object, then use its WebSocket editing protocol. Cloudflare requires a binding to access an object; it is not directly exposed to the Internet. The frontend framework does not determine the source-edit protocol or persisted update format. [Nuxt server routes](https://nuxt.com/docs/4.x/directory-structure/server), [Cloudflare object access](https://developers.cloudflare.com/durable-objects/get-started/)

## Preview and ready builds

Slidev documents an editing server and a static web build via `slidev build`. The dev process updates slides through Vite HMR when source changes. A ready static build retains browser interactivity while staying fixed until rebuilt. Its CLI image/PDF exports depend on Playwright. [Slidev HMR](https://sli.dev/guide/why#fast), [Slidev hosting](https://sli.dev/guide/hosting), [Slidev exporting](https://sli.dev/guide/exporting)

Proposed execution split: open one shared editing session and workspace per active presentation; close its Slidev instance when idle and restore from durable source files. Evaluate worker threads and separate runners for the programmatic server. Build frozen ready revisions separately into static artifacts. Use an appropriate runtime isolation boundary for executable project configuration and browser exports; the application Worker/object coordinates it. The app's proxy must authenticate both preview requests and HMR WebSocket upgrades. This runtime lifecycle is a larger decision than the choice between Nuxt and Start.

## Small experiment before commitment

Connect two browser source editors to the same editing session and Slidev instance. Verify source persistence, filesystem materialization, HMR through the authenticated proxy, restart recovery, and an AI patch arriving after a human edit. Exercise optional iframe controls and one catalogue component preview. Confirm the production object binding and session runner path. These checks resolve more risk than a broad framework feature comparison.
