# Multiplayer test report — structured POC

Tested **2026-10-30**, against the current working tree of `apps/structured-poc` (base commit `f9b5411`, including the existing uncommitted implementation). Source checksums are recorded in [tested-source-sha256.txt](evidence/tested-source-sha256.txt).

**Three confirmed findings: two medium, one low.** The tested lease, concurrent-edit, conflict, and input-recovery flows worked. Shared preview recovery after a theme restart needs attention. The existing automated suite fails one of its 24 checks. No accepted-content loss was observed.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 2 |
| Low | 1 |
| Total | 3 |

## Environment and method

- Editor: `http://127.0.0.1:3040`; shared Slidev preview: port 3041; API: 3042; real local celld Worker: 9877.
- Two independent Chromium sessions (`slidev-mp-a`, `slidev-mp-b`), plus a third tab in A's browser to verify same-browser identity/lease isolation. Viewport: 1600 × 1100.
- Node **v26.13.0**, celld **0.6.3**, agent-browser **0.37.1**, Nuxt **4.6.3**, Slidev **53.0.0**.
- The app ran from `/tmp/slidev-multiplayer-qa-20261030`, with separate cell state and generated files. No root `.env` or live infrastructure was used. The existing draft was not edited. The original package was used only to repeat the documented automated test command.
- Browser findings come from visible controls, rendered previews, exposed generated-source inspection, and browser diagnostics. Application code was not changed.

## Coverage and results

| Scenario | Observed result |
| --- | --- |
| Independent editor identities | Each browser session received a distinct editor ID. Two tabs in the same browser also received different identities; a lease owned by one stayed read-only in the other. |
| Same-entry contention | Non-owner could see the owner and accepted content but could not acquire the active lease. |
| Concurrent Markdown edits to different entries | Both writes saved, with no conflict caused by the unrelated overall revision. Both editors received both values. |
| Repeated concurrent preview updates | **8/8 probe iterations passed**: four with both slides visible, four editing slide 2 while its preview was offscreen and then navigating to it. [Probe results](evidence/preview-concurrency-probe.json). An earlier mismatch remains unconfirmed; see below. |
| Shared component instance | Editing the shared chart title updated the library, both placements, and both previews while editors selected different slides. |
| Presenter notes | Independent slide-scoped lease; remote read-only form received the accepted notes. |
| Slide deletion under foreign notes lease | Rejected with a lease error; the slide and notes survived. |
| Stale title save | Another editor added a slide after title input began. Save was rejected; pending title and the accepted title remained available, with explicit rebase/discard controls. |
| Reorder/delete conflict | B opened slide deletion confirmation; A reordered that slide; B confirmed. Stale deletion was rejected, the slide survived, and both lists reflected the new order. |
| Conservative undo | Refused while another editor held a lease; after release, the immediately preceding eligible edit was undone and propagated. |
| Failed outbound writes/renewals and lease expiry | Simulated offline mode caused failed writes/renewals; local input survived, the lease expired, and the other editor acquired and saved the newer accepted value. Existing SSE could still receive events in this mode, so this alone does not establish a complete network partition test. |
| Reacquire after takeover | Required explicit comparison. Retained input was not silently replayed over the other editor's value. |
| Full local service restart and reload | Accepted draft survived. Rejected input survived in per-tab storage, appeared in the recovery list, and required fresh acquisition/comparison before explicit discard. New editor identities were established after reload. |
| Stale reviewed AI proposal | A revision-0 settings proposal was rejected after the draft advanced; proposal input remained and accepted title was unchanged. |
| Theme change / preview restart | Accepted theme propagated; **the initiating editor's preview failed to recover in two observed theme changes**. See ISSUE-003. |
| Existing automated suite | **23 passed / 1 failed**, repeated in both the disposable copy and original package. See ISSUE-001. |

Baseline evidence: [editor A](screenshots/baseline-editor-a.png), [editor B](screenshots/baseline-editor-b.png), [notes contention](screenshots/notes-contention.png), [retained-input comparison](screenshots/recovery-comparison.png), [input before service restart](screenshots/restart-before.png).

## Confirmed issues

### ISSUE-001 — Documented automated test command fails

Severity: medium. Category: test coverage. This affects confidence in the POC verification rather than demonstrating a multiplayer data-loss bug.

Run from the repository root:

```sh
mise exec -- pnpm --filter @slidev-live/structured-poc test
```

Expected: the documented suite passes. Actual: **23 pass, 1 fails**, exit status 1. `portable components render accessible text, inert strings, links and independent chart states` fails at `components.test.mjs:19` with `SyntaxError: Unexpected token ':'`. Reproduced in the original package as well as the disposable copy; it is not caused solely by the copy. Runtime: Node v26.13.0. No cause inferred from application source.

Evidence: [full test output](evidence/automated-tests.txt). Video: N/A (CLI test failure).


### ISSUE-002 — Generated-source inspector silently becomes stale after collaborator edits

Severity: low. Category: multiplayer / stale diagnostics. Reproduced on multiple accepted edits.

1. In editor A, click **Inspect generated source**. It displays the current source, including `# Online takeover`. [Inspector before the edit](screenshots/issue-002-confirmed-before.png).
2. In editor B, acquire the intro entry, append ` Updated remotely.`, and allow autosave. The accepted/generated revisions advance and the content library receives the new text.
3. Editor A's **Generated Slidev source** textbox still contains the previous content, with no captured revision or stale warning. [Stale result](screenshots/issue-002-result.png).
4. Click **Inspect generated source** again: the textbox now includes the remote edit. [Manual refresh](screenshots/issue-002-confirmed-refreshed.png).

Expected: keep the inspector current, or label its captured revision and show that newer generated output exists. Actual: the live header and stale inspector can disagree indefinitely, making collaborator changes look absent from generation. Workaround: click **Inspect generated source** again.

Evidence: [reproduction video](videos/issue-002-repro-confirmed.webm). No accepted data was lost.


### ISSUE-003 — Theme restart leaves the initiating editor's embedded preview on a failed-load screen

Severity: medium. Category: multiplayer / preview recovery. Observed in **two theme changes**, with each editor acting as initiator once.

1. Open two editor sessions and wait for both previews to render. Select different slides. The recording used A on the intro slide and B on the two-column results slide. [A before](screenshots/issue-003-before-a.png), [B before](screenshots/issue-003-before-b.png).
2. In B, change **Theme** from `seriph` to `default`. The accepted theme changes and the shared Slidev server restarts. [A after](screenshots/issue-003-after-a.png), [B after](screenshots/issue-003-after-b.png).
3. Wait for the header to show **Accepted r30 · generated r30 · preview server ready**, then keep waiting. B's embedded frame remains on Chromium's gray failed-load screen; A renders normally. The failure persisted through an additional **12-second wait**, after the initial 5-second observation. [Persistent failure](screenshots/issue-003-persistent-b.png), [DOM snapshot](evidence/issue-003-persistent-b.txt).
4. In B, select another slide, then return to the results slide. The embedded preview loads again. [Recovered preview](screenshots/issue-003-recovered-b.png).

Expected: both embedded previews recover after the supported theme change restarts the shared server. Actual: the initiating editor's failed frame requires manual navigation despite the server returning to ready. Workaround: select another slide and return, or reload the editor. Accepted authoring content remained available; no save loss was observed. The cause was not established from source.

The earlier default → seriph change initiated by A produced the same persistent failed frame in A while B rendered: [first failure](screenshots/final-editor-a.png), [other editor](screenshots/final-editor-b.png).

Videos: [initiating editor B](videos/issue-003-editor-b.webm), [observing editor A](videos/issue-003-editor-a.webm).

## Other observations and limits

**Unconfirmed initial preview mismatch:** during the first pair of near-simultaneous Markdown saves, both editors accepted Alpha/Beta (r2), but slide 2 still displayed its original `Revenue` heading after navigation. It showed Beta after the next accepted notes write. The [early screenshot](screenshots/notes-contention.png) captures the mismatch. Eight later controlled concurrent-save probes passed. This observation is retained for follow-up but is not counted as a reproducible defect, and its cause is unknown.

**Existing diagnostic:** the caught Slidev/Twoslash `Failed to patch FloatingVue` / `reading 'Popper'` console warning also appeared. The POC README already documents it. Normal rendering/HMR worked despite that warning; no separate new defect is inferred from it.

This was a local exploratory test, not an exhaustive proof of multiplayer correctness. Long-running sessions, eight-hour credential expiry, more than three participants, WAN latency/reordering, abrupt storage loss, production deployment, hostile clients, and load limits were not tested. Simultaneous typing in the same entry, offline replay, and automatic reauthentication after a gateway restart are documented POC exclusions rather than failures claimed here.

At the time of the original test, all findings were unfixed; that work documented behavior only. Test browser sessions and disposable services were stopped after evidence collection.

## Follow-up

- **ISSUE-002 fixed:** the source API returns the accepted revision used to generate its response. The inspector labels that captured revision and warns when newer accepted content exists; clicking **Inspect generated source** refreshes the capture and clears the warning.
- Verification: the gateway regression test covers captures before/after a collaborator's write. Two independent browser sessions, using an isolated in-memory authority/gateway and the real Nuxt editor, confirmed the r0 label, stale warning after a remote r1 title save, unchanged read-only captured text, and refreshed r1 text with the warning cleared. The build passed. Before the ISSUE-001 fix below, the full suite was 23 passed / 1 failed. This follow-up did not repeat the real-celld multiplayer suite or preview-restart checks.
- **ISSUE-001 fixed:** portable component tests now use Vite's Vue plugin and `ssrLoadModule` instead of manually importing Vue-compiled TypeScript as JavaScript. Vite and its Vue plugin are explicit pinned development dependencies, reusing versions already in the toolchain. No esbuild transform or prebuild was added. The structured POC suite passes **24/24**; the repository-wide test command, standalone component test from the repository root, and structured POC build also pass.
- **ISSUE-003 fixed:** the preview status race was reproduced and fixed; see the [dated follow-up](./issue-003-follow-up-2026-10-30.md) and the summary below.

### ISSUE-003 follow-up — 2026-10-30

**Fixed after reproducing on the current working tree.** A delayed command response could overwrite newer SSE preview readiness, mounting the iframe while Slidev was down. Preview status now has independent ordering, and the iframe is keyed by that version so coalesced transitions/reconnects still recover at each editor's selected slide.

Verification: 26/26 structured tests, 52/52 repository tests, build, eight repeated two-editor theme switches (both directions and initiators), retained input, normal Markdown HMR, and SSE reconnect during/after restart. The [dated follow-up](./issue-003-follow-up-2026-10-30.md) contains traces, screenshots, negative-control regressions, cleanup, and limits—including a separate concurrent-Markdown HMR mismatch left outside this fix. The original findings/evidence above remain historical.

### Concurrent Markdown HMR investigation — 2026-10-30

The separate concurrent-preview mismatch now has a confirmed reproduction and cause: Vite's bundled Chokidar suppresses same-file changes for 50 ms without a trailing notification. Both writes can be accepted/materialized while Slidev parses only the first. A disposable-only `awaitWriteFinish` configuration passed 12 paired-save cases without iframe replacement; removing it reproduced the failure in the opposite editor. **No application fix applied yet.** See the [investigation, diagnostic probe, traces, and next steps](./concurrent-hmr-investigation-2026-10-30.md).
