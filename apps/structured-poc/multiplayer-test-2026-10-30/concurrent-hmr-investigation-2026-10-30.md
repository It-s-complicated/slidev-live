# Concurrent Markdown HMR investigation — 2026-10-30

**Confirmed root cause in the current code: Vite's bundled Chokidar drops the trailing file-change notification within a 50 ms throttle window.** Accepted content and generated files remain correct, but Slidev can retain an older parsed document indefinitely. This is separate from ISSUE-003's readiness-response race.

File names in the historical evidence and checksums use the `.mjs` modules from the tested tree; the current runtime uses `.ts` modules with the same implementation. The probe below imports the current `projection.ts`.

This task investigated the problem. **No application fix has been applied.** A minimal watcher configuration was tested only in a disposable copy and passed the checks below.

## Setup and scope

- Current working tree, including the ISSUE-001/002/003 fixes; [source checksums](evidence/concurrent-hmr-investigation-2026-10-30/source-sha256.txt).
- Disposable `/tmp/slidev-hmr-investigation-BVNZJoe8`, excluding root `.env`, existing authority state, generated workspace, Nuxt output, and report artifacts. Dependencies copied with reflinks.
- Real local celld Worker, authenticated API/SSE, Nuxt editor, and Slidev, on free ports 9877/3042/3040/3041.
- Two independent Chromium sessions, `hmr-investigation-a` and `hmr-investigation-b`, selecting slides 1 and 2 and leasing different Markdown entries.
- Diagnostic changes were confined to the disposable copy: projection start/end timestamps, watcher events, Slidev HMR-hook/parse boundaries, sent HMR payloads, and browser-side receipt of iframe WebSocket messages. No fault-induced parser delays were introduced.

The initial simultaneous saves used real form controls and **passed**: one parse happened late enough to include both writes. Controlled subsequent probes used the same authenticated `/api/command` entry-update API, with valid leases and current target versions, to vary the gap between requests. Probe credentials stayed inside their browser sessions and are not in the evidence. Open form buffers were not used as the expected accepted content for these direct-API probes; the authority snapshot/library, generated file, and Slidev read API were checked instead.

## Reproduction: second update never reaches Slidev

A saved `Gap10 A` at r3. B saved `Gap10 B` at r4, approximately 19 ms later. Both commands returned 200, and both accepted/generated revisions reached r4.

| Timestamp (Unix ms) | Observation |
| --- | --- |
| 1793389768144 | r3 materialization completes |
| 1793389768145 | One `slides.md` watcher `change`; Slidev starts parsing |
| 1793389768148 | Parse completes with `Gap10 A` and **old** `Concurrent B 1` |
| 1793389768149 | First HMR hook completes, updating slide 1 only |
| 1793389768164 | r4 materialization completes; disk now contains both `Gap10 A` and `Gap10 B` |
| afterward | **No second watcher event, parse, or slide-2 HMR update** |

Both browser sessions received the slide-1 update. Neither received a slide-2 update for r4. B kept rendering `Concurrent B 1` for more than 22 seconds despite the ready/r4 header.

This is not merely stale rendering in one Chromium iframe: a later GET to Slidev's own `/__slidev/slides/2.json` still returned `Concurrent B 1`, while the generated file contained `Gap10 B`.

Evidence:

- [Stage trace](evidence/concurrent-hmr-investigation-2026-10-30/stages-before.jsonl), [complete server trace](evidence/concurrent-hmr-investigation-2026-10-30/server-before.jsonl)
- [Generated source with both accepted edits](evidence/concurrent-hmr-investigation-2026-10-30/stale-generated-slides.md), [stale Slidev read response](evidence/concurrent-hmr-investigation-2026-10-30/stale-slidev-slide-2.json)
- [A's received HMR](evidence/concurrent-hmr-investigation-2026-10-30/browser-a.json), [B's received HMR](evidence/concurrent-hmr-investigation-2026-10-30/browser-b.json)
- [A rendered correctly](screenshots/concurrent-hmr-investigation-2026-10-30-a.png), [B stale](screenshots/concurrent-hmr-investigation-2026-10-30-b.png)

## Why this happens

1. `projection.ts:writeChanged()` writes a complete temporary file and atomically renames it over `slides.md`. This protects readers from partial source. The session serializes materializations, so these are successive complete documents, not competing writes to the temporary file.
2. `preview.ts` relies on Slidev/Vite's filesystem watcher while its server is running. The supervisor sends `materialized`, but the preview process currently uses that notification only when no server exists.
3. The installed **Vite 8.3.5** bundles a patched **Chokidar 3.6.0** implementation inside `vite/dist/node/chunks/node.js`. This is the active watcher, not the separately installed Chokidar 5 package. Around lines 12158–12160, `_emit()` drops a change when `_throttle(EV_CHANGE, path, 50)` returns false.
4. That is a **leading-edge throttle, not trailing-edge debounce**. Its timer clears the throttle entry; it does not emit a final notification for suppressed changes.
5. If the second complete replacement happens after Slidev reads the first document but before the 50 ms window expires, the second document is never parsed. Another sufficiently later edit or a server restart catches it up.

This also explains the intermittency: when the second replacement happens *before* the first parse reads the file, one notification can load both edits and the test passes. In the failing trace there was only one parse, so overlapping parses or out-of-order browser HMR execution are not needed to explain the defect.

The earlier multiplayer observations did not record watcher/parse traces, so this does not prove that every historical mismatch had the same cause. It does establish a reproducible current defect matching their symptoms.

## Small isolated proof

Run from the repository root:

```sh
mise exec -- node apps/structured-poc/multiplayer-test-2026-10-30/evidence/concurrent-hmr-investigation-2026-10-30/watcher-probe.mjs
```

The [assert-based probe](evidence/concurrent-hmr-investigation-2026-10-30/watcher-probe.mjs) uses the **actual installed Vite watcher** and production `writeChanged()`, without Slidev, celld, or browsers. It logs the watcher's throttle decisions without changing their return values.

[Observed results](evidence/concurrent-hmr-investigation-2026-10-30/watcher-probe.jsonl), all assertions passed:

| File replacement gap | Watch configuration | Result |
| --- | --- | --- |
| 15 ms | default | One event reading `# First`; second change explicitly throttled at 50 ms; disk contains `# Final`, which was never delivered |
| 80 ms | default | Two events; `# Final` delivered |
| 15 ms | `awaitWriteFinish` experiment below | One coalesced event reading `# Final`; no leading-edge change-throttle path |

The final two strings have equal byte lengths. The 180 ms observation window in the probe is diagnostic only, demonstrating that no trailing notification appears after the throttle expires; it is not an application reload delay.

## Candidate fix tested only in the disposable app

The smallest tested change is to enable the watcher's built-in stable-write/coalescing behavior in `preview.ts`, inside Slidev's Vite `server` options:

```js
watch: {
  awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
},
```

Unlike a blind sleep or iframe reload, this changes filesystem-event delivery: successive events update a pending write, then a notification is emitted once the file is stable. This path bypasses Chokidar's dropping 50 ms change throttle. It leaves atomic materialization and normal Slidev HMR intact, adding roughly a stability-window/poll interval of preview latency, not delaying acceptance or durability.

With that configuration in the disposable real-celld app:

- **12/12 paired-save cases passed**, updating both embedded previews at r5–r28.
- Requested request gaps: 0, 5, 15, 30, 45, 80 ms, in both A-first and B-first orders. Actual request timestamps are recorded; small gaps can be enlarged by browser scheduling.
- Each pair used equal-length Markdown values, avoiding reliance on changing file size.
- Verified receipt of the expected Slidev HMR content and actual rendered iframe headings, not just accepted/generated revisions or readiness.
- Both original iframe elements survived all cases. No reload-on-every-edit workaround was used.

[Browser matrix](evidence/concurrent-hmr-investigation-2026-10-30/await-write-finish-browser-matrix.json), [stage trace](evidence/concurrent-hmr-investigation-2026-10-30/stages-await-write-finish.jsonl), [complete trace](evidence/concurrent-hmr-investigation-2026-10-30/server-await-write-finish.jsonl).

### Restore-default negative control

Removed only the experimental watcher setting, restarted the disposable supervisor, and repeated with the order reversed: B wrote `Control B` at r29; A wrote `Control A` 20 ms later at r30.

The failure returned in **A**, the second writer this time. The generated file and [accepted r30 snapshot](evidence/concurrent-hmr-investigation-2026-10-30/accepted-r30.json) contain both values, but the single parse retained `Probe 12 A` and updated only B. A still rendered `Probe 12 A` when captured more than a minute later.

[Negative-control results](evidence/concurrent-hmr-investigation-2026-10-30/restored-default-negative-control.json), [stage trace](evidence/concurrent-hmr-investigation-2026-10-30/stages-restored-default.jsonl), [generated file](evidence/concurrent-hmr-investigation-2026-10-30/restored-default-generated-slides.md), [A screenshot](screenshots/concurrent-hmr-restored-default-2026-10-30-a.png).

## Recommendation and remaining work

Use the small built-in watcher configuration as the first fix to implement, rather than changing accepted-state synchronization, weakening atomic writes, serializing authoring commands further, or adding iframe reloads. The observed failure is missing event delivery, not overlapping parsing.

Before shipping it:

1. Promote a focused latest-generation integration check into the automated suite, exercising the production preview configuration and equal-length successive writes. It must fail with the setting removed and pass without needing a later edit.
2. Repeat ordinary/sustained Markdown HMR and the existing theme-restart/reconnect checks with the setting actually applied.
3. Run the structured suite/build. These were not rerun during this investigation because no application code changed. The executable diagnostic probe was run and passed.

Limits: one local Linux filesystem/toolchain, two editor sessions, and a short two-write matrix. Sustained typing may defer preview updates until the stability window is reached. Cross-platform behavior, file replacement exactly on event boundaries, arbitrary long parser work, theme/reconnect interactions with the candidate, and load remain unverified. The existing FloatingVue warning occurred; it did not account for the missing parse.

Only this task's two browsers and disposable supervisors/children were stopped. All four test ports were confirmed free, and the disposable copy was removed after preserving evidence. Existing saved draft state, root `.env`, live infrastructure, previous ISSUE-003 application changes, and unrelated user changes remain untouched. Only this investigation document, its evidence/probe, and a historical-report follow-up link were added.
