# PoC 2: Structured authoring → Slidev

Status: planning only. The authoring model and its supported feature set are the next design task; this document does not freeze a schema or select an implementation stack.

## Purpose

Explore whether a small structured authoring model makes collaborative, AI-assisted presentation creation easier than editing Slidev source directly—especially when inserting existing components and configuring their properties and data.

This experiment lives alongside [PoC 1: source editing](../source-poc/README.md), not in place of it:

| Experiment | Authoritative draft | Main question |
| --- | --- | --- |
| `apps/source-poc/` | Slidev Markdown source | Can we save source through a cell and render a reconstructible workspace? Collaborative text merging and AI edits remain unimplemented. |
| `apps/structured-poc/` | A structured presentation document | Can guided controls, collaborators, and AI edit the same model while Slidev remains the renderer? |

The [existing product notes](../../docs/initial-ideas.md) describe the source-first approach. PoC 2 deliberately explores an alternative; it does not settle the final product architecture or require rewriting PoC 1.

## Working direction

1. Humans and AI submit changes through the same authorized editing interface.
2. The accepted structured draft is the source of truth.
3. A generator projects that draft into an ordinary Slidev project: Markdown, component usages, and any required data/assets.
4. One workspace writer materializes accepted state. Generated files are reconstructible output, not a second independently editable draft.
5. Slidev supplies preview, compilation, and HMR through its existing development server.

Keep durable acceptance, file generation/materialization, and preview readiness distinct. A preview failure must not discard an accepted edit.

Use ordinary generated files first. The installed Slidev 53.0.0 has programmatic APIs and an internal `SlidevData` representation, but that compiler-oriented representation is not our persistence schema. Direct structured-input integration is not required for this experiment.

## Candidate authoring model—not yet a specification

Start by evaluating these concepts rather than designing a complete presentation AST:

- **Presentation:** schema version, deck configuration, ordered slides, and referenced data/assets.
- **Slide:** stable identity, layout, content, and presenter notes.
- **Markdown block:** editable prose and supported Slidev Markdown features.
- **Component instance:** stable identity, a catalogue component/version reference, validated properties, and optional data bindings.
- **Component catalogue entry:** pinned Vue implementation, property/data schema, defaults, and an example or preview.

Stable identities should let operations address a slide or block without relying on its current array index or generated line number. Schema version and saved-draft revision serve different purposes.

This does not imply that all content must become typed blocks. The boundary between Markdown, structured components, and possible raw Slidev content still needs to be chosen.

## Next design task: authoring model and its limits

Before implementing the editor, work through a few representative slides and record what the model supports, what is opaque, and what it rejects.

| Area | Question to resolve |
| --- | --- |
| Content granularity | Is a slide mostly Markdown with embedded component references, or an ordered list of Markdown/component blocks? How does ordinary typing cross block boundaries? |
| Composition | Are blocks flat? How do headings, prose, and components compose without requiring a general-purpose page builder? |
| Layouts and slots | Which layouts are supported initially? How do blocks target named slots such as the right column? What nesting is necessary? |
| Markdown boundary | Which Slidev syntax remains available inside a Markdown block? How are slide separators, frontmatter, notes, scripts, and styles prevented from accidentally changing document structure? |
| Components | Which existing components make useful test cases? Are slots/children supported, or only properties? Can users/AI change implementations, or only configure catalogue instances? |
| Properties and data | Which values are serializable and schema-validated? How are datasets/assets referenced? Are expressions, event handlers, and executable bindings excluded? |
| Identity and ordering | What happens when a block is moved or deleted while another person or AI edits it? How are missing targets handled? |
| Animations | Are click steps, transitions, and directives in scope? Can the first slice explicitly exclude them without invalidating the experiment? |
| Escape hatch | Do we need a raw Slidev slide? If introduced, which controls are unavailable inside it, and is conversion back to structured content unsupported? |
| Compatibility | Which feature omissions are acceptable? How are unsupported constructs surfaced instead of silently dropped or rewritten? |

The result should be a short supported-feature matrix, a provisional schema, and example drafts with their expected generated output. Avoid a complete Slidev grammar or a universal visual editor.

### Scenarios to design against

- A title/text slide that can be edited naturally.
- A slide combining prose with an existing data-driven component, inserted without writing Vue syntax.
- A two-column slide, to expose layout/slot assumptions before settling on a flat block list.
- The same component used twice with different properties or data.
- A source-first example that does not fit the proposed model, so the limitation is explicit.
- A human edit arriving while AI works from an older revision.

## Implementation milestones

### 0. Agree on the model boundary

- [ ] Work through the scenarios above.
- [ ] Choose the smallest model that represents the agreed examples.
- [ ] Record supported features, rejected constructs, and any opaque/raw content boundary.
- [ ] Define editing commands and stale-target/conflict behavior at the design level.

Do not select a collaboration engine merely because the document is JSON-like. Text merging, structural changes, and property conflicts have different requirements.

### 1. Local structured-authoring vertical slice

- [ ] Create one local draft with stable slide/block identities and versioned persistence.
- [ ] Edit Markdown, insert a catalogue component, and change its properties/data through guided controls.
- [ ] Generate a deterministic Slidev project from accepted state.
- [ ] Render it in a live preview and update it after edits.
- [ ] Reconstruct generated files from the saved draft after stopping and restarting.
- [ ] Keep generation/preview errors separate from save acknowledgements.

Use the existing local cell-backed authority and Slidev preview work as a baseline where practical. Keep PoC 1 working; extract shared code only when there is concrete reuse. Keep the two experiments' state, workspaces, and ports separate.

### 2. Two-editor collaboration

- [ ] Make accepted edits visible in a second editor.
- [ ] Exercise edits to different slides/blocks, simultaneous text edits, property changes, and reorder/delete conflicts.
- [ ] Verify reconnect/resync, durable acknowledgements, and recovery of unsaved/conflicting work.
- [ ] Define and test undo behavior before claiming a usable collaborative editing experience.

Structured state does not remove the need for text CRDT/OT or another explicit text-conflict strategy. Replacing whole Markdown strings is not equivalent to collaborative text merging. CRDT convergence also does not guarantee valid layouts or meaningful content.

### 3. AI through the same editing interface

- [ ] Give AI the supported schema, component catalogue, current snapshot, and draft revision.
- [ ] Let AI propose bounded operations such as inserting a slide/block or updating component properties.
- [ ] Validate operation targets, properties, and data references before accepting changes.
- [ ] Detect stale/conflicting proposals rather than overwrite intervening human edits.
- [ ] Make accepted AI changes reviewable and recoverable/undoable under the chosen editing semantics.

AI must not bypass the authority by writing generated workspace files directly. AI provider/SDK and approval UX remain open choices.

## Verification and comparison

Add focused tests as each milestone is implemented:

- Model validation and deterministic generation, including escaping of supported property values and Markdown boundaries.
- Component insertion/configuration and data-reference handling.
- Reconstruction, failed materialization, and failed preview without loss of accepted state.
- Concurrent editing, stale AI operations, and deleted/moved targets.
- Browser checks that accepted edits reach both the second editor and the rendered Slidev preview.

Compare the two PoCs on component-insertion effort, authoring flexibility, conflict behavior, AI edit reliability, and the amount of editor/generator code we must own. PoC 2 succeeds only if its usability gains justify its restrictions and maintenance cost.

## Explicit boundaries

- Local, single-presentation experiment first; no Coolify deployment or changes to the live smoke fleet.
- No production multi-tenancy, arbitrary dependency installation, or untrusted code execution. A preview child process is not a security sandbox; structured data does not automatically make generated Vue safe.
- No promise of lossless import or bidirectional synchronization with arbitrary Slidev projects. Generated source is inspectable output, not an independently writable representation.
- No requirement to support every Slidev feature, a full Markdown/Vue AST, arbitrary CSS positioning, or a general-purpose page builder.
- Raw-slide support, custom component implementation editing, animations, and complex dataset tooling are undecided—not silently included in the first milestone.
- Ready revisions, production publishing, offline collaboration, and production recovery guarantees are outside the initial slice.

No runnable application, dependencies, collaboration library, or final schema are introduced by this plan.

## References

- [Source PoC operation and limitations](../source-poc/README.md)
- [Source-first product notes](../../docs/initial-ideas.md)
- [Collaboration and sync research](../../docs/research/collaboration-and-sync.md)
- [Programmatic Slidev session research](../../docs/research/programmatic-slidev-session.md)
- [Slidev syntax and entry files](https://sli.dev/guide/syntax)
- [Slidev project structure](https://sli.dev/custom/directory-structure)
