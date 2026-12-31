# Slidev Live on Coolify

## Choose a deployment method

### Prebuilt GHCR image (`BLOOD_CPU=generic`)

Use this path on **x86-64-v2** hosts such as the Intel Celeron J4105. The Linux x86_64 Blood 0.0.28 compiler requires x86-64-v3. The [image workflow](../../.github/workflows/build-image.yml) runs the compiler on GitHub Actions and the [Dockerfile](../../Dockerfile) targets a generic CPU for the native server. The runtime image excludes the compiler. Building the Dockerfile on the J4105 itself would still require running the compiler there.

1. In Coolify, create a **Docker Image** application and enter `ghcr.io/it-s-complicated/slidev-live:main` (Linux amd64). Leave the start command empty. The workflow skips pushes and pull requests that change only `docs/**` or Markdown files. Markdown decks in `apps/structured-poc/fixtures/` still trigger a build. Other pushes to `main` and manual runs on `main` publish the tested image as `main`, `latest` and `sha-<short>`. Manual runs on other refs publish only the SHA tag. Pull requests only build and test. Use the SHA tag to select a specific build.
2. For a private package, open **Servers → your server → Registries → Log in**, select **GHCR** (`ghcr.io`) and use a GitHub username with package access and a classic personal access token scoped to `read:packages`. Check the login before deploying. Alternatively, make the GHCR package public for anonymous pulls. See [Coolify registry logins](https://coolify.io/docs/applications/builds/docker-registries) and [GitHub Container Registry authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
3. Use the [shared application settings](#application) below. When migrating, stop the old app before attaching the same two volumes. Keep **Consistent Container Name** enabled and carry over both [Traefik routes](#traefik). For a private homelab with RustFS, copy the [ad-hoc runtime settings](#ad-hoc-experiment-mode), including `ADHOC_USERS=1`, both origins and the existing RustFS secrets and bucket prefix.

### Railpack

On x86-64-v3 or supported arm64 builders, create an application from the repository root. Select the **Railpack** build pack and leave the install, build and start overrides empty. The [Railpack configuration](../../railpack.json) installs the frozen pnpm dependencies with lifecycle scripts disabled. The builder verifies Blood 0.0.28 against both the release checksums and a pinned Linux x86_64 or arm64 digest. Only Node, the native server, runtime scripts, editor assets and Slidev dependencies enter the runtime. The publisher checks the copy of the original lockfile shipped alongside its script.

## Application

Use one replica with either deployment method.

| Setting | Value |
| --- | --- |
| `ports_exposes` | `3040,3041` on the private proxy network |
| Health check | `GET /healthz` on port `3040`, expect HTTP 200 |
| Persistent mounts | Separate private volumes at `/data/authority` and `/data/artifacts` |
| **Consistent Container Name** | **Required**. Select **Consistent name (no rolling updates)** |
| `stop_grace_period` | `60s` |
| Restart policy | `restart: unless-stopped` (Coolify Railpack default) |

Enable **Consistent Container Name** before the first deployment. A single replica still allows a [rolling update](https://coolify.io/docs/applications/deployments/rolling-updates) to overlap two containers. The fixed name forces Coolify to stop the old container before starting its replacement. Allow for downtime. Never let two instances open the authority SQLite database or artifact volume concurrently, including during rollbacks or preview deployments.

Set the supported stop grace period to 60 seconds. Coolify's [Custom Docker Options](https://coolify.io/docs/applications/builds/custom-docker-options) exclude `--restart`. If `on-failure:5` is mandatory, deploy with Docker Compose and set `restart: "on-failure:5"` on the service. Compose can build the image from a Dockerfile. The restart policy belongs to the container runtime.

Keep the volumes writable and exclusive to one instance. Back up both volumes. Leave the workspace disposable and keep scratch space on disk under `/var/tmp`, outside the application and persistent volumes. An explicit `WORKSPACE_DIR` must also be separate. Avoid overlapping data, artifact and workspace paths, including via symlinks.

## Runtime variables

Choose exactly one access mode. Set runtime variables in Coolify and replace the example origins. A bind to `0.0.0.0` requires a canonical `PUBLIC_ORIGIN` with no trailing slash and either `TRUST_PROXY_HEADER` or `ADHOC_USERS=1`. Setting both stops startup. The editor checks Host against this origin and requires the same Origin on every POST.

### Proxy authentication

Use this mode with an authenticating reverse proxy on both domains. Leave `ADHOC_USERS` unset. Users see their verified identity and cannot change it in the editor.

```dotenv
PUBLIC_ORIGIN=https://slides.example.org
TRUST_PROXY_HEADER=X-Forwarded-User
PREVIEW_PROXY_PORT=3041
PREVIEW_URL_TEMPLATE=https://slides-preview.example.org/{port}/{slide}
```

Keep `PUBLIC_VIEWERS` unset unless you intend to allow unauthenticated reads of all published decks under `/v/`.

### Ad-hoc experiment mode

**Private homelab or VPN only. Never expose this mode to the public internet.** Restrict both domains and the container ports to trusted people. Anyone who can reach the app can choose any name, read and edit all decks, run previews and publish. Names provide attribution only. Viewer links are also unauthenticated. Leave `TRUST_PROXY_HEADER` unset.

For the two-domain setup with RustFS, set the following runtime variables. Supply the endpoint and keys through Coolify runtime secrets. The homelab uses shared team variables that are independent of the retired celld service. Use the signing region configured for your RustFS instance.

```dotenv
ADHOC_USERS=1
PUBLIC_ORIGIN=https://slides.example.org
PREVIEW_PROXY_PORT=3041
PREVIEW_URL_TEMPLATE=https://slides-preview.example.org/{port}/{slide}
S3_ENDPOINT=<existing HTTPS RustFS endpoint>
AWS_REGION=<existing region>
AWS_ACCESS_KEY_ID=<existing access key ID>
AWS_SECRET_ACCESS_KEY=<existing secret access key>
CELLD_BUCKET=s3://slidev-live/blood-live
```

Add `AWS_SESSION_TOKEN` only for temporary credentials. For local storage alone omit the five storage variables. The 64 most recently chosen names live in `/data/authority/users.json` on the volume and are never replicated to RustFS.

### Shared listener settings

The editor listens on `0.0.0.0:$PORT` (default 3040). A full `LISTEN` overrides it. The default deck is `welcome`.

The proxy uses `0.0.0.0:$PREVIEW_PROXY_PORT` or an explicit `PREVIEW_PROXY_LISTEN`. The template must be a canonical HTTP or HTTPS origin distinct from `PUBLIC_ORIGIN`, followed by exactly `/{port}/{slide}`. The supervisor validates it before launching either service. It enables `PREVIEW_BASE_PREFIX_PORT=1` for the loopback Slidev children. Keep `PREVIEW_PORT_START=3100` through `PREVIEW_PORT_END=3119` reserved exclusively for those children. Never expose the range.

If either service exits unexpectedly the supervisor sends SIGTERM to the other and exits with an error. On SIGTERM or SIGINT it forwards the received signal to both running service leaders. It waits up to 15 seconds (default, configurable via `SUPERVISOR_SHUTDOWN_MS`) for services still running before sending SIGKILL to their remaining process groups; once a service leader exits, any remaining process groups in its session are reaped with SIGKILL immediately.

### Measuring an idle deck

For a supervised Linux deployment with a private cgroup v2 mount, set the runtime variable `RESOURCE_LOG_SECONDS=10` during diagnostics. The default is off. Values from 5 to 3600 set the sample interval. Set it back to `0` and restart after measuring. The supervisor writes aggregate `live-resources` JSON to stderr without accessing decks. A missing counter reads as `null`.

- Divide the change in `cpu_usec` by the change in `uptime_ms` and by 1000 to get mean CPU cores within one supervisor run. `memory_bytes` and the cgroup high-water mark `peak_bytes` include cache. Check `anon_bytes`, `file_bytes` and cumulative `oom_kills` separately.
- `previews` and `builds` count live default Slidev runners and build processes. `db_fds` counts open `.db` descriptors in the native server. Short jobs can finish between samples.
- Record a quiet baseline first. The counters cover all decks. Open two editors on a new test deck and expect one additional preview. Close both and allow two minutes plus a sample interval for shutdown. Unfinished uploads can delay database closure. Avoid editor snapshots and event streams during the wait. Published viewer requests can continue. Reopen the deck and verify the accepted revision, then check the preview returns.

For editor and publishing only, set `NO_PREVIEW=1`, expose just `3040` and omit the preview domain and proxy variables. Without the proxy, the entrypoint runs Blood directly. With neither proxy nor prefix enabled, local previews retain the original loopback URLs.

## Traefik

- Terminate TLS for both domains. Route `slides.example.org` to HTTP port 3040 and `slides-preview.example.org` to HTTP port 3041. Preserve the editor Host and Origin. Disable response buffering for SSE and allow long-lived event streams.
- Keep each Traefik router's `service` label paired with the corresponding service's `loadbalancer.server.port` label. For example, with services named `editor` and `preview`, set `traefik.http.services.editor.loadbalancer.server.port=3040` and `traefik.http.services.preview.loadbalancer.server.port=3041`. Reuse the existing router rules, TLS and middleware labels when switching build packs.
- In proxy authentication mode, authenticate both routes, including WebSocket upgrades. Remove any client-supplied identity headers **before** authentication, then inject exactly one nonempty trusted header without commas or control characters. Block direct client access to the container ports. All authenticated users have editor access across decks.
- Preserve the browser's WebSocket `Origin` header. The proxy requires exactly one value matching the preview origin. The editor origin fails this check.
- Preserve the preview path, query string and WebSocket upgrade. Keep `PREVIEW_URL_TEMPLATE` as configured above. The server adds the deck ID to the path. The editor fills in the slide number. The proxy maps `/3100/welcome/1` to `127.0.0.1:3100/3100/welcome/1`, rewrites Host and relays Vite HMR. A reassigned port rejects links for its previous deck. Refresh open editors after upgrading from port-only preview URLs. Permit the editor to embed the preview origin. Exclude credentials, auth headers and query strings from access logs.
- Keep the health probe internal. Blood serves plain HTTP/1.1 and SSE. Only run trusted Slidev content.

## RustFS replication

Without `S3_ENDPOINT` the server uses local storage. For replication, provision a private bucket first and configure the [storage variables](#ad-hoc-experiment-mode) in either access mode. The server does not create buckets. Never paste credentials into source, command arguments or logs.

The homelab uses **`CELLD_BUCKET=s3://slidev-live/blood-live`**. Blood reads this setting directly. Keep each installation's existing bucket and prefix stable across redeployments. Changing the URI alone does not migrate objects. Give test deployments separate storage.

The Node helper uses path-style GET and conditional PUT under `blood-live/presentations/`. The application key must be able to read and write this prefix and receive a missing-key response for absent objects. If the editor shows **Remote · Offline**, check the `s3-helper` log entries.

- `404 NoSuchBucket` means the target bucket is missing. Check the endpoint and bucket name.
- `403 AccessDenied` on `get_latest` means the service refused the pointer read. Check the application key's access to the prefix, including the response for a missing object. Avoid overwriting a pointer that the application cannot read.

After restoring access, save a new revision in a test deck. Check that **Remote · Synced** reaches that revision, publish it and open its pinned link. This checks new writes. A healthy `/healthz` response alone does not establish that replication or publishing works.

**Verify existing data separately.** The server stores its last confirmed revision locally. An unedited deck can still show **Synced** if the bucket was lost, emptied or changed. Keep both volumes and their backups. Verify each deck’s `latest` pointer, matching snapshot and published objects in RustFS.

For a recovery drill, use a separate copy of the objects with empty local volumes in isolation. Open each deck in the editor and compare the restored draft and presenter notes with a known revision. Open older pinned links separately to check the published slides and their assets. Never attach a second writer to the live data.

## Verify

Check the health probe. In proxy mode, confirm unauthenticated access to both domains is denied, then sign in. In ad-hoc mode, verify both domains are unreachable outside your private network. Open the same deck in two tabs and select different names with **User → Switch**. Confirm that acquiring a lease in one tab shows the chosen name in the other.

Open two test decks, acquire a lease and edit one. Confirm each preview has its own port prefix and the edited deck updates over a WebSocket on the preview domain. Use **Publish Ready** and save the pinned link. Publish a second change and check that the share link advances while the first pin still renders the original content.

Close both editors and keep the viewer open. Follow the [idle measurement procedure](#measuring-an-idle-deck) to check that the workers stop. Reload the viewer before reopening the editors. Check the accepted revision, notes and published links after the preview restarts.

Redeploy and verify stop-before-start in the deployment log and Docker events. Confirm the old container exited and released both listeners before the replacement started, with no overlapping access to either volume. Verify the pinned link still works after redeployment.
