# Slidev Live in Blood

Run from this directory. Use Blood 0.0.23, Clang 16+ and Node 22.12+ (tested with Node 26). For preview, install the repository's pinned pnpm workspace dependencies first. The runner imports Slidev 53, both themes, the read-only preview policy and the two Vue fixtures from the existing PoCs. The editor has no JS build step.

```sh
export TMPDIR="$(mktemp -d /var/tmp/slidev-live.XXXXXX)"
export BLOOD_NO_VERDICT_CACHE=1
blood pkg fetch
blood test
blood check
blood lint
mkdir -p target
blood build server.main -o target/live
node --test scripts/s3-helper.test.mjs
# Only the smoke suite needs Playwright and Chromium.
npm install --prefix "$PWD" --no-save --no-package-lock playwright-core@1.66.1
node_modules/.bin/playwright-core install chromium --only-shell
node scripts/smoke.mjs
target/live --listen 127.0.0.1:3040 --default-deck welcome
```

Open [the editor](http://127.0.0.1:3040/p/welcome?slide=1&tab=edit) in two tabs. A new slug creates a deck on first open. Each tab gets a separate in-memory bearer capability. **Copy link** preserves the slide, entry and tab. Acquire a lease to type. Invalid or interrupted edits remain in that tab's session storage for explicit comparison after reacquisition. AI proposals use pasted JSON and require human review. Stop with Ctrl+C or SIGTERM, then remove the temporary directory created above.

- **Local only** is the default when `S3_ENDPOINT` is unset. Use `--no-preview` to run entirely without Node. Keep the working directory here so the binary can read `pkg/web/editor.js` and `editor.css` on startup.
- **Persistence** uses `--data-dir target/authority` for the durable SQLite files. Use a private persistent volume outside the build tree for real drafts. By default the server creates a private, disposable directory under `TMPDIR` and removes it on shutdown. An explicit `--workspace-dir` must be separate from the data directory. Neither directory may contain the other. Run a single writer per volume. Accepted revisions are durable locally before materialization and remote replication.
- **Preview** uses one loopback port per active deck, by default `--preview-port-start 3041 --preview-port-end 3050`. Use `--slidev-runner scripts/slidev-runner.mjs` to override the runner. Keep the HTTP listen port outside the preview range. Occupied ports are skipped for 15 seconds. Idle children expire after two minutes. Readiness means Slidev is listening. Native Vite HMR handles ordinary edits.
- **RustFS/S3** uses `--s3-helper scripts/s3-helper.mjs` and inherited environment variables `S3_ENDPOINT`, `CELLD_BUCKET=s3://bucket/optional-prefix`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optionally `AWS_SESSION_TOKEN`. Use HTTPS outside local tests. The helper signs individual path-style GET and conditional PUT requests under `presentations/<slug>/`. Snapshots are immutable. Updating `latest` requires the observed ETag. If histories diverge, compare them before selecting which copy to keep. The smoke test uses a loopback mock on a dynamic port, with editor and preview ports 39720–39722. It never uses live credentials.

## Reverse proxy

Local sessions trust anyone with loopback access. For a private listener behind Coolify/Traefik, use for example

```sh
target/live --listen 0.0.0.0:3040 --trust-proxy-header X-Forwarded-User \
  --public-origin https://edit.example.org \
  --preview-url-template 'https://preview-{port}.example.org/{slide}'
```

Use a dedicated identity header and a canonical origin with no path, trailing slash, credentials, query or fragment. The proxy must terminate TLS, authenticate users, strip client-supplied identity headers, set the trusted header, preserve the editor Host, and disable SSE buffering. Block direct access to the listener. All authenticated users have editor rights across decks. `PUBLIC_ORIGIN` and `PREVIEW_URL_TEMPLATE` are equivalent environment settings. The template supports `{id}`, `{port}` and `{slide}`. Route preview origins to their assigned loopback ports, rewrite the upstream Host to loopback and forward Vite HMR upgrades. Protect those origins too. Slidev is a development server and cannot sandbox untrusted projects. Blood serves plain HTTP/1.1 and SSE only. Its HTTP package pulls in TLS dependencies at lock time.

## API

Send same-origin `Origin` and the configured Host on POST. Get a session via `POST /api/sessions`, then send `Authorization: Bearer <token>` on every deck request, including streaming fetch. `POST /api/decks` takes `{id,title,op_id}`. Under `/api/p/<slug>/`, GET `snapshot`, `source`, `divergence` or `events`, and POST `commands`. SSE carries complete snapshots with exact decimal `epoch-seq` IDs. Reconnect for a fresh snapshot after overflow. `GET /healthz` is local.

Commands are externally tagged JSON. For example, acquire with `{"acquire":{"target":{"entry":{"id":"intro"}}}}`. Durable commands wrap the domain operation in `{"submit":{"generation":"…","op_id":"…","op":{…},"token":null}}`. Content edits require the lease token and version guard. See [the command decoder](pkg/web/api.blood), [operations](pkg/domain/state.blood) and [edit variants](pkg/domain/edit.blood).

Proposal authors come from the authenticated session. The required `draft.author` field may be empty and is overwritten before validation and storage. If acceptance changes a leased target, the editor updates clean fields and offers comparison for retained input.

While replication is paused, GET `divergence` returns the projected local and remote Markdown, `expected_local_rev` and the remote pointer `seen`. Review the sources, then send both observed values in `{"reconcile":{"expected_local_rev":2,"seen":{…},"keep":"remote"}}` or choose `"local"`. A 409 requires a fresh snapshot and comparison.
