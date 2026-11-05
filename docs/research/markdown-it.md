# Markdown parser choice: markdown-exit after a markdown-it investigation

Status: investigated and migrated 2026-10-30. Upstream releases and published package archives were checked against the public npm registry.

## Migration completed

The structured editor now directly depends on `markdown-exit@1.3.0`, matching the installed Slidev parser. `model.ts` uses the named `MarkdownExit` constructor; its validation and code-fence normalization rules are unchanged. The package manifest and lockfile replace the direct `markdown-it@14.3.3` dependency with this exact version. Slidev's transitive markdown-it dependencies remain resolved separately.

After the actual dependency update, all **26 structured-editor tests passed**, including the model, authority, component, client, preview, and session/gateway tests. The Worker also bundled successfully for `platform: browser`, `target: es2022`; its bundle includes markdown-exit and no markdown-it. Module resolution confirms that the editor and Slidev share the same installed markdown-exit package.

The remaining sections record the original investigation before migration. References to the editor's direct markdown-it pin describe that earlier state.

## Project findings

At the time of the investigation, the structured editor needed Markdown parsing, but its then-current tests did not demonstrate a requirement for markdown-it v14 specifically. A v14 copy is required by the installed Comark plugin in Slidev's dependency tree. These are separate reasons for the package's presence.

### Direct application use

[`apps/structured-poc/package.json`](../../apps/structured-poc/package.json) now pins `markdown-exit`. Before the migration, the validator lived in [`model.ts`](../../apps/structured-poc/model.ts) (then `model.mjs`) and was the only application source file importing `markdown-it` directly. It calls `parse()`, not `render()`:

- `validateMarkdown()` inspects parsed tokens to reject HTML/Vue, images, unsafe links, expressions, and unsupported code fences. Source-line checks separately reject Slidev structure. Parsing distinguishes syntax from literal examples inside code fences and decodes character entities before validation.
- `normalizedMarkdown()` uses token line ranges to convert code fences to sufficiently long backtick fences before generating Slidev source. This accommodates Slidev's slide splitter.

`html: true` lets the validator recognize and reject HTML tokens. The custom `validateLink` callback lets it inspect unsafe link targets and reject them explicitly instead of accepting them as ordinary text. The model is consumed by the cell authority and the Node materializer; Slidev renders the generated source. This implements the Markdown-boundary requirements in [`PLAN.md`](../../apps/structured-poc/PLAN.md).

### Why both major versions are installed

The installed manifests and [`pnpm-lock.yaml`](../../pnpm-lock.yaml) establish these paths:

| Consumer | Dependency path | Resolved parser |
| --- | --- | --- |
| Structured editor validation/generation (pre-migration) | `structured-poc → markdown-it` | `14.3.3` |
| Slidev Comark plugin | `@slidev/cli@53.0.0 → @comark/markdown-it@0.3.4 → peer markdown-it ^14.0.0` | `14.3.3` |
| Slidev syntax-highlighting integration | `@slidev/cli@53.0.0 → @shikijs/markdown-it@4.5.0 → markdown-it ^15.0.2` | `15.0.3` |
| Slidev Markdown rendering | `@slidev/cli@53.0.0 → markdown-exit ^1.3.0`; also via `unplugin-vue-markdown@32.1.1` | `markdown-exit@1.3.0` |

Both markdown-it majors already appear in committed HEAD `f9b5411`, before the structured editor's package was added. The duplication is therefore upstream dependency composition, not introduced by our direct import. The source PoC has no direct markdown-it dependency.

The structured app's package was untracked during this investigation. T3 checkpoint refs `bdbe455` and `cabbe4e` from 2026-10-29 already contain its exact `14.3.3` pin, but provide no explanatory rationale. No project document found explains choosing v14 over v15. Comark explains why v14 must remain in the tree; it does not prove why our independent validator was pinned to that major. The exact pin also prevents an ordinary install from selecting a newer release for the direct dependency.

### Compatibility checks and recommendation

The existing nine tests in [`model.test.ts`](../../apps/structured-poc/model.test.ts) passed with each of:

1. The current `markdown-it@14.3.3`.
2. `markdown-it@15.0.3` substituted only for the model's import using a Node module-resolution hook.
3. `markdown-exit@1.3.0` substituted in the same way.

The cell Worker also bundled successfully for `platform: browser`, `target: es2022` with all three parsers, using esbuild's in-memory `write: false` mode. Resolving Comark's `markdown-it/lib/token.mjs` import against v15 reproduced `ERR_PACKAGE_PATH_NOT_EXPORTED`.

These checks covered the then-current model fixtures and build compatibility, not full application behavior or dependency re-resolution after changing the manifest. The read-only `pnpm why` command could not open its package-manager store lock in the sandbox; dependency paths above were confirmed from installed package manifests, runtime source, and the lockfile instead.

Recommendation (later adopted): replace the validator's direct dependency with the same `markdown-exit` version used by Slidev, then validate the actual updated dependency graph and application. This reduces parser divergence. If retaining markdown-it, the model tests provide no demonstrated reason to stay on v14, but a direct v15 upgrade would still leave Comark's v14 requirement to resolve separately. Do not force all transitive copies to v15: the installed Comark runtime has a verified incompatible import. No dependency change was made during the original investigation; the migration is recorded above.

## Upstream version status

`14.3.3` is the current v14 legacy release, while `15.0.3` is the current latest release. Both were published on **2026-10-16**: 15.0.3 at 01:25 UTC and 14.3.3 at 01:47 UTC. Thus 14.3.3 is an older major version with a current patch, rather than an abandoned, years-old build. The registry labels these releases `v14-legacy` and `latest`, respectively. [npm release metadata](https://registry.npmjs.org/markdown-it), [npm versions](https://www.npmjs.com/package/markdown-it?activeTab=versions)

The v14 changelog explicitly records security backports from 15.0.1, 15.0.2, and 15.0.3 in v14.3.1, v14.3.2, and v14.3.3. This establishes recent maintenance; it does not establish a promised support lifetime. [v14.3.3 changelog](https://github.com/markdown-it/markdown-it/blob/14.3.3/CHANGELOG.md)

Both 14.3.3 and 15.0.3 are listed as patched for the October denial-of-service issues involving multiline reference definitions and inline HTML parsing. The HTML issue requires `html: true`; the reference-definition issue can occur with default options. This is evidence about those advisories, not a blanket security guarantee. [Reference-definition advisory](https://github.com/markdown-it/markdown-it/security/advisories/GHSA-gfr2-rv44-r23c), [HTML advisory](https://github.com/markdown-it/markdown-it/security/advisories/GHSA-vfgh-jcmw-g37q)

## Why v15 needs compatibility review

Version 15.0.0 was released on 2026-07-30. Relevant changes include:

- Internal imports such as `markdown-it/lib/token.mjs` are no longer exported; parser classes are exposed as static properties instead.
- `linkify-it` v6 changes automatic-link behavior, including disabling fuzzy links by default and treating Unicode punctuation as a link terminator.
- Types are bundled, replacing the separate `@types/markdown-it` package.
- Package entry points now use built ESM/CJS distributions. The obsolete `StateBlock#ddIndent` field was removed.

These are documented upstream changes, so replacing every transitive v14 copy with v15 would need plugin review. [v15 changelog](https://github.com/markdown-it/markdown-it/blob/15.0.3/CHANGELOG.md)

## Comark's v14 constraint

The published `@comark/markdown-it@0.3.4` package declares `markdown-it: ^14.0.0` as a peer and its runtime imports `markdown-it/lib/token.mjs`. That import conflicts with v15's package exports. This is a concrete reason for a v14 copy in a dependency graph using this plugin. [0.3.4 metadata](https://registry.npmjs.org/@comark%2fmarkdown-it/0.3.4), [published 0.3.4 archive](https://registry.npmjs.org/@comark/markdown-it/-/markdown-it-0.3.4.tgz), [markdown-it 15.0.3 exports](https://registry.npmjs.org/markdown-it/15.0.3)

Comark's current latest release is **0.4.0**, published 2026-10-16. It still declares the `^14.0.0` peer. Its published runtime no longer has that markdown-it deep import, but this alone does not establish v15 compatibility. Updating Comark therefore does not provide declared support for v15, and Slidev 53's `^0.3.4` dependency does not automatically select 0.4.0. [Comark registry metadata](https://registry.npmjs.org/@comark%2fmarkdown-it), [published 0.4.0 archive](https://registry.npmjs.org/@comark/markdown-it/-/markdown-it-0.4.0.tgz)

## Slidev already uses markdown-exit

The published `@slidev/cli@53.0.0` manifest depends on `markdown-exit: ^1.3.0`, `unplugin-vue-markdown: ^32.1.1`, and `@comark/markdown-it: ^0.3.4`; its built server imports `MarkdownExit`. The Vue Markdown plugin's published 32.1.1 runtime uses `createMarkdownExit` and depends on `markdown-exit: ^1.2.1`. Markdown-it-named plugins therefore do not imply that markdown-it itself is Slidev's primary rendering engine. [Slidev 53 metadata](https://registry.npmjs.org/@slidev%2fcli/53.0.0), [published Slidev archive](https://registry.npmjs.org/@slidev/cli/-/cli-53.0.0.tgz), [Vue Markdown plugin metadata](https://registry.npmjs.org/unplugin-vue-markdown/32.1.1), [published plugin archive](https://registry.npmjs.org/unplugin-vue-markdown/-/unplugin-vue-markdown-32.1.1.tgz)

The published markdown-exit 1.3.0 README claims compatibility with markdown-it **14.3.0** and its plugin API. Its official migration guide describes replacing the import and says most markdown-it plugins work. These are upstream compatibility claims, not proof that every parser output or plugin is identical. Aligning the application's validator with Slidev's engine is therefore a reasonable direction to test independently of a markdown-it v15 upgrade. [Published markdown-exit 1.3.0 archive](https://registry.npmjs.org/markdown-exit/-/markdown-exit-1.3.0.tgz), [official migration guide](https://markdown-exit.pages.dev/guide/migrate-from-markdown-it)
