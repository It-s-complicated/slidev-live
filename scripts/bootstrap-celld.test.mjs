import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { mock } from 'node:test';
import worker, { SmokeCounter } from '../apps/celld-smoke/index.js';
import { confirmEmptyFleet, verify } from './bootstrap-celld.mjs';

test('Readiness failure identifies a proxy 502 without exposing the endpoint', async function () {
  const fetchMock = mock.method(globalThis, 'fetch', async function () {
    return new Response('Bad Gateway', { status: 502 });
  });
  try {
    await assert.rejects(verify(new URL('https://private-host.example.test'), 'test-token'), function (error) {
      assert.match(error.message, /HTTP 502 Bad Gateway/);
      assert.doesNotMatch(error.message, /private-host|test-token/);
      return true;
    });
  } finally {
    fetchMock.mock.restore();
  }
});

test('Readiness distinguishes an HTML response from a DNS failure without printing private errors', async function () {
  const cases = [
    { run: async function () { return new Response('<html>login</html>', { status: 200 }); }, expected: /HTTP 200.*not valid JSON/ },
    { run: async function () { throw new TypeError('private-host.example.test', { cause: { code: 'ENOTFOUND' } }); }, expected: /Network error \(ENOTFOUND\)/ },
  ];
  for (const fixture of cases) {
    const fetchMock = mock.method(globalThis, 'fetch', fixture.run);
    try {
      await assert.rejects(verify(new URL('https://private-host.example.test'), 'test-token'), function (error) {
        assert.match(error.message, fixture.expected);
        assert.doesNotMatch(error.message, /private-host|test-token/);
        return true;
      });
    } finally {
      fetchMock.mock.restore();
    }
  }
});

test('Worker rejects unauthorized access before activating a cell', async function () {
  let activated = false;
  const env = { SMOKE_TOKEN: 'test-token', SMOKE_COUNTER: { idFromName() { activated = true; } } };
  for (const authorization of [undefined, 'Bearer incorrect']) {
    const headers = authorization ? { Authorization: authorization } : {};
    const response = await worker.fetch(new Request('https://example.test/__smoke/counter', { method: 'POST', headers }), env);
    assert.equal(response.status, 401);
  }
  assert.equal(activated, false);
  const health = await worker.fetch(new Request('https://example.test/health'), env);
  assert.deepEqual(await health.json(), { ok: true, service: 'slidev-live-smoke' });
});

test('Cell increments, resets, and restores its value using real SQLite', async function () {
  const database = new DatabaseSync(':memory:');
  const state = { storage: { sql: {
    exec(sql) {
      const rows = database.prepare(sql).all();
      return { toArray() { return rows; } };
    },
  } } };
  try {
    let counter = new SmokeCounter(state);
    const url = 'https://example.test/__smoke/counter';
    const responses = await Promise.all(Array.from({ length: 8 }, function () { return counter.fetch(new Request(url, { method: 'POST' })); }));
    const bodies = await Promise.all(responses.map(function (response) { return response.json(); }));
    assert.deepEqual(bodies.map(function (body) { return body.value; }), [1, 2, 3, 4, 5, 6, 7, 8]);
    counter = new SmokeCounter(state);
    assert.deepEqual(await counter.fetch(new Request(url)).json(), { value: 8 });
    assert.deepEqual(await counter.fetch(new Request(url, { method: 'DELETE' })).json(), { value: 0 });
    assert.equal(counter.fetch(new Request(url, { method: 'PUT' })).status, 405);
  } finally {
    database.close();
  }
});

test('Preflight fails closed on existing, inaccessible, or unreachable deployment state', function () {
  const values = {
    CELLD_BUCKET: 's3://bootstrap-test/fleet', S3_ENDPOINT: 'https://s3.example.test',
    AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fake-access-key', AWS_SECRET_ACCESS_KEY: 'fake-secret-key',
  };
  for (const result of [{ status: 0, stdout: '200' }, { status: 0, stdout: '403' }, { status: 0, stdout: '500' }, { status: 6 }]) {
    let configFile;
    assert.throws(function () {
      confirmEmptyFleet(values, function (program, args) {
        assert.equal(program, 'curl');
        configFile = args.at(-1);
        const config = readFileSync(configFile, 'utf8');
        assert.match(config, /bootstrap-test\/fleet\/deploy\/current\.json/);
        assert.equal(statSync(configFile).mode & 0o777, 0o600);
        assert.doesNotMatch(args.join(' '), /fake-access-key|fake-secret-key/);
        return result;
      });
    }, result.stdout === '200' ? /already exists/ : /Cannot establish|Cannot check/);
    assert.throws(function () { readFileSync(configFile); }, { code: 'ENOENT' });
  }
  assert.doesNotThrow(function () { confirmEmptyFleet(values, function () { return { status: 0, stdout: '404' }; }); });
});
