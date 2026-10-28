import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareRestart, checkRestart } from './lib/celld-restart.mjs';

function fixture(run) {
  return async function () {
    const directory = mkdtempSync(join(tmpdir(), 'celld-restart-test-'));
    const path = join(directory, 'restart.json');
    let value = 0;
    const calls = [];
    async function counter(method = 'GET') {
      calls.push(method);
      if (method === 'POST') value++;
      if (method === 'DELETE') value = 0;
      return value;
    }
    try {
      await run({ counter, path, calls, setValue(next) { value = next; } });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test('Prepare persists a nonzero expectation without resetting the saved value', fixture(async function ({ counter, path, calls }) {
  const record = await prepareRestart(counter, path, 'target');
  assert.equal(record.expected, 1);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), record);
  assert.deepEqual(calls, ['GET', 'POST', 'GET']);
  await prepareRestart(counter, path, 'target');
  assert.deepEqual(calls, ['GET', 'POST', 'GET', 'GET']);
}));

test('A lost value fails before cleanup and preserves failure evidence', fixture(async function ({ counter, path, calls, setValue }) {
  await prepareRestart(counter, path, 'target');
  setValue(0);
  calls.length = 0;
  await assert.rejects(checkRestart(counter, path, 'target'), /expected 1, read 0/);
  assert.deepEqual(calls, ['GET']);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).status, 'failed');
}));

test('A retained value is compared before cleanup, then the result is saved', fixture(async function ({ counter, path, calls }) {
  await prepareRestart(counter, path, 'target');
  calls.length = 0;
  const result = await checkRestart(counter, path, 'target');
  assert.equal(result.status, 'passed');
  assert.equal(result.actual, 1);
  assert.deepEqual(calls, ['GET', 'DELETE', 'GET']);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), result);
}));

test('Missing or wrong-target records cannot modify the counter', fixture(async function ({ counter, path, calls }) {
  await assert.rejects(checkRestart(counter, path, 'target'), /No pending/);
  assert.deepEqual(calls, []);
  await prepareRestart(counter, path, 'target');
  calls.length = 0;
  await assert.rejects(checkRestart(counter, path, 'other-target'), /does not match/);
  assert.deepEqual(calls, []);
}));
