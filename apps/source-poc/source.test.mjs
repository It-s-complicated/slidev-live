import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readOnlySourcePreview, restrictPreview } from './preview-policy.mjs';
import { createEditorServer } from './server.mjs';
import { createSession } from './session.mjs';
import { INITIAL_SOURCE, MAX_BODY_BYTES } from './protocol.mjs';
import worker, { SourceDocument } from './worker.js';

test('Preview disables direct HTTP and Monaco source writes without blocking read requests', function () {
  const writer = { name: 'slidev:monaco-write', configureServer() { assert.fail('Disk writer installed'); } };
  const policy = readOnlySourcePreview();
  policy.configResolved({ plugins: [writer] });
  assert.equal(writer.configureServer, undefined);
  const options = restrictPreview({ data: { config: { drawings: { persist: true } } }, utils: { define: {} } });
  assert.equal(options.data.config.editor, false);
  assert.equal(options.data.config.mcp, false);
  assert.equal(options.data.config.wakeLock, false);
  assert.equal(options.utils.define.__SLIDEV_FEATURE_EDITOR__, 'false');
  assert.equal(options.utils.define.__SLIDEV_FEATURE_WAKE_LOCK__, 'false');
  let middleware;
  policy.configureServer({ middlewares: { use(handler) { middleware = handler; } } });
  for (const [method, url, allowed] of [['GET', '/', true], ['GET', '/__mcp', false], ['POST', '/__slidev/slides/1.json', false]]) {
    let passed = false;
    let status;
    middleware({ method, url }, { writeHead(code) { status = code; return { end() {} }; } }, function () { passed = true; });
    assert.equal(passed, allowed);
    if (!allowed) assert.equal(status, 403);
  }
});

function fixture(t) {
  const database = new DatabaseSync(':memory:');
  t.after(function () { database.close(); });
  const state = { storage: { sql: {
    exec(sql, ...parameters) {
      const rows = database.prepare(sql).all(...parameters);
      return { toArray() { return rows; } };
    },
  } } };
  return { state, document: new SourceDocument(state) };
}

function put(document, content, version) {
  return document.fetch(new Request('http://cell/source', {
    method: 'PUT', body: JSON.stringify({ content, version }),
  }));
}

test('Source route authenticates reads and writes before activating a cell', async function () {
  const env = { SOURCE_TOKEN: 'secret', SOURCE: { idFromName() { assert.fail('Unauthorized request activated a cell'); } } };
  for (const method of ['GET', 'PUT']) {
    for (const token of ['', 'Bearer wrong']) {
      const response = await worker.fetch(new Request('http://cell/source', { method, headers: { Authorization: token } }), env);
      assert.equal(response.status, 401);
    }
  }
  assert.equal((await worker.fetch(new Request('http://cell/missing'), env)).status, 404);
});

test('Cell persists exact Unicode source and rejects stale concurrent replacements', async function (t) {
  const { document, state } = fixture(t);
  assert.deepEqual({ ...document.current() }, { version: 0, content: INITIAL_SOURCE });
  const content = '# Grüße 👋\n\n日本語\n';
  const responses = await Promise.all([put(document, content, 0), put(document, '# stale', 0)]);
  assert.deepEqual(responses.map(function (r) { return r.status; }), [200, 409]);
  assert.deepEqual(await responses[0].json(), { version: 1, content });
  assert.deepEqual({ ...new SourceDocument(state).current() }, { version: 1, content });
  assert.equal((await document.fetch(new Request('http://cell/source', { method: 'DELETE' }))).status, 405);
});

test('Malformed, invalid-version, and oversized saves cannot change accepted source', async function (t) {
  const { document } = fixture(t);
  for (const body of ['{', 'null', JSON.stringify({ version: -1, content: 'bad' }), JSON.stringify({ version: 0, content: 42 })]) {
    const result = await document.fetch(new Request('http://cell/source', { method: 'PUT', body }));
    assert.equal(result.status, 400);
  }
  const result = await put(document, 'x'.repeat(MAX_BODY_BYTES), 0);
  assert.equal(result.status, 413);
  assert.equal(document.current().version, 0);
});

test('Session skips unchanged writes and reconstructs a deleted working file from accepted cell source', async function (t) {
  const { document } = fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'slidev-source-test-'));
  t.after(function () { return rm(directory, { recursive: true, force: true }); });
  const entry = join(directory, 'slides.md');
  const env = { SOURCE_TOKEN: 'test-token', SOURCE: { idFromName() { return 'one'; }, get() { return document; } } };
  function fetchCell(url, options) { return worker.fetch(new Request(url, options), env); }
  let session = createSession('http://cell', 'test-token', entry, { fetchCell });
  const saved = await session.save({ version: 0, content: '# Accepted source\n' });
  assert.equal(saved.body.materialized, true);
  assert.equal(await readFile(entry, 'utf8'), '# Accepted source\n');
  const original = await stat(entry);
  await session.load();
  assert.equal((await stat(entry)).ino, original.ino);
  await rm(entry);
  session = createSession('http://cell', 'test-token', entry, { fetchCell });
  assert.equal((await session.load()).body.version, 1);
  assert.equal(await readFile(entry, 'utf8'), '# Accepted source\n');
  await rm(entry);
  await session.load();
  assert.equal((await session.save({ version: 0, content: '# Wrong' })).status, 409);
  assert.equal(await readFile(entry, 'utf8'), '# Accepted source\n');
});

test('A saved snapshot survives projection failure, and later materialization stays ordered', async function (t) {
  const { document } = fixture(t);
  const materialized = [];
  let fail = true;
  const session = createSession('http://cell', 'token', '/unused', {
    fetchCell(url, options) { return document.fetch(new Request(url, options)); },
    async writeSource(content) {
      if (fail) throw new Error('Disk unavailable');
      await new Promise(function (done) { setTimeout(done, 5); });
      materialized.push(content);
    },
  });
  const saved = await session.save({ version: 0, content: '# Still saved' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.materialized, false);
  assert.equal(document.current().version, 1);
  fail = false;
  await Promise.all([session.load(), session.save({ version: 1, content: '# Newer' })]);
  assert.deepEqual(materialized, ['# Still saved', '# Newer']);
});

test('Editor gateway rejects cross-origin writes and unexpected hosts without calling the cell', async function (t) {
  let saves = 0;
  const session = {
    async load() { return { status: 200, body: { content: '# Hello', version: 0, materialized: true } }; },
    async save() { saves++; return this.load(); },
  };
  const server = createEditorServer(function () { return session; });
  await new Promise(function (done) { server.listen(0, '127.0.0.1', done); });
  t.after(function () { server.closeAllConnections(); return new Promise(function (done) { server.close(done); }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  function request(options = {}) {
    return new Promise(function (done, reject) {
      const req = httpRequest(url + '/api/source', options, function (response) {
        response.resume();
        response.on('end', function () { done({ status: response.statusCode }); });
      });
      req.on('error', reject);
      req.end(options.body);
    });
  }
  let response = await request({
    method: 'PUT', headers: { Host: '127.0.0.1:3030', Origin: 'http://127.0.0.1:3031', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 403);
  response = await request({ headers: { Host: 'attacker.example:3030' } });
  assert.equal(response.status, 403);
  assert.equal(saves, 0);
  response = await request({
    method: 'PUT', headers: { Host: '127.0.0.1:3030', Origin: 'http://127.0.0.1:3030', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 200);
  assert.equal(saves, 1);
});
