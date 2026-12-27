# celld on our Coolify server

Status: **bucket listing, celld readiness, and smoke Worker health are available again** after the user reports deleting **29,123 approved noncurrent versions through S3 APIs**. Independent read-only checks returned HTTP **200** for all three; unfiltered listing returned 24 objects without truncation. The previous full-bucket **503 SlowDownRead** and metadata errors no longer block these checks. The user confirms bucket versioning is now disabled. RustFS is user-reported as native **1.0.4** in **Proxmox LXC CT 110**; post-restart terminal output now confirms celld **0.6.3**, public port **8080**, internal port **8081**, and advertised address **`celld:8081`**. Its image digest and effective mount/shutdown settings still need capture. See the [baseline capture](#partial-deployment-baseline) and [RustFS handoff](#rustfs-connection-handoff). Earlier smoke and normal-restart checks passed on 2026-10-28; cell writes, complete data integrity, and recovery were not revalidated after cleanup. Abrupt-crash/fresh-volume recovery, WebSockets, and the Slidev runtime remain unverified.

## Feasibility and proposed layout

**Yes: celld can provide the presentation-object part of this architecture on our server.** It documents SQLite-backed cells, transactions, alarms, WebSockets, durability gates, and recovery. We still implement the edit protocol, authorization, operation deduplication, source materializer, runner management, and ready-publication workflow. [celld Durable Objects](https://celld.dev/docs/services/durable-objects/)

Proposed initial layout:

| Part | Runs where | Responsibility |
| --- | --- | --- |
| Application UI/API | Ordinary Node application under Coolify | Accounts, library, AI controls, authenticated preview gateway, and live application views. |
| celld node | Separate Coolify container | Runs our trusted Worker gateway and one cell per presentation; accepts and persists source changes. |
| Fleet bucket | Separately hosted RustFS trial; basic integration passed, full recovery validation pending | celld deployments, ownership records, durable SQLite replication/recovery data. |
| Node session runner | Separate managed service and appropriate per-session isolation | Restores accepted project source, materializes `slides.md` and other files, starts Slidev, exposes preview HTTP/HMR through the gateway. |
| Assets/build artifacts | Application object storage | Immutable assets, frozen revisions, successful ready builds; distinct namespaces from celld internals. |

The runner's files remain reconstructible projections of the cell's accepted draft. SvelteKit live queries or TanStack DB can expose status without becoming a second source authority. This preserves the [current source-editing model](../initial-ideas.md).

The UI need not run inside celld. Node services can call our application-level HTTP/WebSocket gateway, whose Worker uses object bindings. This bridge is our implementation work, not a direct Node Durable Object binding. celld's Node compatibility is partial; deploying a framework's Cloudflare output needs verification with the exact build. A normal Node framework deployment avoids making that compatibility a prerequisite. [celld Workers](https://celld.dev/docs/services/workers/), [compatibility boundaries](https://celld.dev/docs/cloudflare-compat/)

## Concrete Coolify deployment path

There is an official `ghcr.io/denoland/celld` image for Linux amd64 and arm64. Its release workflow publishes version and commit tags; pin a tested version/digest. We do not need to compile celld ourselves. The official example mounts `/var/lib/celld` and sets `CELLD_WATCH=/var/lib/celld/state`. Use a persistent volume per node, not a shared writable runtime directory. [Official container instructions](https://github.com/denoland/celld#container), [release workflow](https://github.com/denoland/celld/blob/main/.github/workflows/release.yml)

Coolify supports Docker images, Dockerfiles, and Compose. A version-controlled Compose resource can express the services and networks together; separate application resources can also work. Coolify also provides a celld service template; its default advertised port requires correction as described below. [Coolify Compose](https://coolify.io/docs/applications/builds/docker-compose), [Dockerfile deployments](https://coolify.io/docs/applications/builds/dockerfile)

Baseline configuration and remaining operational checks:

| Setting | Verified requirement and proposed treatment |
| --- | --- |
| Bucket configuration | Supply `CELLD_BUCKET`, and for S3-compatible storage its endpoint/region and credentials through runtime secrets. Do not put credentials into image layers. |
| Public application listener | celld's example uses `--listen 0.0.0.0:8080`. Route only this listener through the Coolify TLS proxy, or reach it privately from the app gateway. |
| Internal listener and advertised address | An explicit internal listener is required with a non-loopback public listener. `--advertise` must route to that internal listener. Use a dedicated trusted network and a genuinely reachable, node-specific address; the exact Docker DNS/port arrangement must be tested. Never publish this listener as an application domain or public host port. |
| Readiness | Use `/.well-known/celld/health`, not an assumed `/health`. The latter belongs to our Worker. |
| Local storage | Mount the documented runtime path persistently. It does not replace the fleet bucket or independently provide a backup. |
| Shutdown | Deliver SIGTERM and allow more than celld's configured shutdown bound. With its documented 40-second default, a 60-second stop grace is a reasonable starting proposal, subject to testing. |

The listener separation and readiness path are documented security requirements: celld does not terminate TLS, and its internal operator API is not publicly authenticated. [celld security](https://celld.dev/docs/security/)

The stock image installs CA certificates but no curl/wget. Coolify's HTTP health checks require one inside the container. A small derivative image can add the health client/check while reusing the official binary; this does not require a source build. [Official Dockerfile](https://github.com/denoland/celld/blob/main/Dockerfile), [Coolify health checks](https://coolify.io/docs/applications/configuration/health-checks)

Coolify's default stop grace is 30 seconds, below the celld default above. Compose also does not use Coolify's application-level rolling-update sequence. Configure and test the actual replacement procedure; do not assume an image redeploy preserves connections or means zero downtime. [celld shutdown procedure](https://celld.dev/docs/#shut-down-and-roll-out-a-node), [Coolify rolling updates and shutdown](https://coolify.io/docs/applications/deployments/rolling-updates)

### Partial deployment baseline

The user supplied Compose settings followed by `celld --version` and filtered environment output from the running container's terminal. The table records those **pre-change** observations, user-reported rather than independently inspected by the agent. Docker image identity, effective mounts, and lifecycle settings remain unconfirmed. The subsequent reported correction/restart and failed public checks are recorded below.

| Setting | Supplied Compose | Reported running container |
| --- | --- | --- |
| Image/version | `ghcr.io/denoland/celld:${CELLD_VERSION:-latest}`. | Binary reports **`celld 0.6.3`**. Saved `CELLD_VERSION` and image digest not yet supplied. |
| Public listener | Literal `CELLD_ADDR=0.0.0.0:8080`. | `CELLD_ADDR=0.0.0.0:8080`. |
| Advertised address | Literal `CELLD_ADVERTISE=celld:8080`. | **`CELLD_ADVERTISE=celld:8080`**, pointing at the public listener rather than the internal listener. The user subsequently applied the correction and restarted; post-restart terminal output now confirms **`CELLD_ADVERTISE=celld:8081`**. |
| Internal listener | `CELLD_INTERNAL_ADDR` not shown. | `CELLD_INTERNAL_ADDR=0.0.0.0:8081`. |
| Local storage | Named-volume mapping `celld-data:/var/lib/celld`; `CELLD_WATCH=/var/lib/celld/state`. | `CELLD_WATCH=/var/lib/celld/state`; actual Docker volume name/driver and mount still need inspection. |
| Lifecycle and exposure | No `stop_grace_period`, `stop_signal`, `restart`, `healthcheck`, or host-port mappings shown. | Coolify/image-generated settings have not been inspected. |
| Durability | `CELLD_DURABILITY` not shown. | Not present in the filtered environment output; effective runtime defaults/arguments not inspected. |
| Storage connection | Bucket and AWS credential variables are required; endpoint/session token default to empty, and region defaults to `us-east-1`. | Effective values and credential contents are not recorded here. |

Upstream source cross-check confirms this is a template mismatch, not a user-selected wrong port: the [official Coolify template](https://github.com/coollabsio/coolify/blob/main/templates/compose/celld.yaml) itself advertises `celld:8080` and omits `CELLD_INTERNAL_ADDR`. The [celld 0.6.3 CLI](https://github.com/denoland/celld/blob/v0.6.3/crates/celld/main/cli.rs#L224-L241) requires an explicit internal listener and states that the public Worker listener is not reused for peers. The [listener contract](https://celld.dev/docs/security/#separate-the-listeners) requires the advertised address to reach the internal listener. Hostname/translated-port reachability is not verified at startup, so an explicitly configured internal listener can allow startup while the advertised address remains wrong. The template's historical rationale has not been investigated.

The pre-change terminal output established that the earlier handoff's `celld:8081` was not the actual advertised address at that point. The prior passing smoke and normal-restart tests did not establish correctness of this internal route. The user now reports updating the literal advertised address in Compose and restarting celld; the agent did not perform the server change.

**Post-restart checks:** the agent's read-only readiness helper returned HTTP **404** for `/.well-known/celld/health`; an independent GET of `/health` also returned **404**. Follow-up classification found `text/plain; charset=utf-8` responses whose trimmed body was exactly `404 page not found` for both paths. The body alone did not identify the cause. The smoke Worker's own unknown-route body is `Not found`, not this text.

**Startup failure from supplied logs, 2026-10-28 14:29–14:31 UTC:** repeated startup attempts initialize the host runtime, retry an S3 list request twice, and exit with `bucket unavailable or inaccessible: s3://slidev-live-celld`. The configured S3 endpoint returns HTTP **503** for bucket listing. Coolify shows the service as degraded and its container terminal is unavailable. This establishes a storage-access startup blocker, not a missing internal-listener variable or proof that the advertised-port correction failed. The underlying source of the storage endpoint's 503 remains unknown.

**Read-only follow-up from the agent's network:** RustFS `/health` and an authenticated S3 bucket list restricted to the probe prefix with `max-keys=1` initially returned HTTP **200**. A subsequent celld readiness check still returned **404**, so another Worker-health recheck was skipped. Crucially, a later comparison reproduced HTTP **503**, S3 code **`SlowDownRead`**, for the full `?list-type=2` request used by celld startup, while the scoped probe-prefix request still returned **200**. The earlier narrow check did not establish full-bucket readability; this failure is reproducible outside the Coolify network path. `GetBucketVersioning` returned **403 AccessDenied** with the configured application credential, so bucket versioning status is unknown. No storage objects, counter values, or Worker deployments were changed by these diagnostics.

**Availability after approved cleanup:** the user reports deleting **29,123 approved noncurrent versions through S3 APIs**, with Coolify subsequently showing **Running**. The agent then checked the unfiltered `?list-type=2` request: HTTP **200**, 24 current listing entries, `IsTruncated=false`. celld public readiness returned **200** with `ok=true`, and Worker `/health` returned **200** with `ok=true` and `service=slidev-live-smoke` after following its redirect. The first Worker check disallowed redirects and failed; the public, unauthenticated follow-up verified the expected response. No counter writes, storage cleanup, bucket recreation, volume changes, or Worker publication were performed by the agent. This confirms availability, not equality of all pre/post-cleanup object contents or crash recovery. The user subsequently confirms bucket versioning is now disabled; the exact S3 configuration was not independently read with the scoped application credential.

**Post-restart runtime confirmation (user-reported container terminal):** binary **`celld 0.6.3`**, with:

```dotenv
CELLD_INTERNAL_ADDR=0.0.0.0:8081
CELLD_ADDR=0.0.0.0:8080
CELLD_ADVERTISE=celld:8081
CELLD_WATCH=/var/lib/celld/state
```

`CELLD_DURABILITY` was not present in the filtered output; runtime arguments/defaults remain uninspected. The reported listener configuration now matches the target separation. Docker DNS/private-listener reachability has not been independently peer-tested. The source image expression can still fall back to `latest`; observing binary 0.6.3 does not pin its image. The remaining image/lifecycle inventory is [after-experiment work](https://github.com/It-s-complicated/slidev-live/blob/fbcdb399efd174c3fc508a3f2744ea2c59e07bf0/README.md#after-the-experiment), not a prerequisite for the WebSocket PoC. Keep the current runtime versions stable during the experiment. RustFS binary/service/storage capture remains pending; it is a native Proxmox LXC installation, not a RustFS container image.

## Bucket, latency, and recovery

Coolify's **S3 Storage** settings register an existing bucket for backups; they do not provision an object-storage server. Its connection check lists objects, which does not certify celld's conditional-write requirements. Host/configure the S3 service separately and test it with celld. [Coolify S3 storage](https://coolify.io/docs/core/s3-storage/overview)

celld's production node needs a suitable bucket even with one node. Its built-in local object store belongs to `celld dev`; a separately hosted homelab S3 endpoint is a different deployment. In single-node operation, both `CELLD_DURABILITY=bucket` and the default `fleet` posture wait for bucket durability before acknowledging writes. Consequently, bucket latency is on the saved-acknowledgement path. Local optimistic typing can remain immediate, while the UI shows pending versus saved state. Short edit batching may help, but must be measured. [celld deployment and durability](https://celld.dev/docs/)

The bucket must provide correct conditional writes, ranged reads, and read-after-write consistency. celld reports that MinIO community passes its probe but is not production qualified. Hetzner Object Storage, B2, and DigitalOcean Spaces are explicitly unsuitable for the required conditions. [celld guarantees and storage test](https://celld.dev/docs/guarantees/)

**MinIO community is not the default for a new deployment:** its official repository was archived on April 25, 2026 and states it is no longer maintained. Historical binary releases are unmaintained; the README points users toward AIStor offerings. celld's MinIO probe evidence does not resolve that maintenance issue. Choose a maintained self-hosted candidate and validate the actual release's conditional writes, range/read-after-write behavior, and crash recovery; a successful startup probe alone does not establish durability. RustFS is the selected, separately provisioned trial; its tested behavior and recovery limits are recorded below. [MinIO repository status](https://github.com/minio/minio)

Local SQLite files are the active working storage; celld replicates recovery information into the bucket. Preserve local state across container replacement and let celld perform its recovery, rather than copying live SQLite files between nodes. Do not modify celld's reserved bucket prefixes. A backup/restore plan must cover this protocol's state and our separate assets/revisions. [celld storage/recovery contract](https://celld.dev/docs/guarantees/), [Coolify persistent storage](https://coolify.io/docs/applications/configuration/persistent-storage)

For the preferred homelab bucket, preserve its data on persistent storage and test independent backups/restores. A celld volume and S3 volume on one server can both be lost with that host. Two celld containers there do not create independent fault domains; peer acknowledgement does not protect against losing both disks before bucket replication. A separate homelab storage machine can improve that boundary, while service remains unavailable until the Coolify compute recovers. Exact protection depends on the chosen storage and backup topology.

## RustFS connection handoff

The user reports RustFS **1.0.4** installed via Proxmox community-scripts in **LXC CT 110**, separate from Coolify. This is a native service, not a Docker image: capture the installed binary checksum, systemd unit, non-secret runtime settings, actual data mounts/filesystem, and backup coverage rather than a RustFS image digest. The installed script revision is not yet known.

The [current community-script recipe](https://github.com/community-scripts/ProxmoxVE/blob/main/install/rustfs-install.sh) installs `/opt/rustfs/rustfs`, creates `rustfs.service`, reads `/etc/default/rustfs`, defaults `RUSTFS_VOLUMES` to `/opt/rustfs_data/data`, and writes file logs under `/opt/rustfs_data/logs/`. These are upstream recipe defaults, not independently inspected installed paths. **Do not paste `/etc/default/rustfs` wholesale: it also contains access/secret keys.**

User-reported diagnostics: service active for about 15 hours with zero restarts; health/readiness pass; 18 GB free; no current memory pressure or OOM kills. During the incident, bucket `slidev-live-celld` repeatedly failed to list with **503**, with logs reporting **`metacache stream corrupt`** and **`ErasureReadQuorum`**. The later approved noncurrent-version cleanup restored the independently checked full-bucket listing and public celld/Worker health. These errors can reflect unreadable metadata and do not alone prove a physical disk failure. Reported `GetBucketPolicyStatus: AccessDenied` and console-root HTTP **403** are additional symptoms, not proof that credentials explain the metadata/listing failure.

A [known RustFS report](https://github.com/rustfs/rustfs/issues/8623) describes full-bucket **503 SlowDownRead** when legitimate `xl.meta` records exceed a metacache decoder's **16 MiB** limit. This remains a candidate mechanism, not an independently confirmed byte-limit diagnosis: the reported cleanup restored availability, but the complete length/limit or decode detail was not supplied here. The configured application credential could not inspect bucket versioning; the user now confirms it is disabled. celld does not require S3 bucket versioning; suspending it does not itself remove existing versions. Preserve a backup covering the actual data mounts before any repair or upgrade; do not delete internal metadata/caches or recreate the bucket based on this summary. Proxmox bind mounts may require separate backup coverage.

Connection settings and credentials remain in ignored `.env`; access uses the homelab/VPN network. Current read-only availability checks are recorded above; earlier write/concurrency and normal-restart results are recorded below and were not repeated after cleanup. RustFS uses port 9000 for its S3 API and 9001 for its console in the recipe; client configuration uses the API endpoint. [URL addressing](https://docs.rustfs.com/en/integration/virtual)

Create a scoped service credential with list/read/write/delete access for the dedicated fleet bucket and provide it through deployment secrets as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Configure `S3_ENDPOINT`, `AWS_REGION`, and `CELLD_BUCKET` alongside them. Credentials should not appear in chat, committed configuration, or research notes. RustFS's client example uses `us-east-1`; confirm the signing region used by the actual installation. [Credential guidance](https://docs.rustfs.com/en/operations/credentials), [S3 client configuration](https://docs.rustfs.com/en/developer/examples/aws-cli), [celld storage configuration](https://celld.dev/docs/#configure-object-storage)

### Reported verification result, 2026-10-27

The user ran [the storage verifier](../../scripts/verify-storage.mjs) from their normal terminal using the local environment file and supplied its output. All checks passed: health (200), authenticated bucket access/listing (200), conditional create/read (200), read-after-write content equality, exact ranged bytes (206), rejection of duplicate create and stale-ETag update (412), acceptance of a matching-ETag update (200), preservation of current contents after rejected writes, and deletion (204) immediately visible as absent (404). The temporary test object was deleted.

This verifies endpoint access, credentials, permissions for the tested operations, and sequential storage semantics from the user's test environment. The agent's sandbox did not make the live requests. These initial storage-only checks did not test concurrent conditional-write atomicity, multipart permissions/uploads, crash recovery, or the celld runtime. Subsequent sections record the passing celld integration and normal-restart checks; concurrent storage CAS atomicity, multipart behavior, and crash/fresh-volume recovery remain untested. No credentials or endpoint values are recorded here.

## Celld readiness smoke check

**Passed on 2026-10-28 (Europe/Berlin).** The user published the [smoke Worker](../../apps/celld-smoke/README.md), corrected the Coolify listener/proxy settings, and supplied a complete passing `--verify` result:

- Node readiness returned HTTP 200 with `ok: true`; the Worker health route also passed.
- An unauthenticated write was rejected.
- The isolated SQLite-backed counter reset successfully.
- Eight concurrent increments returned the values 1 through 8 exactly once each, and a subsequent read returned 8.
- The counter reset to zero after the check. The Worker and its small test cell remain deployed.

Independent agent requests to `/.well-known/celld/health` and `/health` subsequently returned HTTP 200, respectively `{"ok":true}` and `{"ok":true,"service":"slidev-live-smoke"}`. The authenticated cell/concurrency result is user-reported; the independent requests checked public readiness and Worker routing only. This establishes basic celld/RustFS integration for the smoke workload. It does not establish crash/fresh-volume recovery, multi-node behavior, WebSocket upgrades, collaborative edit conflict handling, or Slidev execution. The separate normal-restart result is recorded below.

The previous handoff recorded the following corrected listener settings and an explicit Coolify domain target of **8080**. The later [container-terminal capture](#partial-deployment-baseline) reports advertised port **8080**, not the **8081** shown below; do not treat this block as verified current runtime configuration:

```dotenv
CELLD_BUCKET=s3://slidev-live-celld
CELLD_ADDR=0.0.0.0:8080
CELLD_INTERNAL_ADDR=0.0.0.0:8081
CELLD_ADVERTISE=celld:8081
```

Keep internal port 8081 private to trusted Docker peers, without a public domain or host-port mapping. A bare `CELLD_BUCKET=slidev-live-celld` also works: celld's parser defaults a scheme-less spec to S3. [Listener contract](https://celld.dev/docs/security/#separate-the-listeners), [Bucket parser](https://github.com/denoland/celld/blob/main/crates/celld/bucket.rs#L267-L302)

The official Coolify template inspected during troubleshooting hardcodes `CELLD_ADVERTISE=celld:8080`; Coolify labels that entry “Defined in Compose.” Change literal values through **Edit Compose File**, with one environment entry per key. If a key uses a Compose fallback, an existing saved environment value wins over that fallback; the user's internal bind initially remained `127.0.0.1:8081` until explicitly updated. A Coolify domain port/suffix selects the backend container port; clients still use ordinary HTTPS port 443. The successful check followed several configuration corrections, so it does not isolate which correction removed the earlier proxy 502. [Official template](https://github.com/coollabsio/coolify/blob/main/templates/compose/celld.yaml), [Compose environment values](https://coolify.io/docs/applications/builds/docker-compose#environment-variables), [Domain target ports](https://coolify.io/docs/core/networking/domains#route-to-a-port-or-path)

A newly provisioned celld fleet also needs its first Worker deployment. The earlier `awaiting_initial_deployment` log was an informational wait for that application pointer; a container redeploy alone does not publish Worker code. Current startup code validates/probes storage before that wait and starts its HTTP accept loop afterwards. The installed CLI was 0.6.3, with esbuild 0.28.2 used for bundling; subsequent container-terminal output reports the running binary as **0.6.3**, while the exact image digest remains unconfirmed. [Startup sequence](https://github.com/denoland/celld/blob/main/crates/celld/main.rs), [Initial deployment wait](https://github.com/denoland/celld/blob/main/crates/celld/fleet.rs#L661-L686)

Repeat the smoke check without publishing a replacement:

```sh
mise exec -- node scripts/bootstrap-celld.mjs --verify
```

Keep the generated token under ignored `.celld/smoke/` to repeat authenticated checks. The helper's failure reporting now includes the last HTTP status or a sanitized network error; five local authorization, SQLite, preflight, and readiness-diagnostic checks passed. The [read-only readiness helper](../../scripts/verify-celld.mjs) remains available when only endpoint health is needed. The normal-restart acceptance check below has also passed.

### Normal container restart check

**Passed on 2026-10-28 (Europe/Berlin).** The agent ran `--prepare-restart` against the existing deployed Worker, incremented the isolated counter from 0 to **1**, received the acknowledged value, and read it back. The expected value was saved locally under ignored `.celld/smoke/`. Read-only fleet metadata recorded the node session before the restart.

The user then restarted only celld through Coolify, preserving the existing volume and bucket. A second read-only fleet check observed a different node session ID. The agent's `--check-restart` returned readiness/Worker health success, read **1** from the same cell before any reset, and then reset the counter and confirmed **0**. No Worker code was republished.

Repeat using the [documented two-step procedure](../../apps/celld-smoke/README.md#normal-container-restart-check). Do not run the ordinary `--verify` between preparation and checking, because it resets the test counter. The restart check records a mismatch and preserves the counter rather than masking failure with cleanup. Nine local checks passed, covering the existing smoke behavior and the restart controller's saved expectation, failure preservation, cleanup order, and target validation.

This verifies an acknowledged value survives a normal runtime restart with its existing storage. The test did not remove local SQLite state or prove reconstruction from RustFS alone. Abrupt termination, fresh-volume recovery, host loss, WebSockets, and Slidev remain separate acceptance work.

## Two deployment lifecycles, and the Slidev boundary

Changing the celld runtime image is a Coolify/container operation. Publishing our Worker/cell code is a separate `celld deploy` operation against the fleet bucket; Worker builds need `esbuild`. Running nodes observe deployments without requiring a container restart. Put this explicit publish step in the release pipeline and keep protocol/schema compatibility across adjacent app releases. Restarting an unchanged runtime container is not a substitute for publishing application code. [Application deployment lifecycle](https://celld.dev/docs/#deploy-an-application)

Give previews/staging separate fleet bucket prefixes; never let a Coolify pull-request deployment update production's `deploy/current.json`. Keep production Worker script and class identities stable: script renames change deterministic cell IDs, and class-rename migrations are unsupported. [Deployment and bucket prefixes](https://celld.dev/docs/), [cell identity](https://celld.dev/docs/services/durable-objects/#identity-and-addressing)

celld Containers is experimental, but running celld on the Coolify server does not rule it out. A containerized celld can use the host Docker socket to manage sibling session containers. Its serving runtime uses the Engine API directly; the Docker/Podman CLI is needed where `celld deploy` builds and publishes images. Network fencing uses a separate host-network helper with `NET_ADMIN`. [celld Containers](https://celld.dev/docs/services/containers/), [Engine client](https://github.com/denoland/celld/blob/main/crates/celld/docker.rs), [container implementation](https://github.com/denoland/celld/blob/main/crates/celld/container.rs)

Socket access alone is insufficient: on Linux, celld reaches session containers by their bridge IPs, while Docker bridge isolation and celld's own fencing restrict inter-container traffic. Our proposed deployment is celld with `network_mode: host` through a Coolify Raw Compose application, or as a host service on the same server. Raw mode avoids relying on Coolify-generated networks and requires us to own the proxy configuration. Configure the proxy's route to its host listener explicitly, keep the internal listener private, and test the actual networking before treating this as working. This is a source-based deployment proposal, not a tested Coolify recipe. [Docker bridge behavior](https://docs.docker.com/engine/network/drivers/bridge/), [Coolify Raw Compose](https://coolify.io/docs/applications/builds/docker-compose#raw-compose-deployment-for-an-application)

The [runtime comparison](./celld-slidev-runtime.md) records the details, including the supported Cloudflare Sandbox SDK for file and process management. Dynamic Workers do not provide the Node runtime required by the existing Slidev/Vite server. Compare celld-managed Containers against the separate runner, with the Coolify engine/network integration as an acceptance check.

Our Worker/cell code is trusted application code. User/AI project configuration and installed packages execute in the runner's isolation boundary with session-scoped files/capabilities. celld's current security documentation calls it beta and explicitly excludes hostile multi-tenant application code within one fleet. Sharing the Coolify host does not remove the need for runner isolation. [Security boundary](https://celld.dev/docs/security/)

## Acceptance spike

These checks are needed before committing to this provider or relying on durable user data, not before continuing the PoC. Operational follow-ups are tracked in [After the experiment](https://github.com/It-s-complicated/slidev-live/blob/fbcdb399efd174c3fc508a3f2744ea2c59e07bf0/README.md#after-the-experiment). Run the relevant checks on the actual Coolify server:

1. Deploy a pinned celld image, correct private networking, candidate homelab S3 service, persistent state, readiness, restart policy, and tested shutdown grace. Verify storage probes and bucket recovery before treating the combination as established.
2. Connect two editors, interleave edits, retry identical operation IDs, and verify no stale replacement silently erases accepted work.
3. Stop/kill celld after a saved acknowledgement; recreate the container and verify recovery of every acknowledged edit and ready revision.
4. Restart the runner and reconstruct the same `slides.md`; verify authenticated preview HTTP and HMR WebSocket upgrades through the real proxy.
5. Deploy Worker code and replace the celld image separately; verify reconnect/resync, access revocation, deduplication, schema compatibility, and no acknowledged-data loss.
6. Measure saved-ack latency and bucket failure behavior; fail a ready build/upload while draft editing continues and retain the previous ready revision.

The completed smoke and normal-restart checks establish a working Worker/cell baseline on this deployment. The remaining acceptance work above is needed for the presentation application; Slidev execution and celld-managed Containers are not yet a tested turnkey path.
