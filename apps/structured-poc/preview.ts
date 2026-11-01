import { createServer, resolveOptions } from '@slidev/cli';
import type { Plugin } from 'vite';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { readOnlySourcePreview, restrictPreview } from '../source-poc/preview-policy.mjs';
import { errorMessage } from './errors.ts';

const entryArgument = process.argv[2];
if (!entryArgument) throw new Error('A generated slides.md path is required');
const entry: string = entryArgument;
const port = Number(process.argv[3] ?? 3041);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid preview port');
let server: Awaited<ReturnType<typeof createServer>> | undefined;
let pending = Promise.resolve(), stopping = false;
function start() {
  pending = pending.then(async () => {
    if (stopping) return;
    process.send?.({ type: 'starting' });
    await server?.close(); server = undefined;
    const source = await readFile(entry, 'utf8');
    const options: Awaited<ReturnType<typeof resolveOptions>> = restrictPreview(await resolveOptions({ entry }, 'dev'));
    server = await createServer(options, {
      server: {
        host: '127.0.0.1', port, strictPort: true, cors: false,
        fs: { strict: true, allow: [dirname(entry), resolve(import.meta.dirname, 'node_modules'), resolve(import.meta.dirname, '../../node_modules')], deny: ['**/.env*', '**/.dev.vars', '**/authority/**'] },
      },
      plugins: [readOnlySourcePreview() as Plugin],
    }, {
      async loadData() {
        const next: Awaited<ReturnType<typeof resolveOptions>> = restrictPreview(await resolveOptions({ entry }, 'dev'));
        if (JSON.stringify(next.data.config) !== JSON.stringify(options.data.config) || JSON.stringify(next.data.features) !== JSON.stringify(options.data.features)) {
          setTimeout(start, 0); return false;
        }
        return next.data;
      },
    });
    await server.listen();
    if (await readFile(entry, 'utf8') !== source) server.watcher.emit('change', entry);
    process.send?.({ type: 'ready' });
  }).catch(async error => {
    await server?.close().catch(() => {}); server = undefined;
    process.send?.({ type: 'error' }); console.error('Structured preview failed:', errorMessage(error));
  });
  return pending;
}
process.on('message', message => { if (message === 'materialized' && !server) start(); });
async function stop() { stopping = true; await pending; await server?.close(); process.exit(0); }
process.on('SIGTERM', stop); process.on('SIGINT', stop); process.on('disconnect', stop);
start();
