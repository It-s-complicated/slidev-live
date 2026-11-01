import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import { compileModule } from 'svelte/compiler';
import type { Authoring } from './src/lib/authoring.svelte.ts';

test('the first observation cannot overwrite retained input before mount restores it', async (t) => {
  const temporary = await mkdtemp(join(import.meta.dirname, '.recovery-test-'));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    const harness = join(temporary, 'harness.ts');
    await writeFile(harness, `export { Authoring } from '../src/lib/authoring.svelte.ts';`);
    const result = await build({
      entryPoints: [harness], bundle: true, write: false,
      platform: 'node', format: 'esm', packages: 'external', plugins: [
        {
          // Remote functions need the SvelteKit request event; mount only awaits
          // createEditor, so keep the session pending for the whole test.
          name: 'remote-stub', setup(builder) {
            builder.onResolve({ filter: /authoring\.remote\.ts$/ }, () => ({ path: 'remote', namespace: 'stub' }));
            builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: 'export const createEditor = () => new Promise(() => {}); export const getSource = () => {}; export const watchDraft = () => undefined; export const mutateDraft = () => {};',
              loader: 'js',
            }));
          },
        },
        {
          name: 'svelte-runes', setup(builder) {
            builder.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
              const ts = await transform(await readFile(path, 'utf8'), { loader: 'ts', target: 'esnext' });
              return { contents: compileModule(ts.code, { filename: path, generate: 'client' }).js.code, loader: 'js' };
            });
          },
        },
      ],
    });
    const output = join(temporary, 'authoring.mjs'); await writeFile(output, result.outputFiles![0]!.text);
    const { Authoring } = await import(pathToFileURL(output).href) as { Authoring: new () => Authoring };

    const stored = new Map<string, string>();
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true, value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, String(value)),
        removeItem: (key: string) => void stored.delete(key),
      },
    });
    const key = 'sveltekit-poc:recovery';
    const retained = { value: { type: 'markdown', text: '# Retained' }, base: { type: 'markdown', text: '# Accepted' }, version: 3 };
    const saved = JSON.stringify({ 'entry:entry-intro': retained });
    stored.set(key, saved);

    const a = new Authoring();
    // The page's first $effect observes the draft before onMount runs mount().
    a.observe(undefined, false);
    assert.equal(stored.get(key), saved, 'Persistence before restoration must not clear retained input');

    const stop = a.mount();
    // Register cleanup before asserting so a failed assertion cannot leave the
    // interval from mount() keeping the test run alive.
    t.after(() => stop());
    const restored = a.buffers['entry:entry-intro'] as unknown as { value?: { text?: string }; needsReview?: boolean } | undefined;
    assert.equal(restored?.value?.text, '# Retained');
    assert.equal(restored?.needsReview, true);
    a.persist();
    assert.match(stored.get(key)!, /# Retained/, 'Persistence resumes after restoration');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
    await rm(temporary, { recursive: true, force: true });
  }
});
