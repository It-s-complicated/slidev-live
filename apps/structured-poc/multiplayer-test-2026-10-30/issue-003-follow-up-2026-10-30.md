# ISSUE-003 fixed — 2026-10-30

File names below use the `.mjs` names from the tested tree. These modules were renamed to `.ts` in the subsequent TypeScript migration; they are the same implementation.

## Reproduction and cause

Reproduced **before changing application code**, against the current working tree (including the earlier ISSUE-001/002 fixes), not the original report's source snapshot.

Used `/tmp/slidev-issue003-LmXtCOvW`, copied without `.env`, saved authority state, or generated workspace; dependencies were copied with reflinks. The documented ports 3040/3041/3042/9877 were free. Ran the real supervisor, local celld Worker, Nuxt editor, and shared Slidev server with fresh disposable authority/workspace. Independent Chromium sessions: `issue003-a` and `issue003-b`.

Both failures reproduced: A initiated default → seriph at r1; B initiated seriph → default at r2. The initiating iframe failed while the observer recovered. The failed frame persisted beyond 12 seconds without further iframe changes. Evidence:

- [A trace](evidence/issue-003-fix-2026-10-30/before-a.json), [A failed frame](screenshots/issue-003-fix-2026-10-30-before-a.png)
- [B trace](evidence/issue-003-fix-2026-10-30/before-b.json), [B failed frame](screenshots/issue-003-fix-2026-10-30-before-b.png)

The trace establishes a **delayed mutation-response race**, not merely initiator correlation. For A, relative to receiving SSE `starting`:

| Time | Browser observation |
| --- | --- |
| +0 ms | SSE says `starting`, accepted r1 / sequence 1 |
| +14 ms | Vue removes the iframe |
| +16 ms | Command response arrives with the same accepted snapshot but the previously captured `ready` status |
| +23 ms | Vue mounts a new iframe while the preview is restarting |
| +47 ms | Actual SSE `ready` arrives |
| +53 ms | The iframe finishes on Chromium's failed-load page |

Accepted revision/sequence filtering cannot order these messages: their authoring snapshots are identical. `receive()` unconditionally applied the response's stale preview status. Actual readiness subsequently assigned `ready` over `ready`; neither the iframe URL nor the existing `v-if` changed, so the failed frame was not navigated again. B's trace shows the same ordering. The parent explicitly inserted the failed iframe; a Slidev-initiated shutdown navigation is not needed to explain this reproduction. Slidev's config-change `loadData()` returns false before its normal HMR/full-reload processing.

A related render boundary also needs coverage: Vue can batch `starting` and `ready` before rendering, or a reconnect can miss `starting` entirely. A boolean/string readiness gate alone cannot guarantee a fresh frame in those cases.

## Smallest shared fix

- `session.mjs`: include a gateway-lifetime `previewVersion` in all envelopes; increment only when preview status changes. It is independent of document revisions and authority lease sequences. Cached SSE bootstrap and API responses carry the same versioned status.
- `app/composables/useAuthoring.js`: accept only newer preview versions, independently of accepted-snapshot filtering. A delayed command response cannot overwrite newer readiness.
- `app/app.vue`: key the existing readiness-gated iframe by that version. A completed restart remounts it even if intermediate renders/messages were missed. Its URL still uses this editor's selected slide.
- `preview.test.mjs` and `session.test.mjs`: focused regressions. The client test renders the actual app iframe binding through Vue's renderer and drives the real composable with SSE and a delayed API response.
- `README.md`: document preview ordering/recovery.

[Fixed source checksums](evidence/issue-003-fix-2026-10-30/fixed-source-sha256.txt) identify the verified implementation/tests.

No changes to `preview.mjs`, `server.mjs`, leases, accepted revisions, authority persistence, recovery rules, authentication, or preview security policy. No dependency, fixed reload delay, whole-editor reload, or reload on accepted edits/heartbeats was added.

## Automated verification

All commands below ran from the repository root:

| Check | Result |
| --- | --- |
| Focused preview/session tests | 4/4 pass |
| `mise exec -- pnpm --filter @slidev-live/structured-poc test` | **26/26 pass**, [output](evidence/issue-003-fix-2026-10-30/tests.txt) |
| `mise exec -- pnpm test` | **52/52 pass** (9 root, 17 source POC, 26 structured POC), [output](evidence/issue-003-fix-2026-10-30/all-tests.txt) |
| `mise exec -- pnpm --filter @slidev-live/structured-poc build` | Pass, [output](evidence/issue-003-fix-2026-10-30/build.txt) |

Negative controls, run only in the disposable copy with the final test harness:

- Restore pre-fix session/composable/template: tests fail at stale `ready` replacing `starting` and missing independent status versions. [Output](evidence/issue-003-fix-2026-10-30/regression-before.txt).
- Keep ordering fix but remove iframe key: test fails at the coalesced ready → ready frame identity assertion. [Output](evidence/issue-003-fix-2026-10-30/regression-without-key.txt).
- Restore the complete fix: all four focused tests pass again.

Regression assertions also cover unchanged frame identity on accepted/lease-style notifications, rejection of older status, readiness carried with an older accepted snapshot, selected-slide URL retention, and untouched retained edit buffers. ISSUE-001's compiler failure **did not recur**; its existing fix was preserved.

## Browser verification after the fix

Used the same disposable real-celld setup, with a supervisor restart to load the fix and fresh editor sessions. A selected slide 1; B selected slide 2. Both kept distinct unsaved presentation titles throughout.

| Accepted revisions | Initiator | Theme changes | Both frames rendered afterward |
| --- | --- | --- | --- |
| r3–r4 | A | default → seriph → default | Yes, slides 1 and 2 |
| r5–r6 | B | default → seriph → default | Yes, slides 1 and 2 |
| r7–r8 | A | default → seriph → default | Yes, slides 1 and 2 |
| r9–r10 | B | default → seriph → default | Yes, slides 1 and 2 |

**8/8 switches passed**. Each check waited for accepted/generated revisions and readiness, then inspected actual iframe headings (and B's chart/LinkCard), not just server readiness.

Additional checks:

- Normal Markdown updates rendered `HMR A` on A and `HMR B sequential` on B through native HMR. The original iframe elements survived; no iframe load/remount occurred on these edits or intervening lease renewals.
- Before r14, both editors retained distinct deliberately invalid Markdown inputs after validation rejection. A initiated another default → seriph restart. Both accepted previews rendered; unsaved titles and retained Markdown values remained intact. A's trace again contains a delayed command response with ready v17 **after** starting v18; this time no iframe was inserted until actual ready v19.
- **Reconnect during restart:** browser-only fault injection canceled/failed B's actual authoring SSE reader on `starting` at `1793389122057`. B missed the transition in application state and reconnected to ready v19 at `1793389123060`; the new version replaced the old iframe and rendered slide 2 automatically. This exercised the existing reconnect loop without changing application source or reloading the editor.
- **Reconnect after restart:** canceled A's authoring SSE reader after ready, observed Connecting/read-only followed by Live, and confirmed the iframe element was unchanged at the same preview version. Slide 1, unsaved title, and retained Markdown survived. As designed, disconnects require lease reacquisition/comparison; that behavior was not changed.

Final evidence: [A trace](evidence/issue-003-fix-2026-10-30/after-a.json), [B trace](evidence/issue-003-fix-2026-10-30/after-b.json), [A rendered preview with retained input](screenshots/issue-003-fix-2026-10-30-a.png), [B rendered preview with retained input](screenshots/issue-003-fix-2026-10-30-b.png). Error banners in the final screenshots are from the intentional SSE fault injection, not failed previews.

## Limits and cleanup

- One **separate concurrent-Markdown HMR mismatch** occurred during near-simultaneous r11/r12 writes: both writes were accepted/generated, A rendered its new heading, but B still showed `Revenue`. A subsequent sequential r13 Markdown edit rendered immediately without replacing B's iframe. This resembles the original report's unconfirmed concurrent-preview observation; it was not investigated or fixed as part of ISSUE-003. Sequential HMR passed; arbitrary concurrent HMR correctness is not claimed.
- Browser reconnect faults were injected into the SSE reader, not a complete network partition. No WAN/load/long-running, production, or credential-expiry testing. This is not per-browser render acknowledgement or general recovery from every possible preview/network failure.
- The existing Slidev/Twoslash FloatingVue warning and Nuxt large-chunk build warning remain.
- Only the two task-owned browser sessions and disposable supervisor/children were stopped. Confirmed all four test ports free afterward and removed the disposable copy after preserving evidence. The existing saved draft, root `.env`, live infrastructure, unrelated services, and pre-existing user changes were not modified. Original report evidence remains unchanged.
