import { createServer, resolveOptions } from '@slidev/cli';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { readOnlySourcePreview, restrictPreview } from './preview-policy.mjs';

const entry = process.argv[2];
const port = Number(process.argv[3]);
const projectRoot = resolve(import.meta.dirname, '../..');
let server;
let pending = Promise.resolve();
let stopping = false;

function start() {
  pending = pending.then(async function () {
    if (stopping) return;
    await server?.close();
    server = undefined;
    const startingContent = await readFile(entry, 'utf8');
    // shortcut: only the installed default theme; expand when multi-file projects are editable.
    const options = restrictPreview(await resolveOptions({ entry, theme: 'default' }, 'dev'));
    server = await createServer(options, {
      server: {
        host: '127.0.0.1', port, strictPort: true, cors: false,
        fs: {
          strict: true,
          allow: [
            dirname(entry),
            resolve(import.meta.dirname, 'node_modules'),
            resolve(projectRoot, 'node_modules'),
          ],
          deny: ['**/.env*', '**/.dev.vars', '**/*.token', '**/authority/**'],
        },
      },
      plugins: [readOnlySourcePreview()],
    }, {
      async loadData() {
        const next = restrictPreview(await resolveOptions({ entry, theme: 'default' }, 'dev'));
        if (JSON.stringify(next.data.config) !== JSON.stringify(options.data.config)
          || JSON.stringify(next.data.features) !== JSON.stringify(options.data.features)) {
          setTimeout(start, 0);
          return false;
        }
        return next.data;
      },
    });
    await server.listen();
    if (await readFile(entry, 'utf8') !== startingContent) server.watcher.emit('change', entry);
    process.send?.({ type: 'ready' });
  }).catch(async function (error) {
    await server?.close().catch(function () {});
    server = undefined;
    process.send?.({ type: 'error' });
    console.error('Preview could not start. Correct the source and save again:', error.message);
  });
  return pending;
}

process.on('message', function (message) {
  if (message === 'materialized' && !server) start();
});
async function stop() {
  stopping = true;
  await pending;
  await server?.close();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('disconnect', stop);
start();
