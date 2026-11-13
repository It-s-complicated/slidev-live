# PoC 2: Layout-aware structured authoring → Slidev

Status: implemented local design record. The manual, layout-aware editor with Markdown/component entries per layout slot, live authoring updates for collaborators, and a live Slidev preview—not WYSIWYG—runs in `apps/structured-poc/` on Nuxt + Nuxt UI + TanStack DB. `apps/sveltekit-poc/` applies the same authority and editing model through SvelteKit remote functions. Hosted deployment, simultaneous text merging, and production isolation remain open; dependency versions are pinned in each app.

## Purpose

Explore whether a small structured authoring model makes presentation creation easier than editing Slidev source directly—especially when inserting reusable Vue components and configuring their properties and data. The workflow works by hand, with accepted changes reaching every collaborator's editor and Slidev preview. AI uses the same editing interface; a reviewed-proposal path is implemented locally.

These structured experiments live alongside [PoC 1: source editing](../source-poc/README.md), not in place of it:

| Experiment | Authoritative draft | Main question |
| --- | --- | --- |
| `apps/source-poc/` | Slidev Markdown source | Can we save source through a cell and render a reconstructible workspace? Collaborative text merging and AI edits remain unimplemented. |
| `apps/structured-poc/` | A structured presentation document | Can guided controls, collaborators, and AI edit the same model while Slidev remains the renderer? |
| `apps/sveltekit-poc/` | The same structured document | Does SvelteKit `query.live`/remote commands fit the same authority and Slidev preview? |

The [existing product notes](../../docs/initial-ideas.md) describe the source-first approach. PoC 2 deliberately explores an alternative; it does not settle the final product architecture or require rewriting PoC 1.

## Working direction

1. Humans and AI submit changes through the same authorized editing interface.
2. The accepted structured draft is the source of truth.
3. A generator projects that draft into an ordinary Slidev project: Markdown, component usages, and any required data/assets.
4. One workspace writer materializes accepted state. Generated files are reconstructible output, not a second independently editable draft.
5. Slidev supplies preview, compilation, and HMR through its existing development server. All collaborators view the same presentation's shared Slidev instance.
6. Accepted authoring changes also flow back into every connected editor's TanStack DB collections. This is required alongside the rendered preview, not an optional metadata enhancement.

### Two live update paths

| Path | Flow |
| --- | --- |
| Authoring UI | Editor mutation → authorized draft authority → durable acceptance → subscription update → TanStack DB collections in every editor → reactive forms/lists |
| Rendered preview | Accepted draft → generator/workspace writer → `slides.md` and required Vue files → shared Slidev dev server → HMR to every embedded preview |

TanStack DB manages the client-side authoring view; it does not replace Slidev rendering or become a second durable draft authority. Live queries derive slide ordering, effective layouts, slot contents, and placed/unplaced content from synchronized collections. Mutations submit bounded editing commands to the authority rather than writing generated files.

The sync integration needs an authorized initial snapshot plus an ongoing accepted-change feed. The implemented Nuxt gateway broadcasts complete revisioned snapshots over authenticated SSE; the original design proposed WebSocket. For one small presentation, complete snapshots are sufficient initially; a per-entity delta/replay protocol is not required. Bootstrap/reconnect must recover a current snapshot without losing changes between fetching and subscribing. Reject older snapshots and apply each accepted revision coherently so references and their content do not become visible from different revisions.

Local input and optional optimistic state are distinct from server acceptance. A rejected/stale mutation must retain recoverable user input; only authority-accepted state feeds other clients and the generator. A save can succeed before materialization or HMR completes. Keep durable acceptance, file generation/materialization, and preview readiness distinct; a preview failure must not discard an accepted edit.

Use ordinary generated files first. The installed Slidev 53.0.0 has programmatic APIs and an internal `SlidevData` representation, but that compiler-oriented representation is not our persistence schema. Direct structured-input integration is not required for this experiment.

## Authoring experience: forms plus a real preview

The middle ground is a slide list, a layout-aware editor, and the rendered Slidev preview. Authors do not edit a canvas or generated Vue/Markdown source.

Everything needed for the first slice must be available manually:

- Add, select, delete, and reorder individual slides. Up/down buttons are sufficient; drag-and-drop is not required.
- Select a presentation theme and a default layout.
- For each slide, select either **Use presentation default** or an explicit layout.
- Show one editor section per slot of the effective layout, with human-readable labels such as Left and Right.
- Create Markdown/component content entries independently of slides, then place them into layout slots. Slots hold references, not the content itself.
- Remove, reorder, and move placements between slots. Removing a placement retains its content entry and component data.
- Show a content list with placement counts, Placed/Unplaced status, and current editing owner so retained entries can be reused, edited, or explicitly deleted.
- Acquire an edit lease before enabling a content form. Other users can view live updates but see that instance as read-only while it is being edited.
- Edit Markdown in a text area. A chunk can contain multiple paragraphs, headings, or lists; this is not a paragraph-level document AST.
- Select a component and edit its properties/data using a small component-specific form. No Vue syntax or AI is needed.
- Edit presenter notes separately and inspect the live preview for the rendered result and overflow.

Each Markdown chunk has its own input. Inserting a component between paragraphs means splitting that chunk into two entries; a split/merge convenience can wait. Form controls and the preview need not have pixel-for-pixel correspondence. A polished rich-text editor, generic schema-to-form builder, and WYSIWYG interactions are not prerequisites.

## Working authoring model

- **Presentation:** schema version, title, theme reference, default layout, a content-entry registry keyed by stable identity, and ordered slides.
- **Slide:** stable identity, optional layout override, presenter notes, and a map of layout slots to ordered placements.
- **Placement:** stable identity and a reference to a content entry. It has no independent copy of the entry's properties/data.
- **Markdown entry:** Markdown text, stored in the presentation's content registry rather than inside a slide.
- **Component entry:** a pinned catalogue component reference and validated JSON properties, including arrays of data objects. The complete instance lives in the content registry; its data remains coupled to that instance, not its slide placement.
- **Catalogue metadata:** approved themes/layouts and their slot definitions; approved components with pinned Vue implementations, property schemas, defaults, and sample values.

The catalogue is application-owned metadata, not another editable part of each draft. Initially, two components and a small layout registry are enough; a catalogue-management application is not needed. Slot names come from the layout, not from user-created containers. There is no arbitrary nesting or component children/slots in the first slice.

Stable slide/entry/placement identities—not array positions or generated line numbers—are operation targets. All placements must reference existing entries. A component instance can have multiple placements, including on different slides; editing that instance updates every occurrence. The editor must show its usage count so shared changes are not surprising. **Reuse** adds another placement referencing the same entry; **Duplicate** creates an independent entry with copied properties/data. The same reference mechanics apply to Markdown entries. Per-placement property overrides are outside the first slice.

Content lifetime is independent of placement: removing a placement, removing a slot, or deleting a slide does not garbage-collect entries. Unplaced entries are saved but not rendered. Permanently deleting an entry is a separate explicit action, permitted only when it is unplaced. Presenter notes still belong to their slide; deleting that slide deletes its notes.

Schema version and saved-draft revision serve different purposes; revision belongs to the saved-state/editing protocol rather than the content schema.

### Exclusive editing through short-lived leases

Use the existing single draft authority to manage exclusive edit leases, rather than introducing a text-merging engine for this PoC:

- A lease covers one content entry—its Markdown or all component properties/data—not one placement. Reusing an instance therefore shares its edit lock across all slides. Different entries can be edited concurrently. Use the same mechanism for a slide's presenter-notes field.
- Entering edit mode acquires the lease and current target state/version. The owner is an authenticated editor session, not just a user account, so two tabs do not silently share editing rights. Other editors see the owner and read-only live content; they can still work elsewhere.
- Acquisition, renewal, release, and writes are serialized by the authority. Renewals/releases and writes verify the current owner/session and lease token; content mutations also check a target-version precondition. Only the owner receives the token; other clients receive owner/expiry metadata. A client-side disabled field alone is not enforcement. A new acquisition gets a new token, so delayed operations from a previous holder cannot succeed.
- Leases have a short server-timed expiry and periodic renewal. Release after confirmed saves when finishing editing; tab-close release is best effort and expiry handles crashes/disconnects. No forced takeover of an unexpired lease is needed initially.
- Losing/expiring a lease stops autosave and preserves unsaved input for recovery. Reconnect/reacquisition must compare against current accepted state before resubmitting; never silently replay stale text with a fresh token.
- Lease ownership is separate live coordination state, not part of the authored document or generated files. Ownership/expiry changes sync separately; heartbeats do not advance content revisions or regenerate `slides.md`. Authority restart invalidates outstanding leases; clients must reacquire, and old tokens remain invalid.
- Slide ordering, layouts, and placement changes remain short, serialized, revision-checked commands. Removing a placement does not require the referenced entry's edit lease because its content survives. Deleting a resource must not bypass another session's lease; deleting an entry also requires zero placements.
- AI uses the same acquire/validate/release interface. A lease does not make an old AI proposal current: target versions still need validation.

This deliberately provides one writer per editable content item, not simultaneous typing in the same item. Locking does not replace durable acknowledgements, structural validation, undo, or preservation of rejected local work.

### Themes, layouts, and defaults

Slidev provides base layouts, while themes are packages that supply styling and may add or override layouts. PoC 1 already depends on `@slidev/theme-default`; the structured PoCs have their own pinned dependencies. Both **default** and **seriph** are pinned and registered. Theme selection chooses from preinstalled packages; it must not trigger arbitrary dependency installation.

Start with these layouts, verified under both selected themes:

| Layout | Slots shown in the editor |
| --- | --- |
| `default` | `default` → Content |
| `cover` | `default` → Content |
| `two-cols` | `default` → Left; `right` → Right |

An absent slide layout means inherit the presentation default. An explicit override remains unchanged when the default changes. Resolve the effective layout before generating each slide, including the first slide, rather than relying on Slidev's implicit first-slide layout.

Layout/default/theme changes must validate every affected slide. Preserve placements in matching slots; when a slot disappears, remove its placements but retain the full content entries and component data in the content list. Report removed placements and which entries became Unplaced after losing their last placement; entries still used elsewhere remain Placed. Never silently delete content or concatenate it into another slot. Theme overrides must match our registered slot contracts before being offered. Theme changes may restart Slidev rather than update through HMR; accepted settings and preview readiness remain separate states.

### Supported-feature boundary for the first slice

| Area | Supported | Deferred or rejected |
| --- | --- | --- |
| Slide management | Manual creation, deletion, ordering, layout overrides and inheritance; retained content when slots disappear | Canvas positioning, nested containers |
| Text | Markdown headings, paragraphs, emphasis, lists, tables, links, ordinary static code fences | Embedded Vue/HTML, expressions, scripts/styles, executable code fences, click directives |
| Structure | Slide/layout/slot controls; separate notes field | Slide separators, frontmatter, slot markers, slide/snippet imports inside Markdown inputs |
| Components | Two pinned Vue components; JSON properties and inline arrays of objects | Implementation editing, event handlers, expressions, component children/slots |
| Data | Inputs owned by persistent component instances; multiple placements can reference one instance; manual data forms | Separate shared datasets, per-placement property overrides, uploads, column mapping, live connectors, asset tooling |
| Collaboration | Live accepted-state updates and authority-enforced per-content edit leases | Simultaneous typing in one item, offline edits, forced lock takeover |
| Appearance | Two approved theme packages and registered layouts | Arbitrary CSS, arbitrary theme/dependency installation, animations |
| Escape hatch | Inspectable generated source | Raw Slidev slides, source round-tripping, arbitrary-project import |

Markdown validation must distinguish actual structural syntax from text inside fenced code and prevent unfinished constructs from consuming later generated entries. Unsupported constructs produce an actionable entry/field error rather than being stripped; validation errors preserve the author's input for correction. A link must not introduce an executable URL. Notes and property strings are safely serialized; accepting JSON does not itself make generated Vue safe. The model tests and [`unsupported-source.md`](./fixtures/unsupported-source.md) cover these rules.

### Two component test cases

**`BarChart`** — a Vue component accepting `title: string` and `items: Array<{ label: string; value: number }>` and rendering labelled horizontal bars with their values. This exercises a scalar property plus a set of data objects without needing a charting dependency. The manual editor has a title field and editable label/value rows, with add/remove/reorder controls. Values must be finite and non-negative; empty and all-zero inputs need deliberate empty/zero states rather than invalid widths. Labels and values remain available as accessible text.

**`LinkCard`** — a simpler, styled anchor accepting `title: string`, `href: string`, and optional `description: string`. Render a bordered card with a small arrow and visible link text; no fetched metadata, images, or icon dependency. The manual editor is a few text fields. Initially accept only absolute HTTP(S) destinations, retaining normal keyboard/link behavior.

Both are local Vue fixtures in `fixtures/`, not components from another package. Their styles should work under both selected themes without depending on one theme's private classes. Creating a new instance copies the example's default properties; configuring it must not mutate a different instance. Reusing an existing instance intentionally shares all of its properties/data across placements.

### Reference draft shape and generated example

The following is a design example, not a frozen persistence contract. Component implementations resolve through the pinned application catalogue. Small datasets live directly in their component instances' properties; slide slots contain placements with their own IDs and an `entryId` reference.

```json
{
  "schemaVersion": 1,
  "title": "Quarterly review",
  "theme": "default",
  "defaultLayout": "default",
  "entries": {
    "entry-intro": {
      "type": "markdown",
      "text": "# Quarterly review\n\nResults and next steps."
    },
    "entry-summary": {
      "type": "markdown",
      "text": "# Revenue\n\nProduct A leads."
    },
    "entry-report": {
      "type": "component",
      "component": "link-card@1",
      "props": { "title": "Full report", "href": "https://example.com/report" }
    },
    "entry-chart": {
      "type": "component",
      "component": "bar-chart@1",
      "props": {
        "title": "Revenue by product",
        "items": [ { "label": "Product A", "value": 42 }, { "label": "Product B", "value": 27 } ]
      }
    }
  },
  "slides": [
    {
      "id": "slide-intro",
      "notes": "Introduce the review.",
      "slots": { "default": [{ "id": "placement-intro", "entryId": "entry-intro" }] }
    },
    {
      "id": "slide-results",
      "layout": "two-cols",
      "notes": "",
      "slots": {
        "default": [
          { "id": "placement-summary", "entryId": "entry-summary" },
          { "id": "placement-report", "entryId": "entry-report" }
        ],
        "right": [{ "id": "placement-chart-results", "entryId": "entry-chart" }]
      }
    },
    {
      "id": "slide-detail",
      "notes": "",
      "slots": { "default": [{ "id": "placement-chart-detail", "entryId": "entry-chart" }] }
    }
  ]
}
```

Expected generated `slides.md` (with the pinned Vue files available under `components/`):

```md
---
theme: default
title: Quarterly review
layout: default
---

# Quarterly review

Results and next steps.

<!--
Introduce the review.
-->

---
layout: two-cols
---

# Revenue

Product A leads.

<LinkCard title="Full report" href="https://example.com/report" />

::right::

<BarChart title="Revenue by product" :items='[{"label":"Product A","value":42},{"label":"Product B","value":27}]' />

---
layout: default
---

<BarChart title="Revenue by product" :items='[{"label":"Product A","value":42},{"label":"Product B","value":27}]' />
```

This illustrates the projection, not an instruction to concatenate unescaped properties into tags. The generator resolves placed entries, safely serializes their supported values, and omits unplaced content. An entry ID never becomes executable source.

Changing `slide-results` to `layout: default` removes `placement-chart-results`. `entries["entry-chart"]` and all its properties/data remain unchanged; the same instance still renders on `slide-detail`. Removing its last placement would mark it Unplaced, not delete it. Editing the shared chart's title/items updates both occurrences in the original example.

### Design checks covered by the implementation

- Shared-instance behavior has a fixture with two independent instances of the same component; duplication does not create shared data.
- Tests cover changing an inherited layout and a theme, including retaining and restoring entries from removed slots.
- A source-first slide using custom Vue/scripts or click animations is recorded as an explicit unsupported example, not an automatic conversion case.
- Commands cover deck settings; slide insertion/deletion/movement/layout/notes; content creation/duplication/explicit deletion/Markdown/property edits; placements; and lease acquisition/renewal/release. Content edits address entry IDs; occurrence moves/removals address placement IDs and destination slots/anchors, not only array indices.
- The authority rejects missing/deleted targets, dangling references, duplicate placement IDs, invalid lease tokens, stale target versions, and invalid resulting state. Multiple placements referencing one entry are valid.
- Scoped version preconditions let independent content edits avoid conflicts just because the overall draft revision advanced. An overall accepted revision remains for sync/materialization. Structural conflict and undo behavior are finalized; lease-based exclusive editing is the chosen alternative to simultaneous text merging for this PoC.

## Application framework, UI toolkit, and live authoring state

**Nuxt + Nuxt UI + TanStack DB is the implemented Nuxt stack for this PoC; SvelteKit remote functions are the alternative implementation.** Vue is a natural fit for the authoring forms and portable catalogue components, but Slidev stays a separate live renderer/runner. Nuxt provides application routing, server endpoints, authentication integration, and deployment conventions; it does not provide slide generation or collaborative editing semantics. SvelteKit is implemented as a variant; TanStack Start remains a viable host for the same authority and Slidev preview.

Nuxt UI can supply the editor shell (resizable dashboard panels), inputs/selectors, dialogs, and form validation, including nested property/array errors. It does not automatically generate component-specific forms or decide content placement/lifetime. Its TipTap-based Editor supports Markdown and could improve individual text entries later; that is not WYSIWYG Slidev editing, and supported-syntax round-tripping would need testing. Keep the initial Markdown text area unless that experiment proves useful.

Nuxt UI also supports ordinary Vue/Vite applications, so using it does not require Nuxt. Keep presentation fixtures as portable Vue components with explicit properties and styling; do not assume Nuxt auto-imports, composables, or Nuxt UI setup exist inside Slidev.

TanStack DB's Vue adapter is a natural fit for shared authoring state, independently of TanStack Start. Its collections/live queries hold the content library, slides, slot references, and settings, with mutation handlers submitting edits to the existing draft authority. The accepted-state sync integration is implemented in the Nuxt PoC with one normalized collection, a complete-snapshot commit, coherent revision/epoch filtering, and reconnect. Nuxt's ordinary fetch helpers are not a substitute for this subscription. The authority's leases supply the exclusive-editing semantics; TanStack DB exposes their live ownership state but is not the lock arbiter.

## Implementation milestones

The local milestones below are implemented in the two structured PoCs; broader hosted-product work remains open.

### 0. Agree on the model boundary

- [x] Review the proposed slot/entry model and the two component contracts above.
- [x] Validate both themes' registered layout/slot contracts and select pinned dependency versions.
- [x] Turn the example and remaining design checks into validation/generation fixtures, including rejected Markdown and content retention/restoration across layout changes.
- [x] Finalize the provisional schema, editing commands, and stale-target/conflict behavior at the design level.
- [x] Specify the TanStack DB snapshot/subscription and mutation-acknowledgement integration with the draft authority, including coherent revisions and reconnect.

Use authority-enforced edit leases for the initial collaboration model. Do not add a CRDT/OT engine merely because live updates are required; revisit text merging only if simultaneous typing in one item becomes a requirement.

### 1. Local structured-authoring vertical slice

- [x] Create one local draft with stable slide/entry identities and versioned persistence.
- [x] Connect the Nuxt editor's TanStack DB collections to accepted draft state and route mutations through the authority.
- [x] Implement lease acquisition/renewal/release, server-side mutation enforcement, and visible owner/read-only/lost-lease states.
- [x] Implement manual slide creation/deletion/ordering, theme/default-layout selection, and per-slide layout overrides.
- [x] Implement the persistent content list and per-slot placement editors; create/edit/place/unplace/reorder/move Markdown and component entries without requiring AI.
- [x] Implement the two Vue component fixtures and their small property/data forms.
- [x] Validate settings, Markdown boundaries, component inputs, and layout changes without silently dropping content.
- [x] Generate a deterministic Slidev project from accepted state, including the required pinned component implementations.
- [x] Render it in a live preview and update it after edits.
- [x] Reconstruct generated files from the saved draft after stopping and restarting.
- [x] Keep generation/preview errors separate from save acknowledgements.

Use the existing local cell-backed authority and Slidev preview work as a baseline where practical. Keep PoC 1 working; extract shared code only when there is concrete reuse. Keep all three experiments' state, workspaces, and ports separate.

### 2. Two-editor collaboration

- [x] Subscribe both editors to accepted authoring changes; verify their TanStack DB queries/forms/lists update without a manual reload.
- [x] Verify both embedded previews update from the same generated files through the shared Slidev server's HMR.
- [x] Exercise concurrent edits to different entries, same-entry lease contention, property changes, shared-instance edits across slides, and reorder/delete conflicts.
- [x] Verify lease expiry, disconnect/restart/reacquisition, delayed old-token rejection, and preservation of unsaved input after losing a lease.
- [x] Verify snapshot/subscription bootstrap, stale snapshot rejection, reconnect/resync, coherent cross-collection revisions, durable acknowledgements, and recovery of unsaved/conflicting work.
- [x] Define and test undo behavior before claiming a usable collaborative editing experience.

Leases are the explicit first-slice text/property conflict strategy: other editors follow accepted updates but do not type into the same item concurrently. This avoids a text CRDT/OT integration without pretending whole-string replacement is collaborative text merging. Structural commands still require validation and stale-target handling.

### 3. AI through the same editing interface

- [x] Give AI the supported schema, component catalogue, current snapshot, and draft revision.
- [x] Let AI propose bounded operations such as inserting a slide/entry or updating component properties.
- [x] Validate operation targets, properties, inline data, and layout slots before accepting changes.
- [x] Acquire the required edit leases and detect stale/conflicting proposals rather than overwrite intervening human edits; do not take over an active human lease.
- [x] Make accepted AI changes reviewable and recoverable/undoable under the chosen editing semantics.

AI must not bypass the authority by writing generated workspace files directly. AI provider/SDK and approval UX remain open choices.

## Verification and comparison

Add focused tests as each milestone is implemented:

- Model validation and deterministic generation, including escaping of property/notes values, Markdown boundaries, and executable-URL rejection.
- Manual slide/content/placement management, layout inheritance, theme selection/restart, and content retention/restoration after slot or slide removal.
- Referential integrity, unique placement IDs, shared-instance reuse, independent duplication, explicit deletion of unplaced content, and omission of unplaced content from generated slides.
- Lease contention, owner/session authorization, renewal/expiry/restart, rejection of superseded tokens, current-state checks on reacquisition, and recoverable local input after lease loss.
- Both component forms, repeated instances with independent properties, array/object serialization, and chart empty/all-zero/invalid-value cases.
- Component rendering and accessible links/chart text under both approved themes.
- Reconstruction, failed materialization, and failed preview without loss of accepted state.
- Concurrent editing, stale AI operations, and deleted/moved targets.
- Browser checks that one editor's accepted edits update the other editor's content/forms/lists and both live Slidev previews without a manual reload.
- Sync bootstrap/reconnect, stale responses, coherent reference/content updates, and preservation of pending or rejected local edits.

Compare the source PoC and the two structured variants on component-insertion effort, authoring flexibility, conflict behavior, AI edit reliability, and the amount of editor/generator code we must own. The structured experiments succeed only if their usability gains justify their restrictions and maintenance cost.

## Explicit boundaries

- Local, single-presentation experiment first; no Coolify deployment or changes to the live smoke fleet.
- No production multi-tenancy, arbitrary dependency installation, or untrusted code execution. A preview child process is not a security sandbox; structured data does not automatically make generated Vue safe.
- No promise of lossless import or bidirectional synchronization with arbitrary Slidev projects. Generated source is inspectable output, not an independently writable representation.
- No requirement to support every Slidev feature, a full Markdown/Vue AST, arbitrary CSS positioning, or a general-purpose page builder.
- The first slice excludes WYSIWYG/rich-text editing, raw slides, custom component implementation editing, animations, shared dataset bindings, and complex dataset tooling. Revisit only when the manual slot/entry workflow exposes a concrete need.
- Ready revisions, production publishing, offline collaboration, and production recovery guarantees are outside the initial slice.

The local first slice is implemented in the two structured apps; this plan does not introduce a hosted deployment, collaboration library, CRDT/OT merge model, or final storage schema.

## References

- [Source PoC operation and limitations](../source-poc/README.md)
- [Source-first product notes](../../docs/initial-ideas.md)
- [Collaboration and sync research](../../docs/research/collaboration-and-sync.md)
- [Programmatic Slidev session research](../../docs/research/programmatic-slidev-session.md)
- [Slidev syntax and entry files](https://sli.dev/guide/syntax)
- [Slidev project structure](https://sli.dev/custom/directory-structure)
- [Nuxt UI forms](https://ui.nuxt.com/docs/components/form) and [dashboard panels](https://ui.nuxt.com/docs/components/dashboard-panel)
- [Nuxt UI Editor](https://ui.nuxt.com/docs/components/editor) and [plain Vue installation](https://ui.nuxt.com/docs/getting-started/installation/vue)
- [TanStack DB Vue adapter](https://tanstack.com/db/latest/docs/framework/vue/overview)
