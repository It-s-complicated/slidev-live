import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import * as Vue from 'vue';
import { compileTemplate } from 'vue/compiler-sfc';
import { initialState, DraftAuthority } from './authority.mjs';
import { useAuthoring } from './app/composables/useAuthoring.js';
import { EditBuffer } from './edit-buffer.mjs';

// Render the actual iframe binding without the unrelated Nuxt/UI scaffolding.
const source = await readFile(new URL('./app/app.vue', import.meta.url), 'utf8');
const compiled = compileTemplate({ source: source.match(/<iframe\b[^>]+\/>/)[0], filename: 'preview.vue', id: 'preview', compilerOptions: { mode: 'function' } });
assert.deepEqual(compiled.errors, []);
const render = new Function('Vue', compiled.code)(Vue);
const node = type => ({ type, props: {}, children: [], parent: null });
const renderer = Vue.createRenderer({
  createElement: node, createComment: node, createText: node,
  patchProp(el, key, old, value) { el.props[key] = value; },
  setElementText() {}, setText() {},
  parentNode: el => el.parent,
  nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1],
  insert(el, parent, anchor) {
    if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1);
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;
    parent.children.splice(index, 0, el); el.parent = parent;
  },
  remove(el) { el.parent.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; },
});

test('preview ignores delayed readiness, remounts coalesced restarts, and leaves edits/slide selection alone', async t => {
  const originals = { fetch: globalThis.fetch, window: globalThis.window, sessionStorage: globalThis.sessionStorage };
  const storage = new Map();
  globalThis.window = new EventTarget();
  globalThis.sessionStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  let stream, delayedResponse;
  globalThis.fetch = async (path, options) => {
    if (path === '/api/session') return Response.json({ id: 'editor', accessToken: 'test' });
    if (path === '/api/events') return new Response(new ReadableStream({ start(controller) {
      stream = controller;
      options.signal.addEventListener('abort', () => controller.error(new Error('aborted')));
    } }));
    return new Promise(resolve => { delayedResponse = resolve; });
  };
  let a;
  const scope = Vue.effectScope();
  const selectedSlide = Vue.ref(2), root = node('root');
  const app = renderer.createApp({ setup() {
    a = scope.run(() => useAuthoring());
    return { ...a, previewUrl: Vue.computed(() => `http://127.0.0.1:3041/${selectedSlide.value}`) };
  }, render });
  t.after(async () => {
    scope.stop(); await delay(10); // Let vue-db's deferred query disposal precede source cleanup.
    app.unmount(); Object.assign(globalThis, originals);
  });
  app.mount(root); await setImmediate();
  let state = initialState();
  const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  const snapshot = authority.snapshot();
  const envelope = (preview, previewVersion, s = snapshot) => ({ snapshot: s, projection: { revision: s.revision }, preview, previewVersion });
  async function send(...messages) {
    stream.enqueue(new TextEncoder().encode(messages.map(message => `data: ${JSON.stringify(message)}\n\n`).join('')));
    await setImmediate(); await Vue.nextTick();
  }
  const iframe = () => root.children.find(el => el.type === 'iframe');
  await send(envelope('ready', 1));
  assert.equal(iframe().props.src, 'http://127.0.0.1:3041/2');
  a.buffers.retained = new EditBuffer('entry:entry-intro', { value: { type: 'markdown', text: 'Unsaved input' }, base: snapshot.document.entries['entry-intro'], version: 0 });
  const retained = JSON.stringify(a.buffers.retained.recovery());

  // The command captured ready before starting IPC; its response arrives after SSE starting.
  const command = a.api('command', {});
  await send(envelope('starting', 2));
  assert.equal(iframe(), undefined);
  delayedResponse(Response.json(envelope('ready', 1))); await command; await Vue.nextTick();
  assert.equal(a.preview.value, 'starting');
  assert.equal(iframe(), undefined, 'a stale response must not mount a frame against the stopped server');
  await send(envelope('ready', 3));
  const first = iframe(); assert.ok(first);

  // Both messages in one read can be applied before Vue renders either transition.
  await send(envelope('starting', 4), envelope('ready', 5));
  const restarted = iframe(); assert.notEqual(restarted, first, 'ready → ready still needs a fresh iframe');
  assert.equal(restarted.props.src, first.props.src);
  await send(envelope('starting', 4));
  assert.equal(a.preview.value, 'ready'); assert.equal(iframe(), restarted);

  // Accepted edits/lease notifications do not constitute a preview restart.
  const newer = { ...snapshot, revision: snapshot.revision + 1, sequence: snapshot.sequence + 1 };
  await send(envelope('ready', 5, newer));
  assert.equal(iframe(), restarted);
  // Preview IPC can carry the same/older accepted snapshot: its ordering is independent.
  await send(envelope('starting', 6), envelope('ready', 7));
  assert.notEqual(iframe(), restarted); assert.equal(a.snapshot.value.revision, newer.revision);
  assert.equal(selectedSlide.value, 2);
  assert.equal(JSON.stringify(a.buffers.retained.recovery()), retained);
  assert.equal(iframe().props.src, 'http://127.0.0.1:3041/2');
});
