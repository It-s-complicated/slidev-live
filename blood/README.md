# Slidev Live in Blood

Run from this directory. Use Blood 0.0.30, Clang 16+ and Node 22.12+ (tested with Node 26). Non-Windows arm64 targets require Clang 18+ or Apple Clang 17+. For preview and publishing, install the repository's pinned pnpm workspace dependencies first. The runner imports Slidev 53, both themes, the read-only preview policy and the two Vue fixtures from the existing PoCs. The editor has no JS build step.

```sh
export TMPDIR="$(mktemp -d /var/tmp/slidev-live.XXXXXX)"
export BLOOD_NO_VERDICT_CACHE=1
(cd .. && mise exec -- pnpm install --frozen-lockfile)
blood pkg fetch
blood test
blood check
blood lint
mkdir -p target
blood build server.main -o target/live
node --test scripts/*.test.mjs
# Only the smoke suite needs Playwright and Chromium.
# When run as root, the permission test uses Linux setpriv to drop read overrides.
npm install --prefix "$PWD" --no-save --no-package-lock playwright-core@1.66.1
node_modules/.bin/playwright-core install chromium --only-shell
node scripts/smoke.mjs
(cd .. && node blood/scripts/proxy-smoke.mjs)
# Include a real two-minute wait for an idle preview slot to change decks.
(cd .. && node blood/scripts/proxy-smoke.mjs --idle)
target/live --listen 127.0.0.1:3040 --default-deck welcome
```

Open [the editor](http://127.0.0.1:3040/p/welcome?slide=1&tab=edit) in two tabs. A new slug creates a deck on first open. Each tab gets a separate in-memory bearer capability. **Copy link** preserves the slide, entry and tab. Acquire a lease to type. Invalid or interrupted edits remain in that tab's session storage for explicit comparison after reacquisition. AI proposals use pasted JSON and require human review. Stop with Ctrl+C or SIGTERM, then remove the temporary directory created above.

Closing or reloading a tab sends a best-effort departure for its session. After an interrupted event stream, the editor releases abandoned leases before reconnecting with the same session. Reacquire to compare any retained input. If the browser cannot reach the server, leases expire after 15 seconds and presence after 30 seconds from the last renewal or heartbeat.

- **Local only** is the default when `S3_ENDPOINT` is unset. Use `--no-preview` to disable the development server. Publishing new builds and S3 access still require Node. Keep the working directory here so the binary can read `pkg/web/editor.js` and `editor.css` on startup.
- **Persistence** uses `--data-dir target/authority` for the durable SQLite files. Use a private persistent volume outside the build tree for real drafts. By default the server creates a private preview workspace under `TMPDIR` and removes it on graceful shutdown. The workspace (`--workspace-dir`), data and artifact directories must be disjoint, even through symlinks. Run a single writer per volume. Accepted revisions are durable locally before materialization and remote replication.
- **Preview** uses one loopback port per active deck, by default `--preview-port-start 3041 --preview-port-end 3050`. Keep the HTTP listen port outside the preview range. Occupied ports are skipped for 15 seconds. Idle children expire after two minutes. Native Vite HMR handles ordinary edits.
  - Blood restarts the preview when you change the theme or add the first math expression. The default runner also restarts Slidev when its feature flags change, including when you remove the last math expression.
  - The API reports `Ready` when Slidev starts listening. The editor shows **Loading slide…** until the embedded preview confirms the requested slide has rendered. After 20 seconds, **Retry preview** reloads just the frame. You can keep editing while it loads.
  - Custom runners supplied with `--slidev-runner` should implement the same [render confirmation](scripts/slidev-runner.mjs). On a parent message with `type: 'slidev-live:check'`, reply with `rendered` on the transferred port once the layout for `slide` is visible. Only follow the frame’s own reload URL if `confirmed` is true, meaning the previous document rendered successfully.
- **RustFS/S3** uses `--s3-helper scripts/s3-helper.mjs` and inherited environment variables `S3_ENDPOINT`, `CELLD_BUCKET=s3://bucket/optional-prefix`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optionally `AWS_SESSION_TOKEN`. Use HTTPS outside local tests. The helper signs individual path-style GET and conditional PUT requests under `presentations/<slug>/`. Snapshots are immutable. Updating `latest` requires the observed ETag. If histories diverge, compare them before selecting which copy to keep. The smoke test uses a loopback mock on a dynamic port, with editor and preview ports 39720–39722. It never uses live credentials.

## Ad-hoc users

Loopback development on `127.0.0.1` or `localhost` automatically allows display names when no proxy header is configured. A first visit opens the requested slide immediately as **Editor xxxxx**. Click **User → Switch** to choose a recent name or enter a new one. Save or resolve edits before switching. Switching releases this tab’s leases, removes its old presence and reconnects to the deck with a fresh session. Other open tabs keep their sessions. New tabs and reloads use the last name chosen in this browser. Only that name goes into local storage. Bearer and lease tokens stay in memory.

The server saves the last 64 distinct names in `<data-dir>/users.json` with a durable atomic replacement and private file permissions. The most recent name comes first. Case-insensitive matches reuse the original spelling. Generated names are omitted. The roster is local to this instance and separate from deck databases and replication.

If the roster is malformed, the server preserves it as `users.json.corrupt` and starts with an empty list. If the file cannot be read or quarantined, including when a previous backup exists, the server leaves it in place and disables roster writes. Check stderr, repair or move the file, then restart. Anonymous editing and published viewers remain available. When the server cannot save a returning user's name, the editor warns them and opens anonymously. Reloading retries their saved preference.

**Private homelab or VPN experiments only.** Anyone with access can impersonate any name, edit or publish any deck and read all viewers. Never expose this mode to the public internet. For a private network bind use `--allow-adhoc-users --listen 0.0.0.0:3040 --public-origin https://edit.example.org`. The Railpack equivalent is `ADHOC_USERS=1` with `PUBLIC_ORIGIN` and no `TRUST_PROXY_HEADER`. See the [Coolify environment example](../docs/deployment/railpack-coolify.md#ad-hoc-experiment-mode) for the separate preview origin and RustFS settings. Both modes require a matching Host and same-origin POSTs. Combining the flags fails at startup.

## Ready revisions

Use **Publish Ready** under the live preview to build the accepted revision. The editor shows progress and recent results on every connected tab. Changes can continue immediately. **Share Ready Link** follows the latest successful build. **Pinned Link** stays on a particular build. Failed builds leave the current link alone.

- `GET` and `HEAD` on `/v/<slug>` or `/v/<slug>/<positive-slide>` redirect with `302` and `no-store` to `/v/<slug>/r/<pub_id>/<slide>`. The slide defaults to 1. Before the first success the response is an HTML 404.
- New publication IDs use `pub-1-r1-g<generation>~<digest>`. The decimal XXH64 digest covers the generation, sequence, source revision, source checksum and publish operation ID. Older links without a digest remain readable. Pinned routes require both the verified manifest and publication evidence from the current pointer or an immutable `published.json` seal. Staged bundles return 404. The entry page also handles positive slide numbers, `presenter` and `presenter/<slide>`. Missing assets stay missing. A request never opens an editing database or launches Slidev. With S3 enabled the mutable redirect always reads the remote pointer. Immutable cache misses read exact remote objects without listing the bucket or filling the local cache. Four dedicated viewer workers share concurrent reads of each manifest.
- **Access** follows the editor's trusted proxy identity by default. Protected successful responses use `private, no-store`; protected redirects and errors use `no-store`. Use `--public-viewers` only if anyone who can reach the proxy should be able to read every published deck and all its pinned builds. Configure the proxy to allow those reads on `/v/` while retaining the canonical Host check and protecting every editor route. Public HTML is cacheable for 60 seconds and versioned assets for one year. In ad-hoc mode, including loopback development, anyone with network access can read the viewer. Slidev builds omit presenter notes. Treat the entire generated bundle, including any client-side data, as shared.
- **Storage** defaults to `--artifacts-dir target/artifacts`. Give the server exclusive write access to this persistent directory. Data, workspace and artifact directories must be disjoint even through symlinks. Keep `TMPDIR` on disk outside the repo, data, artifacts and editing workspace directories. A common temporary parent is allowed. Startup reclaims a crashed build via a locked marker on the data volume. SIGTERM interrupts the build process group and leaves the job recoverable. With local-only storage, back up both the data and artifacts volumes. Keep the same remote configuration across restarts.
- **Builds** use one background worker with a 120-second Slidev timeout. The default `--slidev-build scripts/slidev-build.mjs` uses Slidev 53.0.0's internal build command with restricted options and a pinned URL base. Each build starts in a private scratch directory with frozen `slides.md` and `pin.json`. The runner writes `package.json`, copies the two Vue components, links installed dependencies and builds into `dist/`. Package versions and the SHA-256 digests of the lockfile and two Vue fixtures are pinned in [the publication domain](pkg/domain/publication.blood). Review and update those pins and the runner together on upgrades. Only trusted operators should supply runners or dependencies.
- **Bounds** are 512 files per build, 8 MiB per file and 64 MiB total. The database retains at most eight recent builds and 10 MiB of publication data, protecting unfinished jobs and the active ready revision. A full backlog rejects new work. Compact publication receipts remember the last 256 requests, plus any still in history. Immutable files outlive this history so pinned links continue working. There is no automatic garbage collection of bundles or partial uploads.
- **Recovery** records pending work in the same SQLite snapshot as the accepted draft. A separate publication version advances replication without advancing the draft revision. Startup and cold editor activation resume pending and interrupted builds. The worker verifies sizes, paths and XXH64 checksums, writes immutable files and a manifest, then conditionally updates the remote ready pointer and atomically replaces the local one before recording success. Before dispatch the worker persists `Promoting` with the expected ETag and target. An unanswered write remains recoverable until confirmed or fenced. A restored Pending or Building job that already matches the remote pointer verifies its manifest and finishes sealing without repeating the pointer write. Transient reads leave the job retryable. If the snapshot predates capture, cold restore reserves the sequence in the same generation’s remote ready pointer. Before replacing that pointer, promotion and reconciliation verify the previous manifest and ensure its immutable seal exists. This keeps the previous pinned URL live even when SQLite has no record of it. Divergence pauses dispatch. Both reconciliation choices journal a repair, advance the pointer serial with a conditional write and replace the local pointer, even for an unpublished winner. Keeping a local backup reserves the observed remote publication sequence before replacing the pointer. Foreign histories and conflicting immutable bytes fail closed. As with editing snapshots, storage is trusted and checksums detect accidental corruption. A single publishing process owns each deck and its cache.
- **S3** uses `presentations/<slug>/builds/<pub_id>/<file>`, including `manifest.json`, with create-only PUTs. `presentations/<slug>/ready.json` uses ETag compare-and-swap. The separate `latest` snapshot pointer remains the source for cold editor restores. The local layout is `<artifacts-dir>/<slug>/r/<pub_id>/<file>` and `<artifacts-dir>/<slug>/ready.json`.

Publish through the authenticated commands endpoint with the revision and generation returned by the snapshot. For example, send

```json
{"publish":{"op_id":"publish-1","expected_rev":1,"expected_generation":"generation-from-view"}}
```

A 202 response contains the publication ID as a JSON string. Retry an uncertain request with identical fields. A stale guard returns 409. Snapshots and SSE expose `view.publications` with `ready_publication_id`, `ready_pub_seq`, `ready_url` and a history of source revisions, statuses and pinned URLs. Frozen source stays out of these summaries.

## Coolify and Railpack

Follow the [deployment guide](../docs/deployment/railpack-coolify.md) for private volumes, RustFS, Traefik authentication and TLS. From the repository root, `sh blood/scripts/start.sh` reads the Coolify environment. With `PREVIEW_PROXY_PORT=3041`, set `PREVIEW_URL_TEMPLATE` to a canonical HTTP or HTTPS origin distinct from the editor, followed by exactly `/{port}/{slide}`. Node supervises the native server and a single HTTP and WebSocket preview proxy using the selected access mode. Slidev stays on loopback ports 3100–3119. Set `NO_PREVIEW=1` to run only the editor and publisher.

Proxied previews use a port and a deck ID, for example `/3100/welcome/1`. Reopen a preview from its editor if its link expires. Use Ready links to share presentations. With every preview slot occupied, another editor can still save changes and will retry automatically. The server removes each worker's private Vite optimizer cache when it reaps that worker, including after a forced stop. If the server is killed before cleanup, preview caches can remain in the configured workspace or in the default workspace under `TMPDIR`.

The Linux proxy smoke test uses ports 39730–39733. It checks ad-hoc user switching, interrupted edits, lease and proposal attribution, WebSocket origins, isolated previews, HMR, publishing, preview capacity, graceful shutdown and forced cleanup after proxy failure. Pass `--idle` to verify port reuse, stale links, cache cleanup and a published viewer after idle teardown.

## Reverse proxy

Local sessions trust anyone with loopback access. For a private listener behind Coolify/Traefik, use for example

```sh
target/live --listen 0.0.0.0:3040 --trust-proxy-header X-Forwarded-User \
  --public-origin https://edit.example.org \
  --preview-url-template 'https://preview-{port}.example.org/{slide}'
```

Only the port-prefixed proxy mode enforces the deck ID in the preview path. A direct, port-only preview hostname can serve a different deck after reassignment. Use the supervised proxy for multi-deck deployments, or have a custom router verify the requested deck against the current port assignment.

Use a dedicated identity header and a canonical origin with no path, trailing slash, credentials, query or fragment. The proxy must terminate TLS, authenticate users, strip client-supplied identity headers, set the trusted header, preserve the editor Host, and disable SSE buffering. Block direct access to the listener. All authenticated users have editor rights across decks. Use `PUBLIC_ORIGIN` for `--public-origin` and `PREVIEW_URL_TEMPLATE` for `--preview-url-template`. The template supports `{id}`, `{port}` and `{slide}`. Route preview origins to their assigned loopback ports, rewrite the upstream Host to loopback and forward Vite HMR upgrades. Protect those origins too. Slidev is a development server and cannot sandbox untrusted projects. Blood serves plain HTTP/1.1 and SSE only. Its HTTP package pulls in TLS dependencies at lock time.

## API

`GET /api/users` returns `{"mode":"adhoc","users":["Fabian","Alex"]}` or `{"mode":"proxy","user":"Ada"}`. In ad-hoc mode, `POST /api/sessions` accepts `{"name":"Fabian"}` or an empty body or object for a generated name. Names must contain 1–40 characters after trimming, with no commas or control characters. In proxy mode, the trusted header alone determines the owner. The server ignores the session request body and never loads the roster.

Send same-origin `Origin` and the configured Host on POST. Get a session via `POST /api/sessions`, then send `Authorization: Bearer <token>` on every deck request, including streaming fetch. `POST /api/decks` takes `{id,title,op_id}`. Under `/api/p/<slug>/`, GET `snapshot`, `source`, `divergence` or `events`, and POST `commands`. SSE carries complete snapshots with exact decimal `epoch-seq` IDs. Reconnect for a fresh snapshot after overflow. `GET /healthz` is unauthenticated and bypasses the Host/Origin check; keep the route internal.

The JSON command `"leave"` releases the current session’s leases and removes its presence on this deck. It does not revoke the bearer. Other commands are externally tagged JSON. For example, acquire with `{"acquire":{"target":{"entry":{"id":"intro"}}}}`. Durable commands wrap the domain operation in `{"submit":{"generation":"…","op_id":"…","op":{…},"token":null}}`. Content edits require the lease token and version guard. See [the command decoder](pkg/web/api.blood), [operations](pkg/domain/state.blood) and [edit variants](pkg/domain/edit.blood).

Proposal authors come from the session owner. In ad-hoc mode this is a self-selected display name. The required `draft.author` field may be empty and is overwritten before validation and storage. If acceptance changes a leased target, the editor updates clean fields and offers comparison for retained input.

While replication is paused, GET `divergence` returns the projected local and remote Markdown, `expected_local_rev` and the remote pointer `seen`. Review the sources, then send both observed values in `{"reconcile":{"expected_local_rev":2,"seen":{…},"keep":"remote"}}` or choose `"local"`. A 409 requires a fresh snapshot and comparison.
