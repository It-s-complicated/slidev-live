# Slidev Live

Slidev Live is a collaborative presentation editor. Open the same deck in two tabs, edit different entries or presenter notes, and see the changes in a shared Slidev preview. Each tab can navigate independently. Publishing freezes a revision while editing continues.

## Working deployment

The [Blood server and editor](blood/README.md) run on Coolify. Start with the [deployment guide](docs/deployment/railpack-coolify.md) for image selection, volumes, authentication, separate editor and preview origins, and RustFS configuration.

- **Collaboration.** Each tab gets its own session. An exclusive lease protects a whole entry or a slide’s notes. An interrupted tab retains unsaved input for comparison when it reconnects.
- **Persistence.** A single writer commits accepted revisions to SQLite on the authority volume. The server replaces `slides.md` when the rendered source changes and replicates snapshots to RustFS. The preview runner sets up components and dependency links at launch. **Remote · Synced** shows the last confirmed draft revision recorded locally. Opening a local deck does not recheck the bucket. Test a restore in isolation before relying on remote recovery.
- **Preview lifecycle.** Editors on the same deck share one preview process. After about two minutes without an editor, the preview stops. Reopening the deck starts a new preview from the saved state.
- **Publishing.** The share link follows the latest successful build. A pinned link stays on its original revision. Both use static artifacts and work while the preview is asleep.

The homelab uses the prebuilt generic CPU image, ports 3040 and 3041, and the private RustFS prefix `s3://slidev-live/blood-live`. Ad-hoc display names provide attribution only. Anyone with access can edit and publish any deck. Keep both origins on a trusted network.

## Run locally

Follow the [native setup and test commands](blood/README.md) to install the pinned workspace dependencies, build the server and run the Chromium checks. With the server running, open [the welcome deck](http://127.0.0.1:3040/p/welcome) in two tabs. Acquire the Markdown lease in one and the notes lease in the other. Save both changes, close the tabs and reopen the deck to check the revision.

## Workspace experiments

The earlier celld prototypes run locally. The root `pnpm dev` command starts the source prototype. Use the [Blood instructions](blood/README.md) to run the hosted editor locally.

| Package | Directory | Purpose |
| --- | --- | --- |
| `@slidev-live/source-poc` | `apps/source-poc/` | Local source editor, source cell, and Slidev preview. |
| `@slidev-live/structured-poc` | `apps/structured-poc/` | [Layout-aware Nuxt editor](apps/structured-poc/README.md), cell-enforced leases, live TanStack DB state, and its own shared Slidev preview. |
| `@slidev-live/sveltekit-poc` | `apps/sveltekit-poc/` | [SvelteKit version of the structured PoC](apps/sveltekit-poc/README.md), using experimental `query.live` and remote commands instead of TanStack DB, with isolated state and preview. |
| `@slidev-live/celld-smoke` | `apps/celld-smoke/` | Historical diagnostic Worker. The homelab service has been retired. |

The three prototypes have separate state and workspaces. Blood listens on 3040 and uses 3041–3050 for previews by default. These overlap with the Nuxt editor, preview and gateway (3040–3042) and the SvelteKit editor (3050). Run the prototypes separately from Blood or change Blood’s listen port and preview range.

```sh
mise exec -- pnpm install --frozen-lockfile             # install every workspace package
mise exec -- pnpm dev                                 # source PoC
mise exec -- pnpm --filter @slidev-live/structured-poc dev # structured PoC :3040
mise exec -- pnpm dev:sveltekit                       # SvelteKit structured PoC :3050
mise exec -- pnpm test                                # tooling tests, then app tests
mise exec -- pnpm --filter @slidev-live/source-poc test # only source PoC tests
mise exec -- pnpm --filter @slidev-live/celld-smoke build # local bundle check only
```

## After the experiment

- Keep backups of both the authority and artifact volumes. The display-name roster is local. Rehearse restores in isolation with disposable data and check a pinned viewer as well as a saved draft.
- Measure preview capacity on the target machine before increasing the worker pool. The [idle measurement procedure](docs/deployment/railpack-coolify.md#measuring-an-idle-deck) samples resource usage without keeping a deck awake.
- Review authentication, per-deck authorization and runner isolation before expanding beyond trusted users. The current editor uses field leases. [Simultaneous text merging](docs/research/collaboration-and-sync.md) remains a separate design question.

The [product model](docs/initial-ideas.md), [options map](docs/options.md) and [glossary](GLOSSARY.md) cover the design history. The [celld deployment notes](docs/research/celld-coolify.md) and [November handoff](https://github.com/It-s-complicated/slidev-live/blob/fbcdb399efd174c3fc508a3f2744ea2c59e07bf0/README.md) document the retired experiment.
