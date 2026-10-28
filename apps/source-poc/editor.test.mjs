import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const script = await readFile(new URL('./editor.js', import.meta.url), 'utf8');

async function editor(t, setup = function () {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const elements = Object.fromEntries(['source', 'status', 'save', 'reload', 'preview-status', 'iframe'].map(function (id) {
    return [id, Object.assign(new EventTarget(), { value: '', textContent: '', disabled: true })];
  }));
  const api = {
    snapshot: { content: '# Initial', version: 0, materialized: true },
    calls: [],
    respond(options) {
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        if (body.version !== api.snapshot.version) return Response.json({ error: 'A newer version is saved.' }, { status: 409 });
        api.snapshot = { ...api.snapshot, content: body.content, version: body.version + 1 };
      }
      return Response.json(api.snapshot);
    },
  };
  const reply = api.respond;
  setup(api);
  const window = new EventTarget();
  const app = { elements, api, reply, window, confirmDiscard: false, confirmations: 0 };
  runInNewContext(script, {
    document: { querySelector(selector) { return elements[selector.replace('#', '')]; } },
    window, setTimeout, clearTimeout, setInterval,
    confirm() { app.confirmations++; return app.confirmDiscard; },
    fetch(url, options = {}) {
      if (url === '/api/preview') return Promise.resolve(Response.json({ state: 'ready' }));
      api.calls.push({ method: options.method ?? 'GET', body: options.body && JSON.parse(options.body) });
      return Promise.resolve().then(function () { return api.respond(options); });
    },
  });
  await setImmediate();
  app.input = function (content) {
    elements.source.value = content;
    elements.source.dispatchEvent(new Event('input'));
  };
  app.click = async function (id) {
    elements[id].dispatchEvent(new Event('click'));
    await setImmediate();
  };
  app.advance = async function (ms) {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  app.saves = function () { return api.calls.filter(function (call) { return call.method === 'PUT'; }); };
  return app;
}

test('Editor autosave waits for 750ms of idle typing and saves only the latest text', async function (t) {
  const app = await editor(t);
  app.input('# First');
  await app.advance(500);
  app.input('# Latest 👋');
  await app.advance(749);
  assert.equal(app.saves().length, 0);
  await app.advance(1);
  assert.deepEqual(app.saves(), [{ method: 'PUT', body: { version: 0, content: '# Latest 👋' } }]);
  assert.equal(app.elements.save.disabled, true);
  await app.advance(3000);
  assert.equal(app.saves().length, 1);
});

test('Editor refreshes clean source every two seconds without resetting unchanged text', async function (t) {
  const app = await editor(t);
  app.api.snapshot = { content: '# Remote edit', version: 1, materialized: true };
  await app.advance(2000);
  assert.equal(app.elements.source.value, '# Remote edit');
  assert.match(app.elements.status.textContent, /Saved v1/);
  let writes = 0;
  Object.defineProperty(app.elements.source, 'value', {
    get() { return '# Remote edit'; },
    set() { writes++; },
  });
  await app.advance(2000);
  assert.equal(writes, 0);
  assert.equal(app.saves().length, 0);
  assert.equal(app.confirmations, 0);
});

test('Editor skips automatic refresh while local edits await autosave', async function (t) {
  const app = await editor(t);
  await app.advance(1500);
  app.input('# Local edit');
  app.api.snapshot = { content: '# Remote edit', version: 1, materialized: true };
  await app.advance(500);
  assert.equal(app.elements.source.value, '# Local edit');
  assert.equal(app.api.calls.length, 1);
  assert.equal(app.confirmations, 0);
});

test('An in-flight refresh cannot overwrite new local edits', async function (t) {
  const app = await editor(t);
  let finish;
  app.api.respond = function () { return new Promise(function (resolve) { finish = resolve; }); };
  await app.advance(2000);
  app.input('# Typed during refresh');
  finish(Response.json({ content: '# Remote edit', version: 1, materialized: true }));
  await setImmediate();
  assert.equal(app.elements.source.value, '# Typed during refresh');
  assert.equal(app.elements.save.disabled, false);
  app.api.respond = app.reply;
  await app.advance(750);
  assert.deepEqual(app.saves()[0].body, { version: 0, content: '# Typed during refresh' });
});

test('Edits during a slow save are saved afterwards with the acknowledged version', async function (t) {
  const app = await editor(t);
  let finish;
  app.api.respond = function () { return new Promise(function (resolve) { finish = resolve; }); };
  app.input('# First');
  await app.advance(750);
  app.input('# Second');
  await app.advance(1000);
  assert.equal(app.saves().length, 1);
  app.api.snapshot = { content: '# First', version: 1, materialized: true };
  finish(Response.json(app.api.snapshot));
  await setImmediate();
  assert.equal(app.elements.source.value, '# Second');
  app.api.respond = app.reply;
  await app.advance(750);
  assert.deepEqual(app.saves().map(function (call) { return call.body; }), [
    { version: 0, content: '# First' },
    { version: 1, content: '# Second' },
  ]);
  assert.equal(app.elements.save.disabled, true);
});

for (const failure of ['conflict', 'network']) {
  test(`Editor pauses automatic writes and reads after a ${failure} save failure until manual reload`, async function (t) {
    const app = await editor(t);
    app.api.respond = function () {
      if (failure === 'network') throw new Error('Connection lost');
      return Response.json({ error: 'A newer version is saved.' }, { status: 409 });
    };
    app.input('# Keep this draft');
    await app.advance(750);
    assert.match(app.elements.status.textContent, /Automatic syncing is paused/);
    app.input('# Keep this newer draft');
    await app.advance(5000);
    assert.equal(app.elements.source.value, '# Keep this newer draft');
    assert.equal(app.api.calls.length, 2);
    assert.equal(app.elements.save.disabled, true);
    assert.match(app.elements.status.textContent, /Automatic syncing is paused/);
    app.api.respond = app.reply;
    await app.click('reload');
    assert.equal(app.elements.source.value, '# Keep this newer draft');
    app.confirmDiscard = true;
    await app.click('reload');
    assert.equal(app.elements.source.value, '# Initial');
    app.input('# Recovered');
    await app.advance(750);
    assert.equal(app.api.snapshot.content, '# Recovered');
  });
}

test('Manual Save flushes the debounce without a duplicate save', async function (t) {
  const app = await editor(t);
  app.input('# Save now');
  const leaving = new Event('beforeunload', { cancelable: true });
  app.window.dispatchEvent(leaving);
  assert.equal(leaving.defaultPrevented, true);
  await app.click('save');
  await app.advance(1000);
  assert.equal(app.saves().length, 1);
  const savedLeaving = new Event('beforeunload', { cancelable: true });
  app.window.dispatchEvent(savedLeaving);
  assert.equal(savedLeaving.defaultPrevented, false);
});

test('Cancelling a manual reload keeps the pending autosave', async function (t) {
  const app = await editor(t);
  app.input('# Keep editing');
  await app.click('reload');
  assert.equal(app.confirmations, 1);
  await app.advance(750);
  assert.equal(app.api.snapshot.content, '# Keep editing');
});

test('Automatic refresh retries failed startup reads and materialization', async function (t) {
  const app = await editor(t, function (api) {
    api.respond = function () { return Response.json({ error: 'Cell starting' }, { status: 503 }); };
  });
  assert.equal(app.elements.source.disabled, true);
  app.api.respond = app.reply;
  app.api.snapshot.materialized = false;
  await app.advance(2000);
  assert.equal(app.elements.source.disabled, false);
  assert.match(app.elements.status.textContent, /materialization failed/);
  app.api.snapshot.materialized = true;
  await app.advance(2000);
  assert.match(app.elements.status.textContent, /materialized for Slidev/);
});
