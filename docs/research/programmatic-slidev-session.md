# Programmatic Slidev editing sessions

Status: exploratory source inspection, 2026-10-26; implementation note added 2026-11-01. Programmatic `resolveOptions`/`createServer` launch, materialization, HMR, and restart behavior are implemented and tested locally in the source and structured PoCs. No embedding or virtual-filesystem prototype has been run. Inspected Slidev sources report package version 53.0.0; Node references below describe v26.12.1. See [hosted workspaces](./hosted-slidev-workspace.md).

## Answer

Yes: entering edit mode can create or join a shared editing session, and Slidev has exported functions for starting its server **programmatically inside a Node process**. A CLI child process is one implementation option, not an inherent requirement.

Separate three choices: the logical session, its execution isolation, and its filesystem. An in-process API does not imply every presentation must share one JavaScript module instance, or that a virtual filesystem is required.

The user has confirmed that we can choose the latest appropriate Node version. The locally installed version is not a project constraint. Multiple sessions must be supported; users editing one draft share its session, while separate presentations have independent sessions.

## Concrete exported API

`@slidev/cli` declares a package-root ESM export; its `node/index.ts` exports `createServer` and the options module. [Package exports](https://github.com/slidevjs/slidev/blob/main/packages/slidev/package.json), [entry exports](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/index.ts)

The inspected signatures are:

```ts
resolveOptions(
  entryOptions: SlidevEntryOptions,
  mode: ResolvedSlidevOptions['mode'],
): Promise<ResolvedSlidevOptions>

createServer(
  options: ResolvedSlidevOptions,
  viteConfig: InlineConfig = {},
  serverOptions?: SlidevServerOptions,
)
```

The second function returns Vite's server. Slidev's CLI resolves options in `dev` mode, creates the server, calls `await server.listen()`, and calls `server.close()` when restarting. [Options implementation](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/options.ts), [server implementation](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/commands/serve.ts), [CLI lifecycle](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/cli.ts)

There is important lifecycle work beyond those calls. The CLI supplies `serverOptions.loadData` and handles theme/config/feature changes with restarts. The slide loader calls that callback on hot updates and returns without updating when no new data is supplied. Our adapter must reproduce the needed behavior. [Loader implementation](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/vite/loaders.ts), [server option type](https://github.com/slidevjs/slidev/blob/main/packages/types/src/options.ts)

These are real exports, but the inspected sources do not establish a stable multi-session embedding contract. Pin the version and test an adapter rather than assuming CLI-equivalent behavior from a minimal import.

## Same process: feasible, with a concrete constraint

The inspected resolver keeps `rootsInfo` in module scope; subsequent `getRoots(entry)` calls return the first cached roots. Its missing-entry path can also call `process.exit()`. Different absolute entry paths therefore do not establish isolated concurrent sessions in the same loaded Slidev module. [Resolver source](https://github.com/slidevjs/slidev/blob/v53.0.0/packages/slidev/node/resolver.ts)

A candidate is one Node worker thread per session, importing Slidev inside that worker: still the same operating-system process, without spawning the CLI. Node workers provide independent JavaScript execution, but have API differences, including no `process.chdir()`, and are not a security sandbox. Use absolute paths and test dependency behavior. A dedicated Node/container runtime per session remains another option. [Node worker behavior](https://nodejs.org/api/worker_threads.html#class-worker)

Vite also documents shared `NODE_ENV` considerations when development and builds run in one process. Keep ready builds separate initially. [Vite JavaScript API](https://vite.dev/guide/api-javascript.html)

## What isolation a worker provides

A worker is a candidate for separating JavaScript and module state. It does not establish that one project's code cannot access another project's paths or other host capabilities. Node's worker `resourceLimits` affect the JS engine, exclude external allocations such as ArrayBuffers, and do not prevent global out-of-memory from aborting the host process. [Worker resource limits](https://nodejs.org/api/worker_threads.html#new-workerfilename-options)

Our proposed session design must separately assign source files, dependency resolution, writable caches, preview HTTP/WebSocket routing, and resource budgets. A VFS helps organize project files, but Node explicitly describes it as not a sandbox. The Node permission model also does not protect against malicious code. [VFS security](https://nodejs.org/api/vfs.html#security), [Node permissions](https://nodejs.org/api/permissions.html)

Proposed progression: test worker-per-session behavior with controlled server configuration/plugins. For user-controlled server configuration or arbitrary dependencies, run each session in an appropriately restricted OS/platform sandbox and keep application credentials outside it. Slidev can still be started programmatically inside that session runtime. The distinction is the execution boundary, not whether a shell command launches the server. Validate containment and resource behavior with the intended hosting platform.

## Built-in Node VFS is a real option

Current Node has **`node:vfs`**, added in v26.4.0; `mount()` arrived in v26.9.0. The v26.12.1 documentation marks it experimental and requires `--experimental-vfs`. A mounted instance supports ordinary `node:fs`, CommonJS/ESM loading, and watch APIs; `MemoryProvider` supports watching. Dependency lookup stops at the mount root. Native addons can be loaded through temporary extraction. VFS is explicitly not a sandbox. [Node VFS](https://nodejs.org/api/vfs.html)

That makes mounted VFS substantially more promising than a module-only workaround. Still prototype Slidev/Vite, dependency resolution, configuration imports, caches, watcher delivery, native dependencies' own file access, and any external tools. How mounted state interacts with worker boundaries also needs verification; do not assume a mount created in the parent automatically supplies a worker's filesystem. Our inference is feasibility, not demonstrated end-to-end compatibility.

Third-party `memfs` implements an in-memory Node `fs` interface, with documented watcher differences. Merely creating such an object does not cause Slidev's direct filesystem imports to use it; patching the shared builtin would affect other consumers and needs additional loader integration. [memfs implementation](https://github.com/streamich/memfs), [Node builtin ESM bindings](https://nodejs.org/api/module.html#modulesyncbuiltinesmexports)

Vite virtual modules supply module contents through plugin hooks; they do not, by themselves, replace filesystem operations throughout Slidev. [Vite virtual modules](https://vite.dev/guide/api-plugin.html#importing-a-virtual-file)

## Why filesystem compatibility matters

Slidev resolves an entry path, discovers package/theme roots, and loads project Vite configuration. Its parser accepts a Markdown source map/loader, but still checks included files with `existsSync`; default reads and saves use `node:fs/promises`. The server's loader adds source files to Vite's watcher. Thus parser string injection alone does not provide a complete virtual project. [Config loading](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/commands/shared.ts), [parser filesystem](https://github.com/slidevjs/slidev/blob/main/packages/parser/src/fs.ts), [watcher integration](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/vite/loaders.ts)

Project configuration/plugins execute in that server runtime. Keep untrusted project execution separate from the application's credentials and management capabilities.

## What Vite contributes

Slidev's `createServer` resolves its own configuration and delegates to Vite's server factory. That is the integration point to reuse, including Slidev's reload callback described above. Vite supplies development compilation and serving rather than a separate Slidev execution engine we need to write. [Slidev server factory](https://github.com/slidevjs/slidev/blob/main/packages/slidev/node/commands/serve.ts)

Vite's JavaScript interface exposes server start/close, module transformation, middleware, watchers, and update mechanisms. Its middleware can be attached to an HTTP server in the same runtime. If the session lives in another worker or sandbox, our gateway still needs a transport and HTTP/WebSocket routing; middleware mode is not a cross-thread invocation mechanism. [Vite JavaScript API](https://vite.dev/guide/api-javascript.html)

Plugin hooks can supply generated modules and customize updates, which may help expose component data or bridge editor changes. They do not replace Slidev's parser, dependency lookup, filesystem reads, or session manager. Use the ordinary file-update path first, then investigate a virtual project deliberately. [Vite plugin API](https://vite.dev/guide/api-plugin.html)

Vite's Environment API describes runtime/compilation targets such as client and SSR. Some plugin hooks are scoped globally to the server while others are per environment. Our inference: adding an environment per presentation would not by itself address Slidev's shared project-root state or establish containment between users. A custom environment can connect to a separate runtime, but isolation then comes from that runtime's execution boundary. [Vite Environment API](https://vite.dev/guide/api-environment.html), [Vite hook scopes](https://vite.dev/guide/api-plugin.html)

## Proposed session interface and experiment

Our application can expose `join(presentationId)`, `applyFiles(...)`, `getPreview()`, `leave()`, and `close()` behind one session manager. Joining atomically creates or reuses one session; multiple users share its accepted source and preview server. Leaving removes a participant; idle expiry closes the server/watchers and disposes its filesystem. Rejoining restores durable files and dependencies. A ready revision captures a fixed project independently of that lifecycle.

Start the programmatic adapter against a real temporary directory as a compatibility baseline, and compare a mounted Node VFS using the same interface. Keep persisted source in the presentation object/storage; either filesystem is a disposable execution copy. Verify two different sessions cannot share roots, Markdown and Vue changes reach HMR, configuration changes restart correctly, and closing/rejoining releases and restores resources.

An ordinary Cloudflare Worker/Durable Object is not this Node runtime: Workers documents a subset of Node APIs, including stubs. It can coordinate the session in a suitable runner, while its durable storage remains useful regardless of the filesystem choice. [Workers compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
