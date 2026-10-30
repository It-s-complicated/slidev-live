// Reproduce the installed Vite watcher's dropped trailing change, without Slidev or browsers.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';
import { writeChanged } from '../../../projection.mjs';

async function probe(gap, watch) {
  const root = await mkdtemp(join(tmpdir(), 'structured-hmr-watcher-'));
  const file = join(root, 'slides.md'), events = [], throttle = [];
  let vite;
  try {
    await writeFile(file, '# Initial');
    vite = await createServer({
      configFile: false, envFile: false, root, logLevel: 'silent',
      server: { middlewareMode: true, hmr: false, watch },
      optimizeDeps: { noDiscovery: true },
    });
    if (!vite.watcher._readyEmitted) await once(vite.watcher, 'ready', { signal: AbortSignal.timeout(5000) });
    const original = vite.watcher._throttle;
    vite.watcher._throttle = function (action, path, timeout) {
      const result = original.call(this, action, path, timeout);
      if (path === file && action === 'change') throttle.push({ at: Date.now(), timeout, allowed: Boolean(result) });
      return result;
    };
    vite.watcher.on('change', async path => {
      if (path === file) events.push({ at: Date.now(), content: await readFile(file, 'utf8') });
    });
    const first = once(vite.watcher, 'change', { signal: AbortSignal.timeout(5000) });
    const started = Date.now();
    await writeChanged(file, '# First');
    // Space file replacements, not API completion or browser scheduling.
    await delay(Math.max(0, gap - (Date.now() - started)));
    await writeChanged(file, '# Final');
    await first;
    await delay(180); // Observation window only: prove no trailing event after the throttle expires.
    const final = await readFile(file, 'utf8');
    assert.equal(final, '# Final');
    return { gap, watch: watch ?? 'default', final, events, throttle, deliveredFinal: events.some(event => event.content === final) };
  } finally {
    await vite?.close();
    await rm(root, { recursive: true, force: true });
  }
}

const dropped = await probe(15);
console.log(JSON.stringify(dropped));
assert.equal(dropped.events.length, 1);
assert.equal(dropped.deliveredFinal, false);
assert.ok(dropped.throttle.some(event => event.timeout === 50 && !event.allowed));

const spaced = await probe(80);
console.log(JSON.stringify(spaced));
assert.equal(spaced.deliveredFinal, true);

// Disposable experiment, not an application change or a production correctness guarantee.
const trailing = await probe(15, { awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 } });
console.log(JSON.stringify(trailing));
assert.equal(trailing.deliveredFinal, true);
