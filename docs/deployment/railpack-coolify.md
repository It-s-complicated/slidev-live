# Slidev Live on Coolify

## Application

Create a single-replica application from the repository root. Select the Railpack build pack and leave the install, build and start overrides empty. The [Railpack configuration](../../railpack.json) installs the frozen pnpm dependencies with lifecycle scripts disabled. The builder verifies Blood 0.0.24 against both the release checksums and a pinned Linux x86_64 or arm64 digest. Only Node, the native server, runtime scripts, editor assets and Slidev dependencies enter the runtime. The publisher checks the copy of the original lockfile shipped alongside its script.

| Setting | Value |
| --- | --- |
| `build_pack` | `railpack` |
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

Set these in Coolify, replacing the example origins. Keep them out of build variables.

```dotenv
PUBLIC_ORIGIN=https://slides.example.org
TRUST_PROXY_HEADER=X-Forwarded-User
PREVIEW_PROXY_PORT=3041
PREVIEW_URL_TEMPLATE=https://slides-preview.example.org/{port}/{slide}
```

The editor listens on `0.0.0.0:$PORT` (default 3040). A full `LISTEN` overrides it. A public bind requires the identity header and a canonical editor origin without a trailing slash. The default deck is `welcome`. Keep `PUBLIC_VIEWERS` unset unless you intend to allow unauthenticated reads of all published decks under `/v/`.

The proxy uses `0.0.0.0:$PREVIEW_PROXY_PORT` or an explicit `PREVIEW_PROXY_LISTEN`. The template must be a canonical HTTP or HTTPS origin distinct from `PUBLIC_ORIGIN`, followed by exactly `/{port}/{slide}`. The supervisor validates it before launching either service. It enables `PREVIEW_BASE_PREFIX_PORT=1` for the loopback Slidev children. Keep `PREVIEW_PORT_START=3100` through `PREVIEW_PORT_END=3119` reserved exclusively for those children. Never expose the range.

If either service exits unexpectedly the supervisor stops the other and exits with an error. On failure, SIGTERM or SIGINT it allows 15 seconds for shutdown before sending SIGKILL to remaining service process groups.

For editor and publishing only, set `NO_PREVIEW=1`, expose just `3040` and omit the preview domain and proxy variables. Without the proxy, the entrypoint runs Blood directly. With neither proxy nor prefix enabled, local previews retain the original loopback URLs.

## Traefik

- Terminate TLS for both domains. Route `slides.example.org` to HTTP port 3040 and `slides-preview.example.org` to HTTP port 3041. Preserve the editor Host and Origin. Disable response buffering for SSE and allow long-lived event streams.
- Authenticate both routes, including WebSocket upgrades. Remove any client-supplied identity headers **before** authentication, then inject exactly one nonempty trusted header without commas or control characters. Block direct client access to the container ports. All authenticated users have editor access across decks.
- Preserve the browser's WebSocket `Origin` header. The proxy requires exactly one value matching the preview origin. The editor origin fails this check.
- Preserve the preview path, query string and WebSocket upgrade. The Node proxy maps `/3100/1` to `127.0.0.1:3100/3100/1`, rewrites Host and relays Vite HMR. Permit the editor to embed the preview origin. Exclude credentials, auth headers and query strings from access logs.
- Keep the health probe internal. Blood serves plain HTTP/1.1 and SSE. Only run trusted Slidev content.

## RustFS replication

Without `S3_ENDPOINT` the server uses local storage. For replication, create the private bucket `slidev-live-celld` if needed. In Coolify, reuse the stopped `celld` service's RustFS settings via runtime secrets. Supply `S3_ENDPOINT` (HTTPS), `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, for temporary credentials, `AWS_SESSION_TOKEN`. Never paste credentials into source, command arguments or logs.

Set **`CELLD_BUCKET=s3://slidev-live-celld/blood-live`** separately. Reserve that prefix for this application and keep it stable across redeployments. The Node helper uses path-style GET and conditional PUT under `blood-live/presentations/`. Verify those permissions and keep the original celld namespace separate.

## Verify

Check the health probe and confirm unauthenticated access to both domains is denied. Sign in, open two decks, acquire a lease and edit one. Confirm each preview has its own port prefix and the edited deck updates over a WebSocket on the preview domain. Publish Ready and open the pinned link.

Redeploy and verify stop-before-start in the deployment log and Docker events. Confirm the old container exited and released both listeners before the replacement started, with no overlapping access to either volume. Verify the pinned link still works after redeployment.
