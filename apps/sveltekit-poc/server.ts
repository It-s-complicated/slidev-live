import { fork, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { build } from 'esbuild';
import { createGateway } from '../structured-poc/gateway.ts';
import { materialize } from '../structured-poc/projection.ts';
import { createDraftSession } from '../structured-poc/session.ts';
import type { DraftSession } from '../structured-poc/session.ts';
import { errorCode, errorMessage } from '../structured-poc/errors.ts';

const app = import.meta.dirname, state = resolve(app, '../../.celld/sveltekit-poc');
const workspace = join(app, '.celld/workspace'), children: ChildProcess[] = [];
let session: DraftSession | undefined;
let preview: ChildProcess | undefined;
let stopping = false, poll: ReturnType<typeof setInterval> | undefined;
const gateway = createGateway(() => session, { editorPort: 3050, port: 3052 });
async function terminate(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(done => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.once('exit', () => { clearTimeout(timer); done(); }); child.kill('SIGTERM');
  });
}
async function stop() {
  if (stopping) return; stopping = true; clearInterval(poll);
  gateway.server.closeAllConnections();
  await Promise.all([new Promise(done => gateway.server.close(done)), ...children.map(terminate)]);
}
function supervise(child: ChildProcess, label: string) {
  children.push(child);
  child.once('error', error => { console.error(`${label}: ${error.message}`); stop().then(() => { process.exitCode = 1; }); });
  child.once('exit', () => {
    if (!stopping) { console.error(`${label} exited; stopping SvelteKit PoC.`); stop().then(() => { process.exitCode = 1; }); }
  });
  return child;
}
export async function main() {
  process.on('SIGTERM', () => stop().then(() => process.exit(0)));
  process.on('SIGINT', () => stop().then(() => process.exit(0)));
  try {
    for (const port of [3050, 3051, 3052, 9878]) {
      const probe = createServer();
      await new Promise<void>((done, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', done); });
      await new Promise(done => probe.close(done));
    }
    const authority = join(state, 'authority');
    await mkdir(authority, { recursive: true, mode: 0o700 });
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const vars = join(authority, '.dev.vars'); let token;
    try {
      token = parseEnv(await readFile(vars, 'utf8')).STRUCTURED_TOKEN;
      if (!/^[a-f0-9]{64}$/.test(token ?? '')) throw new Error('Invalid local token');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      token = randomBytes(32).toString('hex');
      await writeFile(vars, `STRUCTURED_TOKEN=${token}\n`, { mode: 0o600, flag: 'wx' });
    }
    if (!token) throw new Error('Missing local authority token');
    await build({ entryPoints: [join(app, '../structured-poc/worker.ts')], outfile: join(authority, 'worker.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'warning' });
    await copyFile(join(app, '../structured-poc/wrangler.json'), join(authority, 'wrangler.json'));
    // No root .env or homelab credentials are forwarded to any child.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development' };
    const log = openSync(join(state, 'celld.log'), 'a', 0o600);
    const cell = supervise(spawn('celld', ['dev', authority, '--host', '127.0.0.1', '--port', '9878', '--no-watch'], { cwd: app, env, stdio: ['ignore', log, log] }), 'celld');
    closeSync(log);
    let ready = false;
    for (let i = 0; i < 100 && !stopping; i++) {
      if (cell.exitCode !== null || cell.signalCode !== null) break;
      try { const res = await fetch('http://127.0.0.1:9878/health', { signal: AbortSignal.timeout(1000) }); ready = res.ok && (await res.json()).service === 'slidev-live-structured-poc'; } catch {}
      if (ready) break; await delay(200);
    }
    if (!ready) throw new Error('Cell did not start; inspect .celld/sveltekit-poc/celld.log');
    const activeSession = createDraftSession('http://127.0.0.1:9878', token, async document => {
      await materialize(document, workspace);
      if (preview?.connected) preview.send('materialized');
    }, gateway.publish);
    session = activeSession;
    const restored = await activeSession.load();
    if (!restored.ok) throw new Error(`Cannot restore draft: ${JSON.stringify(restored.body)}`);
    preview = fork(join(app, '../structured-poc/preview.ts'), [join(workspace, 'slides.md'), '3051'], { cwd: workspace, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    children.push(preview);
    preview.on('message', message => {
      if (typeof message === 'object' && message !== null && 'type' in message && (message.type === 'starting' || message.type === 'ready' || message.type === 'error')) activeSession.preview(message.type);
    });
    preview.on('error', error => { activeSession.preview('error'); console.error('Preview process failed:', error.message); });
    preview.once('exit', () => { if (!stopping) activeSession.preview('error'); });
    await new Promise<void>((done, reject) => { gateway.server.once('error', reject); gateway.server.listen(3052, '127.0.0.1', done); });
    supervise(spawn(process.execPath, [join(app, 'node_modules/vite/bin/vite.js'), 'dev'], { cwd: app, env, stdio: 'inherit' }), 'SvelteKit');
    let polling = false, unavailable = false;
    poll = setInterval(async () => {
      if (polling) return; polling = true;
      try {
        const result = await activeSession.load();
        if (!result.ok) throw new Error(result.body.error || 'Authority rejected sync');
        if (unavailable) gateway.publish(activeSession.current());
        unavailable = false;
      } catch (error) { unavailable = true; gateway.publish({ unavailable: true, error: errorMessage(error) }); }
      finally { polling = false; }
    }, 750);
    console.log('SvelteKit editor: http://127.0.0.1:3050 · shared preview :3051 · local cell :9878');
    console.log('The earlier PoCs and the live fleet are untouched. Ctrl+C stops all SvelteKit PoC processes.');
  } catch (error) { console.error('SvelteKit startup failed:', errorMessage(error)); await stop(); process.exitCode = 1; }
}
if (process.argv[1] === import.meta.filename) await main();
