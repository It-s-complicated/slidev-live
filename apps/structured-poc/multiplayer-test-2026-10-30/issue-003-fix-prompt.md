# Fix ISSUE-003: embedded preview recovery after a theme restart

Fix only ISSUE-003 from `apps/structured-poc/multiplayer-test-2026-10-30/report.md`. Read that report and its linked evidence first. Do not assume its tested working tree still matches the current code. Preserve existing user changes; do not fix unrelated findings or redesign multiplayer authoring.

## Reproduction and expected behavior

1. Run the structured POC in an isolated disposable copy, with separate authority state and generated workspace. Do not modify the existing saved draft, root `.env`, or live infrastructure. The documented local ports are 3040 (editor), 3041 (Slidev), 3042 (API), and 9877 (celld); do not stop unrelated services to free them.
2. Open two independent browser sessions and wait for both embedded previews to render. Select different slides.
3. In B, change the theme from `seriph` to `default`. Wait for the accepted/generated revisions to agree and the preview server to report ready.
4. The reported failure: B's iframe stays on Chromium's gray failed-load page, while A renders. It persisted for more than 12 additional seconds. Selecting another slide and returning recovers it. A previous `default` → `seriph` change initiated by A failed in A instead.

Expected: both embedded previews recover automatically after a theme restart, retaining each editor's selected slide. Accepted authoring state and pending local input must remain untouched.

Evidence: `screenshots/issue-003-*.png`, `evidence/issue-003-persistent-b.txt`, and `videos/issue-003-editor-{a,b}.webm`, relative to the report directory. The cause was not established by the original test; initiator-only behavior is an observation, not proof of a particular race.

## Starting points to trace

- `apps/structured-poc/preview.mjs`: serializes Slidev restart, sends IPC `starting` / `ready` / `error` messages.
- `apps/structured-poc/server.mjs`: forwards preview IPC into the draft session.
- `apps/structured-poc/session.mjs`: combines accepted snapshots, projection status, and preview readiness in SSE notifications and mutation responses.
- `apps/structured-poc/app/composables/useAuthoring.js`: `receive()` applies both SSE messages and API responses, filters stale accepted snapshots, and updates preview status.
- `apps/structured-poc/app/app.vue`: derives the URL from this editor's selected slide; already uses `v-if="preview === 'ready'"` on the iframe.

Trace the relative ordering of command responses, readiness messages, Vue renders, and iframe navigations for initiator and observer. Check whether a delayed response can overwrite newer preview status, whether Vue can coalesce readiness transitions, and whether Slidev triggers frame navigation during shutdown. These are hypotheses to investigate, not established causes. Server `ready` alone does not prove that a browser frame rendered.

## Fix and verification

- Reproduce before editing, identify the cause, and make the smallest complete fix at the appropriate shared layer.
- Do not merely add a fixed timeout, reload the whole editor, or reload the iframe on every accepted edit/lease heartbeat. A restart-generation token or ordered status messages may help only if the diagnosis supports them. Simply adding the existing readiness `v-if` again is not a fix.
- Preserve independent slide selection and ordinary Slidev HMR. Do not change leases, accepted revisions, persistence, retained-input recovery, authentication, or preview security policy.
- Add a focused regression test that fails without the fix, including any delayed-response ordering found to cause the failure.
- Verify both theme directions, with each editor initiating, over repeated switches. Also check different selected slides, normal Markdown HMR, and reconnect during/after restart.
- Run the relevant automated tests and the structured POC build. ISSUE-001 was a pre-existing component-test compiler failure; report it separately if still present rather than hiding it or silently expanding this task.
- Record verification steps/results and any remaining limits in a clearly dated follow-up, keeping the original report's historical evidence intact. Clean up only the test processes and browser sessions you started.

Finish with the root cause, changed paths, tests/browser checks performed, and anything still unverified.
