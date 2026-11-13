import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import * as Vue from 'vue';
import { compileTemplate } from 'vue/compiler-sfc';
import { initialState, DraftAuthority } from './authority.ts';
import { useAuthoring } from './app/composables/useAuthoring.ts';
import { previewUrlFor } from './app/preview-url.ts';
import { EditBuffer } from './edit-buffer.ts';
import type { DraftEnvelope, DraftMessage, PreviewState } from './authoring-types.ts';

// Render the actual iframe binding without the unrelated Nuxt/UI scaffolding.
const source = await readFile(new URL('./app/app.vue', import.meta.url), 'utf8');
const iframeSource = source.match(/<iframe\b[^>]+\/>/)?.[0]; assert.ok(iframeSource);
const compiled = compileTemplate({ source: iframeSource, filename: 'preview.vue', id: 'preview', compilerOptions: { mode: 'function' } });
assert.deepEqual(compiled.errors, []);
const render = new Function('Vue', compiled.code)(Vue);
interface TestNode { type: string; props: Record<string, unknown>; children: TestNode[]; parent: TestNode | null }
const node = (type: string): TestNode => ({ type, props: {}, children: [], parent: null });
const renderer = Vue.createRenderer<TestNode, TestNode>({
  createElement: node, createComment: node, createText: node,
  patchProp(el, key, _old, value) { el.props[key] = value; },
  setElementText() {}, setText() {},
  parentNode: el => el.parent,
  nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1] ?? null,
  insert(el, parent, anchor) {
    if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1);
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;
    parent.children.splice(index, 0, el); el.parent = parent;
  },
  remove(el) { el.parent?.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; },
});

test('preview links follow the editor host and selected slide', () => {
  assert.equal(previewUrlFor('http://127.0.0.1:3040/', 1), 'http://127.0.0.1:3041/1');
  assert.equal(previewUrlFor('http://localhost:3040/', 2), 'http://localhost:3041/2');
  assert.equal(previewUrlFor('http://192.0.2.10:3040/?editor=true#selection', 3), 'http://192.0.2.10:3041/3');
});

test('preview ignores delayed readiness, remounts coalesced restarts, and leaves edits/slide selection alone', async t => {
  const originals = { fetch: globalThis.fetch, window: globalThis.window, sessionStorage: globalThis.sessionStorage };
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  } });
  let stream!: ReadableStreamDefaultController<Uint8Array>, delayedResponse!: (response: Response) => void;
  globalThis.fetch = async (path, options) => {
    if (path === '/api/session') return Response.json({ id: 'editor', accessToken: 'test' });
    if (path === '/api/events') return new Response(new ReadableStream({ start(controller) {
      stream = controller;
      assert.ok(options?.signal); options.signal.addEventListener('abort', () => controller.error(new Error('aborted')));
    } }));
    return new Promise(resolve => { delayedResponse = resolve; });
  };
  let a!: ReturnType<typeof useAuthoring>;
  const scope = Vue.effectScope();
  const selectedSlide = Vue.ref(2), root = node('root');
  const app = renderer.createApp({ setup() {
    const authoring = scope.run(() => useAuthoring()); assert.ok(authoring); a = authoring;
    return { ...a, previewUrl: Vue.computed(() => previewUrlFor('http://192.0.2.10:3040/', selectedSlide.value)) };
  }, render });
  t.after(async () => {
    scope.stop(); await delay(10); // Let vue-db's deferred query disposal precede source cleanup.
    app.unmount(); Object.assign(globalThis, originals);
  });
  app.mount(root); await setImmediate();
  let state = initialState();
  const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  const snapshot = authority.snapshot();
  const envelope = (preview: PreviewState, previewVersion: number, s = snapshot): DraftEnvelope => ({ snapshot: s, projection: { revision: s.revision }, preview, previewVersion });
  async function send(...messages: DraftMessage[]) {
    stream.enqueue(new TextEncoder().encode(messages.map(message => `data: ${JSON.stringify(message)}\n\n`).join('')));
    await setImmediate(); await Vue.nextTick();
  }
  const iframe = () => root.children.find(el => el.type === 'iframe');
  await send(envelope('ready', 1));
  assert.equal(iframe()?.props.src, 'http://192.0.2.10:3041/2');
  a.buffers.retained = new EditBuffer('entry:entry-intro', { value: { type: 'markdown', text: 'Unsaved input' }, base: snapshot.document.entries['entry-intro'], version: 0 });
  const retained = JSON.stringify(a.buffers.retained.recovery());

  // The command captured ready before starting IPC; its response arrives after SSE starting.
  const command = a.api('command', { command: { op: 'undo' }, revision: snapshot.revision });
  await send(envelope('starting', 2));
  assert.equal(iframe(), undefined);
  delayedResponse(Response.json(envelope('ready', 1))); await command; await Vue.nextTick();
  assert.equal(a.preview.value, 'starting');
  assert.equal(iframe(), undefined, 'a stale response must not mount a frame against the stopped server');
  await send(envelope('ready', 3));
  const first = iframe(); assert.ok(first);

  // Both messages in one read can be applied before Vue renders either transition.
  await send(envelope('starting', 4), envelope('ready', 5));
  const restarted = iframe(); assert.ok(restarted); assert.notEqual(restarted, first, 'ready → ready still needs a fresh iframe');
  assert.equal(restarted.props.src, first.props.src);
  await send(envelope('starting', 4));
  assert.equal(a.preview.value, 'ready'); assert.equal(iframe(), restarted);

  // Accepted edits/lease notifications do not constitute a preview restart.
  const newer = { ...snapshot, revision: snapshot.revision + 1, sequence: snapshot.sequence + 1 };
  await send(envelope('ready', 5, newer));
  assert.equal(iframe(), restarted);
  // Preview IPC can carry the same/older accepted snapshot: its ordering is independent.
  await send(envelope('starting', 6), envelope('ready', 7));
  assert.notEqual(iframe(), restarted); assert.equal(a.snapshot.value?.revision, newer.revision);
  assert.equal(selectedSlide.value, 2);
  assert.equal(JSON.stringify(a.buffers.retained.recovery()), retained);
  assert.equal(iframe()?.props.src, 'http://192.0.2.10:3041/2');
});
