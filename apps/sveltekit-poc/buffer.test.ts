import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import { compileModule } from 'svelte/compiler';
import { DraftAuthority, initialState } from '../structured-poc/authority.ts';
import type { ReactiveEditBuffer } from './src/lib/edit-buffer.svelte.ts';
import type { BufferApi } from '../structured-poc/authoring-types.ts';

test('compiled Svelte rune buffer preserves edits during saves and requires review after lease loss', async () => {
  const temporary = await mkdtemp(join(import.meta.dirname, '.buffer-test-'));
  try {
    const harness = join(temporary, 'harness.svelte.ts');
    await writeFile(harness, `
      import { ReactiveEditBuffer } from '../src/lib/edit-buffer.svelte.ts';
      export class Probe {
        buffer = new ReactiveEditBuffer('entry:entry-intro');
        dirty = $derived(this.buffer.dirty);
        saving = $derived(this.buffer.saving);
      }
    `);
    const result = await build({
      entryPoints: [harness], bundle: true, write: false,
      platform: 'node', format: 'esm', packages: 'external', plugins: [{
        name: 'svelte-runes', setup(builder) {
          builder.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
            const ts = await transform(await readFile(path, 'utf8'), { loader: 'ts', target: 'esnext' });
            return { contents: compileModule(ts.code, { filename: path, generate: 'client' }).js.code, loader: 'js' };
          });
        },
      }],
    });
    const output = join(temporary, 'buffer.mjs'); await writeFile(output, result.outputFiles![0]!.text);
    const { Probe } = await import(pathToFileURL(output).href) as { Probe: new () => { buffer: ReactiveEditBuffer; dirty: boolean; saving: boolean } };
    let state = initialState();
    const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
    const owner = { id: 'a'.repeat(64), name: 'Alice' }, target = 'entry:entry-intro';
    const probe = new Probe(), buffer = probe.buffer;
    assert.equal(Object.hasOwn(buffer, 'value'), false, 'Base fields must not shadow Svelte rune accessors');
    buffer.acquire(authority.lease(owner, { action: 'acquire', target }));
    assert.equal(probe.dirty, false);
    const api: BufferApi = async (kind, body) => authority[kind](owner, body);
    buffer.change({ type: 'markdown', text: '# First input' });
    assert.equal(probe.dirty, true);
    let release!: () => void; const gate = new Promise<void>(resolve => release = resolve);
    const pending = buffer.save(async (kind, body) => { await gate; return authority[kind](owner, body); });
    assert.equal(probe.saving, true);
    buffer.change({ type: 'markdown', text: '# Typed while saving' });
    release(); await pending;
    assert.deepEqual(buffer.base, { type: 'markdown', text: '# First input' });
    assert.equal(buffer.dirty, true);
    await buffer.save(api); assert.equal(probe.dirty, false); assert.equal(buffer.version, 2);
    assert.equal(probe.saving, false);
    buffer.change({ type: 'markdown', text: '# Retain this' });
    const token = buffer.token!; buffer.lose('Connection lost');
    assert.equal(buffer.editable, false); assert.ok(buffer.recovery());
    authority.lease(owner, { action: 'release', target, token });
    buffer.acquire(authority.lease(owner, { action: 'acquire', target }));
    assert.equal(buffer.needsReview, true); assert.equal(buffer.editable, false);
    buffer.chooseRetained(); await buffer.save(api);
    assert.deepEqual(authority.snapshot().document.entries['entry-intro'], { type: 'markdown', text: '# Retain this' });
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
