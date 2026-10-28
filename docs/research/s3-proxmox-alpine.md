# S3-compatible storage in a Proxmox Alpine LXC

Research date: 2026-10-27. Scope: application files/uploads/media **and backups** on a small, single-host installation on an Intel Celeron J4105; maintenance, modest resource use, setup effort, and native Alpine support take priority. This is source-based research, not a benchmark or a tested installation on the target machine.

## Recommendation

**If this storage is for the repo's [celld plan](celld-coolify.md), rule Garage out.** Garage explicitly cannot provide the conditional writes that celld requires. SeaweedFS and VersityGW are candidates to validate for that use; ordinary S3 upload/download support is insufficient. [Garage limitation](https://garagehq.deuxfleurs.fr/documentation/reference-manual/known-issues/), [celld storage contract](https://celld.dev/docs/guarantees/)

**Evaluate SeaweedFS first for the combined media/uploads and backup workload.** It offers versioning, Object Lock, and a management UI if needed. Its current `weed mini` command simplifies a single-server installation. The Proxmox helper currently uses Debian; native Alpine requires installing the upstream binary and adding an OpenRC service. Upstream's Alpine-based container supports Alpine as a runtime. More bundled components and tuning options increase operational complexity relative to Garage. [Mini guide](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini), [S3 coverage](https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API), [Alpine image definition](https://github.com/seaweedfs/seaweedfs/blob/master/docker/Dockerfile.local)

**Choose Garage when easy Alpine setup and basic S3 take priority**, provided the backup client owns its history and does not need S3 versioning/Object Lock, and this is not a celld fleet bucket. Backups do not inherently require those S3 features. Garage has an Alpine option in Community Scripts, an upstream APK/OpenRC path, a musl binary, and low published requirements. This is a fit assessment, not a measured footprint ranking; its single-node durability warning remains material. [Community helper](https://github.com/community-scripts/ProxmoxVE/blob/main/ct/garage.sh), [Alpine instructions](https://garagehq.deuxfleurs.fr/documentation/cookbook/binary-packages/), [official builds](https://garagehq.deuxfleurs.fr/_releases.html), [requirements](https://garagehq.deuxfleurs.fr/)

**Consider VersityGW for a simple S3 interface over an existing local filesystem.** It is an actively maintained static binary with an Alpine-based official image, a straightforward command-line setup, and optional browser management. This is the most interesting additional candidate for one machine, but filesystem namespace and metadata semantics need checking against the client. [Project](https://github.com/versity/versitygw), [build configuration](https://github.com/versity/versitygw/blob/main/.goreleaser.yaml), [container definition](https://github.com/versity/versitygw/blob/main/Dockerfile), [POSIX backend](https://github.com/versity/versitygw/wiki/POSIX-backend)

## Comparison

Release versions below are the latest displayed by upstream sources when researched; they are observations, not a promise about future maintenance.

| Option | Maintenance evidence | Alpine | Resource/setup assessment for this host |
| --- | --- | --- | --- |
| **Garage** | Official release **2.5.0, 2026-10-24**. | Native APK/OpenRC support; official Linux amd64 musl binary; Community Scripts offers Alpine. | Upstream lists **1 GB RAM, at least 16 GB disk**. Strong basic-S3/Alpine option; configuration plus layout/bucket/key initialization. |
| **SeaweedFS** | **4.51, 2026-10-25**, with ongoing S3 fixes. | Official image uses Alpine; run the binary directly in LXC with a service wrapper. Current Proxmox helper is Debian. | `weed mini` starts everything in one process. More services internally, but no external database required by the default small setup. No verified total RAM minimum or J4105 benchmark found. |
| **VersityGW** | **1.10.0, 2026-10-22**, including a Go TLS security update. | Static `CGO_ENABLED=0` binary; official image uses Alpine. | Upstream recommends **at least 1 GB** for a small deployment, with no fixed minimum. One gateway over a filesystem; Alpine OpenRC service needs local setup. |
| **RustFS** | Stable **1.0.4, 2026-10-25**; no longer accurate to dismiss it as an alpha. | Linux musl release artifacts exist. Its standard Linux guide uses systemd; adapt for OpenRC. | Maintained, but published requirements conflict and target much larger production systems. A secondary trial candidate rather than the resource-first default. |
| **PGSTY Silo** | Maintained MinIO fork; **RELEASE.2026-10-26T00-00-00Z**. | Upstream lists APK packages among release formats. | Interesting if MinIO compatibility and the full console matter. New downstream maintenance relationship and unmeasured J4105 footprint; current Community Scripts listing is marked testing. |
| **MinIO Community** | Repository archived **2026-04-25**; README states it is no longer maintained. | Historical feasibility does not solve maintenance. | Fails the maintenance requirement for a new installation. |

Sources: Garage [releases](https://garagehq.deuxfleurs.fr/_releases.html), [requirements](https://garagehq.deuxfleurs.fr/), [Alpine](https://garagehq.deuxfleurs.fr/documentation/cookbook/binary-packages/); SeaweedFS [releases](https://github.com/seaweedfs/seaweedfs/releases), [mini](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini), [Alpine Dockerfile](https://github.com/seaweedfs/seaweedfs/blob/master/docker/Dockerfile.local); VersityGW [releases](https://github.com/versity/versitygw/releases), [requirements](https://github.com/versity/versitygw/wiki/System-Requirements), [static builds](https://github.com/versity/versitygw/blob/main/.goreleaser.yaml), [Alpine Dockerfile](https://github.com/versity/versitygw/blob/main/Dockerfile); RustFS [releases](https://github.com/rustfs/rustfs/releases), [Linux service guide](https://docs.rustfs.com/en/installation/linux/prerequisites-and-service); Silo [upstream](https://github.com/pgsty/silo), [releases](https://github.com/pgsty/silo/releases), [helper listing](https://community-scripts.org/scripts/silo); MinIO [repository](https://github.com/minio/minio).

## What changes the choice

### Garage

Garage implements core S3, multipart uploads, presigned URLs, and SSE-C. Its compatibility table marks **bucket versioning missing**, has no AWS bucket-policy support, and describes its own key/permission model. Conditional writes, safe locking, and WORM/Object Lock are architectural limitations, not just setup options. [Compatibility](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/), [known issues](https://garagehq.deuxfleurs.fr/documentation/reference-manual/known-issues/)

The single-node quickstart sets `replication_factor = 1` and upstream explicitly warns this provides no redundancy and should not be used for production. A one-host homelab deployment therefore means accepting a weaker configuration and relying on independent backups. Three LXCs on the same host do not provide three independent host failure domains. [Quickstart](https://garagehq.deuxfleurs.fr/documentation/quick-start/), [recommended three-node topology](https://garagehq.deuxfleurs.fr/documentation/cookbook/real-world/)

For a single node, set **both `metadata_fsync = true` and `data_fsync = true`** explicitly and assess the write-performance cost. They are disabled by default; replicated cluster assumptions should not silently carry over to a one-node installation. These settings improve persistence behavior but do not protect against drive/host failure. [Configuration reference](https://garagehq.deuxfleurs.fr/documentation/reference-manual/configuration/)

The upstream Alpine package uses `/etc/garage/garage.toml` and has an OpenRC service. The Community Scripts installation uses `/etc/garage.toml` instead. Keep the two installation methods distinct when following instructions or upgrading. [Upstream package instructions](https://garagehq.deuxfleurs.fr/documentation/cookbook/binary-packages/), [helper installer](https://github.com/community-scripts/ProxmoxVE/blob/main/install/garage-install.sh)

### SeaweedFS

Current `weed mini` runs master, volume server, filer, S3 gateway, Admin UI, WebDAV, catalogs, and maintenance in one process. Upstream explicitly allows many single-node production uses. It uses one master and is not an HA master quorum; pin the release because mini defaults can evolve. Optional services can be disabled when unnecessary. This is simpler than older deployment guides suggest. [Mini guide](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini)

The S3 implementation includes versioning, Object Lock/retention APIs, policies, encryption, and multipart operations. It still differs from AWS: the same path cannot represent both a file and a directory, and several AWS APIs remain unsupported. Feature availability is a reason to test SeaweedFS ahead of Garage when the application needs those features, not proof of universal S3 compatibility. [API coverage and differences](https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API)

Memory depends on object count and concurrency. The optimization guide describes an approximately 20-byte in-memory index entry per file and LevelDB index options; those figures exclude the rest of the S3/filer/master process and are not total RAM requirements. Low concurrent transfer counts are sensible on this host. [Memory discussion](https://github.com/seaweedfs/seaweedfs/wiki/Optimization)

### VersityGW

VersityGW exposes files through S3 rather than supplying a replicated storage engine. In POSIX mode, buckets are directories and object keys map to file paths. Default metadata uses extended attributes; a durable sidecar directory is an alternative when xattrs are unsuitable. Namespace conflicts, trailing-slash objects, and direct filesystem edits can behave differently from AWS S3. Backups must preserve metadata as well as file contents. [POSIX backend](https://github.com/versity/versitygw/wiki/POSIX-backend)

Its current quickstart supports an optional separate versioning directory and optional web UI. Object ACLs and legacy Signature V2 are not supported; use the documented bucket permissions/policies and test the client. Neither `--nometa` nor a bare copy of data files is an equivalent durable configuration. [Quickstart](https://github.com/versity/versitygw/wiki/Quickstart), [AWS incompatibilities](https://github.com/versity/versitygw/wiki/Incompatibilities-With-AWS-S3), [metadata limitations](https://github.com/versity/versitygw/wiki/POSIX-backend)

### RustFS and Silo

RustFS has active stable releases and musl binaries. Its requirements pages disagree: the hardware checklist says 1 GB for testing and 64 GB for production, while Linux prerequisites say 2 GB and 128 GB. Treat these as evidence of inconsistent sizing guidance, not measured memory consumption. It is consequently harder to recommend confidently for a resource-constrained host without a trial. [Hardware checklist](https://docs.rustfs.com/en/installation/requirement/checklists/hardware-selection), [Linux prerequisites](https://docs.rustfs.com/en/installation/linux/prerequisites-and-service)

A historical RustFS issue reported illegal instructions on Gemini Lake Celerons because releases used the build machine's CPU features. The fix was merged on **2026-02-21**, so the old report is not evidence that current RustFS categorically cannot run on a J4105. Verify the selected binary on the machine before evaluating performance. [Issue 1838](https://github.com/rustfs/rustfs/issues/1838), [merged fix 1895](https://github.com/rustfs/rustfs/pull/1895)

Silo preserves MinIO's S3/storage-format lineage and restores maintained binaries and the management console. That makes it a plausible compatibility choice, with an explicit dependency on the fork maintainers. It has not been shown here to be lighter than Garage or VersityGW, and its Proxmox helper's testing label makes it a secondary option for this request. [Silo upstream](https://github.com/pgsty/silo), [Community Scripts entry](https://community-scripts.org/scripts/silo)

`rclone serve s3` was also screened. Upstream still labels it **Experimental**, does not support versioning, and keeps most object metadata only in memory. Useful for a temporary gateway or testing; not the default recommendation for durable application storage. [Official documentation](https://rclone.org/commands/rclone_serve_s3/)

## Proxmox helper scripts and deployment shape

The Community Scripts catalog is a useful installer collection, not an upstream support or durability guarantee. Current source defaults:

| Helper | Distribution choice | CPU / RAM / root disk defaults | Notes |
| --- | --- | --- | --- |
| Garage | Debian 13 or **Alpine 3.24** | Alpine: **1 / 512 MB / 5 GB**; Debian: RAM 1024 MB | Unprivileged LXC; Alpine OpenRC and upstream musl binary. |
| SeaweedFS | Debian 13 | **2 / 2048 MB / 16 GB** | Unprivileged LXC; helper enables FUSE. |
| RustFS | Debian 13 | **2 / 2048 MB / 20 GB** | Unprivileged LXC; helper uses GNU/Linux build. |

These are **installer defaults, not measured usage or upstream minimums**. Garage's 512 MB/5 GB helper settings are lower than upstream's published 1 GB/16 GB requirements. For a first trial I would allocate **1–2 vCPUs and 1 GB RAM to Garage**, keep the OS volume modest but at least consistent with the chosen installation guidance, and attach data storage separately. This is an initial sizing judgment to be adjusted under the actual workload. [Garage CT script](https://github.com/community-scripts/ProxmoxVE/blob/main/ct/garage.sh), [Garage installer](https://github.com/community-scripts/ProxmoxVE/blob/main/install/garage-install.sh), [SeaweedFS CT script](https://github.com/community-scripts/ProxmoxVE/blob/main/ct/seaweedfs.sh), [RustFS CT script](https://github.com/community-scripts/ProxmoxVE/blob/main/ct/rustfs.sh), [Garage requirements](https://garagehq.deuxfleurs.fr/)

Prefer a native service inside an **unprivileged Alpine LXC** for the requested lightweight setup. These servers provide HTTP S3 APIs directly; Docker nesting and a FUSE filesystem are not prerequisites for that use. Give the service ownership of the attached data paths. Keep the data and metadata on persistent storage and include both in recovery planning; one copy on one host remains one failure domain. This is the proposed deployment shape, not an instruction to change the current host.

For Proxmox backups, a storage-backed extra mount point can be included using `backup=1`; **bind-mount and device-mount contents are excluded from `vzdump`**. A successful container backup therefore does not necessarily mean the bucket data was backed up. [Proxmox container documentation source](https://github.com/proxmox/pve-docs/blob/master/pct.adoc)

Garage's helper does not complete S3 provisioning merely by writing its credentials file: RPC/admin/metrics secrets are not an S3 access key. A fresh installation needs a storage layout plus a bucket, S3 key, and permissions before an application can upload. Port **3900** is S3; **3902** serves static bucket websites and is not a management console. [Helper installer](https://github.com/community-scripts/ProxmoxVE/blob/main/install/garage-install.sh), [Garage quickstart](https://garagehq.deuxfleurs.fr/documentation/quick-start/)

After attaching storage and setting the helper's config paths/fsync options, a fresh-instance bootstrap follows this shape inside the LXC. Replace `NODE_ID` from `status`, and `100G` with the actual data capacity; layout version `1` is only for a new layout. Save the S3 credentials printed by `key create` securely. [CLI workflow](https://garagehq.deuxfleurs.fr/documentation/quick-start/)

```sh
garage -c /etc/garage.toml status
garage -c /etc/garage.toml layout assign -z home -c 100G NODE_ID
garage -c /etc/garage.toml layout apply --version 1
garage -c /etc/garage.toml bucket create app
garage -c /etc/garage.toml key create app
garage -c /etc/garage.toml bucket allow --read --write app --key app
```

## If the target is celld

celld requires conditional create, conditional overwrite, read-after-write consistency, and ranged reads. Its `diagnose` command checks create/reject-create/update/reject-stale; nodes also check range responses. Passing these is necessary but does not establish crash durability. [Required behavior and storage test](https://celld.dev/docs/guarantees/)

SeaweedFS documents atomic conditional checks and writes across filers, including `If-Match` and `If-None-Match`. VersityGW documents conditional publication locks for the POSIX backend, with `flock` by default; `local` only coordinates one process and `none` rejects conditional writes. Both warrant tests against the exact release and filesystem before selecting a celld fleet bucket. [SeaweedFS conditional operations](https://github.com/seaweedfs/seaweedfs/wiki/S3-Conditional-Operations), [VersityGW POSIX locking](https://github.com/versity/versitygw/wiki/POSIX-backend)

## What remains to validate

No candidate was installed or load-tested on the J4105. Before committing important data, validate the actual application against the chosen release: upload/download with checksums, multipart upload, presigned URLs, listing/deletion, restart persistence, and any needed versioning/retention operations. Check peak container memory during concurrent uploads and perform a restore from the proposed backup. This validation plan resolves the remaining compatibility and resource uncertainties without pretending that installer allocations are benchmarks.
